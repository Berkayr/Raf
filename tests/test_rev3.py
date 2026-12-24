import errno
import json
import json
import os
import stat
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch

from host.raf import Raf, parse, render


class RevisionThreeTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(dir=Path(__file__).parent.parent)
        base = Path(self.temp.name)
        config = base / 'config.json'
        config.write_text(json.dumps({'data_root': str(base / 'data'), 'language': 'en'}), encoding='utf-8')
        self.raf = Raf(config)

    def tearDown(self):
        self.temp.cleanup()

    def create(self, name='Group', count=2, fields=None):
        return self.raf.run({'op': 'create', 'name': name,
            'fields': fields or {}, 'tabs': [
                {'title': f'Tab {i}', 'url': f'https://example.org/{name}/{i}'}
                for i in range(count)]})

    def document(self, group):
        return self.raf.run({'op': 'read', 'id': group['id']})

    def plan(self, *ops, **extra):
        return self.raf.run({'op': 'organize', 'plan': {'ops': list(ops)},
                             'author': 'test-agent', **extra})

    def op(self, kind, group, **kwargs):
        return {'op': kind, 'group': group['id'],
                'expected_revision': self.document(group)['fields']['revision'], **kwargs}

    def test_backup_restore_and_corruption(self):
        group = self.create()
        before = {p.relative_to(self.raf.root): p.read_bytes() for p in self.raf.backup_files()}
        backup = self.raf.run({'op': 'backup', 'reason': 'test'})
        p = self.raf.group_path(group['id'])
        p.write_text(p.read_text(encoding='utf-8').replace('Group', 'Changed'), encoding='utf-8')
        self.raf.run({'op': 'restore_backup', 'file': backup['file']})
        self.raf.run({'op': 'restore_backup',
                      'file': str(self.raf.path(backup['file']))})
        after = {p.relative_to(self.raf.root): p.read_bytes() for p in self.raf.backup_files()}
        self.assertEqual(before, after)
        broken = self.raf.path('backups/2026-01/broken.zip')
        broken.parent.mkdir(parents=True, exist_ok=True)
        broken.write_bytes(b'bad')
        with self.assertRaises(zipfile.BadZipFile):
            self.raf.run({'op': 'restore_backup', 'file': 'backups/2026-01/broken.zip'})

    def test_broken_backups_are_isolated_and_restore_leaves_all_bytes_unchanged(self):
        group = self.create()
        self.raf.run({'op': 'backup', 'reason': 'one'})
        broken = self.raf.path('backups/2026-01/broken.zip')
        broken.parent.mkdir(parents=True, exist_ok=True)
        group_name = self.raf.group_path(group['id']).relative_to(self.raf.root).as_posix()
        for kind in ('zip', 'json', 'utf8', 'header', 'crc', 'duplicate', 'path'):
            with self.subTest(kind=kind):
                if kind == 'zip':
                    broken.write_bytes(b'bad')
                else:
                    with zipfile.ZipFile(broken, 'w') as archive:
                        if kind == 'json':
                            archive.writestr('settings.md', '{broken')
                        elif kind == 'utf8':
                            archive.writestr(group_name, b'\xff')
                        elif kind == 'header':
                            archive.writestr(group_name, 'missing header')
                        elif kind == 'crc':
                            archive.writestr('settings.md', '{"marker": "original"}')
                        elif kind == 'duplicate':
                            archive.writestr('settings.md', '{}')
                            with self.assertWarns(UserWarning):
                                archive.writestr('settings.md', '{}')
                        else:
                            archive.writestr('../escape.json', '{}')
                    if kind == 'crc':
                        broken.write_bytes(broken.read_bytes().replace(b'original', b'corrupt!'))
                before = {p.relative_to(self.raf.root): p.read_bytes()
                          for p in self.raf.root.rglob('*') if p.is_file()}
                listed = self.raf.run({'op': 'list_backups'})
                self.assertEqual(len(listed['backups']), 3)
                damaged = [item for item in listed['backups'] if item.get('broken')]
                self.assertEqual(len(damaged), 1)
                self.assertEqual(damaged[0]['file'], 'backups/2026-01/broken.zip')
                self.assertTrue(damaged[0]['error'])
                self.assertEqual(listed['total_size'], sum(item['size'] for item in listed['backups']))
                self.raf.run({'op': 'backup_status'})
                with self.assertRaises((ValueError, zipfile.BadZipFile)):
                    self.raf.run({'op': 'restore_backup', 'file': damaged[0]['file']})
                self.assertEqual(before, {p.relative_to(self.raf.root): p.read_bytes()
                                         for p in self.raf.root.rglob('*') if p.is_file()})
                self.assertTrue(broken.exists())

    def test_syncthing_metadata_does_not_use_backup_budget(self):
        library_file = self.raf.root / 'settings.md'
        self.raf.write_json(library_file, {})
        for name in ('.stfolder', '.stversions', 'nested/.stversions'):
            folder = self.raf.root / name
            folder.mkdir(parents=True)
            (folder / 'state').write_bytes(b'metadata exceeds the test budget')
        with patch('host.raf.BACKUP_FILE_LIMIT', 1), patch('host.raf.BACKUP_BYTES_LIMIT', 2):
            backup = self.raf.run({'op': 'backup'})
            with zipfile.ZipFile(self.raf.path(backup['file'])) as archive:
                self.assertEqual(archive.namelist(), ['settings.md'])
            library_file.write_text('[]', encoding='utf-8')
            self.raf.run({'op': 'restore_backup', 'file': backup['file']})
        self.assertEqual(json.loads(library_file.read_text(encoding='utf-8'))['ai_mode'], 'approval')
        self.assertTrue((self.raf.root / '.stversions/state').exists())

    def test_backup_budgets_reject_entries_before_opening_them(self):
        self.create()
        good = self.raf.run({'op': 'backup', 'reason': 'test'})
        broken = self.raf.path('backups/2026-01/over-budget.zip')
        broken.parent.mkdir(parents=True, exist_ok=True)
        relative = broken.relative_to(self.raf.root).as_posix()
        original_open = zipfile.ZipFile.open

        def guarded_open(archive, member, *args, **kwargs):
            if Path(archive.filename) == broken:
                self.fail('Over-budget archive member was opened')
            return original_open(archive, member, *args, **kwargs)

        for limit, budget, entries in [
            ('BACKUP_ENTRY_LIMIT', 4096, {'one.txt': 'a' * 4097}),
            ('BACKUP_BYTES_LIMIT', 4096, {'one.txt': 'a' * 2049, 'two.txt': 'b' * 2049}),
            ('BACKUP_FILE_LIMIT', 2, {'one.txt': '', 'two.txt': '', 'three.txt': ''}),
        ]:
            with self.subTest(limit=limit):
                with zipfile.ZipFile(broken, 'w') as archive:
                    for name, value in entries.items():
                        archive.writestr(name, value)
                with patch(f'host.raf.{limit}', budget, create=True), \
                        patch.object(zipfile.ZipFile, 'open', guarded_open):
                    listed = self.raf.run({'op': 'list_backups'})['backups']
                    self.assertTrue(next(item for item in listed if item['file'] == relative)['broken'])
                    self.assertFalse(next(item for item in listed if item['file'] == good['file']).get('broken'))
                    with self.assertRaises(ValueError):
                        self.raf.run({'op': 'restore_backup', 'file': relative})

    def test_backup_budget_matches_list_and_restore(self):
        for limit, budget, contents in [
            ('BACKUP_ENTRY_LIMIT', 6, [b'12345', b'']),
            ('BACKUP_BYTES_LIMIT', 6, [b'123', b'45']),
            ('BACKUP_FILE_LIMIT', 3, [b'1', b'2']),
        ]:
            with self.subTest(limit=limit), tempfile.TemporaryDirectory(dir=self.temp.name) as folder:
                base = Path(folder)
                config = base / 'config.json'
                config.write_text(json.dumps({'data_root': str(base / 'source')}), encoding='utf-8')
                source = Raf(config)
                source.root.mkdir()
                for index, data in enumerate(contents):
                    (source.root / f'{index}.txt').write_bytes(data)
                with patch(f'host.raf.{limit}', budget):
                    good = source.run({'op': 'backup'})
                    self.assertFalse(source.run({'op': 'list_backups'})['backups'][0].get('broken'))
                    config.write_text(json.dumps({'data_root': str(base / 'destination')}), encoding='utf-8')
                    target = Raf(config)
                    archive = target.path(good['file'])
                    archive.parent.mkdir(parents=True)
                    archive.write_bytes(source.path(good['file']).read_bytes())
                    target.run({'op': 'restore_backup', 'file': good['file']})
                    self.assertEqual([path.read_bytes() for path in target.backup_files()], contents)

                    if limit == 'BACKUP_FILE_LIMIT':
                        (source.root / '2.txt').touch()
                        (source.root / '3.txt').touch()
                    else:
                        first = source.root / '0.txt'
                        first.write_bytes(first.read_bytes() + b'xx')
                    with patch.object(source, 'prune_backups') as prune:
                        with self.assertRaisesRegex(ValueError, 'backup size limits'):
                            source.run({'op': 'backup'})
                    prune.assert_not_called()
                    self.assertEqual([item['file'] for item in source.backup_list()], [good['file']])

    def test_over_budget_backup_stops_permanent_group_deletion(self):
        group = self.create(count=0)
        path = self.raf.group_path(group['id'])
        original = path.read_bytes()
        with patch('host.raf.BACKUP_BYTES_LIMIT', len(original) - 1):
            with self.assertRaisesRegex(ValueError, 'backup size limits'):
                self.raf.run({'op': 'delete_empty_groups'})
        self.assertEqual(path.read_bytes(), original)

    def test_a_broken_daily_backup_cannot_satisfy_the_write_guard(self):
        group = self.create(count=1)
        path = self.raf.group_path(group['id'])
        original = path.read_bytes()
        for item in self.raf.backup_list():
            self.raf.path(item['file']).write_bytes(b'incomplete backup')
        fresh = Raf(self.raf.config_path)
        with patch('host.raf.BACKUP_ENTRY_LIMIT', len(original) - 1):
            with self.assertRaisesRegex(ValueError, 'backup size limits'):
                fresh.run({'op': 'edit', 'id': group['id'], 'expected_revision': group['revision'],
                           'expected_summary': group['summary'], 'tabs': [], 'allowed_decrease': 1})
        self.assertEqual(path.read_bytes(), original)

    def test_a_library_too_large_for_its_daily_backup_still_saves(self):
        group = self.create(count=2)
        last_good = self.raf.backup_list()[0]
        os.utime(self.raf.path(last_good['file']), (1767225600, 1767225600))  # 2026-01-01
        yesterday = self.raf.path('backups/2026-01/2026-01-01T00-00-00-000000--daily.zip')
        yesterday.parent.mkdir(parents=True, exist_ok=True)
        self.raf.path(last_good['file']).rename(yesterday)
        kept = yesterday.read_bytes()
        fresh = Raf(self.raf.config_path)
        with patch('host.raf.BACKUP_BYTES_LIMIT', 1):
            saved = fresh.run({'op': 'create', 'name': 'Still saved', 'tabs': [{'url': 'https://a.test', 'title': 'A'}]})
            fresh.run({'op': 'write_settings', 'settings': {'autosave_count': 25}})
            self.assertTrue(fresh.group_path(saved['id']).exists())
            self.assertEqual(fresh.settings()['autosave_count'], 25)
            self.assertTrue(fresh.run({'op': 'startup'})['daily_backup_too_large'])
            self.assertEqual([item['file'] for item in fresh.backup_list()],
                             [yesterday.relative_to(fresh.root).as_posix()])
            self.assertEqual(yesterday.read_bytes(), kept)
            before = fresh.group_path(group['id']).read_bytes()
            for request in ({'op': 'edit', 'id': group['id'], 'expected_revision': group['revision'],
                             'expected_summary': group['summary'], 'tabs': [], 'allowed_decrease': 2},
                            {'op': 'move_to_trash', 'id': group['id'], 'bulk': True}):
                with self.subTest(op=request['op']), self.assertRaisesRegex(ValueError, 'backup size limits'):
                    fresh.run(request)
            self.assertEqual(fresh.group_path(group['id']).read_bytes(), before)
        fresh.run({'op': 'create', 'name': 'Backed up again', 'tabs': [{'url': 'https://b.test', 'title': 'B'}]})
        self.assertNotIn('daily_backup_too_large', fresh.run({'op': 'startup'}))
        self.assertEqual(len(fresh.backup_list()), 2)

    @unittest.skipUnless(os.name == 'posix', 'Requires POSIX permissions')
    def test_backup_zip_is_private_before_and_after_publication(self):
        create_archive = zipfile.ZipFile
        modes = []

        def record_mode(file, mode='r', **kwargs):
            if mode == 'w':
                info = os.fstat(file.fileno()) if hasattr(file, 'fileno') else Path(file).stat()
                modes.append(stat.S_IMODE(info.st_mode))
            return create_archive(file, mode, **kwargs)

        previous = os.umask(0o022)
        try:
            with patch('host.raf.zipfile.ZipFile', side_effect=record_mode):
                backup = self.raf.run({'op': 'backup'})
        finally:
            os.umask(previous)
        self.assertEqual(modes, [0o600])
        self.assertEqual(stat.S_IMODE(self.raf.path(backup['file']).stat().st_mode), 0o600)

    def test_restore_restarts_after_an_interrupted_removal_or_replacement(self):
        self.raf.root.mkdir()
        added = self.raf.root / 'added.txt'
        changed = self.raf.root / 'changed.txt'
        removed = self.raf.root / 'removed.txt'
        added.write_bytes(b'new file')
        changed.write_bytes(b'new version')
        backup = self.raf.run({'op': 'backup'})
        added.unlink()
        changed.write_bytes(b'old version')
        removed.write_bytes(b'keep on rollback')
        before = {p.name: p.read_bytes() for p in self.raf.backup_files()}
        replace, unlink = os.replace, Path.unlink

        for stage in ('removal', 'replacement'):
            with self.subTest(stage=stage):
                def interrupt_remove(path, *args, **kwargs):
                    unlink(path, *args, **kwargs)
                    if stage == 'removal' and path == removed:
                        raise SystemExit('interrupted restore')

                def interrupt_replace(source, target, *args, **kwargs):
                    replace(source, target, *args, **kwargs)
                    if stage == 'replacement' and target == changed:
                        raise SystemExit('interrupted restore')

                with patch.object(Path, 'unlink', interrupt_remove), patch('host.raf.os.replace', interrupt_replace):
                    with self.assertRaisesRegex(SystemExit, 'interrupted restore'):
                        self.raf.run({'op': 'restore_backup', 'file': backup['file']})
                self.assertFalse(removed.exists())
                self.assertEqual(changed.read_bytes(), b'new version' if stage == 'replacement' else b'old version')
                pending = self.raf.config_path.with_name('restore-pending.zip')
                mode = stat.S_IMODE(pending.stat().st_mode) if pending.is_file() else None
                if stage == 'removal':
                    self.raf = Raf(self.raf.config_path)
                else:
                    self.raf.run({'op': 'status'})
                self.assertFalse(pending.exists())
                self.assertEqual({p.name: p.read_bytes() for p in self.raf.backup_files()}, before)
                self.assertFalse(added.exists())
                self.assertIsNotNone(mode)
                if os.name == 'posix':
                    self.assertEqual(mode, 0o600)

        self.raf.run({'op': 'restore_backup', 'file': backup['file']})
        self.assertEqual({p.name: p.read_bytes() for p in self.raf.backup_files()},
                         {'added.txt': b'new file', 'changed.txt': b'new version'})

    def test_legacy_restore_marker_is_ignored(self):
        backup = self.raf.run({'op': 'backup'})
        archive = self.raf.path(backup['file']).read_bytes()
        legacy = self.raf.root / 'backups' / '.raf-restore.zip'
        live = self.raf.root / 'live.txt'
        live.write_bytes(b'current library')

        for entry_point in ('startup', 'request'):
            with self.subTest(entry_point=entry_point):
                legacy.write_bytes(archive)
                if entry_point == 'startup':
                    self.raf = Raf(self.raf.config_path)
                else:
                    self.raf.run({'op': 'status'})
                self.assertEqual(live.read_bytes(), b'current library')
                self.assertEqual(legacy.read_bytes(), archive)
        self.assertEqual([item['file'] for item in self.raf.backup_list()], [backup['file']])
        with self.assertRaises(ValueError):
            self.raf.run({'op': 'restore_backup', 'file': 'backups/.raf-restore.zip'})
        self.assertEqual(live.read_bytes(), b'current library')
        self.assertEqual(legacy.read_bytes(), archive)

    def test_restore_marker_for_another_data_root_is_preserved(self):
        config = self.raf.config_path
        other_root = self.raf.root.with_name('other')
        config.write_text(json.dumps({'data_root': str(other_root), 'language': 'en'}), encoding='utf-8')
        other = Raf(config)
        other.root.mkdir()
        live = other.root / 'live.txt'
        live.write_bytes(b'other library')

        config.write_text(json.dumps({'data_root': str(self.raf.root), 'language': 'en'}), encoding='utf-8')
        backup = self.raf.run({'op': 'backup'})
        with patch.object(self.raf, 'apply_backup', side_effect=SystemExit):
            with self.assertRaises(SystemExit):
                self.raf.run({'op': 'restore_backup', 'file': backup['file']})

        pending = config.with_name('restore-pending.zip')
        marker = pending.read_bytes()
        config.write_text(json.dumps({'data_root': str(other_root), 'language': 'en'}), encoding='utf-8')
        for recover in (lambda: Raf(config), lambda: other.run({'op': 'status'})):
            with self.assertRaisesRegex(ValueError, 'different library'):
                recover()
            self.assertEqual(pending.read_bytes(), marker)
            self.assertEqual(live.read_bytes(), b'other library')
            self.assertEqual(other.backup_list(), [])

    def test_restore_publishes_rollback_backup_across_filesystems(self):
        self.raf.root.mkdir()
        live = self.raf.root / 'live.txt'
        live.write_bytes(b'archived version')
        backup = self.raf.run({'op': 'backup'})
        live.write_bytes(b'current version')
        pending_path = self.raf.config_path.with_name('restore-pending.zip')
        rollback = {}
        replace = os.replace

        def across_filesystems(source, target):
            if source == self.raf.restore_pending:
                rollback['bytes'] = source.read_bytes()
                raise OSError(errno.EXDEV, 'Cross-device link')
            if target.name.endswith('--before-restore.zip'):
                self.assertEqual(source.parent, target.parent)
                self.assertEqual(pending_path.read_bytes(), rollback['bytes'])
            replace(source, target)

        with patch('host.raf.os.replace', side_effect=across_filesystems):
            self.raf.run({'op': 'restore_backup', 'file': backup['file']})
        self.assertFalse(pending_path.exists())
        self.assertEqual(live.read_bytes(), b'archived version')
        published, = [item for item in self.raf.backup_list() if item['reason'] == 'before-restore']
        published_path = self.raf.path(published['file'])
        self.assertEqual(published_path.read_bytes(), rollback['bytes'])
        if os.name == 'posix':
            self.assertEqual(stat.S_IMODE(published_path.stat().st_mode), 0o600)
        with zipfile.ZipFile(published_path) as archive:
            self.assertEqual(archive.read('live.txt'), b'current version')

    def test_restore_retains_marker_when_cross_filesystem_copy_fails_verification(self):
        self.raf.root.mkdir()
        pending = self.raf.restore_pending
        self.raf.write_backup_archive(pending)
        original = pending.read_bytes()
        fsync = os.fsync

        def corrupt_copy(fd):
            os.lseek(fd, 0, os.SEEK_SET)
            os.write(fd, b'!')
            fsync(fd)

        with patch('host.raf.os.replace', side_effect=OSError(errno.EXDEV, 'Cross-device link')), \
                patch('host.raf.os.fsync', side_effect=corrupt_copy):
            with self.assertRaisesRegex(OSError, 'checksum mismatch'):
                self.raf.finish_restore()

        self.assertEqual(pending.read_bytes(), original)
        self.assertEqual(list((self.raf.root / 'backups').rglob('*.zip')), [])
        self.assertEqual(list((self.raf.root / 'backups').rglob('.raf-*')), [])

    def test_restore_rejects_configuration_folder_inside_library(self):
        backup = self.raf.run({'op': 'backup'})
        config = self.raf.root / 'config' / 'config.json'
        config.parent.mkdir()
        config.write_bytes(self.raf.config_path.read_bytes())
        nested = Raf(config)
        before = {path: path.read_bytes() for path in nested.backup_files()}
        with self.assertRaisesRegex(ValueError, 'outside the library'):
            nested.run({'op': 'restore_backup', 'file': backup['file']})
        self.assertEqual({path: path.read_bytes() for path in nested.backup_files()}, before)
        self.assertFalse(config.with_name('restore-pending.zip').exists())

    def test_undo_progress_survives_restart_and_failed_atomic_replace(self):
        group = self.create()
        groups = [{'id': group['id'], 'summary': group['summary'], 'trash_file': 'trash/group.md'}]
        tabs = [{'url': 'https://one.test', 'opened': True}, {'url': 'https://two.test'}]
        self.raf.run({'op': 'write_last_save', 'groups': groups, 'tabs': tabs})
        before = self.raf.undo_path.read_bytes()
        restarted = type(self.raf)(self.raf.config_path)
        self.assertEqual(restarted.run({'op': 'read_last_save'}), {'groups': groups, 'tabs': tabs})
        with patch('host.raf.os.replace', side_effect=OSError('injected disk failure')):
            with self.assertRaisesRegex(OSError, 'disk failure'):
                self.raf.run({'op': 'write_last_save', 'groups': groups, 'tabs': []})
        self.assertEqual(self.raf.undo_path.read_bytes(), before)
        with self.assertRaises(ValueError):
            self.raf.run({'op': 'write_last_save', 'groups': groups, 'tabs': [{'url': 42}]})
        self.assertEqual(self.raf.undo_path.read_bytes(), before)
        self.raf.run({'op': 'delete_last_save'})
        self.assertEqual(restarted.run({'op': 'read_last_save'}), {'groups': []})

    def test_large_undo_record_is_read_in_pages_after_restart(self):
        group = self.create()
        groups = [{'id': group['id'], 'summary': group['summary']}]
        tabs = [{'url': 'https://example.test/' + 'é' * 700 + str(i), 'opened': False}
                for i in range(750)]
        self.raf.run({'op': 'write_last_save', 'groups': groups, 'tabs': tabs})
        restarted = Raf(self.raf.config_path)
        request = {'op': 'read_last_save', 'paged': True}
        chunks = []
        while True:
            page = restarted.run(request)
            chunks.append(page['chunk'])
            if page['next_offset'] is None:
                break
            request.update(offset=page['next_offset'], expected_summary=page['summary'])
        self.assertGreater(len(chunks), 1)
        self.assertEqual(json.loads(''.join(chunks)), {'groups': groups, 'tabs': tabs})

    def test_backup_failure_stops_import_and_counter_guard(self):
        self.create()
        before = self.raf.tab_count()
        with patch.object(self.raf, 'backup', side_effect=OSError('disk')):
            with self.assertRaises(OSError):
                self.raf.run({'op': 'import_onetab', 'text': 'https://a.test | A'})
        self.assertEqual(self.raf.tab_count(), before)
        group = self.raf.run({'op': 'list'})['groups'][0]
        original = self.raf.group_path(group['id']).read_bytes()
        with self.assertRaisesRegex(ValueError, 'tab count'):
            self.raf.run({'op': 'edit', 'id': group['id'],
                'expected_revision': group['revision'], 'expected_summary': group['summary'],
                'tabs': []})
        self.assertEqual(self.raf.group_path(group['id']).read_bytes(), original)

    def test_new_fields_and_unknown_roundtrip(self):
        group = self.create(fields={'color': 'red', 'priority': 5, 'topic': 'Kubernetes',
            'part': {'order': 2, 'total': 3}, 'ai_note': 'Keep this',
            'bilinmeyen': {'x': 1}})
        doc = self.document(group)
        tab = doc['tabs'][0]
        tab.update({'tags': ['okul/ag-guvenligi'], 'ai_note': 'comma, space -->',
                    'color': 'cyan', 'duration': 25})
        result = self.raf.run({'op': 'edit', 'id': group['id'],
            'expected_revision': 1, 'expected_summary': group['summary'],
            'fields': {'summary': 'Summary'}, 'tabs': doc['tabs']})
        reread = self.document(result)
        self.assertEqual(reread['fields']['bilinmeyen'], {'x': 1})
        self.assertEqual(reread['tabs'][0]['ai_note'], 'comma, space -->')
        self.assertEqual(reread['tabs'][0]['duration'], 25)
        content = self.raf.group_path(group['id']).read_text(encoding='utf-8')
        self.assertIn('ai_note=comma%2C%20space%20--%3E', content)
        self.assertIn('tags=okul%2Fag-guvenligi', content)

    def test_unicode_tags(self):
        group = self.create()
        self.plan(self.op('update_group', group, fields={
            'tags': ['日本語/読書', 'عربية/قراءة', 'größe/überblick']}))
        self.assertEqual(self.document(group)['fields']['tags'],
                         ['日本語/読書', 'عربية/قراءة', 'größe/überblick'])

    def test_plan_operations_dry_run_undo_and_revision(self):
        first = self.create('Bir')
        second = self.create('Two')
        one = self.document(first)
        two = self.document(second)
        tab_id = one['tabs'][0]['id']
        target_id = two['tabs'][0]['id']
        ops = [
            self.op('update_group', first, fields={'name': 'Yeni name', 'color': 'blue',
                'tags': ['okul']}),
            self.op('update_tab', first, tab=tab_id, fields={'kind': 'article'}),
            self.op('move_tab', first, tab=tab_id, target=second['id']),
            self.op('sort_tabs', second, order=[target_id, two['tabs'][1]['id']]),
            self.op('move_to_folder', first, folder='folder'),
            self.op('archive', first),
            {'op': 'new_group', 'name': 'Empty'},
        ]
        before = {p: p.read_bytes() for p in self.raf.backup_files()}
        dry = self.plan(*ops, dry_run=True)
        self.assertTrue(dry['dry_run'])
        self.assertEqual(before, {p: p.read_bytes() for p in self.raf.backup_files()})
        result = self.plan(*ops)
        self.assertEqual(result['ops'][3]['status'], 'rejected')
        self.assertEqual(self.raf.tab_count(), 4)
        self.assertEqual(self.document(first)['fields']['name'], 'Yeni name')
        self.raf.run({'op': 'undo_organize', 'journal': result['journal']})
        self.assertEqual(self.raf.group_path(first['id']).read_bytes(), before[self.raf.group_path(first['id'])])
        self.assertEqual(self.raf.tab_count(), 4)
        stale = self.plan({'op': 'update_group', 'group': first['id'],
            'expected_revision': 0, 'fields': {'name': 'Invalid'}},
            self.op('update_group', second, fields={'name': 'Valid'}))
        self.assertEqual([x['status'] for x in stale['ops']], ['rejected', 'applied'])

    def test_lock_rejection_ai_note_and_approved_mode(self):
        locked = self.create('Locked', fields={'ai_locked': True})
        other = self.create('Other')
        tid = self.document(locked)['tabs'][0]['id']
        for op in [self.op('update_group', locked, fields={'name': 'X'}),
                   self.op('update_tab', locked, tab=tid, fields={'kind': 'article'}),
                   self.op('move_tab', locked, tab=tid, target=other['id']),
                   self.op('archive', locked),
                   self.op('move_to_folder', locked, folder='x'),
                   self.op('split_group', locked, clusters=[]),
                   self.op('sort_tabs', locked, order=[t['id'] for t in self.document(locked)['tabs']])]:
            self.assertIn('AI lock', self.plan(op)['ops'][0]['error'])
        incoming = self.op('move_tab', other, tab=self.document(other)['tabs'][0]['id'],
                           target=locked['id'])
        self.assertIn('AI lock', self.plan(incoming)['ops'][0]['error'])
        forbidden = self.op('update_group', other, fields={'ai_note': 'Write'})
        self.assertEqual(self.plan(forbidden)['ops'][0]['status'], 'rejected')
        self.raf.run({'op': 'write_settings', 'settings': {'ai_mode': 'approval'}})
        before = self.raf.group_path(other['id']).read_bytes()
        backups_before = [item['file'] for item in self.raf.backup_list()]
        proposal = self.plan(self.op('update_group', other, fields={'name': 'Suggestion'}))
        self.assertIn('suggestion', proposal)
        self.assertEqual(self.raf.group_path(other['id']).read_bytes(), before)
        self.assertEqual([item['file'] for item in self.raf.backup_list()], backups_before)
        user_change = self.raf.run({'op': 'organize', 'author': 'user',
            'plan': {'ops': [self.op('update_group', other,
                fields={'name': 'User name'})]}})
        self.assertIn('journal', user_change)
        self.assertEqual(self.document(other)['fields']['name'], 'User name')

    def test_cleanup_candidate_keep_and_reject_repeat(self):
        group = self.raf.run({'op': 'create', 'name': 'Links', 'tabs': [
            {'title': 'Home', 'url': 'https://www.youtube.com/'},
            {'title': 'Video', 'url': 'https://www.youtube.com/watch?v=abc'}]})
        candidates = self.raf.run({'op': 'preview_cleanup'})['candidates']
        self.assertEqual(len(candidates), 1)
        self.assertEqual(candidates[0]['reason'], 'blank_page')
        self.raf.run({'op': 'cleanup_by_rules'})
        cleanup = next(g for g in self.raf.run({'op': 'list'})['groups']
                       if g['special'] == 'cleanup')
        tab = self.document(cleanup)['tabs'][0]
        self.assertEqual(tab['cleanup_source'], group['id'])
        self.raf.run({'op': 'keep_cleanup', 'group': cleanup['id'], 'tab': tab['id']})
        self.assertTrue(next(t for t in self.document(group)['tabs'] if t['id'] == tab['id'])['cleanup_rejected'])
        self.assertEqual(self.raf.run({'op': 'preview_cleanup'})['candidates'], [])

    def test_pinned_state_is_stored_per_tab_and_defaults_off(self):
        group = self.raf.run({'op': 'create', 'name': 'Pins', 'tabs': [
            {'title': 'Pinned', 'url': 'https://example.org/p', 'pinned': True},
            {'title': 'Plain', 'url': 'https://example.org/q', 'pinned': False},
            {'title': 'Old', 'url': 'https://example.org/o'}]})
        self.assertEqual([t.get('pinned') for t in self.document(group)['tabs']], [True, False, None])
        self.assertIs(self.raf.run({'op': 'read_settings'})['include_pinned'], False)

    def test_sort_tabs_refuses_a_locked_group(self):
        group = self.create('Locked sort', 3, fields={'locked': True})
        order = [t['id'] for t in reversed(self.document(group)['tabs'])]
        for author in ('user', 'test-agent'):
            result = self.raf.run({'op': 'organize', 'author': author,
                                   'plan': {'ops': [self.op('sort_tabs', group, order=order)]}})
            self.assertEqual(result['ops'][0]['status'], 'rejected')
        self.assertNotEqual([t['id'] for t in self.document(group)['tabs']], order)

    def test_sort_tabs_keeps_both_tabs_of_an_old_record_with_a_shared_id(self):
        group = self.create('Shared ids', 3)
        path = self.raf.group_path(group['id'])
        first, second = [t['id'] for t in self.document(group)['tabs'][:2]]
        text = path.read_text(encoding='utf-8')
        self.assertEqual(text.count(second), 1)
        path.write_text(text.replace(second, first), encoding='utf-8')
        self.assertEqual([t['id'] for t in self.document(group)['tabs']].count(first), 2)
        before = sorted(t['url'] for t in self.document(group)['tabs'])
        ids = [t['id'] for t in self.document(group)['tabs']]
        result = self.plan(self.op('sort_tabs', group, order=list(reversed(ids))))
        self.assertEqual(result['ops'][0]['status'], 'applied')
        self.assertEqual(sorted(t['url'] for t in self.document(group)['tabs']), before)

    def test_list_by_offset_does_not_skip_groups_trimmed_to_fit_the_limit(self):
        for i in range(5):
            self.create(f'Offset {i}', 1)
        single = len(json.dumps([self.raf.run({'op': 'list', 'size': 1})['groups'][0]]).encode())
        with patch('host.raf.LIMIT', single * 2 + 50):
            seen, offset = [], 0
            while offset is not None:
                result = self.raf.run({'op': 'list', 'offset': offset, 'size': 3})
                self.assertLessEqual(len(result['groups']), 2)
                seen += [g['id'] for g in result['groups']]
                offset = result['next_offset']
        self.assertEqual(sorted(seen), sorted(g['id'] for g in self.raf.run({'op': 'list', 'size': 100})['groups']))
        with patch('host.raf.LIMIT', 10), self.assertRaises(ValueError):
            self.raf.run({'op': 'list', 'offset': 0})

    def test_backup_refuses_what_restore_would_refuse(self):
        self.create('Big backup', 1)
        before = sorted(self.raf.path('backups').rglob('*.zip')) if self.raf.path('backups').exists() else []
        files = len(self.raf.backup_files())
        for name, value in (('BACKUP_FILE_LIMIT', files - 1), ('BACKUP_ENTRY_LIMIT', 1), ('BACKUP_BYTES_LIMIT', 1)):
            with self.subTest(limit=name), patch(f'host.raf.{name}', value):
                with self.assertRaises(ValueError):
                    self.raf.run({'op': 'backup', 'reason': 'too-big'})
        after = sorted(self.raf.path('backups').rglob('*.zip')) if self.raf.path('backups').exists() else []
        self.assertEqual(after, before)
        self.assertTrue(self.raf.run({'op': 'backup', 'reason': 'fits'})['file'])

    def test_startup_too_large_for_one_message_sends_groups_through_list(self):
        for i in range(4):
            self.create(f'Startup {i}', 1)
        full = self.raf.run({'op': 'startup'})
        self.assertEqual(len(full['groups']), 4)
        self.assertNotIn('groups_paged', full)
        without = len(json.dumps({**full, 'groups': [], 'groups_paged': True}, ensure_ascii=False).encode())
        with patch('host.raf.LIMIT', without + 10):
            paged = self.raf.run({'op': 'startup'})
        self.assertEqual((paged['groups'], paged['groups_paged'], paged['total']), ([], True, 4))
        with patch('host.raf.LIMIT', 10), self.assertRaises(ValueError):
            self.raf.run({'op': 'startup'})

    def test_edit_reports_a_conflict_when_the_file_changes_after_the_revision_check(self):
        from host import raf as raf_module
        group = self.create('Synced', 2)
        doc = self.document(group)
        path = self.raf.group_path(group['id'])
        outside = path.read_text(encoding='utf-8').replace('Tab 1', 'Edited by sync')
        real = raf_module.update_header
        def sync_writes_meanwhile(*args, **kwargs):
            path.write_text(outside, encoding='utf-8')
            return real(*args, **kwargs)
        with patch('host.raf.update_header', sync_writes_meanwhile), self.assertRaises(ValueError):
            self.raf.run({'op': 'edit', 'id': group['id'], 'expected_revision': doc['fields']['revision'],
                          'expected_summary': doc['summary'], 'fields': {'name': 'Renamed'}})
        self.assertEqual(path.read_text(encoding='utf-8'), outside)

    def test_edit_still_works_on_a_group_file_with_windows_line_endings(self):
        group = self.create('CRLF', 2)
        path = self.raf.group_path(group['id'])
        path.write_bytes(path.read_bytes().replace(b'\n', b'\r\n'))
        doc = self.document(group)
        self.raf.run({'op': 'edit', 'id': group['id'], 'expected_revision': doc['fields']['revision'],
                      'expected_summary': doc['summary'], 'fields': {'name': 'Renamed'}})
        self.assertEqual(self.document(group)['fields']['name'], 'Renamed')

    def test_a_conflicting_shrinking_edit_leaves_no_previous_copy_in_trash(self):
        from host import raf as raf_module
        group = self.create('Shrink', 3)
        doc = self.document(group)
        path = self.raf.group_path(group['id'])
        outside = path.read_text(encoding='utf-8').replace('Tab 1', 'Edited by sync')
        real = raf_module.update_header
        def sync_writes_meanwhile(*args, **kwargs):
            path.write_text(outside, encoding='utf-8')
            return real(*args, **kwargs)
        trash = self.raf.path('trash')
        files = lambda: sorted(p for p in trash.rglob('*') if p.is_file()) if trash.exists() else []
        before = files()
        with patch('host.raf.update_header', sync_writes_meanwhile), self.assertRaises(ValueError):
            self.raf.run({'op': 'edit', 'id': group['id'], 'expected_revision': doc['fields']['revision'],
                          'expected_summary': doc['summary'], 'fields': {},
                          'tabs': doc['tabs'][:1], 'allowed_decrease': 2})
        self.assertEqual(files(), before)
        self.assertEqual(path.read_text(encoding='utf-8'), outside)

    def test_sort_split_merge_and_locked_source(self):
        first = self.create('A', 3)
        second = self.create('B', 1)
        tabs = self.document(first)['tabs']
        dates = {t['id']: t['added'] for t in tabs}
        sorted_ids = [t['id'] for t in reversed(tabs)]
        result = self.plan(self.op('sort_tabs', first, order=sorted_ids))
        self.assertEqual(result['ops'][0]['status'], 'applied')
        self.assertEqual([t['id'] for t in self.document(first)['tabs']], sorted_ids)
        split = self.plan(self.op('split_group', first, topic='Topic', clusters=[
            {'existing': True, 'part': {'order': 1, 'total': 2}},
            {'name': 'Topic 2', 'part': {'order': 2, 'total': 2}, 'tabs': sorted_ids[1:]}]))
        self.assertEqual(split['ops'][0]['status'], 'applied')
        new = next(g for g in self.raf.run({'op': 'list'})['groups'] if g['name'] == 'Topic 2')
        self.assertEqual(new['part'], {'order': 2, 'total': 2})
        for group in (first, new):
            for tab in self.document(group)['tabs']:
                self.assertEqual(tab['added'], dates[tab['id']])
        merge = self.plan({'op': 'merge_groups', 'groups': [second['id'], new['id']],
                           'expected_revision': self.document(second)['fields']['revision']})
        self.assertEqual(merge['ops'][0]['status'], 'applied')
        self.assertIn(new['id'], self.document(second)['fields']['merged_from'])
        self.assertEqual(self.raf.tab_count(), 4)
        self.raf.run({'op': 'edit', 'id': first['id'],
            'expected_revision': self.document(first)['fields']['revision'],
            'expected_summary': self.document(first)['summary'], 'fields': {'locked': True}})
        blocked = self.plan(self.op('move_tab', first,
            tab=self.document(first)['tabs'][0]['id'], target=second['id'],
            expected_revision={first['id']: self.document(first)['fields']['revision'],
                               second['id']: self.document(second)['fields']['revision']}))
        self.assertIn('locked', blocked['ops'][0]['error'])

    def test_example_plan_has_all_operation_types(self):
        example = json.loads((Path(__file__).parent / 'sample-plan.json').read_text(encoding='utf-8'))
        self.assertGreaterEqual(len(example['ops']), 20)
        self.assertEqual({item['op'] for item in example['ops']},
            {'update_group', 'update_tab', 'move_tab', 'sort_tabs',
             'split_group', 'merge_groups', 'new_group', 'move_to_folder',
             'archive', 'cleanup_candidate'})


if __name__ == '__main__':
    unittest.main()
