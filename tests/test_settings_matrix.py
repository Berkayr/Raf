"""Settings save convergence at the local helper's public request boundary."""
import itertools
import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from host.raf import Raf


PAYLOADS = {
    'valid': {'ai_mode': 'approval', 'open_limit': 39},
    'broken_json': None,
    'unknown_field': {'ai_mode': 'approval', 'open_limit': 39, 'future_field': ['ok']},
    'invalid_value': {'ai_mode': 'approval', 'open_limit': 'invalid'},
}


class SettingsMatrixTests(unittest.TestCase):
    def test_first_settings_save_merges_atomic_legacy_edit_at_publication(self):
        for legacy_exists, after_publish in itertools.product((False, True), repeat=2):
            with self.subTest(legacy_exists=legacy_exists, after_publish=after_publish), \
                    tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp, 'data')
                (root / 'groups').mkdir(parents=True)
                config = Path(tmp, 'config.json')
                config.write_text(json.dumps({'data_root': str(root), 'language': 'en'}), encoding='utf-8')
                raf = Raf(config, auto_migrate=False)
                legacy, current = root / 'ayarlar.md', root / 'settings.md'
                seed = {**raf.settings(), 'open_limit': 32}
                if legacy_exists:
                    legacy.write_text(json.dumps(seed), encoding='utf-8')
                peer = root / '.sync-settings.tmp'
                incoming = json.dumps({**seed, 'open_limit': 73, 'ai_mode': 'approval'}).encode('utf-8')
                peer.write_bytes(incoming)
                publish_method = 'rename' if os.name == 'nt' else 'link'
                publish = getattr(os, publish_method)

                def publish_with_sync(source, target, *args, **kwargs):
                    if target != current or not peer.exists():
                        return publish(source, target, *args, **kwargs)
                    self.assertFalse(current.exists())
                    self.assertEqual(legacy.exists(), legacy_exists)
                    if not after_publish:
                        os.replace(peer, legacy)
                    publish(source, target, *args, **kwargs)
                    if after_publish:
                        os.replace(peer, legacy)

                with patch.object(os, publish_method, side_effect=publish_with_sync), patch.object(
                    raf, 'has_today_backup', return_value=True,
                ):
                    result = raf.run({'op': 'write_settings', 'settings': {'autosave_count': 25}})

                self.assertEqual(legacy.read_bytes(), incoming)
                self.assertEqual(result, raf.run({'op': 'read_settings'}))
                self.assertEqual(result['open_limit'], 73)
                self.assertEqual(result['autosave_count'], 25)
                self.assertEqual(result['ai_mode'], 'approval')

    def test_settings_save_requires_approval_if_published_free_settings_are_corrupted(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp, 'data')
            (root / 'groups').mkdir(parents=True)
            config = Path(tmp, 'config.json')
            config.write_text(json.dumps({'data_root': str(root), 'language': 'en'}), encoding='utf-8')
            current = root / 'settings.md'
            current.write_bytes(b'{"ai_mode":"free"}')
            raf = Raf(config, auto_migrate=False)
            self.assertEqual(raf.run({'op': 'read_settings'})['ai_mode'], 'free')
            publish = raf.publish_settings_file

            def corrupt_after_publish(source, target):
                publish(source, target)
                if target == current:
                    saved = json.loads(current.read_bytes())
                    self.assertEqual(saved['autosave_count'], 25)
                    self.assertEqual(saved['ai_mode'], 'free')
                    current.write_bytes(b'{')

            with patch.object(raf, 'publish_settings_file', side_effect=corrupt_after_publish):
                result = raf.run({'op': 'write_settings', 'settings': {'autosave_count': 25}})

            self.assertEqual(result['ai_mode'], 'approval')
            self.assertEqual(raf.run({'op': 'read_settings'})['ai_mode'], 'approval')

    def test_settings_save_reads_after_tab_counting(self):
        for old, new, edit_during_count in itertools.product((False, True), repeat=3):
            with self.subTest(legacy=old, current=new, edit_during_count=edit_during_count):
                self.check_settings_save_at_return(old, new, edit_during_count)

    def check_settings_save_at_return(self, old, new, edit_during_count):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp, 'data')
            (root / 'groups').mkdir(parents=True)
            config = Path(tmp, 'config.json')
            config.write_text(json.dumps({'data_root': str(root), 'language': 'en'}), encoding='utf-8')
            current = root / 'settings.md'
            for present, path in ((old, root / 'ayarlar.md'), (new, current)):
                if present:
                    path.write_bytes(b'{"ai_mode":"approval","open_limit":32}')
            raf = Raf(config, auto_migrate=False)
            count_tabs = raf.operation_tab_counts

            def edit_settings():
                data = json.loads(current.read_bytes())
                self.assertEqual(data['autosave_count'], 25)
                data['open_limit'] = 73
                current.write_text(json.dumps(data), encoding='utf-8')

            def count_and_edit(writes):
                counts = count_tabs(writes)
                if edit_during_count:
                    edit_settings()
                return counts

            with patch.object(raf, 'operation_tab_counts', side_effect=count_and_edit):
                result = raf.run({'op': 'write_settings', 'settings': {'autosave_count': 25}})
            self.assertEqual(result, json.loads(current.read_bytes()))
            expected_limit = 73 if edit_during_count else (32 if old or new else 100)
            self.assertEqual(result['open_limit'], expected_limit)
            if not edit_during_count:
                edit_settings()
            self.assertEqual(raf.run({'op': 'read_settings'}), {**result, 'open_limit': 73})

    def test_settings_save_converges_with_active_file(self):
        phases = ('none', 'before_read', 'before_publish', 'after_publish')
        for old, new, phase, kind in itertools.product((False, True), (False, True), phases, PAYLOADS):
            with self.subTest(legacy=old, current=new, phase=phase, payload=kind):
                self.check_settings_save(old, new, phase, kind)

    def check_settings_save(self, old, new, phase, kind):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp, 'data')
            (root / 'groups').mkdir(parents=True)
            config = Path(tmp, 'config.json')
            config.write_text(json.dumps({'data_root': str(root), 'language': 'en'}), encoding='utf-8')
            legacy, current = root / 'ayarlar.md', root / 'settings.md'
            active = legacy if old and not new else current
            seed = b'{"ai_mode":"approval","open_limit":32}'
            for present, path in ((old, legacy), (new, current)):
                if present:
                    path.write_bytes(seed)

            data = PAYLOADS[kind]
            raw = json.dumps(data).encode('utf-8') if data is not None else b'{'
            has_input = old or new or phase != 'none'
            if phase == 'none' and has_input:
                active.write_bytes(raw)
            raf = Raf(config, auto_migrate=False)
            if phase == 'before_read':
                active.write_bytes(raw)
            publish = raf.publish_settings_file
            published_edit = []

            def publish_and_edit(source, target):
                publish(source, target)
                if phase == 'after_publish' and target == current and not published_edit:
                    saved = json.loads(current.read_bytes())
                    self.assertEqual(saved['autosave_count'], 25)
                    edited = json.dumps({**saved, **data}).encode('utf-8') if data is not None else raw
                    current.write_bytes(edited)
                    published_edit.append(edited)

            def edit_before_publish():
                if phase == 'before_publish':
                    active.write_bytes(raw)
                return True

            request = {'op': 'write_settings', 'settings': {'autosave_count': 25}}
            rejected = has_input and phase != 'after_publish' and kind in ('broken_json', 'invalid_value')
            with patch.object(raf, 'has_today_backup', side_effect=edit_before_publish), patch.object(
                raf, 'publish_settings_file', side_effect=publish_and_edit,
            ):
                if rejected:
                    with self.assertRaisesRegex(ValueError, r'(settings|ayarlar)\.md'):
                        raf.run(request)
                else:
                    result = raf.run(request)
            read = raf.run({'op': 'read_settings'})
            self.assertEqual(read['ai_mode'], 'approval' if has_input else 'free')
            if old and new:
                self.assertEqual(legacy.read_bytes(), seed)
            if rejected:
                self.assertEqual(active.read_bytes(), raw)
                self.assertIn(raw, [copy.read_bytes() for copy in root.glob('*.corrupt-*')])
                return

            self.assertEqual(result, read)
            self.assertFalse(list(root.glob('*.conflict-*')) + list(root.glob('*.corrupt-*')))
            if phase == 'after_publish':
                edited, = published_edit
                self.assertEqual(current.read_bytes(), edited)
            elif old and not new:
                self.assertEqual(legacy.read_bytes(), raw)

            self.assertEqual(read['autosave_count'], 50 if kind == 'broken_json' and published_edit else 25)
            open_limit = 39 if has_input and kind in ('valid', 'unknown_field') else 100
            self.assertEqual(read['open_limit'], open_limit)
            if has_input and kind == 'unknown_field':
                self.assertEqual(read['future_field'], ['ok'])
