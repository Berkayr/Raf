#!/usr/bin/env python3
"""Raf native messaging host. Only standard-library modules are used."""
import argparse
import hashlib
import json
import os
import re
import struct
import sys
import tempfile
import time
import uuid
import zipfile
import zlib
from contextlib import ExitStack, contextmanager
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import quote, unquote, urlsplit
from collections import Counter

try:
    from . import messages, legacy, migration
except ImportError:
    import messages
    import legacy
    import migration
t = messages.t

HOST = 'raf_host'
# Firefox/LibreWolf add-on ID (manifest.json -> browser_specific_settings.gecko.id).
FIREFOX_ID = 'raf@raf.local'
# Native host locations: registry keys on Windows, manifest directories elsewhere.
REGISTRY_KEYS = [('Brave', r'Software\BraveSoftware\Brave-Browser\NativeMessagingHosts'),
                 ('Chrome', r'Software\Google\Chrome\NativeMessagingHosts'),
                 ('Edge', r'Software\Microsoft\Edge\NativeMessagingHosts'),
                 ('Firefox', r'Software\Mozilla\NativeMessagingHosts'),
                 ('LibreWolf', r'Software\LibreWolf\NativeMessagingHosts')]
MANIFEST_DIRS = [('Brave', '.config/BraveSoftware/Brave-Browser/NativeMessagingHosts'),
                 ('Brave Origin', '.config/BraveSoftware/Brave-Origin/NativeMessagingHosts'),
                 ('Chrome', '.config/google-chrome/NativeMessagingHosts'),
                 ('Chromium', '.config/chromium/NativeMessagingHosts'),
                 ('Edge', '.config/microsoft-edge/NativeMessagingHosts'),
                 ('Vivaldi', '.config/vivaldi/NativeMessagingHosts'),
                 ('Firefox', '.mozilla/native-messaging-hosts'),
                 ('LibreWolf', '.librewolf/native-messaging-hosts')]
MACOS_MANIFEST_DIRS = [('Brave', 'Library/Application Support/BraveSoftware/Brave-Browser/NativeMessagingHosts'),
                       ('Chrome', 'Library/Application Support/Google/Chrome/NativeMessagingHosts'),
                       ('Chromium', 'Library/Application Support/Chromium/NativeMessagingHosts'),
                       ('Edge', 'Library/Application Support/Microsoft Edge/NativeMessagingHosts'),
                       ('Vivaldi', 'Library/Application Support/Vivaldi/NativeMessagingHosts'),
                       ('Firefox', 'Library/Application Support/Mozilla/NativeMessagingHosts'),
                       ('LibreWolf', 'Library/Application Support/LibreWolf/NativeMessagingHosts')]
LIMIT = 900_000
BACKUP_FILE_LIMIT = 50_000
BACKUP_ENTRY_LIMIT = 32 * 1024 * 1024
BACKUP_BYTES_LIMIT = 256 * 1024 * 1024
GROUP = re.compile(r'^([0-9A-HJKMNP-TV-Z]{26})--[\w-]+\.md$')
# Titles may contain escaped brackets and backslashes, or an unescaped opening bracket.
# Preserve titles such as "[GitHub] ..." and "n8n[DEV]" when reading links.
LINK = re.compile(r'^- \[((?:\\.|[^\]\\])*)\]\((?:<([^>]*)>|([^)]*))\)(.*)$')
TITLE_UNESCAPE = re.compile(r'\\([\[\]\\])')
COMMENT_FIELDS = ('tags', 'color', 'priority', 'kind', 'duration', 'status', 'ai_note',
                  'cleanup_reason', 'cleanup_source', 'cleanup_rejected')


_last_uid = 0


def uid():
    """ULID-style id: 48-bit millisecond time + 80 random bits, strictly increasing per process.

    Ids created in the same millisecond keep creation order, so tab ids written together
    sort in the order they were saved."""
    global _last_uid
    alphabet = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
    n = (int(time.time() * 1000) << 80) | (uuid.uuid4().int & ((1 << 80) - 1))
    if n <= _last_uid:
        n = _last_uid + 1
    _last_uid = n
    return ''.join(alphabet[(n >> (5 * i)) & 31] for i in range(25, -1, -1))


def now():
    return datetime.now().astimezone().isoformat(timespec='seconds')


def digest(data):
    return hashlib.sha256(data.encode('utf-8')).hexdigest()


def host_locations(platform=os.name, home=None):
    """Return registered native host manifest paths for each supported browser."""
    if platform == 'nt':
        import winreg
        locations = {}
        for browser, key in REGISTRY_KEYS:
            try:
                with winreg.OpenKey(winreg.HKEY_CURRENT_USER, key + '\\' + HOST) as handle:
                    locations[browser] = winreg.QueryValueEx(handle, None)[0]
            except OSError:
                locations[browser] = None
        return locations
    base = Path.home() if home is None else Path(home)
    directories = MACOS_MANIFEST_DIRS if platform == 'darwin' else MANIFEST_DIRS
    return {browser: (str(path) if path.exists() else None)
            for browser, folder in directories
            for path in [base / folder / (HOST + '.json')]}


def val(raw):
    try:
        return json.loads(raw)
    except ValueError:
        return raw.strip().strip('"\'')


def response_page(content, summary, request):
    offset = request.get('offset', 0)
    expected = request.get('expected_summary')
    if type(offset) is not int or not 0 <= offset <= len(content):
        raise ValueError(t('revision_conflict'))
    if (offset or expected is not None) and expected != summary:
        raise ValueError(t('revision_conflict'))
    # JSON may escape one character as six bytes. Keep frame overhead outside the chunk budget.
    end = offset + LIMIT // 6
    return {'chunk': content[offset:end], 'summary': summary,
            'next_offset': end if end < len(content) else None}


def parse(text):
    text = legacy.markdown(text)
    if not text.startswith('---\n'):
        raise ValueError(t('yaml_missing'))
    pos = text.find('\n---\n', 4)
    if pos < 0:
        raise ValueError(t('yaml_unclosed'))
    fields = {}
    for line in text[4:pos].splitlines():
        if line and not line.startswith('#') and not line[0].isspace():
            if ':' not in line:
                raise ValueError(t('header_line_broken'))
            k, v = line.split(':', 1)
            fields[k.strip()] = val(v.strip())
    if fields.get('schema') != 'raf/v2':
        raise ValueError(t('schema_unsupported', schema=fields.get('schema')))
    tabs = []
    for line in text[pos + 5:].splitlines():
        if line.startswith('  - meta: ') and tabs:
            try:
                tabs[-1].update(json.loads(line[len('  - meta: '):]))
            except (ValueError, TypeError):
                pass
            continue
        m = LINK.match(line)
        if m:
            comment = m.group(4)
            ident = re.search(r'\bid=([0-9A-HJKMNP-TV-Z]{26})', comment)
            note = re.search(r'\bnote=("(?:\\.|[^"\\])*")', comment)
            added = re.search(r'\badded=([^\s>]+)', comment)
            item = {'id': ident.group(1) if ident else None, 'title': TITLE_UNESCAPE.sub(r'\1', m.group(1)),
                         'url': m.group(2) if m.group(2) is not None else m.group(3),
                         'note': json.loads(note.group(1)) if note else '',
                         'added': added.group(1) if added else None, 'raw': line}
            for key in COMMENT_FIELDS:
                encoded = re.search(r'\b' + key + r'=([^\s>]+)', comment)
                if not encoded:
                    continue
                raw = encoded.group(1)
                if key == 'tags':
                    item[key] = [unquote(part) for part in raw.split(',')]
                elif key in ('priority', 'duration'):
                    item[key] = int(unquote(raw))
                elif key == 'cleanup_rejected':
                    item[key] = raw == 'true'
                else:
                    item[key] = unquote(raw)
            tabs.append(item)
    return legacy.normalize({'fields': fields, 'tabs': tabs, 'body': text[pos + 5:]})


def trash_body(doc):
    lines = doc['body'].split('\n')
    first = next((index for index, line in enumerate(lines) if line.strip()), None)
    heading = lines.pop(first) if first is not None and lines[first].startswith('# ') else None
    extra = '\n'.join(line for line in lines if not LINK.match(line)
                      and not line.startswith('  - meta: ')).strip('\n')
    return heading, extra


def update_header(old, updates):
    old = legacy.markdown(old)
    pos = old.find('\n---\n', 4)
    lines = old[4:pos].splitlines()
    result, used, skip = [], set(), False
    for line in lines:
        if line and not line[0].isspace() and not line.startswith('#') and ':' in line:
            key = line.split(':', 1)[0].strip()
            skip = key in updates
            if skip:
                result.append(f'{key}: {scalar(updates[key])}')
                used.add(key)
                continue
        if skip and (not line or line[0].isspace()):
            continue
        skip = False
        result.append(line)
    for key, value in updates.items():
        if key not in used:
            result.append(f'{key}: {scalar(value)}')
    return '---\n' + '\n'.join(result) + '\n---\n'


def scalar(v):
    return json.dumps(v, ensure_ascii=False, separators=(',', ':'))


def render(fields, tabs, body_extra='', heading=None):
    if heading is None:
        heading = '# ' + str(fields.get('name', t('name_new_group')))
    lines = ['---'] + [f'{k}: {scalar(v)}' for k, v in fields.items()] + ['---', '', heading, '']
    for tab in tabs:
        title = re.sub(r'([\[\]\\])', r'\\\1', str(tab.get('title') or tab.get('url') or '').replace('\n', ' '))
        url = str(tab.get('url') or '').replace('>', '%3E')
        meta = f"id={tab.get('id') or uid()}"
        if tab.get('note'):
            note = str(tab['note']).replace('\n', ' ')
            meta += ' note=' + json.dumps(note, ensure_ascii=False)
        for key in COMMENT_FIELDS:
            value = tab.get(key)
            if value is None or value == '' or value == []:
                continue
            if key == 'tags':
                encoded = ','.join(quote(str(part), safe='') for part in value)
            elif isinstance(value, bool):
                encoded = 'true' if value else 'false'
            else:
                encoded = quote(str(value), safe='')
            meta += f' {key}={encoded}'
        lines.append(f'- [{title}](<{url}>) <!-- {meta} -->')
        details = {k: tab[k] for k in ('added', 'imported', 'source', 'last_opened',
                  'open_count', 'source_window', 'tab_group', 'system', 'original_url',
                  'snooze_until', 'cleanup_date', 'cleanup_description')
                   if k in tab and tab[k] is not None}
        details.update({k: v for k, v in tab.items() if k not in
                        {'id', 'title', 'url', 'note', 'raw', 'valid', *COMMENT_FIELDS}
                        and k not in details
                        and v is not None})
        if details:
            lines.append('  - meta: ' + scalar(details))
    if body_extra:
        lines += ['', body_extra.rstrip('\n')]
    return '\n'.join(lines) + '\n'


def import_onetab(text):
    groups, group, invalid = [], [], []
    source_order = 0
    for n, raw in enumerate(text.splitlines(), 1):
        if not raw.strip():
            if group:
                groups.append(group)
                group = []
            continue
        address, sep, title = raw.partition(' | ')
        address = address.strip()
        title = title.strip() if sep else address
        try:
            valid = urlsplit(address).scheme in ('https', 'http', 'file', 'chrome', 'chrome-extension')
        except ValueError:
            valid = False
        tab = {'id': uid(), 'title': title, 'url': address, 'valid': valid,
               'source_order': source_order}
        source_order += 1
        group.append(tab)
        if not valid:
            invalid.append({'line': n, 'text': raw})
    if group:
        groups.append(group)
    return {'groups': groups, 'invalid': invalid, 'group_count': len(groups),
            'tab_count': sum(map(len, groups))}


def effective_time(tab, fields):
    """Return a sortable UTC instant, with imported tabs at their import instant."""
    value = tab.get('added') or tab.get('imported') or fields.get('imported')
    if not value:
        return 0.0
    try:
        moment = datetime.fromisoformat(value.replace('Z', '+00:00'))
        return moment.replace(tzinfo=timezone.utc).timestamp() if moment.tzinfo is None else moment.timestamp()
    except (TypeError, ValueError, OverflowError):
        return 0.0


class Raf:
    def __init__(self, config, auto_migrate=True):
        self.config_path = Path(config).resolve()
        if not self.config_path.exists() and self.config_path.name == 'config.json':
            self.config_path = self.config_path.with_name(next(k for k,v in legacy.PATHS.items() if v == 'config.json'))
        cfg = legacy.normalize(json.loads(self.config_path.read_text(encoding='utf-8')))
        self.root = Path(cfg['data_root']).expanduser().resolve()
        self.language = messages.normalize(cfg.get('language')) or messages.default_language()
        if auto_migrate:
            with messages.language(self.language):
                migration.migrate(self.root)
        self.extension_id = cfg.get('extension_id', '')
        self.manifest_path = cfg.get('manifest_path')
        self.firefox_id = cfg.get('firefox_id', FIREFOX_ID)
        self.firefox_manifest_path = cfg.get('firefox_manifest_path')
        # The request locale overrides the configured message language.
        self.signature_path = self.config_path.with_name('signatures.json')
        self.undo_path = self.config_path.with_name('last-save.json')
        self.legacy_undo_path = self.config_path.with_name(next(k for k,v in legacy.PATHS.items() if v == 'last-save.json'))
        self.legacy_signature_path = self.config_path.with_name(next(k for k,v in legacy.PATHS.items() if v == 'signatures.json'))
        try:
            source = self.signature_path if self.signature_path.exists() else self.legacy_signature_path
            self.changes = {legacy.path_name(k): v for k,v in json.loads(source.read_text(encoding='utf-8')).items()}
        except (OSError, ValueError):
            self.changes = {}
        self._group_cache = {}
        self._statistics_cache = None
        self._today_backup = None
        self._file_list_cache = None
        counter_cache = self.root / 'backups' / 'count-cache.json'
        try:
            self._count_cache = legacy.normalize(json.loads(counter_cache.read_text(encoding='utf-8')))
        except (OSError, ValueError):
            self._count_cache = {}
        self._count_cache_dirty = False
        try:
            self._index_entries = json.loads((self.root / 'backups' / 'index.json').read_text(encoding='utf-8'))
        except (OSError, ValueError):
            self._index_entries = {}

    def write_json(self, path, value):
        path.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile('w', encoding='utf-8', dir=path.parent, delete=False) as out:
            temp = Path(out.name)
            json.dump(value, out, ensure_ascii=False, indent=2)
            out.flush(); os.fsync(out.fileno())
        try:
            os.replace(temp, path)
        finally:
            temp.unlink(missing_ok=True)

    def settings(self):
        paths = [self.path(name) for name in ('settings.md', next(k for k,v in legacy.PATHS.items() if v == 'settings.md'))]
        defaults = {'clean_tracking': False, 'excluded_domains': [], 'duplicates': 'allow',
                    'duplicate_title': 'keep', 'autosave_minutes': 15, 'autosave_count': 50,
                    'autosave_days': 14, 'rules': [], 'open_limit': 100,
                    'show_tab_date': True, 'confirm_open': True,
                    'open_confirmation_threshold': 8, 'open_target': 'current', 'discard_tabs': True,
                    'open_in_background': True,
                    'open_batch_size': 5, 'trash_retention': '30',
                    'open_library_after_save': False, 'show_legacy_marks': False,
                    'color_meanings': {}, 'ai_mode': 'free', 'cleanup_rules': [],
                    'include_pinned': False}
        values = dict(defaults)
        for path in sorted((p for p in paths if p.exists()), key=lambda p:(p.stat().st_mtime_ns,p.name)):
            values.update(legacy.normalize(json.loads(path.read_text(encoding='utf-8'))))
        return values

    def folder_files(self):
        directories = [self.root / name for name in ('folders', next(k for k,v in legacy.PATHS.items() if v == 'folders'))]
        return [p for directory in directories for p in directory.glob('*')
                if re.fullmatch(r'[0-9A-HJKMNP-TV-Z]{26}\.(md|json)', p.name) and not p.is_symlink()
                and p.resolve().is_relative_to(self.root)]

    @contextmanager
    def lock(self):
        self.root.mkdir(parents=True, exist_ok=True)
        lock_path = self.root / '.raf.lock'
        with lock_path.open('a+b') as stream:
            stream.seek(0, os.SEEK_END)
            if stream.tell() == 0:
                stream.write(b'0')
                stream.flush()
            stream.seek(0)
            if os.name == 'nt':
                import msvcrt
                msvcrt.locking(stream.fileno(), msvcrt.LK_LOCK, 1)
            else:
                import fcntl
                fcntl.flock(stream.fileno(), fcntl.LOCK_EX)
            try:
                yield
            finally:
                stream.seek(0)
                if os.name == 'nt':
                    msvcrt.locking(stream.fileno(), msvcrt.LK_UNLCK, 1)
                else:
                    fcntl.flock(stream.fileno(), fcntl.LOCK_UN)

    def path(self, relative):
        if not isinstance(relative, str) or not relative or '\\' in relative:
            raise ValueError(t('path_invalid'))
        parts = Path(relative).parts
        if Path(relative).is_absolute() or any(x in ('..', '.') for x in parts):
            raise ValueError(t('path_escape'))
        p = self.root.joinpath(*parts)
        if not p.resolve().is_relative_to(self.root):
            raise ValueError(t('symlink_escape'))
        return p

    def atomic(self, p, data, expected=None):
        parsed = parse(data)
        # Every emitted tab link must be readable to prevent data loss on rewrite.
        body = data[data.find('\n---\n', 4) + 5:]
        link_lines = sum(1 for line in body.splitlines() if line.startswith('- ['))
        if link_lines != len(parsed['tabs']):
            raise ValueError(t('write_unreadable_lines', lines=link_lines, read=len(parsed['tabs'])))
        p.parent.mkdir(parents=True, exist_ok=True)
        temp = None
        backup = None
        try:
            with tempfile.NamedTemporaryFile('w', encoding='utf-8', newline='\n', dir=p.parent, prefix='.raf-', delete=False) as f:
                temp = Path(f.name)
                f.write(data)
                f.flush()
                os.fsync(f.fileno())
            if p.exists():
                backup = p.with_name(p.name + '.bak')
                current = p.read_bytes()
                # Sync tools and editors do not take Raf's lock. If the file changed after the
                # caller checked it, report a conflict instead of replacing the newer content.
                # Compare as read_text() sees it, so CRLF files written by other tools still match.
                seen = current.decode('utf-8', errors='replace').replace('\r\n', '\n').replace('\r', '\n')
                if expected is not None and seen != expected:
                    raise ValueError(t('revision_conflict'))
                backup.write_bytes(current)
            elif expected is not None:
                raise ValueError(t('revision_conflict'))
            os.replace(temp, p)
            self._file_list_cache = None
            try:
                actual = p.read_text(encoding='utf-8')
                parse(actual)
                if digest(actual) != digest(data):
                    raise IOError(t('write_verify_failed'))
            except Exception:
                if backup and backup.exists():
                    os.replace(backup, p)
                else:
                    p.unlink(missing_ok=True)
                raise
            return digest(actual)
        finally:
            if temp and temp.exists():
                temp.unlink()
            if backup and backup.exists():
                backup.unlink()

    def atomic_bytes(self, p, content):
        parse(content.decode('utf-8'))
        p.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile(dir=p.parent, delete=False) as stream:
            temp = Path(stream.name)
            stream.write(content)
            stream.flush()
            os.fsync(stream.fileno())
        try:
            os.replace(temp, p)
            self._file_list_cache = None
            if p.read_bytes() != content:
                raise IOError(t('write_verify_failed'))
        finally:
            temp.unlink(missing_ok=True)

    def files(self):
        directories = [self.root / name for name in ('groups', next(k for k,v in legacy.PATHS.items() if v == 'groups'))]
        stamp = tuple(p.stat().st_mtime_ns if p.exists() else None for p in directories)
        if self._file_list_cache and self._file_list_cache[0] == stamp:
            return self._file_list_cache[1]
        files = sorted(p for folder in directories for p in folder.glob('*.md')
                       if p.is_file() and GROUP.fullmatch(p.name) and not p.is_symlink())
        self._file_list_cache = (stamp, files, {p.name[:26]: p for p in files})
        return files

    def group_path(self, ident):
        if not isinstance(ident, str) or not re.fullmatch(r'[0-9A-HJKMNP-TV-Z]{26}', ident):
            raise ValueError(t('group_id_invalid'))
        self.files()
        p = self._file_list_cache[2].get(ident) if self._file_list_cache else None
        if p is None:
            raise FileNotFoundError(ident)
        return p

    def backup_files(self):
        if not self.root.exists():
            return []
        return sorted(p for p in self.root.rglob('*') if p.is_file()
                      and p.resolve().is_relative_to(self.root)
                      and 'backups' not in p.relative_to(self.root).parts
                      and p.name != '.raf.lock' and not p.name.startswith('.raf-'))

    def backup(self, reason='manual', strict=False):
        reason = re.sub(r'[^a-zA-Z0-9_-]+', '-', str(reason)).strip('-')[:50] or 'manual'
        stamp = datetime.now().strftime('%Y-%m/%Y-%m-%dT%H-%M-%S-%f')
        dest = self.path(f'backups/{stamp}--{reason}.zip')
        dest.parent.mkdir(parents=True, exist_ok=True)
        sources = {p.relative_to(self.root).as_posix(): p.read_bytes()
                   for p in self.backup_files()}
        # An explicit backup refuses up front what restore_backup would refuse later, so it never
        # reports success for an archive that cannot be restored. Automatic backups before a write
        # keep going: refusing them would block every save of a very large library.
        if strict and (len(sources) > BACKUP_FILE_LIMIT
                or any(len(data) > BACKUP_ENTRY_LIMIT for data in sources.values())
                or sum(len(data) for data in sources.values()) > BACKUP_BYTES_LIMIT):
            raise ValueError(t('backup_too_large'))
        temp = dest.with_suffix('.tmp')
        try:
            with zipfile.ZipFile(temp, 'w', compression=zipfile.ZIP_DEFLATED) as archive:
                for name, data in sources.items():
                    archive.writestr(name, data)
            with zipfile.ZipFile(temp) as archive:
                if set(archive.namelist()) != set(sources):
                    raise IOError(t('backup_count_mismatch'))
                for name, data in sources.items():
                    if hashlib.sha256(archive.read(name)).digest() != hashlib.sha256(data).digest():
                        raise IOError(t('backup_digest_mismatch', name=name))
            os.replace(temp, dest)
        finally:
            temp.unlink(missing_ok=True)
        self.prune_backups()
        return {'file': dest.relative_to(self.root).as_posix(),
                'file_count': len(sources), 'size': dest.stat().st_size,
                'date': now(), 'reason': reason, 'group_count': len(self.files()),
                'tab_count': self.tab_count()}

    def prune_backups(self):
        folder = self.path('backups')
        cutoff = datetime.now().timestamp() - 30 * 86400
        months = set()
        for p in sorted(folder.rglob('*.zip')):
            if p.name.startswith('migration-') or any(part.startswith('v1-') for part in p.relative_to(folder).parts):
                continue
            if p.stat().st_mtime >= cutoff:
                continue
            month = p.parent.name
            if month in months:
                p.unlink()
            else:
                months.add(month)

    def backup_entries(self, archive_path, *, restore=False):
        with zipfile.ZipFile(archive_path) as archive:
            entries = archive.infolist()
            if (len(entries) > BACKUP_FILE_LIMIT
                    or any(entry.file_size > BACKUP_ENTRY_LIMIT for entry in entries)
                    or sum(entry.file_size for entry in entries) > BACKUP_BYTES_LIMIT):
                raise ValueError(t('backup_too_large'))
            if len({entry.filename for entry in entries}) != len(entries):
                raise ValueError(t('backup_duplicate_entry'))
            for entry in entries:
                name = entry.filename
                if name.startswith('/') or '\\' in name:
                    raise ValueError(t('backup_entry_invalid'))
                path = self.path(name)
                normalized = legacy.path_name(name)
                # Historical snapshots are retained, never restored over recovery history.
                ignored = (normalized.startswith('backups/') or path.name == '.raf.lock'
                           or path.name.startswith('.raf-'))
                if not ignored and entry.is_dir():
                    raise ValueError(t('backup_dir_entry'))
                group = not ignored and GROUP.fullmatch(path.name)
                settings = not ignored and (name.endswith('.json') or normalized == 'settings.md'
                                            or normalized.startswith('folders/'))
                with archive.open(entry) as stream:
                    chunks = iter(lambda: stream.read(64 * 1024), b'')
                    if group or settings or (restore and not ignored):
                        content = b''.join(chunks)
                        size = len(content)
                    else:
                        content = None
                        size = sum(map(len, chunks))
                if size != entry.file_size:
                    raise zipfile.BadZipFile('Backup entry size does not match')
                if ignored:
                    continue
                tabs = None
                if group:
                    count = len(parse(content.decode('utf-8'))['tabs'])
                    if normalized.startswith('groups/'):
                        tabs = count
                elif settings:
                    json.loads(content.decode('utf-8'))
                yield path, content, tabs

    def backup_list(self):
        folder = self.path('backups')
        result = []
        for p in sorted(folder.rglob('*.zip'), reverse=True) if folder.exists() else []:
            item = {'file': p.relative_to(self.root).as_posix(),
                    'reason': p.stem.split('--', 1)[-1], 'size': 0,
                    'date': None, 'group_count': 0, 'tab_count': 0}
            try:
                stat = p.stat()
                item.update(size=stat.st_size,
                            date=datetime.fromtimestamp(stat.st_mtime).astimezone().isoformat())
                groups = tabs = 0
                for _, _, count in self.backup_entries(p):
                    if count is not None:
                        groups += 1
                        tabs += count
                item.update(group_count=groups, tab_count=tabs)
            except (OSError, ValueError, KeyError, TypeError, zipfile.BadZipFile,
                    zlib.error, EOFError, RuntimeError, NotImplementedError) as error:
                item.update(broken=True, error=type(error).__name__)
            result.append(item)
        return result

    def restore_backup(self, relative, save_current=True):
        if isinstance(relative, str) and Path(relative).is_absolute():
            try:
                relative = Path(relative).resolve().relative_to(self.root).as_posix()
            except ValueError:
                raise ValueError(t('backup_outside_root')) from None
        if not isinstance(relative, str) or not relative.startswith('backups/') or not relative.endswith('.zip'):
            raise ValueError(t('backup_path_invalid'))
        archive_path = self.path(relative)
        data = {path: content for path, content, _ in self.backup_entries(archive_path, restore=True)}
        if save_current:
            self.backup('before-restore')
        before = {p: p.read_bytes() for p in self.backup_files()}
        try:
            for p in before.keys() - data.keys():
                p.unlink()
            for p, content in data.items():
                p.parent.mkdir(parents=True, exist_ok=True)
                with tempfile.NamedTemporaryFile(dir=p.parent, delete=False) as stream:
                    tmp = Path(stream.name)
                    stream.write(content)
                    stream.flush()
                    os.fsync(stream.fileno())
                os.replace(tmp, p)
            if {p: p.read_bytes() for p in self.backup_files()} != data:
                raise IOError(t('restore_verify_failed'))
        except Exception:
            for p in data.keys() - before.keys():
                p.unlink(missing_ok=True)
            for p, content in before.items():
                p.parent.mkdir(parents=True, exist_ok=True)
                p.write_bytes(content)
            raise
        return {'restored': len(data)}

    def tab_count(self):
        total = 0
        seen = set()
        for p in self.files():
            stat = p.stat()
            key = str(p.relative_to(self.root))
            seen.add(key)
            cached = self._count_cache.get(key)
            if cached and cached[:2] == [stat.st_mtime_ns, stat.st_size]:
                total += cached[2]
            else:
                count = len(self.group_document(p)['tabs'])
                self._count_cache[key] = [stat.st_mtime_ns, stat.st_size, count]
                self._count_cache_dirty = True
                total += count
        for key in self._count_cache.keys() - seen:
            del self._count_cache[key]
            self._count_cache_dirty = True
        return total

    def group_document(self, p, full=False):
        stat = p.stat()
        key = (stat.st_mtime_ns, stat.st_size)
        cached = self._group_cache.get(p)
        if cached and cached[0] == key and (not full or 'text' in cached[1]):
            return cached[1]
        entry = self._index_entries.get(p.name)
        # Fall back to the file when older index entries lack the required summary fields.
        # Incomplete cached summaries must not prevent startup.
        if (not full and entry and entry['mtime'] == key[0] and entry['size'] == key[1]
                and entry.get('summary', {}).get('summary')):
            doc = dict(entry['document'], summary=entry['summary']['summary'])
            self._group_cache[p] = (key, doc)
            return doc
        data = p.read_text(encoding='utf-8')
        doc = parse(data)
        doc['summary'] = digest(data)
        doc['text'] = data
        self._group_cache[p] = (key, doc)
        return doc

    @staticmethod
    def compact_document(doc):
        return {'fields': doc['fields'], 'summary': doc['summary'],
                'tabs': [{k: v for k, v in tab.items() if k != 'raw' or not tab.get('id')}
                         for tab in doc['tabs']]}

    def read_group_page(self, path, request):
        view = request['view']
        doc = self.group_document(path, full=view != 'document')
        if view == 'markdown':
            content = doc['text']
        else:
            content = scalar(self.compact_document(doc) if view == 'document' else doc)
        return response_page(content, doc['summary'], request)

    def rebuild_index(self):
        """Refresh the persistent read model after a write; reads never persist it."""
        entries = {}
        for p in self.files():
            stat = p.stat()
            old = self._index_entries.get(p.name)
            if old and old['mtime'] == stat.st_mtime_ns and old['size'] == stat.st_size:
                entries[p.name] = old
                continue
            doc = self.group_document(p, full=True)
            entries[p.name] = {'mtime': stat.st_mtime_ns, 'size': stat.st_size,
                               'summary': self.summary(p),
                               'document': {'fields': doc['fields'],
                                            'tabs': [{k: v for k, v in tab.items()
                                                         if k != 'raw' or not tab.get('id')}
                                                         for tab in doc['tabs']]}}
        if entries != self._index_entries:
            self.write_json(self.path('backups/index.json'), entries)
            self._index_entries = entries

    def record_count(self):
        p = self.path('backups/counter.json')
        entries = []
        if p.exists():
            entries = legacy.normalize(json.loads(p.read_text(encoding='utf-8')))
        count = self.tab_count()
        if entries and entries[-1]['tab'] == count:
            return
        entries.append({'date': now(), 'tab': count})
        self.write_json(p, entries[-100:])
        self.write_json(self.path('backups/count-cache.json'), self._count_cache)
        self._count_cache_dirty = False

    def cleanup_candidates(self):
        roots = set(self.settings().get('cleanup_rules') or [
            'youtube.com/', 'www.youtube.com/', 'google.com/', 'www.google.com/'])
        seen = set()
        result = []
        for p in self.files():
            doc = self.group_document(p)
            f = doc['fields']
            if f.get('ai_locked') or f.get('special') == 'cleanup':
                continue
            for tab in doc['tabs']:
                if tab.get('cleanup_rejected') or not tab.get('id'):
                    continue
                address = tab.get('url', '')
                parsed = urlsplit(address)
                key = (parsed.netloc.lower() + parsed.path).lower().rstrip('/') + '/'
                reason = None
                if address.startswith(('chrome://newtab', 'about:newtab')) or key in roots:
                    reason = 'blank_page'
                elif parsed.hostname in ('google.com', 'www.google.com') and parsed.path == '/search':
                    reason = 'blank_page'
                elif address in seen:
                    reason = 'duplicates'
                seen.add(address)
                if reason:
                    result.append({'group': f['id'], 'tab': tab['id'], 'reason': reason,
                                   'expected_revision': f['revision']})
        return result

    def summary(self, p):
        entry = self._index_entries.get(p.name)
        if entry:
            stat = p.stat()
            if entry['mtime'] == stat.st_mtime_ns and entry['size'] == stat.st_size and 'newest_tab' in entry['summary']:
                return entry['summary']
        doc = self.group_document(p)
        f = doc['fields']
        result = {'id': f['id'], 'name': f.get('name'), 'file': p.relative_to(self.root).as_posix(),
                'summary': doc['summary'], 'revision': f.get('revision'), 'tab_count': len(doc['tabs']),
                'folder': f.get('folder'), 'starred': f.get('starred'), 'locked': f.get('locked'),
                'archived': f.get('archived'), 'task': f.get('task'), 'quick_list': f.get('quick_list'),
                'created': f.get('created'), 'updated': f.get('updated'), 'note': f.get('note'),
                'live_window': f.get('live_window'), 'live_session': f.get('live_session'),
                'snooze_until': f.get('snooze_until'), 'imported': f.get('imported')}
        tabs = doc['tabs']
        result['newest_tab'] = max((effective_time(t, f) for t in tabs), default=0)
        result['newest_source_order'] = min((t['source_order'] for t in tabs
            if type(t.get('source_order')) is int), default=None)
        result['newest_source'] = next((t.get('source_order_source') for t in tabs
            if t.get('source_order_source')), None)
        result['last_opened'] = max((t.get('last_opened') or '' for t in tabs), default='')
        result['description'] = f.get('summary')
        for key in ('name_source', 'color', 'priority', 'tags', 'topic', 'part',
                    'status', 'due_date', 'ai', 'ai_locked', 'ai_note', 'special'):
            result[key] = f.get(key)
        if 'trash' in p.relative_to(self.root).parts:
            try:
                result['trashed_at'] = legacy.normalize(json.loads(p.with_suffix('.trash.json').read_text(encoding='utf-8')))['trashed_at']
            except (OSError, ValueError, KeyError):
                result['trashed_at'] = None
        return result

    def create(self, a, heading=None):
        ident = uid()
        name = a.get('name') or t('name_new_group')
        settings = self.settings()
        tabs_in = list(a.get('tabs', []))
        if tabs_in and not a.get('skip_duplicates'):
            known = {tab['url']:tab['title'] for p in self.files()
                     for tab in self.group_document(p)['tabs']}
            if settings.get('duplicates') == 'refuse' and any(tab.get('url') in known for tab in tabs_in):
                raise ValueError(t('duplicate_refused'))
            if settings.get('duplicate_title') == 'keep':
                tabs_in = [{**tab, 'title':known.get(tab.get('url'),tab.get('title'))} for tab in tabs_in]
        folder = a.get('folder')
        if not folder and tabs_in:
            for rule in settings.get('rules', []):
                domain = str(rule.get('domain', '')).lower()
                if domain and any((lambda host: host == domain or host.endswith('.' + domain))(
                        (urlsplit(t.get('url', '')).hostname or '').lower()) for t in tabs_in):
                    folder = rule.get('folder')
                    break
        imported = a.get('source') in ('onetab-import', 'bookmarks', 'readingList')
        imported_at = (a.get('imported') or now()) if imported else None
        if imported:
            try:
                datetime.fromisoformat(imported_at)
            except (TypeError, ValueError):
                raise ValueError(t('import_date_invalid')) from None
        fields = {'schema': 'raf/v2', 'id': ident, 'name': name, 'created': now(), 'updated': now(),
                  'revision': 1, 'author': a.get('author', 'brave'), 'folder': folder,
                  'starred': False, 'locked': False, 'archived': False, 'task': None,
                  'quick_list': False, 'tab_group': {'name': None, 'color': None, 'collapsed': False},
                  'tags': [], 'note': '', 'source': a.get('source', 'raf'), 'merged_from': [],
                  'reopen_history': [], 'system': a.get('system'),
                  'name_source': 'automatic' if name.startswith(legacy.AUTO_NAME_PREFIXES[:1]) else 'user',
                  'summary': '', 'color': None, 'priority': None, 'topic': None, 'part': None,
                  'status': None, 'due_date': None, 'ai': None, 'ai_locked': False,
                  'ai_note': ''}
        if imported:
            fields['imported'] = imported_at
        fields.update(a.get('fields', {}))
        fields.update(id=ident, schema='raf/v2', revision=1)
        slug = re.sub(r'[^a-z0-9]+', '-', name.lower()).strip('-')[:40] or 'group'
        p = self.path(f'groups/{ident}--{slug}.md')
        tabs = [{**tab, 'added': tab.get('added') if 'added' in tab else (None if imported else now()),
                 'imported': tab.get('imported') or imported_at,
                 'source': tab.get('source') or (a.get('source') if imported else None),
                 **({'source_order': tab.get('source_order', a.get('source_order_start', 0) + index),
                     'source_order_source': tab.get('source_order_source') or
                         ('onetab-' + imported_at[:10] if a.get('source') == 'onetab-import'
                          else a.get('source'))} if imported else {}),
                 'open_count': tab.get('open_count', 0),
                 'system': tab.get('system') or fields.get('system')}
                for index, tab in enumerate(tabs_in)]
        data = render(fields, tabs, a.get('extra_body', ''), heading)
        self.atomic(p, data)
        return self.summary(p)

    def import_external(self, files):
        if not isinstance(files, dict) or not files:
            raise ValueError(t('path_invalid'))
        occupied = {p.name[:26] for p in self.files()}
        pending = []
        for file, data in files.items():
            match = GROUP.fullmatch(file.removeprefix('groups/')) if file.startswith('groups/') else None
            if not match or not isinstance(data, str):
                raise ValueError(t('path_invalid'))
            if len(data.encode('utf-8')) > 10 * 1024 * 1024:
                raise ValueError(t('message_too_large'))
            doc = parse(data)
            fields, tabs = doc['fields'], doc['tabs']
            if fields.get('id') != match[1] or not isinstance(fields.get('name'), str) or not tabs:
                raise ValueError(t('group_id_invalid'))
            ident = uid()
            while ident in occupied:
                ident = uid()
            occupied.add(ident)
            path = self.path(f'groups/{ident}{match[0][26:]}')
            pending.append((path, update_header(data, {'id': ident}) + doc['body'], len(tabs)))

        created = []
        try:
            for path, data, _ in pending:
                self.atomic(path, data)
                created.append(path)
        except Exception:
            for path in created:
                path.unlink(missing_ok=True)
            self._file_list_cache = None
            raise
        return {'group_count': len(created), 'tab_count': sum(count for _, _, count in pending)}

    def migrate_order(self, a):
        """Legacy, one-off migration: write original source positions (source_order) onto tabs.

        Input maps tab ids to {"order": n}; it was used once to restore OneTab order for tabs
        imported before source_order existed. The source label must be given explicitly
        (the CLI derives it from the file name '<source>-order.json')."""
        order = a.get('order')
        if not isinstance(order, dict) or any(
                not isinstance(item, dict) or type(item.get('order')) is not int or
                item['order'] < 0 for item in order.values()):
            raise ValueError(t('order_file_invalid'))
        source = a.get('source')
        if not isinstance(source, str) or not re.fullmatch(r'[a-zA-Z0-9_-]+', source):
            raise ValueError(t('order_source_invalid'))
        matches, revisions = {}, {}
        found = set()
        for p in self.files():
            doc = self.group_document(p)
            tabs = {tab.get('id') for tab in doc['tabs']}
            selected = {tid: order[tid]['order'] for tid in tabs & order.keys()}
            if selected:
                gid = doc['fields']['id']
                matches[gid] = selected
                revisions[gid] = doc['fields']['revision']
                found.update(selected)
        missing = sorted(order.keys() - found)
        if not matches:
            return {'dry_run': bool(a.get('dry_run')), 'matched': 0, 'unmatched': missing,
                    'changed': 0}
        plan = {'ops': [{'op': 'source_order_migration', 'groups': matches,
                             'source': source, 'expected_revision': revisions}]}
        result = self.run({'op': 'organize', 'plan': plan, 'author': 'user',
                           'dry_run': bool(a.get('dry_run'))})
        return {'dry_run': bool(a.get('dry_run')), 'matched': len(found),
                'unmatched': missing, **result}

    def time_list(self, a):
        direction = a.get('sort', 'newest')
        if direction not in ('newest', 'oldest'):
            raise ValueError(t('sort_invalid'))
        page = a.get('page', 0)
        if type(page) is not int or page < 0:
            raise ValueError(t('page_invalid'))
        filt = a.get('filter') or {}
        if not isinstance(filt, dict):
            raise ValueError(t('filter_invalid'))
        group_ids = filt.get('groups')
        if group_ids is not None and (not isinstance(group_ids, list) or
                                      any(not isinstance(x, str) for x in group_ids)):
            raise ValueError(t('group_filter_invalid'))
        allowed = set(group_ids) if group_ids is not None else None
        query = str(filt.get('query') or '')
        case = bool(filt.get('case_sensitive'))
        needle = query if case else query.casefold()
        site = str(filt.get('site') or '').lower().strip('. ')
        site_subdomains = bool(filt.get('subdomains', False))
        documents = (self.group_document(p) for p in self.files())
        duplicate_addresses = None
        if filt.get('duplicates_only'):
            documents = list(documents)
            duplicate_addresses = Counter(tab['url'] for doc in documents for tab in doc['tabs']
                                          if tab.get('url'))
        rows = []
        for doc in documents:
            fields = doc['fields']
            gid = fields['id']
            if allowed is not None and gid not in allowed:
                continue
            tab_ids = Counter(tab.get('id') for tab in doc['tabs'])
            for position, tab in enumerate(doc['tabs']):
                if duplicate_addresses is not None and duplicate_addresses[tab.get('url')] < 2:
                    continue
                if site:
                    hostname = (urlsplit(tab.get('url') or '').hostname or '').lower()
                    if hostname != site and not (site_subdomains and hostname.endswith('.' + site)):
                        continue
                if filt.get('with_notes') and not (fields.get('note') or tab.get('note')):
                    continue
                if needle:
                    values = (fields.get('name'), fields.get('note'), fields.get('folder'),
                              tab.get('title'), tab.get('url'), tab.get('note'))
                    values = [str(value or '') if case else str(value or '').casefold()
                              for value in values]
                    if not any(re.search(r'(?<!\w)' + re.escape(needle) + r'(?!\w)', value)
                               if filt.get('whole_word') else needle in value for value in values):
                        continue
                stamp = effective_time(tab, fields)
                source_order = tab.get('source_order')
                source_order = 0 if tab.get('added') else (
                    source_order if type(source_order) is int else 2**31)
                row = {'id': tab.get('id'), 'group': gid, 'group_name': fields.get('name'),
                       'folder': fields.get('folder'), 'group_color': fields.get('color'),
                       'title': tab.get('title'), 'url': tab.get('url'),
                       'added': tab.get('added'),
                       'imported': tab.get('imported') or fields.get('imported'),
                       'source_order': tab.get('source_order'),
                       'source_order_source': tab.get('source_order_source'),
                       'note': tab.get('note'), 'color': tab.get('color'),
                       'tags': tab.get('tags') or []}
                if not row['id'] or tab_ids[row['id']] > 1:
                    row.update(tab_position=position, group_summary=doc['summary'])
                rows.append((stamp, source_order, gid, position, row))
        # An import can span several seconds; undated tabs from one source share an instant.
        # Otherwise timestamp differences would override the original source order.
        batch = {}
        for stamp, _, _, _, row in rows:
            if not row['added'] and row['source_order_source'] and type(row['source_order']) is int:
                key = row['source_order_source']
                batch[key] = min(batch.get(key, stamp), stamp)
        rows = [(batch.get(row['source_order_source'], stamp)
                 if not row['added'] and type(row['source_order']) is int else stamp,
                 order, gid, position, row) for stamp, order, gid, position, row in rows]
        # Timestamps have one-second resolution, so ties are common (one save writes many tabs,
        # several windows are saved within a second). Ties are broken deterministically:
        # newer group first (group ids are time-ordered), then the tab's position in its file.
        # 'oldest' is the exact reverse of 'newest'. Sorting is stable, so sort by the least
        # significant key first.
        rows.sort(key=lambda item: item[3])
        rows.sort(key=lambda item: item[2], reverse=True)
        rows.sort(key=lambda item: (-item[0], item[1]))
        if direction == 'oldest':
            rows.reverse()
        start = page * 200
        result = {'rows': [item[4] for item in rows[start:start + 200]],
                  'total': len(rows), 'next_page': page + 1 if start + 200 < len(rows) else None}
        if duplicate_addresses is not None:
            result['duplicates_only'] = True
        if len(json.dumps(result, ensure_ascii=False).encode('utf-8')) > LIMIT:
            raise ValueError(t('time_page_too_large'))
        return result

    def operation_files(self, op, a):
        """Only files an operation can overwrite or remove need rollback bytes."""
        if op == 'edit' or op == 'move_to_trash':
            return [self.group_path(a['id'])]
        if op == 'resolve_conflict':
            _, original = self.conflict_paths(a['file'])
            return [original, self.path('backups/counter.json')]
        if op in ('write_settings',):
            return [self.path('settings.md')]
        if op in ('write_last_save', 'delete_last_save'):
            return [self.undo_path]
        if op in ('edit_folder', 'delete_folder'):
            return [self.path('folders/' + a['id'] + '.md')]
        if op == 'restore_trash':
            p = self.path(a['file'])
            return [p, p.with_suffix('.trash.json')]
        if op == 'restore_trash_tab':
            p = self.path(a['file'])
            return [p, p.with_suffix('.trash.json')]
        if op == 'keep_cleanup':
            source = self.group_path(a['group'])
            doc = self.group_document(source)
            tab = next(t for t in doc['tabs'] if t['id'] == a['tab'])
            return [source, self.group_path(tab['cleanup_source'])]
        if op in ('create', 'create_folder', 'save_snapshot', 'delete_last_save'):
            return []
        # Bulk operations can touch several groups; leave autosave and trash out.
        return self.files()

    def is_noop(self, op, a):
        if op == 'delete_empty_groups':
            return not any(not self.group_document(p)['tabs'] for p in self.files())
        if op == 'save_snapshot':
            return not any(w.get('tabs') for w in a.get('windows', []))
        if op == 'empty_trash':
            trash = self.path('trash')
            return not trash.exists() or not next(trash.rglob('*.md'), None)
        if op == 'prune_trash':
            if self.settings().get('trash_retention') != '30':
                return True
            trash = self.path('trash')
            cutoff = time.time() - 30 * 86400
            if not trash.exists():
                return True
            for p in trash.rglob('*.trash.json'):
                try:
                    timestamp = datetime.fromisoformat(legacy.normalize(json.loads(p.read_text(encoding='utf-8')))['trashed_at']).timestamp()
                    if timestamp < cutoff:
                        return False
                except (OSError, ValueError, KeyError):
                    pass
            return True
        if op == 'cleanup_by_rules':
            return not self.cleanup_candidates()
        if op == 'write_settings':
            return {**self.settings(), **a['settings']} == self.settings()
        return False

    def has_today_backup(self):
        today = datetime.now().strftime('%Y-%m-%d')
        if self._today_backup == today:
            return True
        folder = self.path('backups/' + today[:7])
        found = folder.exists() and next(folder.glob(today + '*.zip'), None) is not None
        if found:
            self._today_backup = today
        return found

    def statistics(self):
        if self._statistics_cache and time.monotonic() - self._statistics_cache[2] < 1:
            return self._statistics_cache[1]
        files = self.files()
        signature = tuple((p.name, p.stat().st_mtime_ns, p.stat().st_size) for p in files)
        if self._statistics_cache and self._statistics_cache[0] == signature:
            return self._statistics_cache[1]
        groups = [self.summary(p) for p in files if self.summary(p)['tab_count']]
        sites, opened_sites, addresses, folders = Counter(), Counter(), Counter(), Counter()
        saved_dates, opened_dates, most_opened, recent_opened, upcoming = [], [], [], [], []
        never_opened = stale90 = undated = this_week = reminders = 0
        current = time.time() * 1000
        folder_map = {item['id']: item for item in
                      (legacy.normalize(json.loads(p.read_text(encoding='utf-8'))) for p in self.folder_files())}
        def folder_label(ident):
            if not ident:
                return t('no_folder')
            parts, seen = [], set()
            while ident and ident not in seen:
                seen.add(ident)
                item = folder_map.get(ident)
                if not item:
                    parts.append(ident)
                    break
                parts.append(item['name'])
                ident = item.get('parent')
            return ' / '.join(reversed(parts))
        for p in files:
            group = self.summary(p)
            if not group['tab_count']:
                continue
            folders[folder_label(group.get('folder'))] += 1
            if group.get('snooze_until') and datetime.fromisoformat(group['snooze_until']).timestamp() * 1000 > current:
                reminders += 1
                upcoming.append({'title': group['name'], 'when': group['snooze_until']})
            for tab in self.group_document(p)['tabs']:
                address = tab.get('url') or ''
                addresses[address] += 1
                site = urlsplit(address).hostname or (t('local_file') if address.startswith('file:') else t('other_site'))
                sites[site] += 1
                opened_sites[site] += int(tab.get('open_count') or 0)
                try:
                    added = datetime.fromisoformat(tab['added']).timestamp() * 1000 if tab.get('added') else None
                except ValueError:
                    added = None
                if added:
                    saved_dates.append(added)
                    this_week += added >= current - 7 * 86400000
                else:
                    undated += 1
                try:
                    opened = datetime.fromisoformat(tab['last_opened']).timestamp() * 1000 if tab.get('last_opened') else None
                except ValueError:
                    opened = None
                if opened:
                    opened_dates.append(opened)
                    stale90 += opened < current - 90 * 86400000
                    recent_opened.append(tab)
                else:
                    never_opened += 1
                if tab.get('open_count'):
                    most_opened.append(tab)
                if tab.get('snooze_until'):
                    try:
                        if datetime.fromisoformat(tab['snooze_until']).timestamp() * 1000 > current:
                            reminders += 1
                            upcoming.append({'title': tab.get('title') or address, 'when': tab['snooze_until']})
                    except ValueError:
                        pass
        descending = lambda counter: sorted(counter.items(), key=lambda row: (-row[1], row[0]))
        result = {'groups': len(groups), 'tabs': sum(g['tab_count'] for g in groups),
                  'siteCount': len(sites), 'duplicateAddresses': sum(n > 1 for n in addresses.values()),
                  'neverOpened': never_opened, 'stale90': stale90, 'undated': undated,
                  'thisWeek': this_week, 'reminders': reminders,
                  'upcoming': sorted(upcoming, key=lambda x: x['when'])[:5],
                  'sites': descending(sites), 'openedSites': descending(opened_sites),
                  'folders': descending(folders),
                  'folderIds': {folder_label(g.get('folder')): g.get('folder') for g in groups},
                  'mostOpened': sorted(most_opened, key=lambda t: -int(t.get('open_count') or 0))[:10],
                  'recentOpened': sorted(recent_opened, key=lambda t: t.get('last_opened') or '', reverse=True)[:5],
                  'savedDates': saved_dates, 'openedDates': opened_dates,
                  'starred': sum(bool(g['starred']) for g in groups),
                  'tasks': sum(bool(g['task']) for g in groups),
                  'archived': sum(bool(g['archived']) for g in groups)}
        self._statistics_cache = (signature, result, time.monotonic())
        return result

    def run(self, a):
        with messages.language((a.get('_locale') if isinstance(a, dict) else None) or self.language):
            return self._dispatch(a)

    def conflict_paths(self, relative):
        if '.sync-conflict-' not in relative or not relative.startswith('groups/'):
            raise ValueError(t('conflict_path_invalid'))
        conflict = self.path(relative)
        original = conflict.with_name(conflict.name.split('.sync-conflict-', 1)[0] + '.md')
        if not GROUP.fullmatch(original.name) or not original.exists():
            raise ValueError(t('conflict_original_missing'))
        return conflict, original

    def rollback_conflict(self, original, snapshot, created, written):
        if created:
            self.path(created).unlink(missing_ok=True)
        if written and original.exists() and digest(original.read_text(encoding='utf-8')) == written:
            if original.read_bytes() != snapshot[original]:
                self.atomic_bytes(original, snapshot[original])
        counter = self.path('backups/counter.json')
        if counter in snapshot:
            if not counter.exists() or counter.read_bytes() != snapshot[counter]:
                counter.write_bytes(snapshot[counter])
        else:
            counter.unlink(missing_ok=True)
        self._file_list_cache = None
        self._statistics_cache = None

    def quarantine_conflict(self, request):
        conflict = self.path(request['file'])
        if digest(conflict.read_text(encoding='utf-8')) != request['right_summary']:
            raise ValueError(t('conflict_changed'))
        quarantine = self.path('conflicts/' + conflict.name)
        quarantine.parent.mkdir(parents=True, exist_ok=True)
        if quarantine.exists():
            quarantine = quarantine.with_name(quarantine.stem + '-' + uid() + '.md')
        os.replace(conflict, quarantine)
        return quarantine.relative_to(self.root).as_posix()

    def _dispatch(self, a):
        op = a.get('op')
        if op == 'migrate_order':
            return self.migrate_order(a)
        if op == 'organize' and a.get('dry_run'):
            return self._run(a)
        if op == 'organize' and self.settings().get('ai_mode') == 'approval' and (
                a.get('author') != 'user' and not a.get('approve')):
            with self.lock():
                return self._run(a)
        if op in {'create','edit','move_to_trash','empty_trash','restore_trash','prune_trash',
                              'import_onetab','import_external','save_snapshot','resolve_conflict','write_settings',
                              'create_folder','edit_folder','delete_folder','merge',
                              'write_last_save','delete_last_save','organize','undo_organize',
                              'backup','restore_backup','keep_cleanup','cleanup_by_rules',
                              'accept_suggestion','reject_suggestion','delete_empty_groups',
                              'restore_trash_tab'}:
            with self.lock(), ExitStack() as rollback:
                if op == 'backup':
                    return self.backup(a.get('reason', 'manual'), strict=True)
                if op == 'restore_backup':
                    result = self.restore_backup(a['file'])
                    self.rebuild_index()
                    self.record_count()
                    return result
                if op == 'organize':
                    preview = self._run({**a, 'dry_run': True})
                    if not preview['changed_groups']:
                        return {'ops': preview['ops'], 'changed': 0}
                if self.is_noop(op, a):
                    if op == 'save_snapshot': return {'saved': False}
                    if op in ('empty_trash', 'prune_trash'): return {'deleted': 0}
                    if op == 'cleanup_by_rules': return {'ops': [], 'changed': 0}
                    if op == 'write_settings': return self.settings()
                    if op == 'delete_empty_groups': return {'deleted': 0}
                critical = op in {'import_onetab', 'import_external', 'merge', 'empty_trash', 'resolve_conflict',
                                  'organize', 'undo_organize', 'cleanup_by_rules', 'accept_suggestion',
                                  'delete_empty_groups', 'restore_trash_tab'}
                if op == 'move_to_trash' and a.get('bulk'):
                    critical = True
                if critical or not self.has_today_backup():
                    self.backup(op if critical else 'daily')
                    self._today_backup = datetime.now().strftime('%Y-%m-%d')
                before_paths = set(self.files())
                snapshot = {p: p.read_bytes() for p in self.operation_files(op, a) if p.exists()}
                before = self.tab_count()
                expected_trash = 0
                if op == 'move_to_trash':
                    expected_trash = len(parse(self.group_path(a['id']).read_text(
                        encoding='utf-8'))['tabs'])
                result = self._run(a)
                if op == 'resolve_conflict':
                    result, allowed_decrease, created, written = result
                    rollback.callback(self.rollback_conflict, self.path(result['file']), snapshot, created, written)
                # The file list is cached by the folder's mtime, which on Windows (NTFS) does not
                # always change in the same tick when a file is moved out. This process just wrote,
                # so drop the cache instead of trusting the timestamp.
                self._file_list_cache = None
                after = self.tab_count()
                allowed = 0
                if op == 'move_to_trash':
                    allowed = expected_trash
                elif op == 'edit':
                    allowed = int(a.get('allowed_decrease', 0))
                elif op == 'empty_trash':
                    allowed = before
                elif op == 'resolve_conflict':
                    allowed = allowed_decrease
                elif op == 'delete_empty_groups':
                    allowed = 0
                if before - after > allowed:
                    if op != 'resolve_conflict':
                        for p in set(self.files()) - before_paths:
                            p.unlink(missing_ok=True)
                        for p, content in snapshot.items():
                            p.parent.mkdir(parents=True, exist_ok=True)
                            p.write_bytes(content)
                    raise ValueError(t('tab_count_dropped'))
                if before != after:
                    self.record_count()
                if self._count_cache_dirty:
                    self.write_json(self.path('backups/count-cache.json'), self._count_cache)
                    self._count_cache_dirty = False
                if op in {'create', 'edit', 'move_to_trash', 'restore_trash', 'import_onetab', 'import_external',
                          'merge', 'organize', 'undo_organize', 'resolve_conflict',
                          'cleanup_by_rules', 'keep_cleanup', 'accept_suggestion',
                          'delete_empty_groups', 'restore_trash_tab',
                          'create_folder', 'edit_folder', 'delete_folder'}:
                    self._statistics_cache = None
                    self.rebuild_index()
                    current = {p.relative_to(self.root).as_posix():
                               [p.stat().st_mtime_ns, p.stat().st_size] for p in self.files()}
                    self.write_json(self.signature_path, current)
                if op == 'resolve_conflict':
                    result['quarantine'] = self.quarantine_conflict(a)
                    rollback.pop_all()
                return result
        return self._run(a)

    def _run(self, a):
        op = a.get('op')
        if op == 'time_list':
            return self.time_list(a)
        if op == 'delete_empty_groups':
            candidates = [p for p in self.files() if not self.group_document(p)['tabs']]
            for p in candidates:
                p.unlink()
            log = self.path('backups/empty-group-cleanup.jsonl')
            log.parent.mkdir(parents=True, exist_ok=True)
            with log.open('a', encoding='utf-8') as stream:
                stream.write(json.dumps({'date': now(), 'deleted': len(candidates),
                    'ids': [p.stem.split('--')[0] for p in candidates]}, ensure_ascii=False) + '\n')
            return {'deleted': len(candidates)}
        if op == 'startup':
            groups = [self.summary(p) for p in self.files()]
            trash = self.path('trash')
            backup_dir = self.path('backups')
            backups = sorted(backup_dir.glob('*/*.zip'), reverse=True) if backup_dir.exists() else []
            counter = self.path('backups/counter.json')
            result = {'settings': self.settings(),
                      'folders': self._run({'op': 'list_folders'})['folders'],
                      'groups': groups,
                      'conflicts': self._run({'op': 'conflicts'})['files'],
                      'total': len(groups),
                      'trash_total': sum(1 for _ in trash.rglob('*.md')) if trash.exists() else 0,
                      'last_backup': datetime.fromtimestamp(backups[0].stat().st_mtime).astimezone().isoformat() if backups else None,
                      'counter': legacy.normalize(json.loads(counter.read_text(encoding='utf-8'))) if counter.exists() else []}
            if len(json.dumps(result, ensure_ascii=False).encode('utf-8')) > LIMIT:
                # A large library sends its group summaries through `list` pages instead.
                result.update(groups=[], groups_paged=True)
                if len(json.dumps(result, ensure_ascii=False).encode('utf-8')) > LIMIT:
                    raise ValueError(t('startup_too_large'))
            return result
        if op == 'statistics':
            return self.statistics()
        if op == 'read_many':
            ids = a.get('ids', [])
            if not isinstance(ids, list) or len(ids) > 30:
                raise ValueError(t('read_max_30'))
            docs = {}
            remaining = []
            paged = a.get('paged')
            # Reserve room for the frame envelope and at most 30 deferred IDs.
            size = 4096
            for ident in ids:
                p = self.group_path(ident)
                if ident in docs or ident in remaining:
                    continue
                doc = self.group_document(p)
                if paged:
                    doc = self.compact_document(doc)
                    cost = len(json.dumps({ident: doc}, ensure_ascii=False).encode('utf-8'))
                    if size + cost > LIMIT:
                        remaining.append(ident)
                        continue
                    size += cost
                    docs[ident] = doc
                else:
                    docs[ident] = {'fields': doc['fields'], 'tabs': doc['tabs'],
                                   'summary': self.summary(p)['summary']}
            if paged:
                return {'documents': docs, 'remaining': remaining}
            if len(json.dumps(docs, ensure_ascii=False).encode('utf-8')) > LIMIT:
                raise ValueError(t('batch_too_large'))
            return {'documents': docs}
        if op == 'status':
            return {'host': HOST, 'data_root': str(self.root), 'extension_id': self.extension_id,
                    'platform': 'windows' if sys.platform.startswith('win') else 'linux'}
        if op == 'read_settings':
            return self.settings()
        if op == 'list_backups':
            backups = self.backup_list()
            return {'backups': backups, 'total_size': sum(item['size'] for item in backups)}
        if op == 'backup_status':
            counter = self.path('backups/counter.json')
            entries = legacy.normalize(json.loads(counter.read_text(encoding='utf-8'))) if counter.exists() else []
            backups = self.backup_list()
            return {'last_backup': backups[0]['date'] if backups else None,
                    'counter': entries[-2000:], 'total_size': sum(x['size'] for x in backups)}
        if op == 'list_suggestions':
            folder = self.path('suggestions')
            paths = sorted(folder.rglob('*.json'), reverse=True) if folder.exists() else []
            return {'suggestions': [{'file': p.relative_to(self.root).as_posix(),
                                 **legacy.normalize(json.loads(p.read_text(encoding='utf-8')))} for p in paths]}
        if op in ('accept_suggestion', 'reject_suggestion'):
            relative = a['file']
            if not relative.startswith('suggestions/') or not relative.endswith('.json'):
                raise ValueError(t('suggestion_path_invalid'))
            p = self.path(relative)
            if op == 'reject_suggestion':
                p.unlink()
                return {'rejected': relative}
            item = legacy.normalize(json.loads(p.read_text(encoding='utf-8')))
            result = self._run({'op': 'organize', 'plan': item['plan'],
                                'author': item['author'], 'approve': True})
            p.unlink()
            return result
        if op == 'preview_cleanup':
            candidates = self.cleanup_candidates()
            return {'candidates': candidates, 'blank_page': sum(x['reason'] == 'blank_page' for x in candidates),
                    'duplicates': sum(x['reason'] == 'duplicates' for x in candidates)}
        if op == 'cleanup_by_rules':
            return self._run({'op': 'organize', 'plan': {'ops': [
                {'op': 'cleanup_candidate', **item} for item in self.cleanup_candidates()]},
                'author': 'raf-rules'})
        if op == 'organize' or op == 'undo_organize':
            try:
                from . import organize
            except ImportError:
                import organize
            return organize.apply_plan(self, a) if op == 'organize' else organize.undo_plan(self, a['journal'])
        if op == 'organize_journals':
            folder = self.path('organize-log')
            entries = []
            for p in sorted(folder.rglob('*.json'), reverse=True) if folder.exists() else []:
                item = legacy.normalize(json.loads(p.read_text(encoding='utf-8')))
                entries.append({'file': p.relative_to(self.root).as_posix(),
                                'author': item['author'], 'ops': item['ops'],
                                'undone': item.get('undone')})
            return {'journals': entries}
        if op == 'keep_cleanup':
            source = self.group_path(a['group'])
            doc = parse(source.read_text(encoding='utf-8'))
            if doc['fields'].get('special') != 'cleanup':
                raise ValueError(t('not_cleanup_group'))
            tab = next(t for t in doc['tabs'] if t['id'] == a['tab'])
            target = self.group_path(tab['cleanup_source'])
            target_doc = parse(target.read_text(encoding='utf-8'))
            tab['cleanup_rejected'] = True
            tab.pop('cleanup_reason', None)
            tab.pop('cleanup_source', None)
            target_doc['tabs'].append(tab)
            doc['tabs'].remove(tab)
            source_old, target_old = source.read_bytes(), target.read_bytes()
            try:
                for item in (doc, target_doc):
                    item['fields']['revision'] += 1
                    item['fields']['updated'] = now()
                self.atomic(target, render(target_doc['fields'], target_doc['tabs']))
                self.atomic(source, render(doc['fields'], doc['tabs']))
            except Exception:
                source.write_bytes(source_old)
                target.write_bytes(target_old)
                raise
            return {'kept': a['tab']}
        if op == 'write_last_save':
            groups=a.get('groups',[])
            if not isinstance(groups,list) or any(not isinstance(g,dict) or not g.get('id') or not g.get('summary') for g in groups):
                raise ValueError(t('last_save_invalid'))
            record = {'groups': groups}
            if 'tabs' in a:
                tabs = a['tabs']
                if (not isinstance(tabs, list) or any(not isinstance(tab, dict)
                        or not isinstance(tab.get('url'), str)
                        or ('opened' in tab and not isinstance(tab['opened'], bool)) for tab in tabs)):
                    raise ValueError(t('last_save_invalid'))
                record['tabs'] = tabs
            self.write_json(self.undo_path, record)
            return {'group_count':len(groups)}
        if op == 'read_last_save':
            source = self.undo_path if self.undo_path.exists() else self.legacy_undo_path
            if not source.exists():return {'groups':[]}
            record = legacy.normalize(json.loads(source.read_text(encoding='utf-8')))
            if source == self.legacy_undo_path:
                for group in record.get('groups', []):
                    current = self.group_path(group['id']).read_text(encoding='utf-8')
                    # Translate a checksum only when the archived original matches it.
                    directory = next(k for k,v in legacy.PATHS.items() if v == 'groups')
                    originals = (self.root / 'backups').glob('v1-*/' + directory + '/' + group['id'] + '--*.md')
                    if any(digest(p.read_text(encoding='utf-8')) == group.get('summary')
                           and legacy.markdown(p.read_text(encoding='utf-8')) == current for p in originals if GROUP.fullmatch(p.name)):
                        group['summary'] = digest(current)
            if a.get('paged'):
                content = scalar(record)
                return response_page(content, digest(content), a)
            return record
        if op == 'delete_last_save':
            self.undo_path.unlink(missing_ok=True)
            self.legacy_undo_path.unlink(missing_ok=True)
            return {'deleted':True}
        if op == 'write_settings':
            value = a['settings']
            if not isinstance(value, dict): raise ValueError(t('setting_invalid'))
            value = {**self.settings(), **value}
            self.write_json(self.path('settings.md'), value)
            return value
        if op == 'list_folders':
            return {'folders': [legacy.normalize(json.loads(p.read_text(encoding='utf-8'))) for p in self.folder_files()]}
        if op == 'create_folder':
            ident = uid()
            parent = a.get('parent')
            if parent and (not re.fullmatch(r'[0-9A-HJKMNP-TV-Z]{26}', parent)
                           or not self.path(f'folders/{parent}.md').exists()):
                raise ValueError(t('parent_folder_missing'))
            item = {'schema': 'raf/v2', 'id': ident, 'name': str(a['name']), 'parent': a.get('parent'), 'order': int(a.get('order', 0)), 'pinned': False}
            self.write_json(self.path(f'folders/{ident}.md'), item)
            return item
        if op in ('edit_folder', 'delete_folder'):
            ident = a['id']
            if not re.fullmatch(r'[0-9A-HJKMNP-TV-Z]{26}', ident): raise ValueError(t('folder_invalid'))
            p = self.path(f'folders/{ident}.md')
            item = legacy.normalize(json.loads(p.read_text(encoding='utf-8')))
            if op == 'delete_folder':
                if any(g.get('folder') == ident for g in (self.summary(x) for x in self.files())) or any(
                        legacy.normalize(json.loads(x.read_text(encoding='utf-8'))).get('parent') == ident for x in self.folder_files()):
                    raise ValueError(t('folder_not_empty'))
                p.unlink(); return {'deleted': ident}
            item.update({k: a[k] for k in ('name', 'parent', 'order', 'pinned') if k in a})
            parent = item.get('parent')
            visited = {ident}
            while parent:
                if parent in visited: raise ValueError(t('folder_cycle'))
                visited.add(parent)
                parent_file = self.path(f'folders/{parent}.md')
                if not parent_file.exists(): raise ValueError(t('parent_folder_missing'))
                parent = legacy.normalize(json.loads(parent_file.read_text(encoding='utf-8'))).get('parent')
            self.write_json(p, item)
            return item
        if op == 'create':
            return self.create(a)
        if op == 'merge':
            ids = a.get('ids', [])
            if len(set(ids)) < 2: raise ValueError(t('merge_needs_two'))
            originals = [(self.group_path(ident), self._run({'op':'read','id':ident})) for ident in ids]
            if any(doc['fields'].get('locked') for _, doc in originals): raise ValueError(t('merge_locked'))
            seen = set()
            tabs = []
            for _, doc in originals:
                for tab in doc['tabs']:
                    tab_id = tab.get('id')
                    tabs.append({**tab, 'id': None} if tab_id in seen else tab)
                    seen.add(tab_id)
            created = self.create({'name':a.get('name') or originals[0][1]['fields']['name'],
                                   'tabs':tabs, 'fields':{'merged_from':ids}, 'skip_duplicates':True})
            moved = []
            try:
                for p, doc in originals:
                    result = self._run({'op':'move_to_trash','id':doc['fields']['id'],'expected_summary':doc['summary']})
                    moved.append((p,self.path(result['file'])))
            except Exception:
                for p, trash in moved: os.replace(trash,p)
                self.group_path(created['id']).unlink(missing_ok=True)
                raise
            return created
        if op == 'list':
            page = max(0, int(a.get('page', 0)))
            size = min(100, max(1, int(a.get('size', 30))))
            fs = self.files()
            # `offset` lets a caller resume exactly after the last group it received; a page that
            # had to drop groups to stay under the size limit would otherwise skip them.
            start = max(0, int(a['offset'])) if 'offset' in a else page * size
            items = [self.summary(p) for p in fs[start:start + size]]
            while len(json.dumps(items, ensure_ascii=False).encode()) > LIMIT and items:
                items.pop()
            if not items and start < len(fs):
                raise ValueError(t('group_too_large'))
            end = start + len(items)
            return {'groups': items, 'next_page': page + 1 if (page * size + len(items)) < len(fs) else None,
                    'next_offset': end if end < len(fs) else None, 'total': len(fs)}
        if op == 'read':
            p = self.group_path(a['id'])
            if a.get('view') in ('document', 'markdown', 'full'):
                return self.read_group_page(p, a)
            doc = self.group_document(p, full=True)
            data = doc['text']
            if len(data.encode()) > LIMIT:
                raise ValueError(t('group_too_large'))
            return {'text': data, **doc}
        if op == 'search':
            query = str(a.get('query', ''))
            if not a.get('case_sensitive'): query = query.casefold()
            hits = []
            for p in self.files():
                doc = self.group_document(p)
                f = doc['fields']
                if a.get('starred') and not f.get('starred'): continue
                if a.get('with_notes') and not (f.get('note') or any(t.get('note') for t in doc['tabs'])): continue
                if a.get('task') and not f.get('task'): continue
                if a.get('archived') and not f.get('archived'): continue
                if a.get('named') and (not f.get('name') or f.get('name_source') == 'automatic'
                                      or f['name'].startswith(legacy.AUTO_NAME_PREFIXES)): continue
                if a.get('folder') and f.get('folder') != a['folder']: continue
                if a.get('startup') and (f.get('created') or '')[:10] < a['startup']: continue
                if a.get('end') and (f.get('created') or '')[:10] > a['end']: continue
                search = [f.get('name'), f.get('note'), f.get('folder')]
                search += [x for tab in doc['tabs'] for x in (tab['title'], tab['url'], tab.get('note'))]
                if not a.get('case_sensitive'): search = [str(v or '').casefold() for v in search]
                if any((re.search(r'(?<!\w)' + re.escape(query) + r'(?!\w)', str(v or '')) if a.get('whole_word') else query in str(v or '')) for v in search):
                    hits.append(f['id'])
            return {'ids': hits[:500], 'limited': len(hits) > 500}
        if op == 'edit':
            p = self.group_path(a['id'])
            old = p.read_text(encoding='utf-8')
            doc = parse(old)
            if doc['fields']['revision'] != a.get('expected_revision') or digest(old) != a.get('expected_summary'):
                raise ValueError(t('revision_conflict'))
            fields = doc['fields']
            if any(k in a.get('fields', {}) for k in ('id', 'schema', 'revision')):
                raise ValueError(t('fixed_field'))
            fields.update(a.get('fields', {}))
            if 'name' in a.get('fields', {}) and 'name_source' not in a['fields']:
                fields['name_source'] = 'user'
            fields['revision'] += 1
            fields['updated'] = now()
            fields['author'] = a.get('author', 'brave')
            updates = dict(a.get('fields', {}), revision=fields['revision'],
                           updated=fields['updated'], author=fields['author'])
            tabs = a.get('tabs')
            trash = None
            if tabs is None:
                body = doc['body']
                for tab in doc['tabs']:
                    if not tab['id']:
                        body = body.replace(tab['raw'], tab['raw'] + f' <!-- id={uid()} -->', 1)
                data = update_header(old, updates) + body
            else:
                extra = a.get('extra_body')
                if extra is None:
                    extra = '\n'.join(line for line in doc['body'].splitlines()
                                      if line.strip() and not line.startswith('# ')
                                      and not LINK.match(line) and not line.startswith('  - meta: '))
                rendered = render(fields, tabs, extra)
                data = update_header(old, updates) + rendered.split('\n---\n', 1)[1]
                if len(tabs) < len(doc['tabs']):
                    trash = self.path('trash/' + datetime.now().strftime('%Y-%m') + '/' + p.stem + '--previous-' + uid() + '.md')
                    self.atomic(trash, old)
                    self.write_json(trash.with_suffix('.trash.json'), {'trashed_at': now()})
            try:
                self.atomic(p, data, expected=old)
            except ValueError:
                # The group changed on disk meanwhile: the saved "previous" copy is not one.
                if trash:
                    trash.unlink(missing_ok=True)
                    trash.with_suffix('.trash.json').unlink(missing_ok=True)
                raise
            return self.summary(p)
        if op == 'move_to_trash':
            p = self.group_path(a['id'])
            if a.get('expected_summary') and digest(p.read_text(encoding='utf-8')) != a['expected_summary']:
                raise ValueError(t('revision_conflict'))
            destination = self.path('trash/' + datetime.now().strftime('%Y-%m') + '/' + p.name)
            destination.parent.mkdir(parents=True, exist_ok=True)
            if destination.exists():
                destination = destination.with_name(destination.stem + '-' + uid() + '.md')
            os.replace(p, destination)
            self._file_list_cache = None
            self.write_json(destination.with_suffix('.trash.json'), {'trashed_at': now()})
            return {'file': destination.relative_to(self.root).as_posix()}
        if op == 'prune_trash':
            if self.settings().get('trash_retention') != '30':
                return {'deleted': 0}
            cutoff = datetime.now(timezone.utc).timestamp() - 30 * 86400
            trash = self.path('trash')
            deleted = 0
            for p in trash.rglob('*.md') if trash.exists() else []:
                marker = p.with_suffix('.trash.json')
                try:
                    timestamp = datetime.fromisoformat(legacy.normalize(json.loads(marker.read_text(encoding='utf-8')))['trashed_at']).timestamp()
                except (OSError, ValueError, KeyError):
                    continue
                if timestamp < cutoff:
                    p.unlink(); marker.unlink(missing_ok=True); deleted += 1
            return {'deleted': deleted}
        if op == 'empty_trash':
            n = 0
            trash = self.path('trash')
            if trash.exists():
                for p in trash.rglob('*.md'):
                    p.unlink(); p.with_suffix('.trash.json').unlink(missing_ok=True); n += 1
            return {'deleted': n}
        if op == 'list_trash':
            trash = self.path('trash')
            files = sorted(trash.rglob('*.md'),
                key=lambda p: self.summary(p).get('trashed_at') or '', reverse=True) if trash.exists() else []
            query = str(a.get('query') or '').casefold()
            if query:
                files = [p for p in files if query in str(self.summary(p).get('name') or '').casefold()
                         or any(query in str(t.get('title') or '').casefold()
                                or query in str(t.get('url') or '').casefold()
                                for t in self.group_document(p)['tabs'])]
            page = int(a.get('page') or 0)
            if page < 0:
                raise ValueError(t('page_invalid'))
            return {'groups':[self.summary(p) for p in files[page*100:(page+1)*100]],
                    'total':len(files), 'next_page':page+1 if (page+1)*100<len(files) else None}
        if op == 'read_trash':
            relative = a['file']
            if not relative.startswith('trash/') or not relative.endswith('.md'):
                raise ValueError(t('trash_path_invalid'))
            doc = self.group_document(self.path(relative))
            return {'tabs': [{'id': t.get('id'), 'title': t.get('title'),
                    'url': t.get('url')} for t in doc['tabs']]}
        if op == 'restore_trash_tab':
            relative = a['file']
            if not relative.startswith('trash/') or not relative.endswith('.md'):
                raise ValueError(t('trash_path_invalid'))
            p = self.path(relative)
            doc = self.group_document(p, full=True)
            picked = next((t for t in doc['tabs'] if t.get('id') == a['tab']), None)
            if picked is None:
                raise ValueError(t('tab_not_found'))
            fields = {k:v for k,v in doc['fields'].items() if k not in ('id','schema','revision')}
            remaining = [t for t in doc['tabs'] if t is not picked]
            heading, extra = trash_body(doc)
            created = self.create({'name': fields.get('name', t('name_recovered_tab')),
                'extra_body': '' if remaining else extra,
                'fields': fields, 'tabs': [picked], 'skip_duplicates': True}, None if remaining else heading)
            if remaining:
                self.atomic(p, render(doc['fields'], remaining, extra, heading))
            else:
                p.unlink()
                p.with_suffix('.trash.json').unlink(missing_ok=True)
            return created
        if op == 'restore_trash':
            relative = a['file']
            if not relative.startswith('trash/') or not relative.endswith('.md'):
                raise ValueError(t('trash_path_invalid'))
            p = self.path(relative)
            doc = parse(p.read_text(encoding='utf-8'))
            fields = {k:v for k,v in doc['fields'].items() if k not in ('id','schema','revision')}
            heading, extra = trash_body(doc)
            created = self.create({'name':fields.get('name',t('name_recovered_group')),'fields':fields,
                                   'extra_body':extra, 'tabs':doc['tabs'],'skip_duplicates':True}, heading)
            p.unlink()
            p.with_suffix('.trash.json').unlink(missing_ok=True)
            return created
        if op == 'import_external':
            return self.import_external(a['files'])
        if op == 'preview_onetab' or op == 'import_onetab':
            parsed = import_onetab(a['text'])
            if op == 'preview_onetab':
                return {k: v for k, v in parsed.items() if k != 'groups'}
            created = []
            folder_id = None
            imported_at = now()
            try:
                folder = t('name_onetab_folder', date=datetime.now().strftime('%Y-%m-%d'))
                folder_id = self._run({'op':'create_folder','name':folder})['id']
                for i, tabs in enumerate(parsed['groups'], 1):
                    result = self.create({'name': t('name_onetab_group', n=i), 'source': 'onetab-import',
                                          'folder': folder_id, 'tabs': tabs,
                                          'imported': imported_at})
                    created.append(self.group_path(result['id']))
            except Exception:
                for p in created:
                    p.unlink(missing_ok=True)
                if folder_id:
                    self.path(f'folders/{folder_id}.md').unlink(missing_ok=True)
                raise
            return {'group_count': len(created), 'tab_count': parsed['tab_count']}
        if op == 'save_snapshot':
            windows = a.get('windows', [])
            tabs = [tab for window in windows for tab in window.get('tabs', [])]
            if not tabs:
                return {'saved': False}
            ident = uid()
            fields = {'schema':'raf/v2', 'id':ident, 'name':t('name_autosave', time=now()),
                      'created':now(), 'updated':now(), 'revision':1,
                      'author':'brave-autosave', 'source':'raf',
                      'window_count':len(windows), 'windows': [len(w.get('tabs', [])) for w in windows]}
            p = self.path('autosave/'+datetime.now().strftime('%Y-%m')+'/'+ident+'.md')
            self.atomic(p,render(fields,tabs))
            all_snapshots = sorted(self.path('autosave').rglob('*.md'), key=lambda x:x.stat().st_mtime, reverse=True)
            settings = self.settings()
            cutoff = time.time() - int(settings['autosave_days']) * 86400
            for old in all_snapshots:
                if old not in all_snapshots[:int(settings['autosave_count'])] or old.stat().st_mtime < cutoff:
                    old.unlink()
            return {'saved':True, 'file':p.relative_to(self.root).as_posix(), 'tab_count':len(tabs)}
        if op == 'list_snapshots':
            directory = self.path('autosave')
            files = sorted(directory.rglob('*.md'), reverse=True) if directory.exists() else []
            return {'records':[self.summary(p) for p in files[:50]]}
        if op == 'read_snapshot':
            relative = a['file']
            if not relative.startswith('autosave/') or not relative.endswith('.md'):
                raise ValueError(t('snapshot_path_invalid'))
            p = self.path(relative)
            data = p.read_text(encoding='utf-8')
            return {'text':data, **parse(data)}
        if op == 'conflicts':
            return {'files': [p.relative_to(self.root).as_posix() for p in self.root.rglob('*')
                                 if p.is_file() and '.sync-conflict-' in p.name
                                 and p.relative_to(self.root).parts[0] != 'conflicts'] if self.root.exists() else []}
        if op == 'read_conflict' or op == 'resolve_conflict':
            conflict, original = self.conflict_paths(a['file'])
            left = original.read_text(encoding='utf-8')
            right = conflict.read_text(encoding='utf-8')
            ldoc, rdoc = parse(left), parse(right)
            if op == 'read_conflict':
                return {'left':left, 'right':right, 'left_summary':digest(left), 'right_summary':digest(right)}
            if digest(left) != a.get('left_summary') or digest(right) != a.get('right_summary'):
                raise ValueError(t('conflict_changed'))
            choice = a.get('choice')
            allowed_decrease, created, written = 0, None, None
            if choice == 'right':
                allowed_decrease = max(0, len(ldoc['tabs']) - len(rdoc['tabs']))
                written = self.atomic(original, right)
            elif choice == 'both':
                created = self.create({
                    'name': t('name_conflict_suffix', name=rdoc['fields'].get('name', t('name_conflict_copy'))),
                    'tabs': rdoc['tabs'], 'skip_duplicates': True,
                    'fields': {k: v for k, v in rdoc['fields'].items() if k not in ('id', 'schema', 'revision')}
                })['file']
            elif choice == 'merge':
                tabs = list(ldoc['tabs'])
                known = {t['id'] for t in tabs if t['id']}
                for tab in rdoc['tabs']:
                    if not tab['id'] or tab['id'] not in known:
                        tabs.append(tab)
                fields = ldoc['fields']
                fields['revision'] = max(fields['revision'], rdoc['fields'].get('revision', 1)) + 1
                fields['updated'] = now()
                written = self.atomic(original, render(fields, tabs))
            elif choice != 'left':
                raise ValueError(t('conflict_choice_invalid'))
            result = {'choice': choice, 'file': original.relative_to(self.root).as_posix()}
            return result, allowed_decrease, created, written
        if op == 'changes':
            changes = []
            current = {}
            for p in self.files():
                relative = p.relative_to(self.root).as_posix()
                current[relative] = (p.stat().st_mtime_ns, p.stat().st_size)
                previous = a.get('signature', {k: list(v) for k, v in self.changes.items()})
                if previous.get(relative) != list(current[relative]):
                    changes.append(relative)
            previous = a.get('signature', self.changes)
            changes += [p for p in previous if p not in current]
            self.changes = current
            return {'files': changes, 'signature': {k: list(v) for k, v in current.items()},
                    'conflicts': self.run({'op': 'conflicts'})['files']}
        if op == 'doctor':
            self.root.mkdir(parents=True, exist_ok=True)
            p = self.path('.raf-doctor-' + uid())
            p.write_text('test', encoding='utf-8')
            read_ok = p.read_text(encoding='utf-8') == 'test'
            p.unlink()
            broken = []
            for file in self.files():
                try:
                    parse(file.read_text(encoding='utf-8'))
                except Exception as e:
                    broken.append({'file': file.name, 'error': str(e)})
            def manifest_matches(path, key, allowed):
                try:
                    manifest = json.loads(Path(path).read_text(encoding='utf-8'))
                except (OSError, ValueError, TypeError):
                    return False
                return manifest.get('name') == HOST and allowed in manifest.get(key, [])
            manifest_ok = bool(self.manifest_path) and manifest_matches(
                self.manifest_path, 'allowed_origins', 'chrome-extension://' + self.extension_id + '/')
            firefox_ok = bool(self.firefox_manifest_path) and manifest_matches(
                self.firefox_manifest_path, 'allowed_extensions', self.firefox_id)
            locations = host_locations(sys.platform if sys.platform == 'darwin' else os.name)
            return {'write_read_delete': read_ok, 'data_root': str(self.root),
                    'extension_id': self.extension_id, 'manifest_path': self.manifest_path,
                    'manifest_matches': manifest_ok, 'firefox_manifest_path': self.firefox_manifest_path,
                    'firefox_manifest_matches': firefox_ok, 'host_locations': locations,
                    'conflicts': self.run({'op': 'conflicts'})['files'],
                    'broken': broken}
        raise ValueError(t('unknown_operation'))


def receive(stream):
    head = stream.read(4)
    if not head:
        return None
    if len(head) != 4:
        raise EOFError(t('frame_incomplete'))
    size = struct.unpack('<I', head)[0]
    if size > 16_000_000:
        raise ValueError(t('message_too_large'))
    return json.loads(stream.read(size).decode('utf-8'))


def send(stream, obj):
    data = json.dumps(obj, ensure_ascii=False).encode('utf-8')
    if len(data) > 1_000_000:
        error = {'ok': False, 'error': t('response_too_large')}
        if '_raf_id' in obj:
            error['_raf_id'] = obj['_raf_id']
        data = json.dumps(error).encode()
    stream.write(struct.pack('<I', len(data)) + data)
    stream.flush()


def command_line(argv):
    """Drop the arguments a browser adds when it starts the host.

    Chromium passes the caller origin (chrome-extension://<id>/) and, on Windows,
    --parent-window=<handle>. Firefox/LibreWolf pass the absolute path of the host
    manifest (<HOST>*.json) and the add-on id (name@domain)."""
    kept = []
    for value in argv:
        if value.startswith(('chrome-extension://', '--parent-window=')):
            continue
        if value.endswith('.json') and re.split(r'[\\/]', value)[-1].startswith(HOST):
            continue
        if re.fullmatch(r'[\w.+-]+@[\w.-]+', value):
            continue
        kept.append(value)
    return kept


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--config', default=str((Path(os.environ.get('LOCALAPPDATA', '')) / 'Raf' / 'config.json') if os.name == 'nt' else (Path.home() / '.local/share/raf/config.json')))
    parser.add_argument('--doctor', action='store_true')
    parser.add_argument('command', nargs='?')
    parser.add_argument('target', nargs='?')
    parser.add_argument('--plan')
    parser.add_argument('--file')
    parser.add_argument('--dry-run', action='store_true')
    parser.add_argument('--author', default='ai')
    parser.add_argument('--reason', default='manual')
    parser.add_argument('--language', help='message language: ' + ', '.join(messages.LOCALES))
    args, _ = parser.parse_known_args(command_line(sys.argv[1:]))
    raf = Raf(args.config, auto_migrate=args.command != 'migrate')
    raf.language = messages.normalize(args.language) or raf.language
    if args.doctor:
        print(json.dumps(raf.run({'op': 'doctor'}), ensure_ascii=False, indent=2))
        return
    if args.command == 'migrate':
        with messages.language(raf.language):
            result = migration.migrate(raf.root, dry_run=args.dry_run)
        print(json.dumps(result, indent=2))
        return
    if args.command:
        if args.command == 'backup':
            command = {'op': 'backup', 'reason': args.reason}
        elif args.command == 'restore-backup':
            command = {'op': 'restore_backup', 'file': args.target}
        elif args.command == 'organize':
            if not args.plan:
                parser.error(t('cli_plan_required'))
            command = {'op': 'organize', 'plan': json.loads(Path(args.plan).read_text(encoding='utf-8')),
                       'dry_run': args.dry_run, 'author': args.author}
        elif args.command == 'undo-organize':
            command = {'op': 'undo_organize', 'journal': args.target}
        elif args.command == 'migrate-order':
            if not args.file:
                parser.error(t('cli_file_required'))
            source_file = Path(args.file)
            payload = legacy.normalize(json.loads(source_file.read_text(encoding='utf-8')))
            source = re.sub(r'-order$', '', source_file.stem)
            command = {'op': 'migrate_order', 'order': payload.get('order'),
                       'source': source, 'dry_run': args.dry_run}
        else:
            parser.error(t('cli_unknown_command'))
        print(json.dumps(raf.run(command), ensure_ascii=False, indent=2))
        return
    while True:
        message = receive(sys.stdin.buffer)
        if message is None:
            break
        try:
            result = {'ok': True, 'result': raf.run(message)}
        except Exception as exc:
            result = {'ok': False, 'error': str(exc)}
        if isinstance(message, dict) and '_raf_id' in message:
            result['_raf_id'] = message['_raf_id']
        send(sys.stdout.buffer, result)


if __name__ == '__main__':
    main()
