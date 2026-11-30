import json
import tempfile
import unittest
from copy import deepcopy
from pathlib import Path

from host.raf import Raf


PROJECT = Path(__file__).resolve().parent.parent


class RevisionSixTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(dir=PROJECT)
        self.base = Path(self.temp.name)
        config = self.base / 'config.json'
        config.write_text(json.dumps({'data_root': str(self.base / 'data'), 'language': 'en'}), encoding='utf-8')
        self.raf = Raf(config)

    def tearDown(self):
        self.temp.cleanup()

    def create(self, name, tabs, fields=None, source='raf'):
        return self.raf.run({'op': 'create', 'name': name, 'tabs': tabs,
                             'fields': fields or {}, 'source': source})

    def test_empty_groups_permanent_delete_with_backup_and_log(self):
        empty = self.create('Empty', [], {'archived': True, 'topic': 'Konu'})
        full = self.create('Dolu', [{'title': 'A', 'url': 'https://a.test'}])
        result = self.raf.run({'op': 'delete_empty_groups'})
        self.assertEqual(result['deleted'], 1)
        ids = {g['id'] for g in self.raf.run({'op': 'list'})['groups']}
        self.assertEqual(ids, {full['id']})
        self.assertNotIn(empty['id'], ids)
        self.assertEqual(self.raf.run({'op': 'list_trash'})['total'], 0)
        self.assertTrue(list((self.raf.root / 'backups').rglob('*--delete_empty_groups.zip')))
        log = (self.raf.root / 'backups/empty-group-cleanup.jsonl').read_text(encoding='utf-8')
        self.assertIn(empty['id'], log)

    def test_old_index_entry_without_new_summary_fields_still_starts(self):
        # Regression: older index summaries lack newly introduced fields.
        self.create('Eski dizin', [{'title': 'A', 'url': 'https://a.test'}])
        index = json.loads((self.raf.root / 'backups/index.json').read_text(encoding='utf-8'))
        for entry in index.values():
            entry['summary'].pop('newest_tab', None)
        (self.raf.root / 'backups/index.json').write_text(json.dumps(index), encoding='utf-8')
        fresh = Raf(self.base / 'config.json')
        groups = fresh.run({'op': 'startup'})['groups']
        self.assertEqual(len(groups), 1)
        self.assertTrue(groups[0]['summary'])
        docs = fresh.run({'op': 'read_many', 'ids': [groups[0]['id']]})['documents']
        self.assertEqual(docs[groups[0]['id']]['summary'], groups[0]['summary'])

    def test_invalid_index_is_rebuilt_from_markdown(self):
        group = self.create('From Markdown', [{'title': 'Fixture', 'url': 'https://example.test/'}])
        path = self.raf.root / 'backups/index.json'
        original = json.loads(path.read_text(encoding='utf-8'))
        name = Path(group['file']).name
        for invalid in ([], {name: ['invalid']}):
            with self.subTest(invalid=invalid):
                path.write_text(json.dumps(invalid), encoding='utf-8')
                self.assert_rebuilt_index(path, original, group)
        for field, value in [('mtime', None), ('size', '1'), ('summary', []), ('document', {}),
                             ('newest_tab', {}), ('tab_count', '1'), ('tabs', [{}]), ('fields', [])]:
            with self.subTest(field=field):
                invalid = deepcopy(original)
                entry = invalid[name]
                container = entry['summary'] if field in entry['summary'] and field != 'summary' else entry
                if field in ('tabs', 'fields'):
                    container = entry['document']
                container[field] = value
                path.write_text(json.dumps(invalid), encoding='utf-8')
                self.assert_rebuilt_index(path, original, group)

    def assert_rebuilt_index(self, path, original, group):
        fresh = Raf(self.base / 'config.json')
        groups = fresh.run({'op': 'startup'})['groups']
        self.assertEqual([(item['id'], item['name'], item['tab_count']) for item in groups],
                         [(group['id'], 'From Markdown', 1)])
        self.assertEqual(json.loads(path.read_text(encoding='utf-8')), original)

    def test_site_filter_exact_and_subdomains(self):
        self.create('Sites', [
            {'title': 'A', 'url': 'https://youtube.com/a'},
            {'title': 'B', 'url': 'https://music.youtube.com/b'},
            {'title': 'C', 'url': 'https://notyoutube.com/c'}])
        def query(subdomains):
            return self.raf.run({'op': 'time_list', 'filter':
                {'site': 'youtube.com', 'subdomains': subdomains}})['total']
        self.assertEqual(query(False), 1)
        self.assertEqual(query(True), 2)
        self.assertEqual(self.raf.run({'op': 'time_list', 'filter':
            {'site': 'music.youtube.com'}})['total'], 1)

    def test_folder_names_and_empty_statistics(self):
        parent = self.raf.run({'op': 'create_folder', 'name': 'Entertainment'})
        child = self.raf.run({'op': 'create_folder', 'name': 'Anime', 'parent': parent['id']})
        self.create('A', [{'title': 'A', 'url': 'https://a.test'}], {'folder': child['id']})
        self.create('B', [{'title': 'B', 'url': 'https://b.test'}])
        self.create('Empty', [], {'folder': child['id']})
        stats = self.raf.run({'op': 'statistics'})
        self.assertEqual(stats['groups'], 2)
        self.assertIn(('Entertainment / Anime', 1), stats['folders'])
        self.assertIn(('No folder', 1), stats['folders'])
        self.assertEqual(stats['folderIds']['Entertainment / Anime'], child['id'])

    def test_import_batch_source_order_survives_different_instants(self):
        self.create('Older import second', [{'title': 'B', 'url': 'https://b.test',
            'source_order': 1, 'source_order_source': 'onetab-same',
            'imported': '2026-09-30T12:00:00+00:00'}], source='onetab-import')
        self.create('Newer import first', [{'title': 'A', 'url': 'https://a.test',
            'source_order': 0, 'source_order_source': 'onetab-same',
            'imported': '2026-09-30T12:00:03+00:00'}], source='onetab-import')
        rows = self.raf.run({'op': 'time_list'})['rows']
        self.assertEqual([r['title'] for r in rows], ['A', 'B'])

    def test_trash_search_order_and_single_tab_restore(self):
        group = self.create('Two tabs', [
            {'title': 'Bir', 'url': 'https://a.test/one'},
            {'title': 'Two', 'url': 'https://b.test/two'}])
        moved = self.raf.run({'op': 'move_to_trash', 'id': group['id'],
                              'expected_summary': group['summary']})
        path = moved['file']
        self.assertEqual(self.raf.run({'op': 'list_trash', 'query': 'b.test'})['total'], 1)
        tabs = self.raf.run({'op': 'read_trash', 'file': path})['tabs']
        self.raf.run({'op': 'restore_trash_tab', 'file': path, 'tab': tabs[0]['id']})
        remaining = self.raf.run({'op': 'read_trash', 'file': path})['tabs']
        self.assertEqual([t['title'] for t in remaining], ['Two'])
        self.assertEqual(self.raf.run({'op': 'list'})['total'], 1)


if __name__ == '__main__':
    unittest.main()
