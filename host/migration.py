"""Verified, rollback-safe conversion of a complete data tree to raf/v2."""
import hashlib
import json
import logging
import os
import re
import shutil
import stat
import tempfile
import uuid
import zipfile
from datetime import datetime
from pathlib import Path

try:
    from . import legacy, request_validation
    from .messages import t
except ImportError:
    import legacy
    import request_validation
    from messages import t


def sources(root):
    return sorted(p for p in root.rglob('*') if p.is_file() or p.is_symlink())


def file_bytes(path):
    # Back up links themselves, never data outside the root.
    return os.readlink(path).encode('utf-8', errors='surrogateescape') if path.is_symlink() else path.read_bytes()


def read_json_object(path, read_text):
    logger = logging.getLogger(__name__)
    try:
        obj = json.loads(read_text(path))
    except (OSError, ValueError) as error:
        logger.warning('Skipping %s: %s', path, error)
        return None
    if not isinstance(obj, dict):
        logger.warning('Skipping %s: expected a JSON object', path)
        return None
    return obj


def known_settings(obj):
    return {key: value for key, value in obj.items()
            if legacy.KEYS.get(key, key) in request_validation.SETTING_KEYS or key == 'schema'}


def migration_json(text, is_settings):
    obj = json.loads(text)
    if not is_settings or not isinstance(obj, dict):
        return legacy.normalize(obj)
    known = known_settings(obj)
    members = {key: f'{json.dumps(key)}: {json.dumps(value, ensure_ascii=False)}'
               for key, value in legacy.normalize(known).items()}
    # Scan the validated object to retain each unknown member's original spelling.
    skip = re.compile(r'[ \t\r\n,:]*').match
    decode = json.JSONDecoder().raw_decode
    start = skip(text, text.index('{') + 1).end()
    while text[start] != '}':
        key, colon = decode(text, start)
        _, end = decode(text, skip(text, colon).end())
        if key not in known:
            members[key] = text[start:end]
        start = skip(text, end).end()
    return members


def render_json(obj, is_settings):
    if is_settings and isinstance(obj, dict):
        return ('{\n  ' + ',\n  '.join(obj.values()) + '\n}\n').encode('utf-8')
    return (json.dumps(obj, ensure_ascii=False, indent=2) + '\n').encode('utf-8')


def needs_migration(root, *, automatic=False):
    if not root.exists():
        return False
    keep_legacy_settings = automatic and os.path.lexists(root / 'settings.md')
    known_paths = set(legacy.PATHS) | set(legacy.PATHS.values())
    if keep_legacy_settings:
        known_paths.remove('ayarlar.md')
    if any((root / name).is_symlink() for name in known_paths):
        raise ValueError(t('symlink_escape'))
    if automatic and (root / 'groups').is_dir():
        return False
    needed = any((root / name).exists() for name, new in legacy.PATHS.items()
                 if name != new and name in known_paths)
    unreadable = False
    json_files = {root / 'settings.md': 'settings.md'}
    if automatic and not keep_legacy_settings:
        json_files[root / 'ayarlar.md'] = 'settings.md'
    for directory in ('folders', 'suggestions', 'organize-log', 'klasorler', 'oneriler', 'duzen-gunlugu'):
        kind = legacy.PATHS.get(directory, directory)
        if directory != kind and not automatic:
            continue
        paths = ((p for p in (root / directory).glob('*')
                  if re.fullmatch(r'[0-9A-HJKMNP-TV-Z]{26}\.(md|json)', p.name))
                 if kind == 'folders' else (root / directory).rglob('*.json'))
        json_files.update((path, kind) for path in paths)
    for path, kind in json_files.items():
        if not path.is_file() or path.is_symlink() or '.sync-conflict-' in path.name:
            continue
        obj = read_json_object(path, lambda p: p.read_text(encoding='utf-8'))
        if obj is None:
            unreadable = True
            continue
        recognized = known_settings(obj) if kind == 'settings.md' else obj
        legacy_json = legacy.normalize(recognized) != recognized
        schema = obj.get('schema')
        if automatic and path == root / 'settings.md' and schema is None and not legacy_json:
            return False
        if automatic and kind in ('settings.md', 'folders') and schema == 'raf/v2':
            return False
        needed |= legacy_json or schema == 'raf/v1' or (kind == 'folders' and schema != 'raf/v2')
    if automatic and unreadable:
        return False
    if needed:
        return True
    for directory in ('groups', 'folders', 'trash', 'autosave'):
        for path in (root / directory).rglob('*.md'):
            if path.is_symlink() or '.sync-conflict-' in path.name:
                continue
            try:
                text = path.read_text(encoding='utf-8')
            except (OSError, UnicodeDecodeError):
                continue
            if text.startswith('---\n') and 'raf/v1' in text.split('\n---\n', 1)[0]:
                return True
    return False


def combine_groups(records):
    """Merge concurrent layouts by tab identity; keep both originals as conflict copies."""
    try:
        from .raf import parse, render, LINK
    except ImportError:
        from raf import parse, render, LINK
    records = sorted(records, key=lambda item: (item[0], item[1]))
    if len(records) == 1:
        return parse(records[0][2])
    fields, tabs, extras = {}, {}, []
    for _, _, text in records:
        doc = parse(text)
        fields.update(doc['fields'])
        for tab in doc['tabs']:
            # Distinct URLs with the same old tab id must both survive.
            tabs[(tab.get('id'), tab['url'])] = tab
        for line in doc['body'].splitlines():
            if not LINK.match(line) and not line.startswith('  - meta: ') and line.strip():
                if line != '# ' + str(doc['fields'].get('name')) and line not in extras:
                    extras.append(line)
    return parse(render(fields, list(tabs.values()), '\n'.join(extras)))


def group_records(root):
    try:
        from .raf import GROUP
    except ImportError:
        from raf import GROUP
    records = {}
    for directory in ('groups', next(k for k,v in legacy.PATHS.items() if v == 'groups')):
        for path in (root / directory).glob('*.md'):
            if GROUP.fullmatch(path.name) and path.is_file() and not path.is_symlink():
                records.setdefault(path.name[:26], []).append(
                    (path.stat().st_mtime_ns, path.relative_to(root).as_posix(), path.read_text(encoding='utf-8')))
    return records


def inventory(root):
    """Compare full normalized documents, not only counts or selected flags."""
    try:
        from .raf import parse, GROUP, LINK
    except ImportError:
        from raf import parse, GROUP, LINK
    documents, folders, trash = [], [], []
    folder_versions = []
    for records in group_records(root).values():
        doc = combine_groups(records)
        clean = {'fields': doc['fields'], 'tabs': [{k: v for k,v in tab.items() if k != 'raw'} for tab in doc['tabs']],
                 'manual_lines': [line for line in doc['body'].splitlines() if line.strip() and not LINK.match(line) and not line.startswith('  - meta: ')]}
        documents.append(('groups', json.dumps(clean, sort_keys=True, ensure_ascii=False)))
    for path in sources(root):
        rel = path.relative_to(root)
        if path.is_symlink():
            continue
        if rel.parts[0] in ('backups', legacy.PATHS.get('backups', 'backups')):
            continue
        directory = legacy.PATHS.get(rel.parts[0], rel.parts[0])
        if directory == 'backups':
            continue
        if directory == 'folders' and re.fullmatch(r'[0-9A-HJKMNP-TV-Z]{26}\.(md|json)', path.name):
            item = legacy.normalize(json.loads(path.read_text(encoding='utf-8')))
            item['schema'] = 'raf/v2'
            folder_versions.append((path.stat().st_mtime_ns, rel.as_posix(), item))
        elif directory in ('trash', 'autosave') and path.suffix == '.md' and '.sync-conflict-' not in path.name:
            text = path.read_text(encoding='utf-8')
            if not text.startswith('---\n'):
                continue
            doc = parse(text)
            # Raw syntax changes during conversion; semantic content must not.
            clean = {'fields': doc['fields'], 'tabs': [{k: v for k, v in tab.items() if k != 'raw'} for tab in doc['tabs']],
                     'manual_lines': [line for line in doc['body'].splitlines() if line.strip() and not LINK.match(line) and not line.startswith('  - meta: ')]}
            record = json.dumps(clean, sort_keys=True, ensure_ascii=False)
            documents.append((directory, record))
            if directory == 'trash':
                trash.append(record)
    by_folder = {}
    for _,_,item in sorted(folder_versions):
        by_folder[item['id']] = {**by_folder.get(item['id'], {}), **item}
    folders = list(by_folder.values())
    canonical = lambda items: sorted(json.dumps(x, sort_keys=True, ensure_ascii=False) for x in items)
    groups = [json.loads(record) for directory, record in documents if directory == 'groups']
    return {'group_count': len(groups), 'folder_count': len(folders),
            'tab_count': sum(len(doc['tabs']) for doc in groups), 'trash_count': len(trash),
            'documents': sorted(documents), 'folders': canonical(folders)}


def verify(before, stage):
    if inventory(stage) != before:
        raise ValueError(t('migration_verify_failed'))


def recover(root):
    """Finish or roll back a root rename interrupted by process termination."""
    state = root.with_name('.' + root.name + '-raf-migration.json')
    if state.is_symlink():
        raise ValueError(t('symlink_escape'))
    if not state.exists():
        return
    entry = json.loads(state.read_text(encoding='utf-8'))
    # The journal constrains paths, but a stage path may have been reused.
    old_name, stage_name, archive = entry['old'], entry['stage'], entry['archive']
    if (Path(old_name).name != old_name or not old_name.startswith('.' + root.name + '-v1-')
            or Path(stage_name).name != stage_name or not stage_name.startswith('.' + root.name + '-v2-')
            or Path(archive).name != archive or not archive.startswith('v1-')):
        raise ValueError(t('migration_verify_failed'))
    old = root.parent / old_name
    if old.is_symlink() or root.is_symlink():
        raise ValueError(t('migration_verify_failed'))
    if not root.exists():
        if not old.exists():
            raise ValueError(t('migration_verify_failed'))
        os.replace(old, root)
    elif old.exists():
        destination = checked_stage_path(root, root / 'backups' / archive)
        destination.parent.mkdir(exist_ok=True)
        os.replace(old, destination)
    state.unlink()


def migrate(root, dry_run=False, *, automatic=False):
    root = Path(root)
    state = root.with_name('.' + root.name + '-raf-migration.json')
    if dry_run:
        if state.exists():
            raise ValueError(t('migration_verify_failed'))
        return _migrate(root, dry_run=True)
    if not os.path.lexists(state) and not needs_migration(root, automatic=automatic):
        return {'migrated': False, 'dry_run': False}
    lock_path = root.with_name('.' + root.name + '-raf-migration.lock')
    if lock_path.is_symlink():
        raise ValueError(t('symlink_escape'))

    def open_lock(path, flags):
        return os.open(path, flags | getattr(os, 'O_NOFOLLOW', 0), 0o600)

    with open(lock_path, 'a+b', opener=open_lock) as stream:
        if os.name == 'nt':
            import msvcrt
            if stream.tell() == 0:
                stream.write(b'0')
                stream.flush()
            stream.seek(0)
            msvcrt.locking(stream.fileno(), msvcrt.LK_LOCK, 1)
        else:
            import fcntl
            fcntl.flock(stream.fileno(), fcntl.LOCK_EX)
        try:
            recover(root)
            return _migrate(root, automatic=automatic)
        finally:
            if os.name == 'nt':
                stream.seek(0)
                msvcrt.locking(stream.fileno(), msvcrt.LK_UNLCK, 1)
            else:
                fcntl.flock(stream.fileno(), fcntl.LOCK_UN)


def write_backup(root, backup, fingerprints):
    backup.parent.mkdir(parents=True, exist_ok=True)
    temporary = None
    try:
        with tempfile.NamedTemporaryFile(dir=backup.parent, prefix='.raf-', delete=False) as stream:
            temporary = Path(stream.name)
            with zipfile.ZipFile(stream, 'w', compression=zipfile.ZIP_DEFLATED) as archive:
                for name in fingerprints:
                    source = root / name
                    if source.is_symlink():
                        info = zipfile.ZipInfo(name)
                        info.create_system = 3
                        info.external_attr = 0o120777 << 16
                        archive.writestr(info, file_bytes(source))
                    else:
                        archive.write(source, name)
            stream.flush()
            os.fsync(stream.fileno())
        with zipfile.ZipFile(temporary) as archive:
            if set(archive.namelist()) != set(fingerprints):
                raise ValueError(t('migration_backup_failed', detail='file list differs'))
            for name, expected in fingerprints.items():
                if hashlib.sha256(archive.read(name)).hexdigest() != expected:
                    raise ValueError(t('migration_backup_failed', detail=name))
        os.replace(temporary, backup)
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)


def checked_stage_path(stage, path):
    for item in (path, *path.parents):
        if item == stage:
            break
        try:
            info = item.lstat()
        except FileNotFoundError:
            continue
        if stat.S_ISLNK(info.st_mode) or getattr(info, 'st_file_attributes', 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT:
            raise ValueError(t('symlink_escape'))
    return path


def _migrate(root, dry_run=False, *, automatic=False):
    root = Path(root)
    if not needs_migration(root, automatic=automatic):
        return {'migrated': False, 'dry_run': dry_run}
    before = inventory(root)
    groups = group_records(root)
    group_paths = {rel for records in groups.values() for _,rel,_ in records}
    counts = {key: before[key] for key in ('group_count', 'folder_count', 'tab_count', 'trash_count')}
    if dry_run:
        return {'migrated': False, 'dry_run': True, **counts}
    stamp = datetime.now().strftime('%Y%m%dT%H%M%S%f') + '-' + uuid.uuid4().hex[:8]
    root_mode = stat.S_IMODE(root.stat().st_mode)
    old = root.with_name('.' + root.name + '-v1-' + stamp)
    original_files = sources(root)
    legacy_settings = root / 'ayarlar.md'
    keep_legacy_settings = automatic and os.path.lexists(root / 'settings.md')
    carried_settings = {p.relative_to(root).as_posix() for p in original_files
                        if keep_legacy_settings and (p == legacy_settings or legacy_settings in p.parents)}
    # Include existing backups and unknown files.
    fingerprints = {p.relative_to(root).as_posix(): hashlib.sha256(file_bytes(p)).hexdigest()
                    for p in original_files}
    timestamps = {p.relative_to(root).as_posix(): (p.lstat().st_atime_ns, p.lstat().st_mtime_ns)
                  for p in original_files}
    backup = Path('backups') / ('migration-' + stamp + '.zip')
    activated = False
    carried_hashes = {}
    collision_names = set()
    integrated_paths = set()
    state = root.with_name('.' + root.name + '-raf-migration.json')
    state_temp = None
    stage = Path(tempfile.mkdtemp(prefix='.' + root.name + '-v2-', dir=root.parent))
    try:
        shutil.copytree(root, stage, dirs_exist_ok=True, symlinks=True)
        write_backup(root, checked_stage_path(stage, stage / backup), fingerprints)
        for path in sources(root):
            rel = path.relative_to(root).as_posix()
            # Previous backups are historical bytes, never recursively converted.
            if rel.split('/')[0] in ('backups', next(k for k, v in legacy.PATHS.items() if v == 'backups')):
                continue
            if rel in carried_settings:
                carried_hashes[rel] = fingerprints[rel]
                continue
            target = stage / legacy.path_name(rel)
            copied = stage / rel
            if rel in group_paths or rel in integrated_paths:
                continue
            if path.is_symlink():
                checked_stage_path(stage, target.parent)
                target.parent.mkdir(parents=True, exist_ok=True)
                if copied != target:
                    if target.exists() or target.is_symlink():
                        raise ValueError(t('migration_destination_conflict', file=str(target.relative_to(stage))))
                    os.replace(copied, target)
                carried_hashes[target.relative_to(stage).as_posix()] = fingerprints[rel]
                continue
            checked_stage_path(stage, target)
            output_timestamp = timestamps.get(rel)
            content = path.read_bytes()
            converted = content
            directory = legacy.PATHS.get(rel.split('/')[0], rel.split('/')[0])
            is_settings = target == stage / 'settings.md'
            known_json = ((directory == 'folders' and re.fullmatch(r'[0-9A-HJKMNP-TV-Z]{26}\.(md|json)', path.name))
                          or (directory in ('suggestions','organize-log') and path.suffix == '.json')
                          or is_settings
                          or path.name.endswith('.trash.json'))
            if '.sync-conflict-' not in path.name:
                try:
                    text = content.decode('utf-8')
                    if text.startswith(('---\n', '---\r\n')) and legacy.PATHS.get(rel.split('/')[0], rel.split('/')[0]) in ('trash', 'autosave'):
                        converted = legacy.markdown(text).encode('utf-8')
                    elif known_json:
                        obj = migration_json(text, is_settings)
                        if legacy.PATHS.get(rel.split('/')[0], rel.split('/')[0]) == 'folders':
                            obj['schema'] = 'raf/v2'
                        converted = render_json(obj, is_settings)
                except UnicodeDecodeError:
                    pass
            if copied != target:
                if target.exists() and target.read_bytes() != converted:
                    if known_json and (directory == 'folders' or is_settings):
                        existing = migration_json(target.read_bytes().decode('utf-8'), is_settings)
                        incoming = migration_json(converted.decode('utf-8'), is_settings)
                        target_rel = target.relative_to(stage).as_posix()
                        newer_incoming = (path.stat().st_mtime_ns,rel) >= (target.stat().st_mtime_ns,target_rel)
                        merged = {**existing, **incoming} if newer_incoming else {**incoming, **existing}
                        approval_member = '"ai_mode": "approval"'
                        if is_settings and approval_member in (existing.get('ai_mode'), incoming.get('ai_mode')):
                            merged['ai_mode'] = approval_member
                        converted = render_json(merged, is_settings)
                        for label, original in (('existing',root/target_rel),('incoming',path)):
                            conflict = target.with_name(target.stem+'.sync-conflict-v1-'+stamp+'-'+label+target.suffix)
                            shutil.copy2(original,conflict)
                            carried_hashes[conflict.relative_to(stage).as_posix()] = hashlib.sha256(file_bytes(original)).hexdigest()
                        carried_hashes.pop(target_rel, None)
                        collision_names.update((rel,target_rel))
                        integrated_paths.add(target_rel)
                        timestamp = max(timestamps[rel], timestamps[target_rel], key=lambda value:value[1])
                        output_timestamp = timestamp
                    else:
                        # Unknown competing files need an explicit conflict resolution.
                        raise ValueError(t('migration_destination_conflict', file=str(target.relative_to(stage))))
                target.parent.mkdir(parents=True, exist_ok=True)
                copied.unlink()
            target.write_bytes(converted)
            if converted == content:
                carried_hashes[target.relative_to(stage).as_posix()] = hashlib.sha256(content).hexdigest()
            if rel in timestamps:
                os.utime(target, ns=output_timestamp)
        for records in groups.values():
            # Prefer the existing v2 path so the library can resolve its conflict copies.
            destination = next((rel for _,rel,_ in records if rel.startswith('groups/')), records[-1][1])
            destination = legacy.path_name(destination)
            target = checked_stage_path(stage, stage / destination)
            target.parent.mkdir(parents=True, exist_ok=True)
            for index, (_, rel, _) in enumerate(records):
                copied = stage / rel
                if len(records) > 1:
                    conflict = target.with_name(target.stem + '.sync-conflict-v1-' + stamp + '-' + str(index) + '.md')
                    shutil.copy2(root / rel, conflict)
                    carried_hashes[conflict.relative_to(stage).as_posix()] = fingerprints[rel]
                if copied != target:
                    copied.unlink()
            if len(records) == 1:
                converted = legacy.markdown(records[0][2])
            else:
                try:
                    from .raf import render, LINK
                except ImportError:
                    from raf import render, LINK
                doc = combine_groups(records)
                extra = '\n'.join(line for line in doc['body'].splitlines()
                    if not LINK.match(line) and not line.startswith('  - meta: ')
                    and line != '# ' + str(doc['fields'].get('name')))
                converted = render(doc['fields'], doc['tabs'], extra)
            target.write_bytes(converted.encode('utf-8'))
            selected = max(records, key=lambda record: (record[0], record[1]))
            os.utime(target, ns=timestamps[selected[1]])
        # Journal revision guards hash universal-newline text, so update only guards that
        # matched the original active file. Already stale guards must stay stale.
        hash_updates = {}
        for records in groups.values():
            if len(records) == 1:
                _, rel, text = records[0]
                hash_updates[hashlib.sha256(text.encode('utf-8')).hexdigest()] = hashlib.sha256(
                    (stage / legacy.path_name(rel)).read_text(encoding='utf-8').encode('utf-8')).hexdigest()
        for path in (stage / 'organize-log').rglob('*.json'):
            if path.is_symlink() or '.sync-conflict-' in path.name:
                continue
            checked_stage_path(stage, path)
            entry = legacy.normalize(json.loads(path.read_text(encoding='utf-8')))
            if isinstance(entry.get('after'), dict):
                entry['after'] = {gid: hash_updates.get(value, value) for gid,value in entry['after'].items()}
            for previous in entry.get('before', {}).values():
                if previous and isinstance(previous.get('text'), str):
                    previous['text'] = legacy.markdown(previous['text'])
            stamp_before = path.stat()
            path.write_text(json.dumps(entry, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
            os.utime(path, ns=(stamp_before.st_atime_ns, stamp_before.st_mtime_ns))
        for name, new in legacy.PATHS.items():
            path = stage / name
            if keep_legacy_settings and name == 'ayarlar.md':
                continue
            if name != new and path.is_dir():
                # Backups remain byte-for-byte historical data.
                if new == 'backups':
                    destination = checked_stage_path(stage, stage / new)
                    for entry in path.rglob('*'):
                        checked_stage_path(stage, destination / entry.relative_to(path))
                    shutil.copytree(path, destination, dirs_exist_ok=True, symlinks=True)
                    shutil.rmtree(path)
                else:
                    # Empty directory removal must not discard unknown nested content.
                    for directory in sorted((p for p in path.rglob('*') if p.is_dir()), reverse=True):
                        directory.rmdir()
                    path.rmdir()
        verify(before, stage)
        for name, expected in carried_hashes.items():
            if hashlib.sha256(file_bytes(stage / name)).hexdigest() != expected:
                raise ValueError(t('migration_verify_failed'))
        # Recheck source bytes immediately before the swap to detect concurrent sync writes.
        current = {p.relative_to(root).as_posix(): hashlib.sha256(file_bytes(p)).hexdigest()
                   for p in sources(root)}
        if current != fingerprints or any((root/name).lstat().st_mtime_ns != stamp[1] for name,stamp in timestamps.items()):
            raise ValueError(t('migration_source_changed'))
        duplicate_names = {rel for records in groups.values() if len(records)>1 for _,rel,_ in records}
        for name, (atime, mtime) in timestamps.items():
            if name in duplicate_names or name in collision_names:
                continue
            target = stage / (name if name in carried_settings else legacy.path_name(name))
            if (not target.exists() and not target.is_symlink()) or target.lstat().st_mtime_ns != mtime:
                raise ValueError(t('migration_timestamp_failed', file=name))
        journal = checked_stage_path(stage, stage / 'backups' / 'migration.jsonl')
        with journal.open('a', encoding='utf-8') as stream:
            stream.write(json.dumps({'schema': 'raf/v2', 'timestamp': stamp, **counts}) + '\n')
            stream.flush()
            os.fsync(stream.fileno())
        with tempfile.NamedTemporaryFile('w', encoding='utf-8', dir=state.parent,
                                         prefix='.raf-', delete=False) as stream:
            state_temp = Path(stream.name)
            json.dump({'old':old.name,'stage':stage.name,'archive':'v1-'+stamp}, stream)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(state_temp, state)
        stage.chmod(root_mode)
        os.replace(root, old)
        try:
            os.replace(stage, root)
            activated = True
            # Preserve the entire original tree, including unknown files and old backups.
            os.replace(old, root / 'backups' / ('v1-' + stamp))
        except Exception:
            if activated:
                os.replace(root, stage)
            os.replace(old, root)
            raise
        return {'migrated': True, 'backup': backup.as_posix(), **counts}
    except Exception as error:
        raise ValueError(t('migration_failed', error=str(error))) from error
    finally:
        # Once live, the tree may hold sync writes absent from the migration ZIP.
        if not activated and stage.exists():
            shutil.rmtree(stage)
        if state_temp is not None:
            state_temp.unlink(missing_ok=True)
        if root.exists() and not old.exists():
            state.unlink(missing_ok=True)
