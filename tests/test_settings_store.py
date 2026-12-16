"""Settings replicas and security rules at the real helper boundary."""
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch

from host import settings_store as store
from host.raf import Raf


def put(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value), encoding='utf-8')


def document(device, **entries):
    return {'schema': store.SCHEMA, 'device': device, 'entries': entries, 'absorbed': {}}


def entry(value, count=1, **seen):
    return {'v': value, 'c': count, 'seen': seen}


def config(path, root):
    put(path, {'data_root': str(root), 'language': 'en'})
    return path


def save(raf, **settings):
    return raf.run({'op': 'write_settings', 'settings': settings})


class SettingsStoreTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        # Raf resolves its root; Windows temp folders can use short 8.3 names.
        self.base = Path(self.temp.name).resolve()
        self.root = self.base / 'data'
        self.root.mkdir()
        self.raf = Raf(config(self.base / 'local' / 'config.json', self.root), auto_migrate=False)

    def test_settings_added_on_main_survive_a_helper_save(self):
        self.assertIs(self.effective()['include_pinned'], False)
        save(self.raf, include_pinned=True, open_tabs_warning_threshold=40)
        reread = Raf(config(self.base / 'local' / 'config.json', self.root), auto_migrate=False)
        settings = reread.run({'op': 'read_settings'})
        self.assertEqual((settings['include_pinned'], settings['open_tabs_warning_threshold']), (True, 40))
        with self.assertRaises(ValueError):
            save(self.raf, include_pinned='yes')
        for bad in (-1, 'many', True):
            with self.assertRaises(ValueError):
                save(self.raf, open_tabs_warning_threshold=bad)

    def device(self, name, **entries):
        path = self.root / 'settings.d' / (name + '.json')
        put(path, document(name, **entries))
        return path

    def effective(self):
        return self.raf.run({'op': 'read_settings'})

    def simultaneous(self, left, right, *, skew=0, observed=None):
        peer_root = self.base / 'peer'
        peer_root.mkdir()
        peer = Raf(config(self.base / 'remote' / 'config.json', peer_root), auto_migrate=False)
        with patch('host.settings_store.new_device_id', return_value='device-a'):
            save(self.raf, **left)
        a = self.root / 'settings.d' / 'device-a.json'
        # Only device files are copied so the observed vector is independent of the mirror.
        if observed:
            (peer_root / 'settings.d').mkdir()
            shutil.copy2(a, peer_root / 'settings.d')
        with patch('host.settings_store.new_device_id', return_value='device-b'):
            save(peer, **right)
        b = peer_root / 'settings.d' / 'device-b.json'
        os.utime(a, (86400 - skew, 86400 - skew))
        os.utime(b, (86400 + skew, 86400 + skew))
        shutil.copy2(b, self.root / 'settings.d')
        shutil.copy2(a, peer_root / 'settings.d')
        return peer

    def test_07_concurrent_different_keys(self):
        peer = self.simultaneous({'open_limit': 73}, {'autosave_count': 25})
        for raf in (self.raf, peer):
            self.assertEqual(raf.settings()['open_limit'], 73)
            self.assertEqual(raf.settings()['autosave_count'], 25)

    def assert_same_key_conflict(self, skew=0):
        peer = self.simultaneous({'open_limit': 73}, {'open_limit': 42}, skew=skew)
        for raf in (self.raf, peer):
            self.assertEqual(raf.settings()['open_limit'], 42)
            with raf.lock():
                pass
            conflicts = [json.loads(path.read_bytes()) for path in raf.root.glob('conflicts/settings-*.json')]
            self.assertTrue(any(record.get('open_limit') == 73 for record in conflicts), conflicts)

    def test_08_concurrent_same_key_archives_loser(self):
        self.assert_same_key_conflict()

    def test_status_counts_archived_settings_conflicts(self):
        self.simultaneous({'open_limit': 73}, {'open_limit': 42})
        put(self.root / 'conflicts' / 'settings-replaced' / 'settings-retained.json', {})
        (self.root / 'conflicts' / 'group.sync-conflict-test.md').touch()
        self.assertEqual(self.raf.run({'op': 'status'})['settings_conflicts'], 0)

        with self.raf.lock():
            pass
        with self.raf.lock():
            pass
        self.assertEqual(self.raf.run({'op': 'status'})['settings_conflicts'], 1)
        self.assertEqual(self.raf.run({'op': 'startup'})['conflicts'], [])

    def test_hermes_organize_reuses_settings_device_and_preserves_approval(self):
        save(self.raf, ai_mode='approval', open_limit=32, autosave_count=25)
        group = self.raf.run({'op': 'create', 'name': 'Weekly group',
                              'tabs': [{'title': 'Example', 'url': 'https://example.test/'}]})
        hermes_root = self.base / 'hermes-library'
        shutil.copytree(self.root, hermes_root)
        hermes_config = config(self.base / 'hermes' / 'config.json', hermes_root)
        plan = self.base / 'plan.json'
        put(plan, {'ops': [{'op': 'archive', 'group': group['id'], 'expected_revision': 1}]})
        script = Path(__file__).resolve().parents[1] / 'host' / 'raf.py'
        browser_device, = (hermes_root / 'settings.d').glob('*.json')
        browser_bytes = browser_device.read_bytes()
        first_device = None

        for limit in (73, 42):
            with self.subTest(open_limit=limit):
                external = {'ai_mode': 'free', 'open_limit': limit}
                put(self.root / 'ayarlar.md', external)
                put(hermes_root / 'ayarlar.md', external)
                expected = self.effective()
                self.assertEqual(expected['ai_mode'], 'approval')
                self.assertEqual(expected['open_limit'], limit)
                result = subprocess.run([sys.executable, '-B', str(script), '--config', str(hermes_config),
                                         'organize', '--plan', str(plan)], capture_output=True, check=True)
                output = json.loads(result.stdout)
                self.assertEqual(output['ops'], [{'order': 0, 'status': 'applied', 'op': 'archive'}])
                suggestion = json.loads((hermes_root / output['suggestion']).read_bytes())
                self.assertEqual(suggestion['plan'], json.loads(plan.read_bytes()))
                self.assertFalse(Raf(hermes_config).run({'op': 'read', 'id': group['id']})['fields'].get('archived'))
                self.assertEqual(Raf(hermes_config).settings(), expected)

                device = json.loads(hermes_config.read_bytes())['device_id']
                if first_device is None:
                    first_device = device
                self.assertEqual(device, first_device)
                own = hermes_root / 'settings.d' / (device + '.json')
                self.assertEqual(set(own.parent.glob('*.json')), {browser_device, own})
                self.assertNotEqual(own, browser_device)
                self.assertEqual(browser_device.read_bytes(), browser_bytes)
                self.assertEqual(json.loads(own.read_bytes())['entries']['open_limit']['v'], limit)
                shutil.copy2(own, self.root / 'settings.d')
                self.assertEqual(self.effective(), expected)

    def assert_release(self, *, observed, skew=0):
        peer = self.simultaneous({'ai_mode': 'approval'}, {'ai_mode': 'free'}, observed=observed, skew=skew)
        expected = 'free' if observed else 'approval'
        for raf in (self.raf, peer):
            self.assertEqual(raf.settings()['ai_mode'], expected)
        doc = json.loads((self.root / 'settings.d/device-b.json').read_bytes())
        release = doc['entries']['ai_mode']
        self.assertEqual(release['seen'].get('device-a', 0), int(observed))

    def test_09_unobserved_approval_survives(self):
        self.assert_release(observed=False)

    def test_10_observed_approval_can_be_released(self):
        self.assert_release(observed=True)

    def test_11_wall_clock_does_not_order_replicas(self):
        for scenario in (lambda: self.assert_same_key_conflict(skew=86400),
                         lambda: self.assert_release(observed=False, skew=86400),
                         lambda: self.assert_release(observed=True, skew=-86400)):
            with self.subTest(scenario=scenario):
                self.setUp()
                scenario()

    def test_12_device_sync_conflict_merges_keys_and_forces_approval(self):
        self.device('a', open_limit=entry(73, 3), ai_mode=entry('free', 4))
        put(self.root / 'settings.d/a.sync-conflict-test.json',
            document('a', open_limit=entry(42, 2), autosave_count=entry(25, 3)))
        result = self.effective()
        self.assertEqual((result['open_limit'], result['autosave_count'], result['ai_mode']),
                         (73, 25, 'approval'))
        self.assertEqual(save(self.raf, ai_mode='free')['ai_mode'], 'approval')

    def test_13_invalid_peer_is_discarded_and_mode_fails_closed(self):
        self.device('a', open_limit=entry(73), ai_mode=entry('free'))
        path = self.device('b', open_limit=entry(42, 3))
        for raw in (b'{', b'[]', json.dumps(document('b', open_limit=entry(42, 3),
                                                    ai_mode=entry('invalid', 3))).encode()):
            with self.subTest(raw=raw), self.assertLogs('host.settings_store', level='WARNING'):
                path.write_bytes(raw)
                result = self.effective()
                self.assertEqual((result['open_limit'], result['ai_mode']), (73, 'approval'))
        self.assertEqual(save(self.raf, ai_mode='free')['ai_mode'], 'approval')

    def test_14_synced_mirror_is_not_an_external_change(self):
        self.device('a', autosave_count=entry(25, 2))
        body = {'autosave_count': 73, 'future': {'ad': 'verbatim'}}
        put(self.root / 'settings.md', {**body, store.MIRROR: {
            'device': 'b', 'sha256_body': store.checksum(body), 'vector': {'b': 3}}})
        self.assertEqual(self.effective()['autosave_count'], 25)
        self.assertNotIn('future', self.effective())

    def test_16_deleting_a_mirrored_field_restores_its_default(self):
        save(self.raf, open_limit=73)
        path = self.root / 'settings.md'
        edit = json.loads(path.read_bytes())
        del edit['open_limit']
        put(path, edit)
        self.assertEqual(self.effective()['open_limit'], 100)
        self.assertEqual(save(self.raf, autosave_count=25)['open_limit'], 100)
        self.assertEqual(self.effective()['open_limit'], 100)

    def test_external_free_and_deletions_cannot_release_mode(self):
        save(self.raf, ai_mode='approval')
        for name in store.EXTERNAL:
            with self.subTest(name=name):
                path = self.root / name
                put(path, {'ai_mode': 'free'})
                with self.assertLogs('host.settings_store', level='WARNING'):
                    self.assertEqual(self.effective()['ai_mode'], 'approval')
                self.assertEqual(save(self.raf, open_limit=73)['ai_mode'], 'approval')
                put(path, {})
                self.assertEqual(self.effective()['ai_mode'], 'approval')

    def test_edited_mirror_preserving_an_old_free_value_cannot_release_mode(self):
        save(self.raf, open_limit=50)
        old = json.loads((self.root / 'settings.md').read_bytes())
        save(self.raf, ai_mode='approval')
        put(self.root / 'settings.md', {**old, 'open_limit': 73})
        self.assertEqual(self.effective()['ai_mode'], 'approval')
        self.assertEqual(save(self.raf, autosave_count=25)['ai_mode'], 'approval')

    def test_untrusted_paths_fail_closed(self):
        outside = self.base / 'outside.json'
        put(outside, {'ai_mode': 'free', 'open_limit': 73})
        path = self.root / 'settings.md'
        try:
            path.symlink_to(outside)
        except (OSError, NotImplementedError):
            self.skipTest('Symlinks unavailable')
        self.assertEqual(self.effective()['ai_mode'], 'approval')
        self.assertEqual(self.effective()['open_limit'], 100)
        self.assertEqual(save(self.raf, open_limit=42, ai_mode='free')['ai_mode'], 'approval')
        self.assertTrue(path.is_symlink())
        self.assertEqual(json.loads(outside.read_bytes())['open_limit'], 73)

    def test_stale_bulk_save_cannot_release_approval_without_intent(self):
        save(self.raf, ai_mode='approval')
        stale = {'ai_mode': 'free', 'open_limit': 73}
        self.assertEqual(save(self.raf, **stale)['ai_mode'], 'approval')
        self.assertEqual(self.effective()['open_limit'], 73)
        result = self.raf.run({'op': 'write_settings', 'settings': stale, 'change_ai_mode': True})
        self.assertEqual(result['ai_mode'], 'free')

    def test_corrupt_settings_recover_and_allow_explicit_free(self):
        for raw in (b'{', b'{"open_limit":"invalid","autosave_count":25}'):
            with self.subTest(raw=raw), patch.object(store.LOGGER, 'warning'):
                self.setUp()
                path = self.root / 'settings.md'
                path.write_bytes(raw)
                self.assertEqual(self.effective()['ai_mode'], 'approval')
                self.assertEqual(self.effective()['open_limit'], store.DEFAULTS['open_limit'])
                result = save(self.raf, autosave_minutes=23)
                self.assertEqual(result['ai_mode'], 'approval')
                self.assertEqual(result['autosave_count'], 25 if raw != b'{' else store.DEFAULTS['autosave_count'])
                retained, = (self.root / store.REPLACED).glob(store.CLAIMED + '*')
                self.assertEqual(retained.read_bytes(), raw)
                backup, = self.root.glob('backups/*/*--settings-migration.zip')
                with zipfile.ZipFile(backup) as archive:
                    self.assertEqual(archive.read('settings.md'), raw)
                self.assertEqual(save(self.raf, ai_mode='free')['ai_mode'], 'free')
                self.assertEqual(self.effective()['ai_mode'], 'free')
                self.assertTrue(self.raf.run({'op': 'startup'})['invalid_settings'])

                stamp = int(retained.name.removeprefix(store.CLAIMED).split('-')[0])
                day = 86400 * 10**9
                with patch.object(store.time, 'time_ns', return_value=stamp + 30 * day), self.raf.lock():
                    self.assertTrue(retained.exists())
                with patch.object(store.time, 'time_ns', return_value=stamp + 31 * day), self.raf.lock():
                    self.assertFalse(retained.exists())
                self.assertFalse(self.raf.run({'op': 'startup'}).get('invalid_settings'))

    def test_same_save_can_replace_observed_corruption_and_release_approval(self):
        save(self.raf, open_limit=42)
        original = self.root / 'settings.md'
        original.write_bytes(b'{')
        with patch.object(store.LOGGER, 'warning'):
            self.assertTrue(self.raf.run({'op': 'startup'})['invalid_settings'])
            result = self.raf.run({'op': 'write_settings', 'settings': {'ai_mode': 'free', 'autosave_count': 25},
                                   'change_ai_mode': True})
        self.assertEqual((result['ai_mode'], result['open_limit'], result['autosave_count']), ('free', 42, 25))
        self.assertEqual(json.loads(original.read_bytes())['ai_mode'], 'free')

    def test_new_corruption_during_free_save_requires_approval(self):
        save(self.raf, ai_mode='approval')
        primary = self.root / 'settings.md'
        primary.write_bytes(b'{')
        move = os.replace

        def corrupt_on_claim(source, destination):
            if source == primary and Path(destination).name.startswith(store.CLAIMED):
                primary.write_bytes(b'{"open_limit":"invalid"}')
            return move(source, destination)

        with patch.object(store.LOGGER, 'warning'), patch.object(os, 'replace', side_effect=corrupt_on_claim):
            self.assertEqual(save(self.raf, ai_mode='free')['ai_mode'], 'approval')
        self.assertEqual(json.loads(primary.read_bytes())['ai_mode'], 'approval')

    def test_late_replica_prunes_processed_legacy_claim_without_registering_a_device(self):
        primary = self.root / 'settings.md'
        primary.write_bytes(b'{')
        with patch.object(store.LOGGER, 'warning'):
            save(self.raf, open_limit=42)
            retained, = (self.root / store.REPLACED).glob(store.CLAIMED + '*')
            replica, = (self.root / 'settings.d').glob('*.json')
            doc = json.loads(replica.read_bytes())
            doc['absorbed'].pop(retained.name)
            put(replica, doc)
            peer_config = config(self.base / 'peer' / 'config.json', self.root)
            peer = Raf(peer_config, auto_migrate=False)
            self.assertTrue(self.raf.run({'op': 'startup'})['invalid_settings'])
            stamp = int(retained.name.removeprefix(store.CLAIMED).split('-')[0])
            day = 86400 * 10**9
            with patch.object(store.time, 'time_ns', return_value=stamp + 31 * day), peer.lock():
                self.assertFalse(retained.exists())
            self.assertNotIn('device_id', json.loads(peer_config.read_bytes()))

    def test_synced_settings_mirror_conflict_can_be_read_and_does_not_block_free(self):
        save(self.raf, ai_mode='approval', open_limit=42)
        original = self.root / 'settings.md'
        conflict = self.root / 'settings.sync-conflict-test.md'
        shutil.copyfile(original, conflict)
        result = save(self.raf, ai_mode='free')
        self.assertEqual(result['ai_mode'], 'free')
        self.assertEqual(self.raf.run({'op': 'startup'})['conflicts'], [conflict.name])
        preview = self.raf.run({'op': 'read_conflict', 'file': conflict.name})
        self.assertTrue(preview['read_only'])
        self.assertEqual(json.loads(preview['left'])['ai_mode'], 'free')
        self.assertEqual(json.loads(preview['right'])['ai_mode'], 'approval')
        with self.assertRaises(ValueError):
            self.raf.run({'op': 'resolve_conflict', 'file': conflict.name, 'choice': 'right',
                          'left_summary': '', 'right_summary': ''})

    def test_settings_conflict_preview_handles_missing_original_and_rejects_traversal(self):
        conflict = self.root / 'ayarlar.md.sync-conflict-example.md'
        conflict.write_bytes(b'broken \xff')
        result = self.raf.run({'op': 'read_conflict', 'file': conflict.name})
        self.assertEqual(result, {'left': '', 'right': 'broken \ufffd', 'read_only': True})
        with self.assertRaises(ValueError):
            self.raf.run({'op': 'read_conflict', 'file': f'../{conflict.name}'})
        outside = self.base / 'outside.md'
        conflict.rename(outside)
        try:
            conflict.symlink_to(outside)
        except (OSError, NotImplementedError):
            self.skipTest('Symlinks unavailable')
        with self.assertRaises(ValueError):
            self.raf.run({'op': 'read_conflict', 'file': conflict.name})

    def test_explicit_free_acknowledges_a_readable_corrupt_settings_conflict(self):
        conflict = self.root / 'settings.sync-conflict-example.md'
        conflict.write_bytes(b'{')
        with patch.object(store.LOGGER, 'warning'):
            self.assertEqual(self.effective()['ai_mode'], 'approval')
            self.assertEqual(save(self.raf, ai_mode='free')['ai_mode'], 'free')
        self.assertEqual(conflict.read_bytes(), b'{')

    def test_migration_settings_conflict_keeps_an_external_approval_until_observed(self):
        save(self.raf, ai_mode='free')
        conflict = self.root / 'settings.sync-conflict-migration-test.md'
        put(conflict, {'ai_mode': 'approval'})
        self.assertEqual(self.effective()['ai_mode'], 'approval')
        self.assertEqual(save(self.raf, ai_mode='free')['ai_mode'], 'free')
        self.assertTrue(conflict.is_file())

    def test_crash_left_claim_is_archived_and_mirror_is_republished(self):
        save(self.raf, open_limit=73)
        current = self.root / 'settings.md'
        claim = self.root / store.claim_name()
        os.replace(current, claim)
        self.assertEqual(self.effective()['open_limit'], 73)
        self.assertFalse(current.exists())
        with self.raf.lock():
            pass
        self.assertFalse(claim.exists())
        self.assertTrue((self.root / store.REPLACED / claim.name).exists())
        self.assertEqual(json.loads(current.read_bytes())['open_limit'], 73)

    def test_claim_expires_at_31_days(self):
        current = self.root / 'settings.md'
        save(self.raf, open_limit=73)
        start = store.time.time_ns()
        day = 86400 * 10**9
        with patch.object(store.time, 'time_ns', return_value=start):
            save(self.raf, autosave_count=25)
        claim, = (self.root / store.REPLACED).glob(store.CLAIMED + '*')
        with patch.object(store.time, 'time_ns', return_value=start + 30 * day), self.raf.lock():
            self.assertTrue(claim.exists())
        with patch.object(store.time, 'time_ns', return_value=start + 31 * day), self.raf.lock():
            self.assertFalse(claim.exists())
        self.assertEqual(json.loads(current.read_bytes())['autosave_count'], 25)

    def test_backup_counts_settings_once_and_restores_them_without_releasing_approval(self):
        save(self.raf, open_limit=73)
        peer = self.device('device-peer', autosave_count=entry(25))
        group = self.raf.run({'op': 'create', 'name': 'Saved group', 'tabs': []})
        backup = self.raf.run({'op': 'backup'})
        self.assertEqual(backup['file_count'], 2)
        with zipfile.ZipFile(self.root / backup['file']) as archive:
            mirror = archive.read('settings.md')
            self.assertEqual(mirror, (self.root / 'settings.md').read_bytes())
            self.assertEqual(json.loads(mirror)['ai_mode'], 'free')
            replicas = list((self.root / 'settings.d').glob('*.json'))
            self.assertEqual(len(replicas), 2)
            for path in replicas:
                self.assertEqual(archive.read(path.relative_to(self.root).as_posix()), path.read_bytes())
            self.assertIn(group['file'], archive.namelist())

        save(self.raf, open_limit=42, autosave_count=10, ai_mode='approval')
        peer_bytes = peer.read_bytes()
        self.assertEqual(self.raf.run({'op': 'restore_backup', 'file': backup['file']}), {'restored': 2})
        restored = self.effective()
        self.assertEqual(restored['open_limit'], 73)
        self.assertEqual(restored['autosave_count'], 25)
        self.assertEqual(restored['ai_mode'], 'approval')
        self.assertEqual(peer.read_bytes(), peer_bytes)

    def test_version_one_backup_cannot_restore_free_over_approval(self):
        save(self.raf, ai_mode='approval', open_limit=73)
        path = self.raf.path('backups/imported.zip')
        path.parent.mkdir(exist_ok=True)
        with zipfile.ZipFile(path, 'w') as archive:
            archive.writestr('ayarlar.md', '{"ai_modu":"serbest","acma_siniri":25}')
        self.raf.run({'op': 'restore_backup', 'file': 'backups/imported.zip'})
        self.assertEqual(self.effective()['ai_mode'], 'approval')
        self.assertFalse((self.root / 'ayarlar.md').exists())
