import io
import json
import struct
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from host.raf import Raf, receive


class LibraryBoundaryTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        directory = Path(temporary.name).resolve()
        config = directory / 'config.json'
        config.write_text(json.dumps({'data_root': str(directory / 'library')}), encoding='utf-8')
        self.raf = Raf(config)
        self.group = self.raf.run({'op': 'create', 'name': 'Fixture', 'tabs': [
            {'url': 'https://example.test/', 'title': 'Example'}]})
        self.path = self.raf.root / self.group['file']

    def edit(self):
        return self.raf.run({'op': 'edit', 'id': self.group['id'],
                             'expected_revision': self.group['revision'],
                             'expected_summary': self.group['summary'], 'fields': {'name': 'Updated'}})

    def test_edit_uses_unique_temporary_files_for_data_and_rollback(self):
        original = tempfile.NamedTemporaryFile
        with patch('host.raf.tempfile.NamedTemporaryFile', wraps=original) as temporary:
            self.edit()
        staging = [call for call in temporary.call_args_list
                   if call.kwargs.get('dir') == self.path.parent]
        self.assertEqual(len(staging), 2)

    def link(self, path, target):
        try:
            path.symlink_to(target)
        except (NotImplementedError, OSError) as error:
            self.skipTest(f'Symbolic links unavailable: {error}')

    def test_edit_leaves_existing_sidecar_link_alone(self):
        sidecar = self.path.with_suffix('.md.bak')
        note = self.path.parent / 'notes.txt'
        note.write_text('Fixture note', encoding='utf-8')
        self.link(sidecar, note)
        self.assertEqual(self.edit()['name'], 'Updated')
        self.assertTrue(sidecar.is_symlink())
        self.assertEqual(note.read_text(encoding='utf-8'), 'Fixture note')

    def test_edit_backup_and_restore_leave_external_sidecar_targets_unchanged(self):
        outside = self.raf.root.parent / 'outside.txt'
        outside.write_bytes(b'Unrelated fixture')
        mtime = outside.stat().st_mtime_ns
        backups = self.raf.root / 'backups'
        sidecars = [self.path.with_suffix('.md.bak'), self.path.with_suffix('.md.tmp'),
                    self.path.with_name('.raf-existing-stage'), backups / '.raf-existing-backup']
        for sidecar in sidecars:
            self.link(sidecar, outside)

        self.assertEqual(self.edit()['name'], 'Updated')
        backup = self.raf.run({'op': 'backup'})
        self.assertEqual(self.raf.run({'op': 'restore_backup', 'file': backup['file']})['restored'], 1)
        self.assertTrue(all(sidecar.is_symlink() for sidecar in sidecars))
        self.assertEqual(outside.read_bytes(), b'Unrelated fixture')
        self.assertEqual(outside.stat().st_mtime_ns, mtime)

    def test_zip_writes_reject_links_at_reserved_archive_paths(self):
        outside = self.raf.root.parent / 'outside.txt'
        outside.write_bytes(b'Unrelated fixture')
        mtime = outside.stat().st_mtime_ns
        backup = self.raf.run({'op': 'backup'})
        target = self.raf.path('backups/fixture.zip')
        self.link(target, outside)
        with patch.object(self.raf, 'backup_destination', return_value=target):
            with self.assertRaises(ValueError):
                self.raf.run({'op': 'backup'})
        pending = self.raf.config_path.with_name('restore-pending.zip')
        self.link(pending, outside)
        with self.assertRaises(ValueError):
            self.raf.write_backup_archive(pending)
        with self.assertRaises(ValueError):
            self.raf.run({'op': 'restore_backup', 'file': backup['file']})
        self.assertTrue(pending.is_symlink())
        self.assertEqual(outside.read_bytes(), b'Unrelated fixture')
        self.assertEqual(outside.stat().st_mtime_ns, mtime)

    def test_conflict_validates_the_derived_path_for_a_regular_original(self):
        copy = self.path.with_name(self.path.stem + '.sync-conflict-fixture.md')
        copy.write_bytes(self.path.read_bytes())
        validate = getattr(self.raf, 'checked_path', lambda path: path)
        with patch.object(self.raf, 'checked_path', wraps=validate, create=True) as checked:
            _, original = self.raf.conflict_paths(copy.relative_to(self.raf.root).as_posix())
        self.assertEqual(original, self.path)
        checked.assert_any_call(original)

    def test_conflict_and_suggestion_readers_require_regular_entries(self):
        copy = self.path.with_name(self.path.stem + '.sync-conflict-fixture.md')
        copy.write_bytes(self.path.read_bytes())
        conflict = {'op': 'read_conflict', 'file': copy.relative_to(self.raf.root).as_posix()}
        self.assertEqual(self.raf.run(conflict)['left'], self.raf.run(conflict)['right'])
        other = self.path.with_suffix('.original')
        self.path.rename(other)
        self.link(self.path, other)
        with self.assertRaises(ValueError):
            self.raf.run(conflict)

        folder = self.raf.root / 'suggestions'
        folder.mkdir()
        note = folder / 'real.json'
        note.write_text('{"author": "fixture", "plan": {"ops": []}}', encoding='utf-8')
        self.link(folder / 'alias.json', note)
        result = self.raf.run({'op': 'list_suggestions'})
        self.assertEqual([item['file'] for item in result['suggestions']], ['suggestions/real.json'])

    def test_rejects_invalid_setting_before_entering_write_lock(self):
        with patch.object(self.raf, 'lock', side_effect=AssertionError('write path entered')):
            with self.assertRaises(ValueError):
                self.raf.run({'op': 'write_settings', 'settings': {'autosave_count': 'many'}})


class NativeFrameTests(unittest.TestCase):
    def test_frame_with_short_body_is_reported_as_incomplete(self):
        payload = b'{"op":"status"}'
        stream = io.BytesIO(struct.pack('<I', len(payload)) + payload[:-1])
        with self.assertRaises(EOFError):
            receive(stream)

    def test_frame_parse_error_leaves_stream_aligned(self):
        from host.raf import InvalidFrame

        value = b'{"op":"status"}'
        frame = struct.pack('<I', len(value)) + value
        stream = io.BytesIO(frame + frame)
        with patch('host.raf.json.loads', side_effect=ValueError('fixture parser error')):
            with self.assertRaises(InvalidFrame):
                receive(stream)
        self.assertEqual(receive(stream), {'op': 'status'})
