"""Exercise the de8e421/ec0ba00 extension contract through the native host."""
import json
import subprocess
import sys
import tempfile
import threading
import unittest
import zipfile
from contextlib import contextmanager
from pathlib import Path

from host.raf import receive, send

PROJECT = Path(__file__).resolve().parents[1]
OLD = 'de8e4215cb7cbc478d6695ad04b66ee430d1b702'
CURRENT_HOST = PROJECT / 'host' / 'raf.py'
EXISTING_GROUP = '01JT0000000000000000000001'
EXISTING_TAB = '01JT0000000000000000000002'
SAVED_TABS = ('01JT0000000000000000000003', '01JT0000000000000000000004')
EXISTING_FILE = f'groups/{EXISTING_GROUP}--existing.md'


def git(*args, check=True):
    return subprocess.run(['git', *args], cwd=PROJECT, check=check,
                          capture_output=True, timeout=5)


class MixedVersionTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.directory = Path(temporary.name)
        self.library = self.directory / 'library'
        self.config = self.directory / 'config.json'
        self.config.write_text(json.dumps({'data_root': str(self.library)}), encoding='utf-8')
        group = self.library / EXISTING_FILE
        group.parent.mkdir(parents=True)
        group.write_text(
            f'---\nschema: "raf/v2"\nid: "{EXISTING_GROUP}"\nname: "Existing"\nrevision: 1\n'
            f'---\n\n# Existing\n\n- [Existing tab](<https://seed.example.test/>) <!-- id={EXISTING_TAB} -->\n',
            encoding='utf-8')
        self.initial_settings = {'clean_tracking': True, 'open_limit': 24,
                                 'library_extension': {'note': 'Preserve this setting'}}
        self.write_fixture_settings(self.initial_settings)

    def write_fixture_settings(self, settings):
        (self.library / 'settings.md').write_text(json.dumps(settings), encoding='utf-8')

    def historical_host(self):
        if git('cat-file', '-e', f'{OLD}^{{commit}}', check=False).returncode:
            if git('rev-parse', '--is-shallow-repository').stdout.strip() == b'true':
                self.skipTest(f'Requires the {OLD[:7]} host tree, absent from this shallow checkout')
            self.fail(f'Missing required host revision {OLD}')
        paths = git('ls-tree', '-r', '--name-only', OLD, '--', 'host/').stdout.decode().splitlines()
        for name in paths:
            path = self.directory / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(git('show', f'{OLD}:{name}').stdout)
        return self.directory / 'host' / 'raf.py'

    @contextmanager
    def native_host(self, script):
        command = [sys.executable, '-B', str(script), '--config', str(self.config),
                   'chrome-extension://test/']
        with subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE) as process:
            # Bound the whole session, including a host that never returns a frame.
            deadline = threading.Timer(15, process.kill)
            deadline.start()
            request_id = 0

            def call(op, **payload):
                nonlocal request_id
                request_id += 1
                send(process.stdin, {'op': op, **payload, '_locale': 'en', '_raf_id': request_id})
                response = receive(process.stdout)
                self.assertIsNotNone(response, f'Host closed the pipe during {op}')
                self.assertEqual(response.get('_raf_id'), request_id, op)
                self.assertIs(response.get('ok'), True, f'{op}: {response}')
                return response['result']

            try:
                yield call
                process.stdin.close()
                self.assertEqual(process.wait(timeout=5), 0)
            finally:
                if process.poll() is None:
                    process.kill()
                deadline.cancel()
                deadline.join()

    def read_documents(self, call, *ids):
        # library.js batches reads; background.js adds paged:true via helper-transfer.js.
        result = call('read_many', ids=list(ids), paged=True)
        self.assertEqual(result.get('remaining', []), [])
        self.assertEqual(set(result['documents']), set(ids))
        return result['documents']

    def save_group(self, call):
        # core.js saveWindows and background.js tabMeta/saveOptions in both revisions; ids and opener come from tab-tree.js,
        # container from tab-container.js.
        settings = call('read_settings')
        self.assertTrue(settings['clean_tracking'])
        system = call('status')['platform']
        tabs = [
            {'id': SAVED_TABS[0], 'title': 'Café [guide]', 'url': 'https://example.test/guide', 'pinned': False,
             'original_url': 'https://example.test/guide?utm_source=fixture', 'source_window': 0,
             'tab_group': {'name': 'Reading', 'color': 'blue', 'collapsed': True}},
            {'id': SAVED_TABS[1], 'title': 'Notes', 'url': 'https://example.test/notes', 'pinned': False,
             'source_window': 0, 'tab_group': None, 'container': 'firefox-container-2', 'opener': SAVED_TABS[0]},
        ]
        group = call('create', name='Saved window', tabs=tabs,
                     fields={'system': system, 'name_source': 'automatic'})
        self.assertEqual(group['tab_count'], len(tabs))
        record = [{'id': group['id'], 'summary': group['summary']}]
        self.assertEqual(call('write_last_save', groups=record, tabs=[])['group_count'], 1)
        page = call('read_last_save', paged=True, offset=0)
        self.assertIsNone(page['next_offset'])
        self.assertEqual(json.loads(page['chunk']), {'groups': record, 'tabs': []})
        return group, tabs

    def move_and_split(self, call, group, document):
        # library.js create-folder, change and splitGroup in both revisions.
        ident = group['id']
        folder = call('create_folder', name='Reading', parent=None, order=0)
        self.assertEqual(call('edit', id=ident, expected_revision=document['fields']['revision'],
                              expected_summary=document['summary'],
                              fields={'folder': folder['id']})['folder'], folder['id'])
        moved = self.read_documents(call, ident)[ident]
        self.assertEqual(moved['tabs'], document['tabs'])
        self.assertEqual(moved['fields']['folder'], folder['id'])
        clusters = [
            {'existing': index == 0, 'name': group['name'], 'part': {'order': index + 1, 'total': 2},
             'tabs': [tab['id']]}
            for index, tab in enumerate(moved['tabs'])
        ]
        organized = call('organize', author='user', plan={'ops': [{
            'op': 'split_group', 'group': ident, 'expected_revision': moved['fields']['revision'],
            'topic': group['name'], 'clusters': clusters,
        }]})
        self.assertEqual(organized['ops'], [{'order': 0, 'status': 'applied', 'op': 'split_group'}])
        self.assertEqual(organized['changed'], 2)
        self.assertTrue((self.library / organized['journal']).is_file())
        return folder

    def check_backup(self, call, groups, folder, settings, tab_count):
        # library.js manual backup in both revisions.
        backup = call('backup', reason='manual')
        self.assertEqual((backup['group_count'], backup['tab_count']), (len(groups), tab_count))
        self.assertIn(backup['file'], [entry['file'] for entry in call('list_backups')['backups']])
        with zipfile.ZipFile(self.library / backup['file']) as archive:
            group_files = {group['file'] for group in groups.values()}
            self.assertEqual({name for name in archive.namelist() if name.startswith('groups/')},
                             group_files)
            for file in group_files:
                self.assertEqual(archive.read(file), (self.library / file).read_bytes(), file)
            self.assertEqual(json.loads(archive.read(f"folders/{folder['id']}.md")), folder)
            mirror = json.loads(archive.read('settings.md'))
            mirror.pop('_raf_mirror', None)
            self.assertEqual(mirror, settings)

    def exercise_pair(self, script):
        with self.native_host(script) as call:
            initial = call('startup')
            self.assertEqual([(group['id'], group['tab_count']) for group in initial['groups']],
                             [(EXISTING_GROUP, 1)])
            initial_file = (self.library / EXISTING_FILE).read_bytes()
            group, sent_tabs = self.save_group(call)
            ident = group['id']
            before = self.read_documents(call, EXISTING_GROUP, ident)
            saved_tabs = before[ident]['tabs']
            self.assertEqual(len(saved_tabs), len(sent_tabs))
            for original, saved in zip(sent_tabs, saved_tabs):
                self.assertTrue(saved['id'])
                self.assertEqual({key: saved.get(key) for key in original}, original)
            self.assertEqual(before[ident]['fields']['name_source'], 'automatic')

            # library.js saveSettings spreads the current settings into the write.
            settings = {**call('read_settings'), 'open_limit': 42, 'address_display': 'domain',
                        'agent_tab_groups': 'Research', 'never_close_sites': '', 'hide_from_ai': ''}
            self.assertEqual(call('write_settings', settings=settings), settings)
            # background.js writes only excluded_domains when excluding a site.
            excluded = ['excluded.example.test']
            settings['excluded_domains'] = excluded
            self.assertEqual(call('write_settings', settings={'excluded_domains': excluded}), settings)
            self.assertEqual(call('read_settings'), settings)
            self.assertEqual(settings['library_extension'], self.initial_settings['library_extension'])
            folder = self.move_and_split(call, group, before[ident])

        with self.native_host(script) as call:
            final = call('startup')
            groups = {item['id']: item for item in final['groups']}
            tab_count = initial['groups'][0]['tab_count'] + len(sent_tabs)
            self.assertEqual(final['total'], 3)
            self.assertEqual(sum(item['tab_count'] for item in groups.values()), tab_count)
            self.assertEqual(final['folders'], [folder])
            self.assertEqual(final['settings'], settings)
            split_id, = groups.keys() - {EXISTING_GROUP, ident}
            after = self.read_documents(call, EXISTING_GROUP, ident, split_id)
            self.assertEqual(after[EXISTING_GROUP], before[EXISTING_GROUP])
            self.assertEqual((self.library / EXISTING_FILE).read_bytes(), initial_file)
            self.assertEqual(after[ident]['fields']['folder'], folder['id'])
            self.assertEqual(after[ident]['tabs'], saved_tabs[:1])
            self.assertEqual(after[split_id]['tabs'], saved_tabs[1:])
            self.check_backup(call, groups, folder, settings, tab_count)

    # The payload builders above are unchanged between the two extension revisions.
    def test_old_extension_with_current_host(self):
        self.exercise_pair(CURRENT_HOST)

    def test_current_extension_with_old_host(self):
        self.exercise_pair(self.historical_host())

    def test_old_open_target_allows_settings_write_after_host_upgrade(self):
        # The extension translates this saved value in settings-migration.js.
        self.write_fixture_settings({**self.initial_settings, 'open_target': 'incognito'})
        with self.native_host(CURRENT_HOST) as call:
            patch = {'excluded_domains': ['excluded.example.test']}
            saved = call('write_settings', settings=patch)
            for key, value in {**self.initial_settings, **patch, 'open_target': 'new',
                               'ai_mode': 'free'}.items():
                self.assertEqual(saved[key], value, key)
            self.assertEqual(call('read_settings'), saved)
        persisted = json.loads((self.library / 'settings.md').read_text(encoding='utf-8'))
        self.assertIn('_raf_mirror', persisted)
        persisted.pop('_raf_mirror')
        self.assertEqual(persisted, saved)
