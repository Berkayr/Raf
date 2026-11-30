"""v1 compatibility and transactional migration using isolated fixtures only."""
import json
import os
import subprocess
import sys
import tempfile
import unittest
import zipfile
from contextlib import contextmanager
from datetime import datetime
from pathlib import Path
from unittest.mock import patch

from host import legacy, migration
from host.raf import Raf, parse, uid


class MigrationTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.base = Path(self.temp.name)
        self.root = self.base / 'data'
        self.root.mkdir()
        self.config = self.base / 'config.json'
        self.config.write_text(json.dumps({'data_root': str(self.root), 'language': 'en'}), encoding='utf-8')
        self.gid, self.tid, self.fid = uid(), uid(), uid()
        self.path = self.fixture(self.gid, self.tid)
        folder = self.root / 'klasorler' / (self.fid + '.md')
        folder.parent.mkdir()
        folder.write_text(json.dumps({'id': self.fid, 'ad': 'Folder', 'ust': None, 'sira': 3, 'sabit': True}), encoding='utf-8')
        (self.root / 'ayarlar.md').write_text(json.dumps({'kopya': 'reddet', 'kopya_baslik': 'koru', 'anlik_dakika': 9}), encoding='utf-8')
        trash = self.root / 'trash' / '2026-01' / 'deleted.md'
        trash.parent.mkdir(parents=True)
        trash.write_bytes(self.path.read_bytes())
        trash.with_suffix('.trash.json').write_text('{"cope_atildi":"2026-01-01T00:00:00+00:00"}', encoding='utf-8')
        self.conflict = self.path.with_name(self.path.stem + '.sync-conflict-20260101.md')
        self.conflict.write_bytes(b'conflict bytes\x00\xff')
        self.unknown = self.root / 'gruplar' / 'unknown.bin'
        self.unknown.write_bytes(bytes(range(256)))
        (self.root / 'unknown.txt').write_bytes(b'unknown\r\n')
        for path in migration.sources(self.root):
            os.utime(path, ns=(1700000000123456789, 1700000000987654321))
        self.original = self.snapshot()

    def fixture(self, gid, tid):
        path = self.root / 'gruplar' / (gid + '--sample.md')
        path.parent.mkdir(parents=True, exist_ok=True)
        header = {'schema': 'raf/v1', 'id': gid, 'ad': 'User sekme name',
                  'not': 'User note islem', 'etiketler': ['kaynak', 'nested/tag'],
                  'renk': 'blue', 'yildiz': True, 'arsiv': True, 'kilit': True,
                  'ai_kilit': True, 'olusturma': '2020-01-02', 'guncelleme': '2020-01-03',
                  'revizyon': 7, 'klasor': self.fid, 'unknown_field': {'x': 'raw'},
                  'durum': 'okunacak'}
        text = '---\n' + '\n'.join(k + ': ' + json.dumps(v, ensure_ascii=False) for k,v in header.items()) + '\n---\n\n# User heading\n'
        text += '- [A \\[title\\]](<https://example.test/a?x=1>) <!-- id=' + tid + ' not="Do not rename sekme= or kind=makale status=okunacak in this note" etiketler=kaynak renk=red tur=makale -->\n'
        text += '  - meta: {"eklendi":"2020-01-01","kaynak":"user","acilma_sayisi":4,"tab_unknown":{"x":3}}\n'
        text += '\n## Manual body\nDo not translate islem or URLs.\n'
        path.write_text(text, encoding='utf-8')
        return path

    def snapshot(self):
        return {p.relative_to(self.root).as_posix(): (p.read_bytes(), p.stat().st_mtime_ns)
                for p in migration.sources(self.root) if 'backups' not in p.relative_to(self.root).parts}

    @contextmanager
    def windows_newlines(self):
        for path in (self.path, self.root / 'trash' / '2026-01' / 'deleted.md'):
            path.write_bytes(path.read_text(encoding='utf-8').replace('\n', '\r\n').encode('utf-8'))
        self.original = self.snapshot()
        path_open = Path.open

        def windows_open(path, mode='r', buffering=-1, encoding=None, errors=None, newline=None):
            if 'b' not in mode and any(flag in mode for flag in 'wax') and newline is None:
                newline = '\r\n'
            return path_open(path, mode, buffering, encoding, errors, newline)

        with patch.object(Path, 'open', windows_open):
            yield

    def test_windows_full_migration_backup_counts_timestamps_and_idempotence(self):
        with self.windows_newlines():
            self.test_full_migration_backup_counts_timestamps_and_idempotence()

    def test_windows_full_migration_backup_can_be_listed_and_restored(self):
        with self.windows_newlines():
            self.test_full_migration_backup_can_be_listed_and_restored()

    def test_windows_concurrent_v1_update_preserves_both_versions(self):
        with self.windows_newlines():
            self.test_concurrent_v1_update_of_existing_group_preserves_both_versions()

    def test_windows_migration_preserves_plan_undo_with_revision_guards(self):
        with self.windows_newlines():
            self.test_migration_preserves_plan_undo_with_revision_guards()

    def test_crlf_markdown_has_same_semantics_as_lf(self):
        text = self.path.read_text(encoding='utf-8')
        for text in (text, legacy.markdown(text)):
            with self.subTest(schema=parse(text)['fields']['schema'], legacy='raf/v1' in text):
                self.assertEqual(parse(text.replace('\n', '\r\n')), parse(text))

    def test_windows_journal_paths_and_stale_revision_guards(self):
        from host.raf import digest
        journal = self.root / 'duzen-gunlugu' / '2026-01' / 'plan.json'
        journal.parent.mkdir(parents=True)
        original = self.path.read_text(encoding='utf-8')
        stale = digest(original + 'concurrent edit')
        entry = {'once': {self.gid: {
            'dosya': self.path.relative_to(self.root).as_posix().replace('/', '\\'),
            'metin': original.replace('User sekme name', 'Earlier name')}},
            'sonra': {self.gid: stale}}
        journal.write_text(json.dumps(entry), encoding='utf-8')
        raf = Raf(self.config)
        relative = 'organize-log/2026-01/plan.json'
        migrated = json.loads((self.root / relative).read_text(encoding='utf-8'))
        self.assertEqual(migrated['before'][self.gid]['file'],
                         'groups/' + self.path.name)
        self.assertEqual(migrated['after'][self.gid], stale)
        with raf.lock():
            pass
        before = self.snapshot()
        with self.assertRaisesRegex(ValueError, 'Revision conflict'):
            raf.run({'op': 'undo_organize', 'journal': relative})
        self.assertEqual(self.snapshot(), before)
        migrated['after'][self.gid] = digest(raf.group_path(self.gid).read_text(encoding='utf-8'))
        (self.root / relative).write_text(json.dumps(migrated), encoding='utf-8')
        self.assertEqual(raf.run({'op': 'undo_organize', 'journal': relative})['undone'], 1)
        self.assertEqual(raf.run({'op': 'read', 'id': self.gid})['fields']['name'], 'Earlier name')

    def test_full_migration_backup_counts_timestamps_and_idempotence(self):
        before = migration.inventory(self.root)
        result = migration.migrate(self.root)
        self.assertEqual({k: result[k] for k in ('group_count','folder_count','tab_count','trash_count')},
                         {'group_count':1,'folder_count':1,'tab_count':1,'trash_count':1})
        migration.verify(before, self.root)
        with zipfile.ZipFile(self.root / result['backup']) as archive:
            self.assertIsNone(archive.testzip())
            self.assertEqual(set(archive.namelist()), set(self.original))
            for name,(content,mtime) in self.original.items():
                self.assertEqual(archive.read(name), content)
                self.assertEqual((self.root / legacy.path_name(name)).stat().st_mtime_ns, mtime)
        old = next((self.root / 'backups').glob('v1-*'))
        for name,(content,_) in self.original.items():
            self.assertEqual((old / name).read_bytes(), content)
        self.assertFalse((self.root / 'gruplar').exists())
        self.assertEqual((self.root / 'groups' / self.conflict.name).read_bytes(), self.original[self.conflict.relative_to(self.root).as_posix()][0])
        self.assertEqual((self.root / 'groups' / 'unknown.bin').read_bytes(), bytes(range(256)))
        self.assertEqual(json.loads((self.root / 'folders' / (self.fid+'.md')).read_text())['schema'], 'raf/v2')
        doc = Raf(self.config).run({'op':'read','id':self.gid})
        self.assertEqual(doc['fields']['name'], 'User sekme name')
        self.assertEqual(doc['fields']['note'], 'User note islem')
        self.assertEqual(doc['fields']['tags'], ['kaynak','nested/tag'])
        self.assertEqual(doc['tabs'][0]['note'], 'Do not rename sekme= or kind=makale status=okunacak in this note')
        self.assertEqual(doc['tabs'][0]['kind'], 'article')
        self.assertIn('## Manual body\nDo not translate islem or URLs.', doc['text'])
        self.assertEqual(Raf(self.config).settings()['duplicates'], 'refuse')
        after = self.snapshot()
        self.assertFalse(migration.migrate(self.root)['migrated'])
        self.assertEqual(self.snapshot(), after)

    def test_dry_run_cli_reports_counts_without_writing(self):
        run = subprocess.run([sys.executable, '-m','host.raf','--config',str(self.config),'migrate','--dry-run'],
                             capture_output=True,text=True,check=True)
        result=json.loads(run.stdout)
        self.assertEqual((result['group_count'],result['folder_count'],result['tab_count'],result['trash_count']), (1,1,1,1))
        self.assertTrue(result['dry_run'])
        self.assertEqual(self.snapshot(), self.original)
        self.assertFalse((self.root/'backups').exists())

    def test_verification_failure_leaves_original_bytes_and_timestamps(self):
        with patch('host.migration.verify',side_effect=ValueError('injected verification failure')):
            with self.assertRaisesRegex(ValueError,'original data is unchanged'):
                migration.migrate(self.root)
        self.assertEqual(self.snapshot(), self.original)
        self.assertTrue((self.root/'gruplar').exists())
        self.assertFalse((self.root/'groups').exists())

    @unittest.skipUnless(os.name == 'posix', 'Requires POSIX permissions')
    def test_automatic_v1_migration_preserves_root_permissions(self):
        self.root.chmod(0o775)
        mode = self.root.stat().st_mode
        raf = Raf(self.config)
        self.assertEqual(self.root.stat().st_mode, mode)
        self.assertEqual(raf.run({'op': 'read', 'id': self.gid})['fields']['schema'], 'raf/v2')
        self.assertFalse(self.path.exists())
        self.assertEqual(len(list((self.root / 'backups').glob('migration-*.zip'))), 1)

    def test_v2_groups_and_one_legacy_settings_file_do_not_trigger_migration(self):
        migration.migrate(self.root)
        old_settings = self.root / 'ayarlar.md'
        old_settings.write_text('{"anlik_dakika": 13}', encoding='utf-8')
        os.utime(old_settings, ns=(1800000000000000000, 1800000000000000000))
        inode = self.root.stat().st_ino
        backups = set((self.root / 'backups').glob('migration-*.zip'))
        raf = Raf(self.config)
        self.assertEqual(self.root.stat().st_ino, inode)
        self.assertEqual(set((self.root / 'backups').glob('migration-*.zip')), backups)
        self.assertEqual(raf.settings()['autosave_minutes'], 9)
        self.assertEqual(raf.run({'op': 'read', 'id': self.gid})['fields']['id'], self.gid)

    def test_manual_migration_preserves_unknown_settings_bytes(self):
        old = self.root / 'ayarlar.md'
        field = b'"future\\u005ffield" : {"ad":"one",\r\n  "name":"t\\u0077o"}'
        original = b'{"anlik_dakika":9,' + field + b',"ad":"unknown setting"}'
        old.write_bytes(original)
        raf = Raf(self.config, auto_migrate=False)
        self.assertEqual(raf.settings()['future_field'], {'ad': 'one', 'name': 'two'})

        self.assertTrue(migration.migrate(self.root)['migrated'])

        current = (self.root / 'settings.md').read_bytes()
        self.assertEqual(raf.settings()['future_field'], {'ad': 'one', 'name': 'two'})
        self.assertEqual(raf.settings()['ad'], 'unknown setting')
        self.assertEqual(json.loads(current)['autosave_minutes'], 9)
        self.assertIn(field, current)
        archive, = self.root.glob('backups/v1-*/ayarlar.md')
        self.assertEqual(archive.read_bytes(), original)
        self.assertFalse(migration.migrate(self.root)['migrated'])

    def test_manual_migration_preserves_unknown_settings_when_merging_files(self):
        old = self.root / 'ayarlar.md'
        current = self.root / 'settings.md'
        old_field = b'"future_old": {"ad": "one", "name":"two"}'
        current_field = b'"future_current" : [\r\n {"ad":"three", "name": "four"} ]'
        old.write_bytes(b'{"ai_modu":"onayli",' + old_field + b'}')
        current.write_bytes(b'{"ai_mode":"free",' + current_field + b'}')

        self.assertTrue(migration.migrate(self.root)['migrated'])

        merged = current.read_bytes()
        self.assertIn(old_field, merged)
        self.assertIn(current_field, merged)
        self.assertEqual(json.loads(merged)['ai_mode'], 'approval')

    def test_legacy_only_settings_are_read_and_carried_into_the_first_save(self):
        raf = Raf(self.config, auto_migrate=False)
        old = self.root / 'ayarlar.md'
        original = b'{"ai_modu":"onayli","anlik_dakika":9}'
        old.write_bytes(original)
        before = raf.run({'op': 'read_settings'})
        self.assertEqual(before['ai_mode'], 'approval')
        self.assertEqual(before['autosave_minutes'], 9)
        with patch.object(raf, 'has_today_backup', return_value=True):
            result = raf.run({'op': 'write_settings', 'settings': {'open_limit': 42}})
        self.assertEqual(result, {**before, 'open_limit': 42})
        self.assertEqual(result, raf.run({'op': 'read_settings'}))
        self.assertEqual(old.read_bytes(), original)

    def test_read_settings_uses_only_the_current_file_and_logs_legacy_once(self):
        raf = Raf(self.config, auto_migrate=False)
        old = self.root / 'ayarlar.md'
        current = self.root / 'settings.md'
        current.write_bytes(b'{"ai_mode":"approval"}')
        original = b'{"ai_mode":"free","anlik_dakika":9}'
        old.write_bytes(original)
        later = current.stat().st_mtime_ns + 10_000_000_000
        os.utime(old, ns=(later, later))
        with self.assertLogs('host.raf', level='WARNING') as logs:
            for _ in range(2):
                result = raf.run({'op': 'read_settings'})
                self.assertEqual(result['ai_mode'], 'approval')
                self.assertEqual(result['autosave_minutes'], 15)
        self.assertEqual(len(logs.output), 1)
        self.assertIn(old.name, logs.output[0])
        self.assertEqual(old.read_bytes(), original)
        self.assertEqual(old.stat().st_mtime_ns, later)
        current.write_bytes(b'{"ai_mode":"free"}')
        old.write_bytes(b'{"ai_mode":"approval"}')
        with self.assertNoLogs('host.raf', level='WARNING'):
            self.assertEqual(raf.run({'op': 'read_settings'})['ai_mode'], 'free')

    def test_v2_settings_alone_prevent_automatic_migration(self):
        settings = self.root / 'settings.md'
        inode = self.root.stat().st_ino
        for values in ({'schema': 'raf/v2', 'anlik_dakika': 13},
                       {'autosave_minutes': 13, 'future_field': {'ad': 'one', 'name': 'two'}}):
            with self.subTest(values=values):
                settings.write_text(json.dumps(values), encoding='utf-8')
                raf = Raf(self.config)
                self.assertEqual(self.root.stat().st_ino, inode)
                self.assertFalse((self.root / 'backups').exists())
                self.assertEqual(raf.settings()['autosave_minutes'], 13)
                self.assertEqual(raf.run({'op': 'read', 'id': self.gid})['fields']['id'], self.gid)

    def test_automatic_migration_keeps_legacy_settings_inactive_when_both_exist(self):
        current = self.root / 'settings.md'
        old = self.root / 'ayarlar.md'
        current.write_bytes(b'{"schema":"raf/v1","ai_mode":"approval"}')
        original = b'{"ai_mode":"free","anlik_dakika":9}'
        old.write_bytes(original)
        later = current.stat().st_mtime_ns + 10_000_000_000
        os.utime(old, ns=(later, later))
        raf = Raf(self.config)
        settings = raf.run({'op': 'read_settings'})
        self.assertEqual(settings['schema'], 'raf/v2')
        self.assertEqual(settings['ai_mode'], 'approval')
        self.assertEqual(settings['autosave_minutes'], 15)
        self.assertEqual(old.read_bytes(), original)
        self.assertEqual(old.stat().st_mtime_ns, later)

    def test_incomplete_json_is_logged_and_does_not_prevent_opening(self):
        broken_files = ('settings.md', f'folders/{uid()}.json',
                        'suggestions/2026-01/incoming.json', 'organize-log/2026-01/incoming.json')
        for relative in broken_files:
            path = self.root / relative
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text('{"incomplete":', encoding='utf-8')
        inode = self.root.stat().st_ino
        with self.assertLogs('host.migration', level='WARNING') as logs:
            raf = Raf(self.config)
        for relative in broken_files:
            self.assertTrue(any(str(self.root / relative) in line for line in logs.output), relative)
        self.assertEqual(self.root.stat().st_ino, inode)
        self.assertFalse((self.root / 'backups').exists())
        with self.assertLogs(level='WARNING'):
            settings = raf.settings()
            self.assertEqual(settings['autosave_minutes'], 15)
            self.assertEqual(settings['ai_mode'], 'approval')
            self.assertEqual(len(raf.run({'op': 'list_folders'})['folders']), 1)
            self.assertEqual(raf.run({'op': 'list_suggestions'})['suggestions'], [])
            self.assertEqual(raf.run({'op': 'organize_journals'})['journals'], [])

    def test_corrupt_settings_block_writes_and_keep_ai_in_approval_mode(self):
        raf = Raf(self.config, auto_migrate=False)
        path = self.root / 'settings.md'
        broken = b'{"ai_mode":"approval",\r\n'
        path.write_bytes(broken)
        with self.assertLogs(level='WARNING') as logs:
            self.assertEqual(raf.run({'op': 'read_settings'})['ai_mode'], 'approval')
            proposal = raf.run({'op': 'organize', 'author': 'ai', 'plan': {'ops': []}})
        self.assertTrue((self.root / proposal['suggestion']).is_file())
        self.assertIn('settings.md', '\n'.join(logs.output))
        with patch('host.raf.datetime', wraps=datetime) as clock:
            clock.now.return_value = datetime(2026, 1, 2, 3, 4, 5)
            for count, data in ((50, broken), (7, broken + b'\xff')):
                path.write_bytes(data)
                with self.subTest(autosave_count=count):
                    with self.assertRaisesRegex(ValueError, r'settings\.md.*settings\.md\.corrupt-'):
                        raf.run({'op': 'write_settings', 'settings': {'autosave_count': count}})
                    self.assertEqual(path.read_bytes(), data)
        copies = sorted(self.root.glob('settings.md.corrupt-*'))
        self.assertEqual([copy.name for copy in copies], [
            'settings.md.corrupt-20260102-030405', 'settings.md.corrupt-20260102-030406',
        ])
        self.assertEqual([copy.read_bytes() for copy in copies], [broken, broken + b'\xff'])

    def test_corrupt_settings_copy_denied_preserves_original(self):
        raf = Raf(self.config, auto_migrate=False)
        path = self.root / 'settings.md'
        original = b'{"ai_mode":\r\n'
        path.write_bytes(original)
        open_file = os.open

        def deny_copy(candidate, *args, **kwargs):
            if Path(candidate).name.startswith('settings.md.corrupt-'):
                raise PermissionError('access denied')
            return open_file(candidate, *args, **kwargs)

        with patch('host.raf.os.open', side_effect=deny_copy):
            with self.assertRaisesRegex(ValueError, r'settings\.md.*access denied'):
                raf.run({'op': 'write_settings', 'settings': {'ai_mode': 'free'}})
        self.assertEqual(path.read_bytes(), original)
        self.assertEqual(list(self.root.glob('settings.md.corrupt-*')), [])
        with self.assertLogs(level='WARNING'):
            self.assertEqual(raf.run({'op': 'read_settings'})['ai_mode'], 'approval')

    def test_unreadable_settings_preserve_original_and_block_writes(self):
        raf = Raf(self.config, auto_migrate=False)
        path = self.root / 'settings.md'
        original = b'{"ai_mode":"approval"}'
        path.write_bytes(original)
        read_bytes = raf.read_library_bytes

        def deny_settings_read(candidate):
            if candidate == path:
                raise PermissionError('denied')
            return read_bytes(candidate)

        with patch.object(raf, 'read_library_bytes', side_effect=deny_settings_read):
            with self.assertLogs(level='WARNING'):
                self.assertEqual(raf.run({'op': 'read_settings'})['ai_mode'], 'approval')
            with self.assertRaisesRegex(ValueError, r'settings\.md.*denied'):
                raf.run({'op': 'write_settings', 'settings': {'ai_mode': 'free'}})
        self.assertEqual(path.read_bytes(), original)
        self.assertEqual(list(self.root.glob('settings.md.corrupt-*')), [])

    def test_write_settings_rechecks_after_noop_and_backup_guards(self):
        raf = Raf(self.config, auto_migrate=False)
        path = self.root / 'settings.md'
        path.write_bytes(b'{"ai_mode":"free"}')
        broken = b'{"ai_mode":'

        def corrupt_during_backup_check():
            path.write_bytes(broken)
            return True

        with patch.object(raf, 'has_today_backup', side_effect=corrupt_during_backup_check):
            with self.assertRaisesRegex(ValueError, r'settings\.md'):
                raf.run({'op': 'write_settings', 'settings': {'autosave_count': 7}})
        self.assertEqual(path.read_bytes(), broken)
        copies = list(self.root.glob('settings.md.corrupt-*'))
        self.assertEqual([copy.read_bytes() for copy in copies], [broken])
        with self.assertLogs(level='WARNING'):
            self.assertEqual(raf.run({'op': 'read_settings'})['ai_mode'], 'approval')

    def test_write_settings_preserves_sync_changes_during_temp_write(self):
        raf = Raf(self.config, auto_migrate=False)
        path = self.root / 'settings.md'
        legacy_path = self.root / 'ayarlar.md'
        original = b'{"ai_mode":"free","autosave_count":8}'
        for changed, incoming, expected_count in (
            (path, b'{"ai_mode":\r\n', None),
            (path, b'{"ai_mode":"free","autosave_count":9}', 9),
            (legacy_path, b'{"anlik_dakika":13}', 8),
            (legacy_path, b'{"anlik_dakika":', 8),
            (path, None, 50),
        ):
            with self.subTest(file=changed.name, incoming=incoming):
                corrupt = expected_count is None
                path.write_bytes(original)
                legacy_path.unlink(missing_ok=True)
                before = path.stat()
                sync_pending = True
                fsync = os.fsync

                def sync_during_fsync(fd):
                    nonlocal sync_pending
                    fsync(fd)
                    if sync_pending:
                        sync_pending = False
                        if incoming is None:
                            changed.unlink()
                        else:
                            changed.write_bytes(incoming)
                            os.utime(changed, ns=(before.st_atime_ns, before.st_mtime_ns))

                with patch.object(raf, 'has_today_backup', return_value=True):
                    with patch('host.raf.os.fsync', side_effect=sync_during_fsync):
                        request = {'op': 'write_settings', 'settings': {'open_limit': 42}}
                        if corrupt:
                            with self.assertRaisesRegex(ValueError, rf'{changed.stem}\.md'):
                                raf.run(request)
                        else:
                            result = raf.run(request)
                if corrupt:
                    self.assertEqual(changed.read_bytes(), incoming)
                    if changed == legacy_path:
                        self.assertEqual(path.read_bytes(), original)
                else:
                    self.assertEqual(result, raf.run({'op': 'read_settings'}))
                    self.assertEqual(result['open_limit'], 42)
                    self.assertEqual(result['autosave_count'], expected_count)
                    if changed == legacy_path:
                        self.assertEqual(result['autosave_minutes'], 15)
                        self.assertEqual(legacy_path.read_bytes(), incoming)
                    self.assertEqual(list(self.root.glob('*.conflict-*')), [])
                copies = list(self.root.glob(changed.name + '.corrupt-*'))
                self.assertEqual([copy.read_bytes() for copy in copies], [incoming] if corrupt else [])
                self.assertEqual(list(self.root.glob('.raf-*')), [])
                if corrupt:
                    with self.assertLogs(level='WARNING'):
                        self.assertEqual(raf.run({'op': 'read_settings'})['ai_mode'], 'approval')
                    copies[0].unlink()

    def test_write_settings_preserves_sync_changes_at_target_rename(self):
        raf = Raf(self.config, auto_migrate=False)
        path = self.root / 'settings.md'
        original = b'{"ai_mode":"free"}'
        replace = os.replace
        for incoming in (b'{"ai_mode":"approval"}', b'{"ai_mode":\r\n'):
            with self.subTest(incoming=incoming):
                path.write_bytes(original)
                sync_pending = True

                def sync_at_rename(source, target):
                    nonlocal sync_pending
                    if sync_pending and path in (source, target):
                        sync_pending = False
                        path.write_bytes(incoming)
                    return replace(source, target)

                with patch.object(raf, 'has_today_backup', return_value=True):
                    with patch('host.raf.os.replace', side_effect=sync_at_rename):
                        request = {'op': 'write_settings', 'settings': {'open_limit': 42}}
                        if incoming.endswith(b'}'):
                            result = raf.run(request)
                            self.assertEqual(result['open_limit'], 42)
                            self.assertEqual(result['ai_mode'], 'approval')
                        else:
                            with self.assertRaisesRegex(ValueError, r'settings\.md'):
                                raf.run(request)
                self.assertFalse(sync_pending)
                copies = list(self.root.glob('settings.md.corrupt-*'))
                if incoming.endswith(b'}'):
                    self.assertEqual(copies, [])
                    self.assertEqual(raf.run({'op': 'read_settings'})['ai_mode'], 'approval')
                else:
                    self.assertEqual(path.read_bytes(), incoming)
                    self.assertEqual([copy.read_bytes() for copy in copies], [incoming])
                    with self.assertLogs(level='WARNING'):
                        self.assertEqual(raf.run({'op': 'read_settings'})['ai_mode'], 'approval')

    def test_write_settings_preserves_sync_file_created_at_publication(self):
        raf = Raf(self.config, auto_migrate=False)
        path = self.root / 'settings.md'
        original = b'{"ai_mode":"free"}'
        path.write_bytes(original)
        incoming = b'{"ai_mode":"approval"}'
        publish = raf.publish_settings_file

        def sync_at_publication(source, target):
            if target == path and not path.exists():
                path.write_bytes(incoming)
            return publish(source, target)

        with patch.object(raf, 'has_today_backup', return_value=True):
            with patch.object(raf, 'publish_settings_file', side_effect=sync_at_publication):
                with self.assertRaisesRegex(ValueError, r'settings\.md'):
                    raf.run({'op': 'write_settings', 'settings': {'open_limit': 42}})
        self.assertEqual(path.read_bytes(), incoming)
        self.assertEqual(raf.run({'op': 'read_settings'})['ai_mode'], 'approval')
        conflict, = self.root.glob('settings.sync-conflict-*.md')
        self.assertEqual(conflict.read_bytes(), original)

    def test_write_settings_merges_only_changed_keys_and_archives_overlap(self):
        raf = Raf(self.config, auto_migrate=False)
        path = self.root / 'settings.md'
        path.write_bytes(b'{"ai_mode":"approval","open_limit":20,"autosave_count":8}')
        incoming = b'{"ai_mode":"approval","open_limit":11,"autosave_count":9,"future_key":"external"}\r\n'

        def sync_during_backup_check():
            path.write_bytes(incoming)
            return True

        with patch.object(raf, 'has_today_backup', side_effect=sync_during_backup_check):
            result = raf.run({'op': 'write_settings', 'settings': {
                'ai_mode': 'free', 'open_limit': 16, 'autosave_count': 8, 'show_tab_date': False,
            }})
        self.assertEqual(result, raf.run({'op': 'read_settings'}))
        self.assertEqual(result['ai_mode'], 'approval')
        self.assertEqual(result['open_limit'], 11)
        self.assertEqual(result['autosave_count'], 9)
        self.assertEqual(result['future_key'], 'external')
        self.assertFalse(result['show_tab_date'])
        copies = list(self.root.glob('settings.md.conflict-*'))
        self.assertEqual(len(copies), 2)
        external, = [copy for copy in copies if not copy.name.endswith('-raf')]
        requested, = [copy for copy in copies if copy.name.endswith('-raf')]
        self.assertEqual(external.read_bytes(), incoming)
        saved_request = json.loads(requested.read_bytes())
        self.assertEqual(saved_request['open_limit'], 16)
        self.assertFalse(saved_request['show_tab_date'])

    def test_write_settings_retains_raf_approval_when_external_mode_stays_free(self):
        raf = Raf(self.config, auto_migrate=False)
        path = self.root / 'settings.md'
        path.write_bytes(b'{"ai_mode":"free","open_limit":20}')

        def sync_during_backup_check():
            path.write_bytes(b'{"ai_mode":"free","open_limit":11}')
            return True

        with patch.object(raf, 'has_today_backup', side_effect=sync_during_backup_check):
            result = raf.run({'op': 'write_settings', 'settings': {'ai_mode': 'approval'}})
        self.assertEqual(result, raf.run({'op': 'read_settings'}))
        self.assertEqual(result['ai_mode'], 'approval')
        self.assertEqual(result['open_limit'], 11)
        self.assertEqual(list(self.root.glob('settings.md.conflict-*')), [])

    def test_write_settings_can_set_free_without_an_external_edit(self):
        raf = Raf(self.config, auto_migrate=False)
        (self.root / 'settings.md').write_bytes(b'{"ai_mode":"approval"}')
        with patch.object(raf, 'has_today_backup', return_value=True):
            result = raf.run({'op': 'write_settings', 'settings': {'ai_mode': 'free'}})
        self.assertEqual(result['ai_mode'], 'free')
        self.assertEqual(result, raf.run({'op': 'read_settings'}))

    def test_write_settings_keeps_base_approval_when_both_concurrent_edits_set_free(self):
        raf = Raf(self.config, auto_migrate=False)
        path = self.root / 'settings.md'
        path.write_bytes(b'{"ai_mode":"approval"}')

        def sync_during_backup_check():
            path.write_bytes(b'{"ai_mode":"free","open_limit":20}')
            return True

        with patch.object(raf, 'has_today_backup', side_effect=sync_during_backup_check):
            result = raf.run({'op': 'write_settings', 'settings': {'ai_mode': 'free'}})
        self.assertEqual(result['ai_mode'], 'approval')
        self.assertEqual(result['open_limit'], 20)
        self.assertEqual(result, raf.run({'op': 'read_settings'}))

    def test_first_settings_save_merges_legacy_edit_at_publication(self):
        raf = Raf(self.config, auto_migrate=False)
        path = self.root / 'settings.md'
        old = self.root / 'ayarlar.md'
        old.write_bytes(b'{"ai_mode":"free"}')
        incoming = b'{"ai_mode":"approval","anlik_dakika":13}'
        publish = raf.publish_settings_file
        published = []

        def sync_at_publication(source, target):
            if target == path and not published:
                self.assertFalse(path.exists())
                old.write_bytes(incoming)
            publish(source, target)
            if target == path:
                published.append(json.loads(path.read_bytes()))

        with patch.object(raf, 'has_today_backup', return_value=True), patch.object(
            raf, 'publish_settings_file', side_effect=sync_at_publication,
        ):
            result = raf.run({'op': 'write_settings', 'settings': {'autosave_count': 25}})
        self.assertEqual(result['ai_mode'], 'approval')
        self.assertEqual(result['autosave_count'], 25)
        self.assertEqual(result['autosave_minutes'], 13)
        self.assertEqual(published, [result])
        self.assertEqual(result, raf.run({'op': 'read_settings'}))
        self.assertEqual(old.read_bytes(), incoming)

    def test_write_settings_ignores_a_newer_legacy_file_after_publication(self):
        raf = Raf(self.config, auto_migrate=False)
        path = self.root / 'settings.md'
        old = self.root / 'ayarlar.md'
        path.write_bytes(b'{"ai_mode":"approval"}')
        incoming = b'{"ai_mode":"free"}'
        publish = raf.publish_settings_file

        def sync_after_publication(source, target):
            publish(source, target)
            if target == path:
                old.write_bytes(incoming)
                later = path.stat().st_mtime_ns + 10_000_000_000
                os.utime(old, ns=(later, later))

        with patch.object(raf, 'has_today_backup', return_value=True), patch.object(
            raf, 'publish_settings_file', side_effect=sync_after_publication,
        ):
            result = raf.run({'op': 'write_settings', 'settings': {'autosave_count': 25}})
        self.assertEqual(result['ai_mode'], 'approval')
        self.assertEqual(result['autosave_count'], 25)
        self.assertEqual(result, raf.run({'op': 'read_settings'}))
        self.assertEqual(old.read_bytes(), incoming)
        self.assertGreater(old.stat().st_mtime_ns, path.stat().st_mtime_ns)

    def test_write_settings_backs_up_inactive_legacy_bytes_without_validating_them(self):
        raf = Raf(self.config, auto_migrate=False)
        (self.root / 'settings.md').write_bytes(b'{"ai_mode":"approval"}')
        old = self.root / 'ayarlar.md'
        original = b'{"ai_mode":'
        old.write_bytes(original)

        result = raf.run({'op': 'write_settings', 'settings': {'autosave_count': 25}})

        self.assertEqual(result, raf.run({'op': 'read_settings'}))
        self.assertEqual(result['ai_mode'], 'approval')
        self.assertEqual(result['autosave_count'], 25)
        self.assertEqual(old.read_bytes(), original)
        backup, = (self.root / 'backups').glob('*/*--daily.zip')
        with zipfile.ZipFile(backup) as archive:
            self.assertEqual(archive.read(old.name), original)

    @unittest.skipIf(os.name == 'nt', 'An open Windows file can block the initial rename')
    def test_write_settings_preserves_changes_to_open_displaced_file(self):
        raf = Raf(self.config, auto_migrate=False)
        path = self.root / 'settings.md'
        path.write_bytes(b'{"ai_mode":"free"}')
        incoming = b'{"ai_mode":"approval","open_limit":37}\r\n'
        publish = raf.publish_settings_file

        with path.open('r+b') as editor:
            def save_from_open_editor(source, target):
                publish(source, target)
                if target == path:
                    editor.write(incoming)
                    editor.truncate()
                    editor.flush()

            with patch.object(raf, 'has_today_backup', return_value=True), patch.object(
                raf, 'publish_settings_file', side_effect=save_from_open_editor
            ):
                with self.assertLogs('host.raf', level='WARNING') as log:
                    raf.run({'op': 'write_settings', 'settings': {'autosave_count': 25}})
                    conflicts = list(self.root.glob('settings.md.conflict-*'))
                    self.assertEqual([copy.read_bytes() for copy in conflicts], [incoming])

        self.assertIn(conflicts[0].name, '\n'.join(log.output))
        active = raf.run({'op': 'read_settings'})
        self.assertEqual(active['autosave_count'], 25)
        self.assertEqual(active['ai_mode'], 'approval')
        self.assertEqual(active['open_limit'], 37)
        self.assertFalse(raf.settings_pending.exists())

    @unittest.skipIf(os.name == 'nt', 'An open Windows file can block the initial rename')
    def test_write_settings_checks_displaced_file_again_before_unlinking(self):
        raf = Raf(self.config, auto_migrate=False)
        path = self.root / 'settings.md'
        path.write_bytes(b'{"ai_mode":"free","open_limit":20}')
        incoming = b'{"ai_mode":"approval","open_limit":12}'
        read = raf.read_library_bytes
        written = False

        with path.open('r+b') as editor:
            def read_before_late_edit(source):
                nonlocal written
                data = read(source)
                if not written and source == raf.settings_pending and path.exists():
                    editor.write(incoming)
                    editor.truncate()
                    editor.flush()
                    written = True
                return data

            with patch.object(raf, 'has_today_backup', return_value=True), patch.object(
                raf, 'read_library_bytes', side_effect=read_before_late_edit,
            ):
                active = raf.run({'op': 'write_settings', 'settings': {'open_limit': 16}})
        self.assertTrue(written)
        self.assertEqual(active, raf.run({'op': 'read_settings'}))
        self.assertEqual(active['open_limit'], 12)
        self.assertEqual(active['ai_mode'], 'approval')
        copies = list(self.root.glob('settings.md.conflict-*'))
        self.assertEqual(len(copies), 2)
        self.assertIn(incoming, [copy.read_bytes() for copy in copies])
        requested, = self.root.glob('settings.md.conflict-*-raf')
        self.assertEqual(json.loads(requested.read_bytes())['open_limit'], 16)

    @unittest.skipIf(os.name == 'nt', 'An open Windows file can block the initial rename')
    def test_write_settings_preserves_last_valid_values_after_a_late_corrupt_edit(self):
        raf = Raf(self.config, auto_migrate=False)
        path = self.root / 'settings.md'
        path.write_bytes(b'{"ai_mode":"free","open_limit":20}')
        incoming = b'{"ai_mode":'
        publish = raf.publish_settings_file
        with path.open('r+b') as editor:
            def corrupt_after_publication(source, target):
                publish(source, target)
                if target == path:
                    editor.write(incoming)
                    editor.truncate()
                    editor.flush()

            with patch.object(raf, 'has_today_backup', return_value=True), patch.object(
                raf, 'publish_settings_file', side_effect=corrupt_after_publication,
            ), self.assertLogs('host.raf', level='WARNING'):
                result = raf.run({'op': 'write_settings', 'settings': {'autosave_count': 25}})
        self.assertEqual(result, raf.run({'op': 'read_settings'}))
        self.assertEqual(result['open_limit'], 20)
        self.assertEqual(result['autosave_count'], 25)
        self.assertEqual(result['ai_mode'], 'approval')
        conflict, = self.root.glob('settings.md.conflict-*')
        self.assertEqual(conflict.read_bytes(), incoming)

    def test_restart_recovers_interrupted_settings_save_without_replacing_sync_file(self):
        path = self.root / 'settings.md'
        saved = self.root / '.raf-settings-pending'
        original = b'{"ai_mode":"approval"}'
        incoming = b'{"ai_mode":"approval","open_limit":42}'
        for current in (None, incoming):
            with self.subTest(current=current):
                path.unlink(missing_ok=True)
                saved.write_bytes(original)
                if current is not None:
                    path.write_bytes(current)
                raf = Raf(self.config, auto_migrate=False)
                self.assertFalse(saved.exists())
                self.assertEqual(path.read_bytes(), original if current is None else current)
                self.assertEqual(raf.run({'op': 'read_settings'})['ai_mode'], 'approval')
                copies = list(self.root.glob('settings.sync-conflict-*.md'))
                self.assertEqual([copy.read_bytes() for copy in copies], [original] if current else [])

    @unittest.skipIf(os.name == 'nt', 'Windows publishes settings with no-overwrite rename')
    def test_write_settings_preserves_original_when_hard_links_are_unsupported(self):
        raf = Raf(self.config, auto_migrate=False)
        path = self.root / 'settings.md'
        original = b'{"ai_mode":"approval"}'
        path.write_bytes(original)
        with patch.object(raf, 'has_today_backup', return_value=True):
            with patch('host.raf.os.link', side_effect=OSError('hard links are unavailable')):
                with self.assertRaisesRegex(ValueError, r'settings\.md.*hard links are unavailable'):
                    raf.run({'op': 'write_settings', 'settings': {'open_limit': 42}})
        self.assertEqual(path.read_bytes(), original)
        self.assertEqual(list(self.root.glob('.raf-*')), [])

    def test_corrupt_folder_and_suggestion_writes_report_the_record(self):
        raf = Raf(self.config, auto_migrate=False)
        folder = self.root / 'folders' / (self.fid + '.md')
        suggestion = self.root / 'suggestions' / 'incoming.json'
        for path, request in (
            (folder, {'op': 'edit_folder', 'id': self.fid, 'name': 'Renamed'}),
            (suggestion, {'op': 'accept_suggestion', 'file': 'suggestions/incoming.json'}),
        ):
            with self.subTest(path=path.name), patch.object(raf, 'backup'):
                path.parent.mkdir(exist_ok=True)
                path.write_bytes(b'[]')
                with self.assertRaisesRegex(ValueError, path.name):
                    raf.run(request)
                self.assertEqual(path.read_bytes(), b'[]')

    def test_corrupt_backup_json_names_the_archive_member(self):
        raf = Raf(self.config, auto_migrate=False)
        path = self.root / 'backups' / 'broken.zip'
        path.parent.mkdir()
        with zipfile.ZipFile(path, 'w') as archive:
            archive.writestr('settings.md', b'{"half":')
        with self.assertRaisesRegex(ValueError, r'settings\.md'):
            raf.run({'op': 'restore_backup', 'file': 'backups/broken.zip'})
        self.assertFalse(raf.restore_pending.exists())

    def test_startup_preserves_unjournaled_migration_siblings(self):
        migration.migrate(self.root)
        orphan = self.base / '.data-v2-orphan'
        orphan.mkdir()
        matching = orphan / 'notes.md'
        matching.write_bytes(b'user Markdown')
        user = self.base / 'data-v2-user'
        user.mkdir()
        sentinel = user / 'keep.txt'
        sentinel.write_bytes(b'user data')
        other = self.base / '.database-v2-other'
        other.mkdir()
        link = self.base / '.data-v2-link'
        try:
            link.symlink_to(user, target_is_directory=True)
        except (OSError, NotImplementedError):
            link = None
        Raf(self.config)
        self.assertEqual(matching.read_bytes(), b'user Markdown')
        self.assertEqual(sentinel.read_bytes(), b'user data')
        self.assertTrue(other.is_dir())
        if link is not None:
            self.assertTrue(link.is_symlink())
        self.assertTrue((self.root / 'groups' / self.path.name).is_file())

    def test_startup_never_partially_deletes_unjournaled_sibling_on_windows(self):
        migration.migrate(self.root)
        active = self.root / 'groups' / self.path.name
        original = active.read_bytes()
        blocked = self.base / '.data-v2-blocked'
        other = self.base / '.data-v2-other'
        for stage in (blocked, other):
            stage.mkdir()
            (stage / 'copy.md').write_bytes(original)
        writable = blocked / 'notes.md'
        remove_tree = migration.shutil.rmtree

        for winerror in (32, 5):
            with self.subTest(winerror=winerror):
                writable.write_bytes(b'user Markdown')

                def deny_removal(path):
                    if path == blocked:
                        writable.unlink()
                        error = PermissionError('simulated Windows removal failure')
                        error.winerror = winerror
                        raise error
                    return remove_tree(path)

                with patch('host.migration.shutil.rmtree', side_effect=deny_removal) as remove:
                    Raf(self.config)
                remove.assert_not_called()
                self.assertEqual(writable.read_bytes(), b'user Markdown')
                self.assertEqual((blocked / 'copy.md').read_bytes(), original)
                self.assertEqual((other / 'copy.md').read_bytes(), original)
                self.assertEqual(active.read_bytes(), original)

        Raf(self.config)
        self.assertEqual(writable.read_bytes(), b'user Markdown')
        self.assertEqual(active.read_bytes(), original)

    def test_startup_preserves_reused_stage_from_stale_migration_journal(self):
        migration.migrate(self.root)
        stamp = '20260101T000000000000-1234abcd'
        stage = self.base / '.data-v2-reused'
        stage.mkdir()
        notes = stage / 'notes.md'
        notes.write_bytes(b'user Markdown')
        backup = self.root / 'backups' / f'migration-{stamp}.zip'
        backup.write_bytes(b'replacement archive')
        journal = self.base / '.data-raf-migration.json'
        journal.write_text(json.dumps({'old': f'.data-v1-{stamp}', 'stage': stage.name,
                                       'archive': f'v1-{stamp}'}), encoding='utf-8')

        raf = Raf(self.config)
        self.assertEqual(raf.run({'op': 'read', 'id': self.gid})['fields']['id'], self.gid)
        self.assertEqual(notes.read_bytes(), b'user Markdown')
        self.assertEqual(backup.read_bytes(), b'replacement archive')
        self.assertFalse(journal.exists())

    def test_migration_detection_skips_unreadable_markdown(self):
        root = self.base / 'scan'
        groups = root / 'groups'
        groups.mkdir(parents=True)
        first = groups / 'unreadable.md'
        second = groups / 'convert.md'
        first.touch()
        second.write_text('---\nschema: "raf/v1"\n---\n', encoding='utf-8')
        read_text, rglob = Path.read_text, Path.rglob

        def read(path, *args, **kwargs):
            if path == first:
                raise FileNotFoundError(path)
            return read_text(path, *args, **kwargs)

        def scan(path, pattern):
            return iter((first, second)) if path == groups else rglob(path, pattern)

        with patch.object(Path, 'read_text', read), patch.object(Path, 'rglob', scan):
            self.assertTrue(migration.needs_migration(root))

    def test_backup_failure_leaves_original(self):
        with patch('host.migration.zipfile.ZipFile',side_effect=OSError('injected backup failure')):
            with self.assertRaisesRegex(ValueError,'backup failure'):
                migration.migrate(self.root)
        self.assertEqual(self.snapshot(), self.original)

    @unittest.skipUnless(os.name == 'posix', 'Requires POSIX permissions')
    def test_migration_zip_is_private_before_and_after_publication(self):
        create_archive = zipfile.ZipFile
        modes = []

        def record_mode(file, mode='r', **kwargs):
            archive = create_archive(file, mode, **kwargs)
            if mode in ('w', 'x'):
                info = os.fstat(file.fileno()) if hasattr(file, 'fileno') else Path(file).stat()
                modes.append(info.st_mode & 0o777)
            return archive

        previous = os.umask(0o022)
        try:
            with patch('host.migration.zipfile.ZipFile', side_effect=record_mode):
                result = migration.migrate(self.root)
        finally:
            os.umask(previous)
        self.assertEqual(modes, [0o600])
        self.assertEqual((self.root / result['backup']).stat().st_mode & 0o777, 0o600)

    @unittest.skipUnless(os.name == 'posix', 'Symlink creation needs POSIX permissions')
    def test_migration_preserves_unrelated_state_sidecar(self):
        outside = self.base / 'outside'
        outside.write_bytes(b'Unrelated fixture')
        mtime = outside.stat().st_mtime_ns
        sidecar = self.base / '.data-raf-migration.tmp'
        sidecar.symlink_to(outside)
        self.assertTrue(migration.migrate(self.root)['migrated'])
        self.assertTrue(sidecar.is_symlink())
        self.assertEqual(outside.read_bytes(), b'Unrelated fixture')
        self.assertEqual(outside.stat().st_mtime_ns, mtime)

    def test_failed_swap_rolls_back(self):
        replace=os.replace
        for failing_call in (1,2,3,4):
            calls=[]
            def fail(source,target):
                calls.append((source,target))
                if len(calls)==failing_call:raise OSError('injected rename failure')
                return replace(source,target)
            with patch('host.migration.os.replace',side_effect=fail):
                with self.assertRaisesRegex(ValueError,'rename failure'):
                    migration.migrate(self.root)
            self.assertEqual(self.snapshot(),self.original)

    def test_failed_archive_rename_preserves_markdown_written_to_active_root(self):
        replace = os.replace
        incoming = b'Markdown synced after activation\r\n'

        def deny_archive(source, target):
            if Path(target).parent == self.root / 'backups' and Path(target).name.startswith('v1-'):
                (self.root / 'late.md').write_bytes(incoming)
                error = PermissionError('simulated Windows sharing violation')
                error.winerror = 32
                raise error
            return replace(source, target)

        with patch('host.migration.os.replace', side_effect=deny_archive):
            with self.assertRaisesRegex(ValueError, 'sharing violation'):
                migration.migrate(self.root)
        self.assertEqual(self.snapshot(), self.original)
        stage, = self.base.glob('.data-v2-*')
        self.assertEqual((stage / 'late.md').read_bytes(), incoming)
        raf = Raf(self.config)
        self.assertEqual(raf.run({'op': 'read', 'id': self.gid})['fields']['id'], self.gid)
        self.assertEqual((stage / 'late.md').read_bytes(), incoming)

    def test_v1_read_layer_and_new_arrival_after_migration(self):
        raf=Raf(self.config,auto_migrate=False)
        self.assertEqual(raf.run({'op':'read','id':self.gid})['tabs'][0]['url'],'https://example.test/a?x=1')
        self.assertEqual(raf.run({'op':'list_folders'})['folders'][0]['name'],'Folder')
        self.assertEqual(raf.settings()['autosave_minutes'],9)
        migration.migrate(self.root)
        gid,tid=uid(),uid()
        self.fixture(gid,tid)
        self.assertEqual(len(Raf(self.config,auto_migrate=False).files()),2)
        restarted=Raf(self.config)
        self.assertEqual(len(restarted.files()),2)
        self.assertEqual(restarted.run({'op':'read','id':gid})['fields']['schema'],'raf/v2')
        self.assertTrue((self.root/'gruplar').exists())
        run = subprocess.run([sys.executable, '-m', 'host.raf', '--config', str(self.config), 'migrate'],
                             capture_output=True, text=True, check=True)
        self.assertTrue(json.loads(run.stdout)['migrated'])
        self.assertFalse((self.root/'gruplar').exists())

    def test_concurrent_v1_update_of_existing_group_preserves_both_versions(self):
        migration.migrate(self.root)
        original = self.root / 'groups' / self.path.name
        original_bytes = original.read_bytes()
        old_conflict = original.with_name(self.conflict.name)
        old_conflict_bytes = old_conflict.read_bytes()
        incoming = self.fixture(self.gid, uid())
        incoming_bytes = incoming.read_bytes()
        os.utime(incoming, ns=(1800000000000000000,1800000000000000000))
        counts = migration.migrate(self.root)
        self.assertEqual((counts['group_count'],counts['tab_count']),(1,2))
        doc = Raf(self.config).run({'op':'read','id':self.gid})
        self.assertEqual(len(doc['tabs']),2)
        self.assertEqual(len({t['id'] for t in doc['tabs']}),2)
        copies = [p.read_bytes() for p in (self.root/'groups').glob('*.sync-conflict-v1-*')]
        self.assertIn(original_bytes,copies)
        self.assertIn(incoming_bytes,copies)
        self.assertEqual(old_conflict.read_bytes(), old_conflict_bytes)
        self.assertFalse(migration.migrate(self.root)['migrated'])

    def test_migration_preserves_plan_undo_with_revision_guards(self):
        from host.raf import digest
        journal = self.root/'duzen-gunlugu'/'2026-01'/'plan.json'
        journal.parent.mkdir(parents=True)
        original = self.path.read_text(encoding='utf-8')
        before = original.replace('User sekme name','Earlier name')
        journal.write_text(json.dumps({'yazar':'ai','islemler':[],
            'once':{self.gid:{'dosya':self.path.relative_to(self.root).as_posix(),'metin':before}},
            'sonra':{self.gid:digest(original)}}),encoding='utf-8')
        raf = Raf(self.config)
        result = raf.run({'op':'undo_organize','journal':'organize-log/2026-01/plan.json'})
        self.assertEqual(result['undone'],1)
        self.assertEqual(raf.run({'op':'read','id':self.gid})['fields']['name'],'Earlier name')
        self.assertFalse(migration.needs_migration(self.root))

    def test_local_v1_undo_record_remains_usable_after_migration(self):
        from host.raf import digest
        old_record = self.base/'son-kayit.json'
        old_record.write_text(json.dumps({'gruplar':[{'id':self.gid,'ozet':digest(self.path.read_text(encoding='utf-8'))}]}),encoding='utf-8')
        raf = Raf(self.config)
        record = raf.run({'op':'read_last_save'})
        group = record['groups'][0]
        result = raf.run({'op':'move_to_trash','id':group['id'],'expected_summary':group['summary']})
        self.assertTrue(result['file'].startswith('trash/'))
        raf.run({'op':'delete_last_save'})
        self.assertFalse(old_record.exists())

    def test_restart_recovers_an_interrupted_root_swap(self):
        replace=os.replace
        def interrupt(source,target):
            if target == self.root:
                raise SystemExit('simulated process termination')
            return replace(source,target)
        with patch('host.migration.os.replace',side_effect=interrupt):
            # A process killed between renames cannot run its finally block.
            with patch('host.migration.shutil.rmtree'):
                with self.assertRaises(SystemExit):
                    migration.migrate(self.root)
        self.assertFalse(self.root.exists())
        staged, = self.base.glob('.data-v2-*')
        staged_group = staged / 'groups' / self.path.name
        staged_bytes = staged_group.read_bytes()
        migration.migrate(self.root)
        self.assertEqual(Raf(self.config).run({'op':'read','id':self.gid})['fields']['id'],self.gid)
        self.assertEqual(staged_group.read_bytes(), staged_bytes)
        self.assertFalse(self.root.with_name('.data-raf-migration.json').exists())

    def test_unknown_file_corruption_in_stage_aborts(self):
        verify=migration.verify
        def corrupt(before,stage):
            verify(before,stage)
            (stage/'groups'/'unknown.bin').write_bytes(b'corruption')
        with patch('host.migration.verify',side_effect=corrupt):
            with self.assertRaisesRegex(ValueError,'verification failed'):
                migration.migrate(self.root)
        self.assertEqual(self.snapshot(),self.original)

    def test_full_migration_backup_can_be_listed_and_restored(self):
        old_backups=self.root/'yedek'/'2020-01'
        old_backups.mkdir(parents=True)
        with zipfile.ZipFile(old_backups/'old.zip','w') as archive:
            archive.writestr(self.path.relative_to(self.root).as_posix(),self.path.read_bytes())
        result=migration.migrate(self.root)
        raf=Raf(self.config)
        listed=raf.run({'op':'list_backups'})['backups']
        self.assertTrue(any(item['file']==result['backup'] for item in listed))
        raf.run({'op':'restore_backup','file':result['backup']})
        self.assertEqual(raf.run({'op':'read','id':self.gid})['fields']['name'],'User sekme name')
        restarted=Raf(self.config)
        self.assertEqual(len(restarted.files()),1)

    @unittest.skipUnless(os.name=='posix','Symlink creation needs POSIX permissions')
    def test_unknown_symlink_is_backed_up_without_following_its_target(self):
        outside=self.base/'outside'
        outside.write_bytes(b'outside data')
        link=self.root/'gruplar'/'unknown-link'
        link.symlink_to('../../outside')
        read=Path.read_bytes
        def guarded(path):
            if path==outside or path==link:
                raise AssertionError('migration followed an external symlink')
            return read(path)
        with patch.object(Path,'read_bytes',guarded):
            result=migration.migrate(self.root)
        target=self.root/'groups'/'unknown-link'
        self.assertTrue(target.is_symlink())
        self.assertEqual(os.readlink(target),'../../outside')
        with zipfile.ZipFile(self.root/result['backup']) as archive:
            self.assertEqual(archive.read('gruplar/unknown-link'),b'../../outside')
        self.assertEqual(outside.read_bytes(),b'outside data')

    def test_late_v1_folder_and_settings_updates_merge_without_overwriting_history(self):
        (self.root / 'ayarlar.md').write_bytes(b'{"ai_modu":"onayli"}')
        migration.migrate(self.root)
        old_folder=self.root/'klasorler'/(self.fid+'.md')
        old_folder.parent.mkdir()
        old_folder.write_text(json.dumps({'id':self.fid,'ad':'Updated folder','ust':None,'sira':4,'sabit':False}),encoding='utf-8')
        old_settings=self.root/'ayarlar.md'
        old_settings.write_text('{"kopya":"izin_ver","anlik_dakika":12,"ai_mode":"free"}',encoding='utf-8')
        for path in (old_folder,old_settings):
            os.utime(path,ns=(1800000000000000000,1800000000000000000))
        result=migration.migrate(self.root)
        raf=Raf(self.config)
        self.assertEqual(result['folder_count'],1)
        self.assertEqual(raf.settings()['duplicates'],'allow')
        self.assertEqual(raf.settings()['autosave_minutes'],12)
        self.assertEqual(raf.settings()['ai_mode'], 'approval')
        folders=raf.run({'op':'list_folders'})['folders']
        self.assertEqual(len(folders),1)
        self.assertEqual(folders[0]['name'],'Updated folder')
        self.assertEqual(folders[0]['schema'],'raf/v2')
        self.assertTrue(list((self.root/'folders').glob('*.sync-conflict-v1-*')))
        self.assertTrue(list(self.root.glob('settings.sync-conflict-v1-*')))

    def test_unknown_text_in_a_legacy_folder_is_carried_unchanged(self):
        path=self.root/'klasorler'/'notes.txt'
        path.write_bytes(b'not a folder JSON file\r\n')
        migration.migrate(self.root)
        self.assertEqual((self.root/'folders'/'notes.txt').read_bytes(),b'not a folder JSON file\r\n')

    def test_source_change_during_conversion_aborts(self):
        verify=migration.verify
        existing = self.root / 'backups' / 'migration-existing.zip'
        existing.parent.mkdir()
        existing.write_bytes(b'Existing backup')
        sizes = []
        def change(before,stage):
            verify(before,stage)
            incoming = self.root / 'new.txt'
            incoming.write_text('sync write' if not incoming.exists() else 'sync edit!', encoding='utf-8')
        with patch('host.migration.verify',side_effect=change):
            for _ in range(2):
                with self.assertRaisesRegex(ValueError,'source files changed'):
                    Raf(self.config)
                self.assertEqual(list(existing.parent.glob('migration-*.zip')), [existing])
                self.assertEqual(list(self.base.glob('.data-v2-*')), [])
                sizes.append(sum(path.stat().st_size for path in self.base.rglob('*') if path.is_file()))
        self.assertEqual(sizes[0], sizes[1])
        self.assertTrue(self.path.exists())
        self.assertEqual((self.root/'new.txt').read_text(), 'sync edit!')
