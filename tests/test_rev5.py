import json
import subprocess
import sys
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import patch

from host.raf import Raf, uid


PROJECT = Path(__file__).resolve().parent.parent


class RevisionFiveTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(dir=PROJECT)
        self.base = Path(self.temp.name)
        self.config = self.base / 'config.json'
        self.config.write_text(json.dumps({'data_root': str(self.base / 'data')}), encoding='utf-8')
        self.raf = Raf(self.config)

    def tearDown(self):
        self.temp.cleanup()

    def create(self, name, tabs, fields=None, source='onetab-import'):
        return self.raf.run({'op': 'create', 'name': name, 'tabs': tabs,
                             'source': source, 'fields': fields or {}})

    def doc(self, group):
        return self.raf.run({'op': 'read', 'id': group['id']})

    def plan(self, operation):
        return self.raf.run({'op': 'organize', 'author': 'user',
                             'plan': {'ops': [operation]}})

    def test_imports_write_global_order_and_roundtrip(self):
        sample = 'https://a.test | A\nhttps://b.test | B\n\nhttps://c.test | C'
        result = self.raf.run({'op': 'import_onetab', 'text': sample})
        self.assertEqual(result['tab_count'], 3)
        groups = sorted(self.raf.run({'op': 'list', 'size': 10})['groups'],
                        key=lambda g: g['name'])
        tabs = [tab for group in groups for tab in self.doc(group)['tabs']]
        self.assertEqual([tab['source_order'] for tab in tabs], [0, 1, 2])
        self.assertTrue(all(tab['source_order_source'].startswith('onetab-') for tab in tabs))
        self.assertTrue(all(tab['added'] is None and tab['imported'] for tab in tabs))
        self.assertEqual(len({tab['imported'] for tab in tabs}), 1)
        self.assertEqual([tab['source_order'] for tab in self.raf.run(
            {'op': 'time_list'})['rows']], [0, 1, 2])
        imported = self.create('Yer imleri', [{'title': 'A', 'url': 'https://d.test'}],
                               source='bookmarks')
        self.assertEqual(self.doc(imported)['tabs'][0]['source_order'], 0)
        later = self.raf.run({'op': 'create', 'name': 'Yer imleri 2', 'source': 'bookmarks',
                              'imported': self.doc(imported)['tabs'][0]['imported'],
                              'source_order_start': 100,
                              'tabs': [{'title': 'B', 'url': 'https://e.test'}]})
        self.assertEqual(self.doc(later)['tabs'][0]['source_order'], 100)

    def test_migration_cli_dry_real_missing_and_undo(self):
        group = self.create('Kilitli', [{'title': 'A', 'url': 'https://a.test'}],
                            {'ai_locked': True})
        tab_id = self.doc(group)['tabs'][0]['id']
        order_file = self.base / 'onetab-2026-09-30-order.json'
        order_file.write_text(json.dumps({'order': {tab_id: {'order': 12, 'onetab_group': 7},
                                                   'BULUNMAYAN': {'order': 99}}}), encoding='utf-8')
        command = [sys.executable, str(PROJECT / 'host' / 'raf.py'), '--config',
                   str(self.config), 'migrate-order', '--file', str(order_file)]
        before = self.raf.group_path(group['id']).read_bytes()
        dry = json.loads(subprocess.check_output(command + ['--dry-run'], text=True))
        self.assertEqual(dry['matched'], 1)
        self.assertEqual(dry['unmatched'], ['BULUNMAYAN'])
        self.assertEqual(self.raf.group_path(group['id']).read_bytes(), before)
        self.assertFalse((self.raf.root / 'organize-log').exists())
        real = json.loads(subprocess.check_output(command, text=True))
        self.assertEqual(real['matched'], 1)
        doc = self.doc(group)
        self.assertEqual(doc['tabs'][0]['source_order'], 12)
        self.assertEqual(doc['tabs'][0]['source_order_source'], 'onetab-2026-09-30')
        self.assertEqual(doc['fields']['author'], 'user')
        self.raf.run({'op': 'undo_organize', 'journal': real['journal']})
        self.assertEqual(self.raf.group_path(group['id']).read_bytes(), before)

    def test_move_split_merge_cleanup_preserve_source_order(self):
        source = self.create('Kaynak', [
            {'title': 'A', 'url': 'https://a.test', 'source_order': 5},
            {'title': 'B', 'url': 'https://b.test', 'source_order': 8}])
        target = self.create('Hedef', [{'title': 'C', 'url': 'https://c.test',
                                       'source_order': 11}])
        originals = {tab['id']: (tab['source_order'], tab['added'])
                     for group in (source, target) for tab in self.doc(group)['tabs']}
        source_id = self.doc(source)['tabs'][0]['id']
        self.plan({'op': 'move_tab', 'group': source['id'], 'target': target['id'],
                   'tab': source_id, 'expected_revision': {source['id']: 1, target['id']: 1}})
        self.plan({'op': 'split_group', 'group': target['id'],
                   'expected_revision': self.doc(target)['fields']['revision'],
                   'clusters': [{'tabs': [source_id], 'name': 'Section'}]})
        split = next(g for g in self.raf.run({'op': 'list', 'size': 10})['groups']
                     if g['name'] == 'Section')
        self.plan({'op': 'merge_groups', 'groups': [source['id'], split['id']],
                   'expected_revision': {source['id']: self.doc(source)['fields']['revision'],
                                         split['id']: self.doc(split)['fields']['revision']}})
        candidate = self.doc(source)['tabs'][0]['id']
        self.plan({'op': 'cleanup_candidate', 'group': source['id'], 'tab': candidate,
                   'reason': 'stale',
                   'expected_revision': self.doc(source)['fields']['revision']})
        after = {tab['id']: (tab['source_order'], tab['added'])
                 for group in self.raf.run({'op': 'list', 'size': 10})['groups']
                 for tab in self.doc(group)['tabs']}
        self.assertEqual(after, originals)

    def test_time_list_paging_filters_and_reads_do_not_write(self):
        tabs = [{'title': f'Sekme {n}', 'url': f'https://a.test/{n}',
                 'source_order': n} for n in range(230)]
        first = self.create('One', tabs, {'color': 'blue', 'tags': ['work']})
        # A dated tab saved after the import must sort first. The date is relative to now;
        # a fixed calendar date silently became older than the import instant over time.
        later = (datetime.now(timezone.utc) + timedelta(days=1)).isoformat(timespec='seconds')
        second = self.create('Two', [{'title': 'Special', 'url': 'https://b.test',
                                      'added': later}],
                             {'color': 'red'})
        root = self.raf.root
        before = {str(p.relative_to(root)): p.stat().st_mtime_ns
                  for p in root.rglob('*') if p.is_file()}
        newest = self.raf.run({'op': 'time_list', 'sort': 'newest', 'page': 0})
        self.assertEqual(newest['total'], 231)
        self.assertEqual(len(newest['rows']), 200)
        self.assertEqual(newest['next_page'], 1)
        self.assertEqual(newest['rows'][0]['group'], second['id'])
        rest = self.raf.run({'op': 'time_list', 'page': 1})
        self.assertEqual(len(rest['rows']), 31)
        self.assertIsNone(rest['next_page'])
        oldest = self.raf.run({'op': 'time_list', 'sort': 'oldest',
                               'filter': {'groups': [first['id']]}})
        self.assertEqual(oldest['total'], 230)
        self.assertEqual(oldest['rows'][0]['source_order'], 229)
        filtered = self.raf.run({'op': 'time_list', 'filter':
                                 {'groups': [first['id']], 'query': '"Sekme 12"'}})
        self.assertTrue(filtered['rows'])
        self.assertTrue(all('Sekme 12' in tab['title'] for tab in filtered['rows']))
        after = {str(p.relative_to(root)): p.stat().st_mtime_ns
                 for p in root.rglob('*') if p.is_file()}
        self.assertEqual(after, before)

    def test_time_list_finds_saved_duplicates_before_search_and_group_filters(self):
        url = 'https://a.test/article'
        first = self.create('First', [{'url': url, 'title': 'Reading copy'},
                                     {'url': url + '#section', 'title': 'Different section'}])
        second = self.create('Second', [{'url': url, 'title': 'Reference copy'}])
        filt = {'duplicates_only': True}
        copies = self.raf.run({'op': 'time_list', 'filter': filt})
        self.assertIs(copies['duplicates_only'], True)
        self.assertEqual(copies['total'], 2)
        self.assertEqual({row['group'] for row in copies['rows']}, {first['id'], second['id']})
        self.assertEqual({row['url'] for row in copies['rows']}, {url})
        narrowed = self.raf.run({'op': 'time_list', 'filter': {
            **filt, 'groups': [first['id']], 'query': 'Reading'}})
        self.assertEqual([row['title'] for row in narrowed['rows']], ['Reading copy'])

    def test_same_second_saves_have_deterministic_order(self):
        fixed = '2026-10-15T10:00:00+00:00'
        with patch('host.raf.now', return_value=fixed):
            first = self.create('One', [{'title': f'A{n}', 'url': f'https://a.test/{n}'}
                                        for n in range(5)], source='raf')
            second = self.create('Two', [{'title': f'B{n}', 'url': f'https://b.test/{n}'}
                                         for n in range(5)], source='raf')
        newest = self.raf.run({'op': 'time_list', 'sort': 'newest'})['rows']
        self.assertEqual([row['title'] for row in newest],
                         [f'B{n}' for n in range(5)] + [f'A{n}' for n in range(5)])
        self.assertEqual({row['group'] for row in newest[:5]}, {second['id']})
        oldest = self.raf.run({'op': 'time_list', 'sort': 'oldest'})['rows']
        self.assertEqual(oldest, list(reversed(newest)))
        self.assertLess(first['id'], second['id'])

    def test_order_migration_requires_explicit_source(self):
        with self.assertRaises(ValueError):
            self.raf.run({'op': 'migrate_order', 'order': {}, 'dry_run': True})

    def test_ids_are_strictly_increasing_within_a_millisecond(self):
        with patch('host.raf.time.time', return_value=1_790_000_000.0):
            ids = [uid() for _ in range(500)]
        self.assertEqual(ids, sorted(ids))
        self.assertEqual(len(set(ids)), 500)
        self.assertTrue(all(len(x) == 26 for x in ids))

    def test_empty_cleanup_deletes_all_empty_groups(self):
        empty = self.create('Empty archive', [], {'archived': True})
        active = self.create('Etkin', [], {'archived': False})
        full = self.create('Full archive', [{'title': 'A', 'url': 'https://a.test'}],
                           {'archived': True})
        self.assertEqual(self.raf.run({'op': 'delete_empty_groups'}), {'deleted': 2})
        remaining = {g['id'] for g in self.raf.run({'op': 'list'})['groups']}
        self.assertEqual(remaining, {full['id']})
        self.assertEqual(self.raf.run({'op': 'list_trash'})['total'], 0)
        self.assertTrue(list((self.raf.root / 'backups').rglob('*--delete_empty_groups.zip')))
        self.assertEqual(self.raf.run({'op': 'delete_empty_groups'}), {'deleted': 0})
