"""Exercise the same requests against the native host and the browser store."""
import itertools
import json
import os
import re
import subprocess
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import patch

from host import messages, organize, raf


ROOT = Path(__file__).resolve().parent.parent
INSTANT = datetime(2026, 11, 25, 12, tzinfo=timezone.utc)
STAMP = INSTANT.isoformat()
HOST_UID = re.compile(r'[AB]\d{25}')
HASH = re.compile(r'[a-f0-9]{64}')
STAMPED_PATH = re.compile(r'(backups|organize-log)/\d{4}-\d\d/[^/]*?--([^/]+\.(?:zip|json))')
TIMESTAMP = re.compile(r'^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$')


def node(steps):
    result = subprocess.run(
        ['node', '--import', './extension/locale-setup.mjs', 'tests/parity-runner.mjs'],
        cwd=ROOT, input=json.dumps({'steps': steps, 'instant': STAMP}),
        encoding='utf-8', capture_output=True, timeout=30, check=True,
        env={**os.environ, 'TZ': 'UTC'},
    )
    return json.loads(result.stdout)


def ref(index, *keys):
    return {'$ref': [index, *keys]}


def resolve(value, outcomes):
    if isinstance(value, list):
        return [resolve(item, outcomes) for item in value]
    if isinstance(value, dict):
        if '$ref' in value:
            index, *keys = value['$ref']
            result = outcomes[index]['result']
            for key in keys:
                result = result[key]
            return result
        return {key: resolve(item, outcomes) for key, item in value.items()}
    return value


def normalize(outcomes, steps):
    ids = {}
    hashes = {}

    def markdown(value):
        return '\n'.join(
            '  - meta: ' + json.dumps(json.loads(line[10:]), ensure_ascii=False, sort_keys=True)
            if line.startswith('  - meta: ') else line
            for line in value.split('\n')
        )

    def clean(value, key=None):
        if isinstance(value, dict):
            return {
                clean(name): clean(item, name)
                for name, item in value.items()
            }
        if isinstance(value, (list, tuple)):
            return [clean(item) for item in value]
        if not isinstance(value, str):
            return value
        if key in {'date', 'last_backup'} and TIMESTAMP.fullmatch(value):
            # The host reports backup filesystem mtime at microsecond precision.
            return '<date>'
        if key == 'summary' and HASH.fullmatch(value):
            return hashes.setdefault(value, f'<checksum {len(hashes) + 1}>')
        value = STAMPED_PATH.sub(r'\1/<stamp>--\2', value)
        value = HOST_UID.sub(lambda match: ids.setdefault(match[0], f'<id {len(ids) + 1}>'), value)
        return markdown(value) if key in {'body', 'text'} else value

    normalized = []
    for step, outcome in zip(steps, outcomes):
        result = outcome.get('result', {})
        if step['op'] in {'startup', 'list_folders'}:
            # The host enumerates folders in filesystem order.
            outcome = {**outcome, 'result': {**result, 'folders': sorted(result['folders'], key=lambda f: f['id'])}}
        item = clean(outcome)
        result = item.get('result', {})
        if step['op'] == 'backup':
            # Physical ZIP size and logical snapshot size use different encodings.
            result.pop('size', None)
        elif step['op'] == 'list_backups':
            result.pop('total_size', None)
            for backup in result['backups']:
                backup.pop('size', None)
        elif step['op'] == 'changes':
            # The host's mtime and the browser's content token are opaque to callers.
            result['signature'] = sorted(result['signature'])
        normalized.append(item)
    return normalized


def sequence():
    steps = []

    def add(op, **fields):
        index = len(steps)
        steps.append({'op': op, **fields})
        return index

    add('startup')
    root = add('create_folder', name='Research')
    child = add('create_folder', name='Reading', parent=ref(root, 'id'), order=2)
    add('edit_folder', id=ref(child, 'id'), pinned=True)
    add('list_folders')
    add('write_settings', settings={'open_limit': 24, 'trash_retention': '30'})
    add('read_settings')
    a = add('create', name='Alpha', folder=ref(child, 'id'), fields={'name_source': 'automatic'}, tabs=[
        {'title': r'[Guide]\Draft', 'url': 'https://example.test/a|b) c', 'tags': ['a,b', 'é']},
        {'title': 'Notes', 'url': 'https://example.test/notes', 'note': 'Read later',
         'last_opened': STAMP, 'open_count': 3},
    ])
    b = add('create', name='Beta', tabs=[{'url': 'https://sub.example.test/b'}])
    add('list', size=1)
    add('read', id=ref(a, 'id'))
    add('read_many', ids=[ref(a, 'id'), ref(b, 'id')])
    edit = add('edit', id=ref(a, 'id'), expected_revision=ref(a, 'revision'),
               expected_summary=ref(a, 'summary'), fields={'name': 'Alpha revised', 'starred': True, 'note': 'Keep'})
    add('edit', id=ref(a, 'id'), expected_revision=ref(a, 'revision'),
        expected_summary=ref(edit, 'summary'), fields={'note': 'Stale revision'})
    add('edit', id=ref(a, 'id'), expected_revision=ref(edit, 'revision'),
        expected_summary=ref(a, 'summary'), fields={'note': 'Stale summary'})
    add('search', query='guide', starred=True, with_notes=True, whole_word=True)
    add('time_list', sort='oldest', filter={'site': 'example.test', 'subdomains': True})
    add('statistics')
    changes = add('changes', signature={})
    add('changes', signature=ref(changes, 'signature'))
    add('write_last_save', groups=[{'id': ref(a, 'id'), 'summary': ref(edit, 'summary')}],
        tabs=[{'url': 'https://example.test/notes', 'opened': True}])
    add('read_last_save')
    add('delete_last_save')
    add('read_last_save')
    moved = add('move_to_trash', id=ref(b, 'id'), expected_summary=ref(b, 'summary'))
    add('list_trash', query='sub.example')
    add('read_trash', file=ref(moved, 'file'))
    restored = add('restore_trash', file=ref(moved, 'file'))
    add('merge', ids=[ref(a, 'id'), ref(restored, 'id')], name='Combined')
    add('delete_folder', id=ref(child, 'id'))
    add('delete_folder', id=ref(root, 'id'))
    onetab = 'https://tab.test/a | First\nnot a URL\n\nhttps://tab.test/b | Last'
    add('preview_onetab', text=onetab)
    add('import_onetab', text=onetab)
    add('startup')
    add('time_list', filter={'site': 'tab.test'})
    snap = add('save_snapshot', windows=[{'tabs': [{'url': 'https://snapshot.test'}]}])
    add('list_snapshots')
    add('read_snapshot', file=ref(snap, 'file'))
    add('create', name='Empty')
    add('delete_empty_groups')
    add('prune_trash')
    add('empty_trash')
    backup = add('backup', reason='parity')
    add('list_backups')
    add('create', name='After backup', tabs=[{'url': 'https://extra.test'}])
    add('write_settings', settings={'open_limit': 32})
    add('restore_backup', file=ref(backup, 'file'))
    add('startup')
    add('list_backups')
    add('list_suggestions')
    add('organize_journals')
    add('conflicts')
    source = add('create', name='Split source', tabs=[
        {'url': 'https://split.test'}, {'url': 'https://www.google.com/'},
    ])
    doc = add('read', id=ref(source, 'id'))
    add('organize', author='user', plan={'ops': [{
        'op': 'split_group', 'group': ref(source, 'id'), 'expected_revision': ref(source, 'revision'),
        'clusters': [{'existing': True, 'part': {'order': 1, 'total': 2}},
                     {'name': 'Split target', 'part': {'order': 2, 'total': 2},
                      'tabs': [ref(doc, 'tabs', 1, 'id')]}],
    }]})
    cleanup = add('preview_cleanup')
    add('cleanup_by_rules')
    last = add('list', page=5, size=1)
    add('keep_cleanup', group=ref(last, 'groups', 0, 'id'), tab=ref(cleanup, 'candidates', 0, 'tab'))
    add('statistics')
    return steps


class LocalParityTests(unittest.TestCase):
    def test_operations_match_native_host(self):
        steps = sequence()
        ticks = itertools.count(1)
        ids = itertools.count(1)

        class Clock(datetime):
            @classmethod
            def now(cls, tz=None):
                time = INSTANT + timedelta(microseconds=next(ticks))
                return time.astimezone(tz) if tz else time.replace(tzinfo=None)

        with tempfile.TemporaryDirectory() as directory:
            config = Path(directory) / 'config.json'
            config.write_text(json.dumps({
                'data_root': str(config.parent / 'data'), 'language': 'en',
            }), encoding='utf-8')
            host = raf.Raf(config)
            native = []
            clock = {'datetime': Clock, 'now': lambda: STAMP, 'uid': lambda: f'A{next(ids):025d}'}
            with patch.multiple(raf, **clock), patch.multiple(organize, **clock), \
                    patch('host.raf.time.time', return_value=INSTANT.timestamp()):
                for step in steps:
                    request = resolve(step, native)
                    try:
                        native.append({'result': host.run(request)})
                    except ValueError as error:
                        native.append({'error': str(error)})

        browser = node(steps)
        self.assertGreaterEqual(len(steps), 25)
        self.assertEqual(len(browser), len(native))
        self.assertEqual([i for i, result in enumerate(native) if 'error' in result],
                         [i for i, step in enumerate(steps)
                          if step.get('fields', {}).get('note', '').startswith('Stale')])
        for index, (expected, actual) in enumerate(zip(normalize(native, steps), normalize(browser, steps))):
            with self.subTest(index=index, op=steps[index]['op']):
                self.assertEqual(actual, expected)

    def test_onetab_preview_reports_a_malformed_address_in_both_stores(self):
        bad = 'https://[invalid | Broken'
        steps = [{'op': 'preview_onetab', 'text': f'https://example.test | Valid\n{bad}'}]
        expected = {'invalid': [{'line': 2, 'text': bad}], 'group_count': 1, 'tab_count': 2}
        with tempfile.TemporaryDirectory() as directory:
            config = Path(directory) / 'config.json'
            config.write_text(json.dumps({'data_root': str(Path(directory) / 'data')}), encoding='utf-8')
            self.assertEqual(raf.Raf(config).run(steps[0]), expected)
        self.assertEqual(node(steps), [{'result': expected}])

    def test_search_operators_find_the_same_tabs_in_both_stores(self):
        cases = {
            'title:recipe': ['Bread recipe', 'Soup Recipe'],
            'title:"soup recipe"': ['Soup Recipe'],
            '"recipe soup"': [],
            'recipe -soup': ['Bread recipe'],
            'recipe -"soup recipe"': ['Bread recipe'],
            'SITE:example.com': ['Bread recipe', 'Soup Recipe'],
            '-site:example.com -group:world': ['Mixer review', 'Price list'],
            'url:/list': ['Price list'],
            'note:oven': ['Bread recipe'],
            'note:weekend': ['Mixer review', 'Price list'],
            'group:kitchen': ['Bread recipe', 'Soup Recipe'],
            'group:shopping review': ['Mixer review'],
            '-group:kitchen -title:price -group:world': ['Mixer review'],
            # No operators: every word, in any order and in any field of the tab or its group.
            'soup recipe': ['Soup Recipe'],
            'recipe soup': ['Soup Recipe'],
            'kitchen oven bread': ['Bread recipe'],
            'recipe list': [],
            'shopping mixer': ['Mixer review'],
            # Accents do not matter, in the query or in the saved text.
            'lozko': ['Łóżko dziecięce'],
            'ŁÓŻKO dzieciece': ['Łóżko dziecięce'],
            'kosu ayakkabisi': ['KOŞU AYAKKABISI'],
            'koşu ayakkabısı': ['KOŞU AYAKKABISI'],
            'istanbul': ['İstanbul'],
            'группа еж': ['Группа ёж'],
            'が': [],
            '5" - mixer': [],
            'title:': [],
        }
        steps = [
            {'op': 'create_folder', 'name': 'Shopping'},
            {'op': 'create', 'name': 'Kitchen', 'tabs': [
                {'title': 'Soup Recipe', 'url': 'https://www.example.com/soup'},
                {'title': 'Bread recipe', 'url': 'https://example.com/bread', 'note': 'Oven at 230'}]},
            {'op': 'create', 'name': 'Later', 'folder': ref(0, 'id'), 'fields': {'note': 'Weekend'}, 'tabs': [
                {'title': 'Mixer review', 'url': 'https://notexample.com/mixer'},
                {'title': 'Price list', 'url': 'https://shop.test/list?from=example.com'}]},
            {'op': 'create', 'name': 'World', 'tabs': [
                {'title': title, 'url': f'https://world.test/{number}'} for number, title in enumerate(
                    ('Łóżko dziecięce', 'KOŞU AYAKKABISI', 'İstanbul', 'Группа ёж', 'かばん'))]},
        ]
        prepared = len(steps)
        for query in cases:
            steps += [{'op': 'time_list', 'filter': {'query': query}}, {'op': 'search', 'query': query}]
        with tempfile.TemporaryDirectory() as directory:
            config = Path(directory) / 'config.json'
            config.write_text(json.dumps({'data_root': str(config.parent / 'data')}), encoding='utf-8')
            host = raf.Raf(config)
            native = []
            for step in steps:
                native.append({'result': host.run(resolve(step, native))})
        for store, outcomes in (('native', native), ('browser', node(steps))):
            groups = {outcomes[index]['result']['id'] for index in (1, 2, 3)}
            for number, (query, titles) in enumerate(cases.items()):
                with self.subTest(store=store, query=query):
                    rows, found = (item['result'] for item in outcomes[prepared + number * 2:][:2])
                    self.assertEqual(sorted(row['title'] for row in rows['rows']), titles)
                    self.assertEqual(set(found['ids']), {row['group'] for row in rows['rows']})
                    self.assertLessEqual(set(found['ids']), groups)
                    operators = query not in ('title:', 'lozko', 'istanbul', 'が')
                    self.assertEqual((rows.get('operators', False), found.get('operators', False)),
                                     (operators, operators))

    def test_site_names_outside_ascii_find_the_same_tabs_in_both_stores(self):
        # A browser saves the punycode address; an imported file may hold the readable one.
        addresses = ['https://xn--mnchen-3ya.de/a', 'https://shop.münchen.de/b', 'https://xn--strae-oqa.test/c',
                     'https://munchen.de/d', 'https://xn--r8jz45g.jp/e']
        cases = {'münchen.de': [0, 1], 'MÜNCHEN.de': [0, 1], 'mu\u0308nchen.de': [0, 1], 'xn--mnchen-3ya.de': [0, 1],
                 'straße.test': [2], 'strasse.test': [], '例え。jp': [4], 'münchen.de/a': []}
        steps = [{'op': 'create', 'name': 'Sites',
                  'tabs': [{'title': str(index), 'url': url} for index, url in enumerate(addresses)]}]
        for site in cases:
            steps += [{'op': 'time_list', 'filter': {'site': site, 'subdomains': True}},
                      {'op': 'time_list', 'filter': {'query': f'site:{site}'}},
                      {'op': 'time_list', 'filter': {'query': f'-site:{site}'}}]
        with tempfile.TemporaryDirectory() as directory:
            config = Path(directory) / 'config.json'
            config.write_text(json.dumps({'data_root': str(config.parent / 'data')}), encoding='utf-8')
            host = raf.Raf(config)
            native = [{'result': host.run(step)} for step in steps]
        for store, outcomes in (('native', native), ('browser', node(steps))):
            for number, (site, expected) in enumerate(cases.items()):
                with self.subTest(store=store, site=site):
                    found = [sorted(int(row['title']) for row in outcome['result']['rows'])
                             for outcome in outcomes[1 + number * 3:][:3]]
                    rest = [index for index in range(len(addresses)) if index not in expected]
                    self.assertEqual(found, [expected, expected, rest])

    def test_markdown_round_trip_in_both_directions(self):
        group_id, folder_id, tab_id = ('0' * 25 + digit for digit in '123')
        field_data = {'schema': 'raf/v2', 'id': group_id, 'name': 'Native [group]', 'revision': 7,
                      'folder': folder_id, 'future': {'unknown': 'é'}}
        tab_data = {'id': tab_id, 'url': 'https://example.test/a|b) c', 'title': r'[title]\name',
                    'note': 'chapter 3', 'tags': ['a,b', 'two words'], 'open_count': 2,
                    'tab_group': {'name': 'Reading', 'color': 'blue', 'collapsed': False}}
        path = f'groups/{group_id}--native.md'
        with messages.language('en'):
            text = raf.render(field_data, [tab_data], '## Notes\n\nKeep this paragraph.')
            output = node([
                {'op': 'import_library', 'files': {
                    path: text,
                    f'folders/{folder_id}.md': json.dumps(
                        {'schema': 'raf/v2', 'id': folder_id, 'name': 'Reading', 'parent': None}),
                    'settings.md': '{"open_limit":31}',
                }},
                {'op': 'read', 'id': group_id},
                {'op': 'export_library'},
            ])
            self.assertEqual(output[0], {'result': {'group_count': 1, 'folder_count': 1, 'tab_count': 1}})
            native = raf.parse(text)
            self.assertEqual(output[1]['result']['fields'], native['fields'])
            self.assertEqual(output[1]['result']['tabs'], native['tabs'])
            files = output[2]['result']['files']
            self.assertEqual(files[path], text)
            self.assertEqual(raf.parse(files[path]), native)
            self.assertIn(f'folders/{folder_id}.json', files)
            self.assertEqual(json.loads(files['settings.json'])['open_limit'], 31)

            generated = node([
                {'op': 'create', 'name': 'Browser [group]', 'tabs': [tab_data],
                 'extra_body': '## Notes\n\nSaved in the browser.'},
                {'op': 'export_library'},
            ])
            browser_group = generated[0]['result']
            browser_text = generated[1]['result']['files'][browser_group['file']]
            parsed = raf.parse(browser_text)
            self.assertEqual(parsed['fields']['id'], browser_group['id'])
            self.assertEqual(parsed['fields']['name'], 'Browser [group]')
            self.assertIn('Saved in the browser.', parsed['body'])
            for key, expected in tab_data.items():
                self.assertEqual(parsed['tabs'][0][key], expected, key)
