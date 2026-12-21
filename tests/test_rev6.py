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

    def test_trash_restore_keeps_one_edited_title_and_preserves_extra_markdown(self):
        extra = '# Reading notes\n\nRead the introduction first.\n\n    Example code'
        urls = ['https://a.test/', 'https://b.test/']
        for mode in ('group', 'remaining group', 'last tab'):
            with self.subTest(mode=mode):
                group = self.raf.run({'op': 'create', 'name': 'Reading', 'extra_body': extra,
                                      'tabs': [{'url': url} for url in urls]})
                path = self.raf.root / group['file']
                markdown = path.read_text(encoding='utf-8').replace('# Reading\n', '# Edited reading title\n', 1)
                path.write_text(markdown, encoding='utf-8')
                path = self.raf.run({'op': 'move_to_trash', 'id': group['id'],
                                     'expected_summary': self.raf.summary(path)['summary']})['file']
                first, last = self.raf.run({'op': 'read_trash', 'file': path})['tabs']
                if mode != 'group':
                    partial = self.raf.run({'op': 'restore_trash_tab', 'file': path, 'tab': first['id']})
                    self.assertNotIn('Reading notes', self.raf.run({'op': 'read', 'id': partial['id']})['body'])
                request = {'op': 'restore_trash_tab', 'file': path, 'tab': last['id']} if mode == 'last tab' else {
                    'op': 'restore_trash', 'file': path}
                restored = self.raf.run(request)
                doc = self.raf.run({'op': 'read', 'id': restored['id']})
                self.assertEqual([tab['url'] for tab in doc['tabs']], urls if mode == 'group' else urls[1:])
                self.assertEqual(doc['fields']['name'], 'Reading')
                self.assertEqual([line for line in doc['body'].splitlines() if line.startswith('# ')],
                                 ['# Edited reading title', '# Reading notes'])
                self.assertIn(extra, doc['body'])
                self.assertEqual(self.raf.run({'op': 'list_trash'})['total'], 0)

    def test_reminder_of_a_trashed_group_moves_on_with_its_last_tab_only(self):
        group, own = '2099-01-01T10:00:00+01:00', '2099-02-02T10:00:00+01:00'
        for mode in ('remaining group', 'last tab'):
            with self.subTest(mode=mode):
                saved = self.raf.run({'op': 'create', 'name': 'Trip', 'fields': {'snooze_until': group},
                                      'tabs': [{'url': 'https://a.test/', 'snooze_until': own},
                                               {'url': 'https://b.test/'}]})
                path = self.raf.run({'op': 'move_to_trash', 'id': saved['id'],
                                     'expected_summary': saved['summary']})['file']
                first, last = self.raf.run({'op': 'read_trash', 'file': path})['tabs']
                one = self.raf.run({'op': 'restore_trash_tab', 'file': path, 'tab': first['id']})
                doc = self.raf.run({'op': 'read', 'id': one['id']})
                self.assertNotIn('snooze_until', doc['fields'])
                self.assertEqual(doc['tabs'][0]['snooze_until'], own)
                request = {'op': 'restore_trash_tab', 'file': path, 'tab': last['id']} if mode == 'last tab' else {
                    'op': 'restore_trash', 'file': path}
                rest = self.raf.run({'op': 'read', 'id': self.raf.run(request)['id']})
                self.assertEqual(rest['fields']['snooze_until'], group)

    def test_restoring_one_trash_tab_keeps_other_records_with_the_same_id(self):
        tab_id = '01ARZ3NDEKTSV4RRFFQ69G5FAV'
        group = self.create('Legacy copies', [
            {'id': tab_id, 'title': 'First copy', 'url': 'https://a.test/', 'note': 'First note'},
            {'id': tab_id, 'title': 'Second copy', 'url': 'https://a.test/', 'note': 'Second note'}])
        rows = self.raf.run({'op': 'time_list', 'sort': 'oldest'})['rows']
        self.assertEqual([(row['title'], row['tab_position']) for row in rows],
                         [('Second copy', 1), ('First copy', 0)])
        self.assertTrue(all(row['group_summary'] == group['summary'] for row in rows))
        path = self.raf.run({'op': 'move_to_trash', 'id': group['id'],
                             'expected_summary': group['summary']})['file']
        self.assertEqual([tab['id'] for tab in self.raf.run({'op': 'read_trash', 'file': path})['tabs']],
                         [tab_id, tab_id])

        def restore_note():
            restored = self.raf.run({'op': 'restore_trash_tab', 'file': path, 'tab': tab_id})
            docs = self.raf.run({'op': 'read_many', 'ids': [restored['id']]})['documents']
            return [tab['note'] for tab in docs[restored['id']]['tabs']]

        self.assertEqual(restore_note(), ['First note'])
        self.assertEqual([tab['title'] for tab in self.raf.run({'op': 'read_trash', 'file': path})['tabs']],
                         ['Second copy'])
        self.assertEqual(restore_note(), ['Second note'])
        self.assertEqual(self.raf.run({'op': 'list_trash'})['total'], 0)


if __name__ == '__main__':
    unittest.main()
