import json
import tempfile
import unittest
from pathlib import Path

from host.raf import Raf


class RevisionFourTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(dir=Path(__file__).parent.parent)
        base = Path(self.temp.name)
        config = base / 'config.json'
        config.write_text(json.dumps({'data_root': str(base / 'data'), 'language': 'en'}), encoding='utf-8')
        self.raf = Raf(config)

    def tearDown(self):
        self.temp.cleanup()

    def create(self, name='Grup', fields=None, url='https://example.org/a'):
        return self.raf.run({'op': 'create', 'name': name, 'fields': fields or {},
                             'tabs': [{'title': name, 'url': url}]})

    def test_reads_never_write_and_counter_is_bounded(self):
        item = self.create()
        root = self.raf.root
        before = {str(p.relative_to(root)): p.stat().st_mtime_ns
                  for p in root.rglob('*') if p.is_file()}
        requests = [{'op': 'startup'}, {'op': 'list'},
                    {'op': 'read', 'id': item['id']},
                    {'op': 'read_many', 'ids': [item['id']]},
                    {'op': 'search', 'query': 'example'},
                    {'op': 'status'}, {'op': 'statistics'},
                    {'op': 'conflicts'}, {'op': 'changes'}]
        for index in range(100):
            self.raf.run(requests[index % len(requests)])
        after = {str(p.relative_to(root)): p.stat().st_mtime_ns
                 for p in root.rglob('*') if p.is_file()}
        self.assertEqual(before, after)
        counter = root / 'backups' / 'counter.json'
        initial = counter.read_bytes()
        self.assertEqual(self.raf.run({'op': 'prune_trash'}), {'deleted': 0})
        self.assertEqual(self.raf.run({'op': 'empty_trash'}), {'deleted': 0})
        self.assertEqual(counter.read_bytes(), initial)
        self.assertEqual(before, {str(p.relative_to(root)): p.stat().st_mtime_ns
                                  for p in root.rglob('*') if p.is_file()})
        self.assertLessEqual(len(json.loads(initial)), 100)

    def test_small_write_avoids_full_snapshot(self):
        from unittest.mock import patch
        self.create()
        with patch.object(self.raf, 'backup_files', side_effect=AssertionError('tam okuma')):
            self.raf.run({'op': 'write_settings', 'settings': {'autosave_count': 7}})
        self.assertEqual(self.raf.settings()['autosave_count'], 7)

    def test_host_statistics_cache_and_startup(self):
        self.create(fields={'color': 'blue'})
        initial = self.raf.run({'op': 'startup'})
        self.assertEqual(initial['total'], 1)
        first = self.raf.run({'op': 'statistics'})
        second = self.raf.run({'op': 'statistics'})
        self.assertIs(first, second)
        self.assertEqual(first['tabs'], 1)
        self.create('Other', url='https://example.org/b')
        self.assertEqual(self.raf.run({'op': 'statistics'})['tabs'], 2)

    def test_statistics_follow_a_folder_renamed_by_another_process(self):
        folder = self.raf.run({'op': 'create_folder', 'name': 'Old'})['id']
        self.create(fields={'folder': folder})
        self.assertEqual(self.raf.run({'op': 'statistics'})['folders'], [('Old', 1)])
        signature, result, _ = self.raf._statistics_cache
        Raf(self.raf.config_path).run({'op': 'edit_folder', 'id': folder, 'name': 'Renamed'})
        self.raf._statistics_cache = (signature, result, float('-inf'))
        self.assertEqual(self.raf.run({'op': 'statistics'})['folders'], [('Renamed', 1)])

    def test_locked_target_ai_note_and_cleanup_rule(self):
        source = self.create('Kaynak', url='https://youtube.com/')
        target = self.create('Hedef', {'ai_locked': True}, 'https://youtube.com/watch?v=abc')
        tab_id = self.raf.run({'op': 'read', 'id': source['id']})['tabs'][0]['id']
        result = self.raf.run({'op': 'organize', 'dry_run': True, 'author': 'test-agent',
            'plan': {'ops': [
                {'op': 'move_tab', 'group': source['id'], 'target': target['id'],
                 'tab': tab_id, 'expected_revision': {source['id']: 1, target['id']: 1}},
                {'op': 'update_group', 'group': source['id'], 'expected_revision': 1,
                 'fields': {'ai_note': 'sil'}}]}})
        self.assertEqual([entry['status'] for entry in result['ops']],
                         ['rejected', 'rejected'])
        self.assertIn('AI lock', result['ops'][0]['error'])
        self.assertIn('Unsupported field', result['ops'][1]['error'])
        candidates = self.raf.run({'op': 'preview_cleanup'})['candidates']
        self.assertEqual([(c['group'], c['reason']) for c in candidates],
                         [(source['id'], 'blank_page')])


if __name__ == '__main__':
    unittest.main()
