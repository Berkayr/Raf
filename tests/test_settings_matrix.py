"""Settings migration and filesystem races at the public request boundary."""
import json
import os
import tempfile
import unittest
import zipfile
from contextlib import ExitStack
from pathlib import Path
from unittest.mock import patch

from host import migration, settings_store as store
from host.raf import Raf
from tests.test_settings_store import config, put, save


class SettingsMatrixTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        # Raf resolves its root; Windows temp folders can use short 8.3 names.
        self.base = Path(self.temp.name).resolve()
        self.root = self.base / 'data'
        self.root.mkdir()
        self.config = config(self.base / 'config.json', self.root)
        self.raf = Raf(self.config, auto_migrate=False)
        self.current = self.root / 'settings.md'
        self.legacy = self.root / 'ayarlar.md'

    def test_01_first_startup_migrates_main_settings_after_backup(self):
        put(self.current, {'open_limit': 32, 'future': {'ad': 'one'}})
        raw = self.current.read_bytes()
        self.assertFalse((self.root / 'settings.d').exists())
        before = self.raf.settings()
        self.raf = Raf(self.config)
        self.assertEqual(self.raf.settings(), before)
        device = json.loads(self.config.read_bytes())['device_id']
        doc = json.loads((self.root / 'settings.d' / (device + '.json')).read_bytes())
        self.assertEqual(doc['entries']['open_limit']['c'], 1)
        self.assertEqual(doc['absorbed']['settings.md']['sha256'], store.sha256(raw))
        path, = (self.root / 'backups').rglob('*--settings-migration.zip')
        with zipfile.ZipFile(path) as archive:
            self.assertEqual(archive.read('settings.md'), raw)

    def test_02_atomic_legacy_approval_takes_effect_with_current_mirror(self):
        save(self.raf, open_limit=32)
        temp = self.root / '.incoming'
        put(temp, {'open_limit': 73, 'ai_modu': 'onay'})
        os.replace(temp, self.legacy)
        result = self.raf.settings()
        self.assertEqual((result['open_limit'], result['ai_mode']), (73, 'approval'))

    def test_03_legacy_free_is_logged_and_cannot_release_approval(self):
        save(self.raf, ai_mode='approval')
        put(self.legacy, {'ai_modu': 'serbest'})
        with self.assertLogs('host.settings_store', level='WARNING') as logs:
            self.assertEqual(self.raf.settings()['ai_mode'], 'approval')
        self.assertTrue(any('ayarlar.md' in line and 'free' in line for line in logs.output))

    @staticmethod
    def race(target, raw, index=-1, *, after=False):
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp)
            root = base / 'data'
            root.mkdir()
            raf = Raf(config(base / 'config.json', root), auto_migrate=False)
            save(raf, open_limit=32)
            path = root / target
            if target == 'ayarlar.md':
                put(path, {'open_limit': 32})
            incoming = root / '.incoming'
            incoming.write_bytes(raw)
            replace = os.replace
            trace = []

            def wrap(name, original, *, unconditional=False):
                def traced(*args, **kwargs):
                    names = [os.path.basename(arg) for arg in args if isinstance(arg, (str, Path))]
                    if not unconditional and not any(
                            item in (*store.EXTERNAL, 'settings.d') or item.startswith(store.CLAIMED)
                            for item in names):
                        return original(*args, **kwargs)
                    position = len(trace)
                    trace.append((name, names))
                    if position == index and not after:
                        replace(incoming, path)
                    try:
                        return original(*args, **kwargs)
                    finally:
                        if position == index and after:
                            replace(incoming, path)
                return traced

            with ExitStack() as patches:
                for name in ('open', 'replace', 'rename', 'link', 'fsync', 'fstat', 'utime'):
                    original = getattr(os, name)
                    traced = wrap(name, original, unconditional=name in ('fsync', 'fstat'))
                    patches.enter_context(patch.object(os, name, traced))
                    if name == 'open' and original in os.supports_dir_fd:
                        patches.enter_context(patch.object(os, 'supports_dir_fd', os.supports_dir_fd | {traced}))
                for name in ('stat', 'lstat', 'open', 'unlink'):
                    patches.enter_context(patch.object(Path, name, wrap(name, getattr(Path, name))))
                with patch.object(raf, 'has_today_backup', return_value=True):
                    saved = save(raf, autosave_count=25)
            result = raf.settings()
            docs = [json.loads(path.read_bytes()) for path in (root / 'settings.d').glob('*.json')]
            copies = [json.loads(copy.read_bytes()) for copy in root.glob('conflicts/settings-*.json')]
            return trace, not incoming.exists(), saved, result, docs, copies

    def assert_race(self, target, raw, *, valid):
        trace, *_ = self.race(target, raw)
        self.assertTrue(any(name in ('replace', 'rename', 'link') for name, _ in trace))
        landed_count = 0
        for index, event in enumerate(trace):
            for after in (False, True):
                with self.subTest(target=target, index=index, event=event, after=after):
                    _, landed, saved, result, docs, copies = self.race(target, raw, index, after=after)
                    if not landed:
                        continue
                    landed_count += 1
                    self.assertEqual(result['ai_mode'], 'approval')
                    self.assertTrue(any(doc['entries'].get('autosave_count', {}).get('v') == 25
                                        for doc in docs))
                    if valid:
                        self.assertTrue(result.get('open_limit') == 73 or
                                        any(copy.get('open_limit') == 73 for copy in copies))
                        self.assertEqual(result.get('future'), {'ad': 'preserved'})
                    else:
                        self.assertIn(saved['ai_mode'], ('free', 'approval'))
        self.assertGreaterEqual(landed_count, len(trace))

    def test_04_atomic_current_write_before_and_after_save_syscalls(self):
        self.assert_race('settings.md', b'{"open_limit":73,"ai_mode":"approval","future":{"ad":"preserved"}}',
                         valid=True)

    def test_05_atomic_legacy_write_before_and_after_save_syscalls(self):
        self.assert_race('ayarlar.md', b'{"open_limit":73,"ai_modu":"onay","future":{"ad":"preserved"}}',
                         valid=True)

    def test_06_corrupt_json_during_save_retains_local_entry_and_forces_approval(self):
        for target in store.EXTERNAL:
            with self.subTest(target=target), patch.object(store.LOGGER, 'warning'):
                self.assert_race(target, b'{', valid=False)

    def test_15_edited_mirror_only_applies_changed_keys(self):
        save(self.raf, open_limit=32, autosave_count=25)
        stale = json.loads(self.current.read_bytes())
        save(self.raf, autosave_count=40)
        stale['open_limit'] = 73
        stale['future'] = {'ad': 'preserved'}
        put(self.current, stale)
        self.assertEqual(self.raf.settings()['autosave_count'], 40)
        result = save(self.raf, autosave_minutes=23)
        self.assertEqual((result['open_limit'], result['autosave_count']), (73, 40))
        self.assertEqual(result['future'], {'ad': 'preserved'})

    def test_17_file_exists_at_publication_preserves_external_bytes(self):
        save(self.raf, open_limit=32)
        publish = store.publish_without_replacing
        raw = b'{"open_limit":73,"ai_mode":"approval"}'

        def overlap(source, target):
            if target == self.current:
                self.assertFalse(target.exists())
                target.write_bytes(raw)
            publish(source, target)

        with patch.object(store, 'publish_without_replacing', side_effect=overlap):
            result = save(self.raf, autosave_count=25)
        self.assertEqual(self.current.read_bytes(), raw)
        self.assertEqual(result, self.raf.settings())
        self.assertEqual((result['open_limit'], result['autosave_count'], result['ai_mode']),
                         (73, 25, 'approval'))

    def test_18_migration_carries_settings_written_at_the_root_swap(self):
        put(self.current, {'open_limit': 32, 'ai_mode': 'approval'})
        put(self.legacy, {'autosave_count': 25})
        (self.root / 'gruplar').mkdir()
        original = self.legacy.read_bytes()
        incoming = self.base / '.sync'
        put(incoming, {'open_limit': 73, 'ai_mode': 'approval'})
        replace = os.replace

        def overlap(source, target):
            if source == self.root and Path(target).name.startswith('.data-v1-'):
                replace(incoming, self.current)
            replace(source, target)

        with patch.object(os, 'replace', side_effect=overlap):
            self.assertTrue(migration.migrate(self.root)['migrated'])
        self.assertEqual(self.legacy.read_bytes(), original)
        archived, = self.root.glob('backups/v1-*/settings.md')
        self.assertEqual(self.current.read_bytes(), archived.read_bytes())
        result = Raf(self.config).settings()
        self.assertEqual((result['open_limit'], result['autosave_count'], result['ai_mode']),
                         (73, 25, 'approval'))

    @unittest.skipIf(os.name == 'nt', 'Open editor descriptors can block Windows renames')
    def test_19_open_editor_writes_to_retained_claim_on_next_locked_operation(self):
        save(self.raf, open_limit=32)
        with self.current.open('r+b') as editor:
            save(self.raf, autosave_count=25)
            editor.seek(0)
            editor.write(b'{"open_limit":73,"ai_mode":"approval"}')
            editor.truncate()
            editor.flush()
        with self.raf.lock():
            pass
        self.assertEqual(self.raf.settings()['open_limit'], 73)
        self.assertEqual(self.raf.settings()['autosave_count'], 25)
        self.assertEqual(self.raf.settings()['ai_mode'], 'approval')
        self.assertEqual(json.loads(self.current.read_bytes())['open_limit'], 73)

    def test_20_main_reader_sees_mirror_even_if_legacy_clock_is_ahead(self):
        put(self.legacy, {'open_limit': 73})
        future = self.legacy.stat().st_mtime + 86400
        os.utime(self.legacy, (future, future))
        self.raf = Raf(self.config)
        actual = save(self.raf, open_limit=25, future={'untouched': True})
        values = dict(store.DEFAULTS)
        for path in sorted((self.current, self.legacy), key=lambda p: (p.stat().st_mtime_ns, p.name)):
            values.update(json.loads(path.read_bytes()))
        self.assertEqual({key: value for key, value in values.items() if key != store.MIRROR}, actual)
        self.assertEqual(json.loads(self.legacy.read_bytes()), {'open_limit': 73})

    def test_21_copied_config_and_stale_counter_get_a_new_device_id(self):
        first = save(self.raf, ai_mode='approval', open_limit=73)
        original = json.loads(self.config.read_bytes())
        local_state = self.config.with_name('settings-state.json')
        stale_state = json.loads(local_state.read_bytes())
        save(self.raf, open_limit=80)
        device_file = self.root / 'settings.d' / (original['device_id'] + '.json')
        before = device_file.read_bytes()
        for with_stale_counter in (True, False):
            path = self.base / str(with_stale_counter) / 'config.json'
            put(path, original)
            if with_stale_counter:
                put(path.with_name('settings-state.json'), stale_state)
            remote = Raf(path)
            result = save(remote, autosave_count=25)
            self.assertNotEqual(json.loads(path.read_bytes())['device_id'], original['device_id'])
            self.assertEqual(device_file.read_bytes(), before)
            self.assertEqual((result['ai_mode'], result['open_limit']), (first['ai_mode'], 80))

    def test_read_settings_does_not_write_and_pending_is_absorbed_on_startup(self):
        put(self.current, {'open_limit': 32})
        pending = self.root / store.PENDING
        put(pending, {'open_limit': 73, 'ai_mode': 'approval'})
        before = {path: path.read_bytes() for path in self.base.rglob('*') if path.is_file()}
        result = self.raf.settings()
        self.assertEqual(result['ai_mode'], 'approval')
        self.assertEqual({path: path.read_bytes() for path in self.base.rglob('*') if path.is_file()}, before)
        self.raf = Raf(self.config)
        self.assertEqual(self.raf.settings()['open_limit'], 73)
        self.assertFalse(pending.exists())

    def test_overlapping_external_edit_archives_losing_value(self):
        save(self.raf, open_limit=32)
        incoming = self.root / '.incoming'
        put(incoming, {'open_limit': 73, 'ai_mode': 'approval'})
        replace = os.replace

        def inject(source, target):
            if source == self.current and incoming.exists():
                replace(incoming, self.current)
            return replace(source, target)

        with patch.object(os, 'replace', side_effect=inject):
            result = save(self.raf, open_limit=25)
        self.assertEqual(result['ai_mode'], 'approval')
        self.assertIn(result['open_limit'], (25, 73))
        loser = 25 if result['open_limit'] == 73 else 73
        copies = [json.loads(path.read_bytes()) for path in self.root.glob('conflicts/settings-*.json')]
        self.assertTrue(any(copy.get('open_limit') == loser for copy in copies), copies)

    def test_late_approval_cannot_be_acknowledged_by_an_inflight_free_request(self):
        save(self.raf, ai_mode='approval')
        path = self.current
        original = os.replace
        changed = False

        def inject(source, target):
            nonlocal changed
            if source == path and not changed:
                changed = True
                path.write_bytes(b'{"ai_mode":"approval","open_limit":73}')
            return original(source, target)

        with patch.object(os, 'replace', side_effect=inject):
            result = save(self.raf, ai_mode='free')
        self.assertTrue(changed)
        self.assertEqual(result['ai_mode'], 'approval')
        self.assertEqual(result['open_limit'], 73)
