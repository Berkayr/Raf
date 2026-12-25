import io
import json
import os
import stat
import subprocess
import struct
import sys
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import patch

from host import messages
from host.raf import Raf, digest, import_onetab, parse, receive, render, send, uid


class RafTests(unittest.TestCase):
    def setUp(self):
        # Direct parse() calls use the process language.
        self.language = messages.language('en')
        self.language.__enter__()
        self.addCleanup(self.language.__exit__, None, None, None)
        self.temp = tempfile.TemporaryDirectory(dir=Path(__file__).parent.parent)
        root = Path(self.temp.name)
        config = root / 'config.json'
        config.write_text(json.dumps({'data_root': str(root / 'data'), 'extension_id': 'test',
                                          'language': 'en'}), encoding='utf-8')
        self.config = config
        self.raf = Raf(config)

    def tearDown(self):
        self.temp.cleanup()

    def create(self):
        return self.raf.run({'op': 'create', 'name': 'Test', 'tabs': [{'title':'One', 'url':'https://example.com/a|b) c'}]})

    def test_create_list_read_edit_trash_changes(self):
        item = self.create()
        self.assertEqual(self.raf.run({'op':'list'})['total'],1)
        doc = self.raf.run({'op':'read','id':item['id']})
        self.assertEqual(doc['tabs'][0]['url'],'https://example.com/a|b) c')
        changed = self.raf.run({'op':'edit','id':item['id'],'expected_revision':1,
            'expected_summary':item['summary'],'fields':{'starred':True}})
        self.assertTrue(changed['starred'])
        self.assertEqual(self.raf.run({'op':'changes'})['files'],[item['file']])
        self.assertEqual(self.raf.run({'op':'changes'})['files'],[])
        self.raf.run({'op':'move_to_trash','id':item['id']})
        self.assertEqual(self.raf.run({'op':'list'})['total'],0)
        self.assertEqual(len(self.raf.run({'op':'list_trash'})['groups']),1)
        trash=self.raf.run({'op':'list_trash'})['groups'][0]['file']
        self.raf.run({'op':'restore_trash','file':trash})
        self.assertEqual(self.raf.run({'op':'list'})['total'],1)
        restored=self.raf.run({'op':'list'})['groups'][0]
        self.raf.run({'op':'move_to_trash','id':restored['id']})
        self.assertEqual(self.raf.run({'op':'empty_trash'})['deleted'],1)

    def test_move_to_trash_ignores_other_groups_changed_by_sync(self):
        moved = self.create()
        other = self.raf.run({'op': 'create', 'name': 'Other', 'tabs': [
            {'title': 'First', 'url': 'https://other.test/first'},
            {'title': 'Second', 'url': 'https://other.test/second'},
        ]})
        other_path = self.raf.group_path(other['id'])
        other_doc = parse(other_path.read_text(encoding='utf-8'))
        smaller = render(other_doc['fields'], [])
        incoming_id = uid()
        incoming = self.raf.path(f'groups/{incoming_id}--incoming.md')
        incoming_text = render({'schema': 'raf/v2', 'id': incoming_id, 'name': 'Incoming', 'revision': 1},
                               [{'id': uid(), 'url': 'https://incoming.test', 'title': 'Incoming'}])
        run = self.raf._run

        def sync_after_move(request):
            result = run(request)
            if request['op'] == 'move_to_trash':
                incoming.write_text(incoming_text, encoding='utf-8')
                other_path.write_text(smaller, encoding='utf-8')
            return result

        with patch.object(self.raf, '_run', side_effect=sync_after_move):
            result = self.raf.run({'op': 'move_to_trash', 'id': moved['id']})
        self.assertTrue(self.raf.path(result['file']).is_file())
        self.assertEqual(incoming.read_text(encoding='utf-8'), incoming_text)
        self.assertEqual(other_path.read_text(encoding='utf-8'), smaller)

    def test_tab_loss_rolls_back_only_the_edit_files(self):
        item = self.create()
        original = self.raf.group_path(item['id'])
        before = original.read_bytes()
        incoming_id = uid()
        incoming = self.raf.path(f'groups/{incoming_id}--incoming.md')
        incoming_text = render({'schema': 'raf/v2', 'id': incoming_id, 'name': 'Incoming', 'revision': 1},
                               [{'id': uid(), 'url': 'https://incoming.test', 'title': 'Incoming'}])
        run = self.raf._run

        def sync_after_edit(request):
            result = run(request)
            if request['op'] == 'edit':
                incoming.write_text(incoming_text, encoding='utf-8')
            return result

        with patch.object(self.raf, '_run', side_effect=sync_after_edit):
            with self.assertRaisesRegex(ValueError, 'tab count dropped'):
                self.raf.run({'op': 'edit', 'id': item['id'], 'expected_revision': 1,
                              'expected_summary': item['summary'], 'tabs': []})
        self.assertEqual(original.read_bytes(), before)
        self.assertEqual(incoming.read_text(encoding='utf-8'), incoming_text)
        self.assertEqual(list((self.raf.root / 'trash').rglob('*.*')), [])

    def test_revision_conflict_and_path_escape(self):
        item=self.create()
        with self.assertRaisesRegex(ValueError,'conflict'):
            self.raf.run({'op':'edit','id':item['id'],'expected_revision':1,'expected_summary':'bad','fields':{'name':'X'}})
        for path in ('../escape','/tmp/escape','a/../../escape'):
            with self.assertRaises(ValueError): self.raf.path(path)

    def test_atomic_failure_preserves_old_file(self):
        item=self.create()
        path=self.raf.group_path(item['id']); old=path.read_bytes()
        with patch('host.raf.os.replace',side_effect=OSError('disk')):
            with self.assertRaises(OSError): self.raf.atomic(path,render({'schema':'raf/v2','id':uid()},[]))
        self.assertEqual(path.read_bytes(),old)

    def test_unknown_fields_and_manual_link(self):
        item=self.create(); path=self.raf.group_path(item['id'])
        body=path.read_text(encoding='utf-8').replace('---\n\n#','extra_field: "keep"\nfuture:\n  internal_field: "keep"\n---\n\n#')
        body+='\n## Other section\n\n- [Manual](<https://x.test/a|b) c>)\n'
        path.write_text(body,encoding='utf-8')
        doc=parse(body)
        self.assertEqual(doc['fields']['extra_field'],'keep')
        self.assertIsNone(doc['tabs'][-1]['id'])
        self.raf.run({'op':'edit','id':item['id'],'expected_revision':1,
            'expected_summary':digest(body),'fields':{'note':'test'}})
        after=path.read_text(encoding='utf-8')
        self.assertIn('extra_field:',after)
        self.assertIn('  internal_field: "keep"',after)
        self.assertIn('## Other section',after)
        self.assertIn('id=',after)

    def test_onetab(self):
        sample=(Path(__file__).parent/'sample-onetab.txt').read_text(encoding='utf-8')
        preview=import_onetab(sample)
        self.assertEqual((preview['group_count'],preview['tab_count']), (2,5))
        self.assertEqual(preview['groups'][0][1]['title'],'File | Attachment')
        self.assertEqual(preview['groups'][1][0]['url'],'chrome://settings')
        self.assertFalse(preview['groups'][1][1]['valid'])
        self.assertEqual(preview['groups'][1][2]['title'],'https://example.org/b')
        self.assertEqual(self.raf.run({'op':'import_onetab','text':sample})['group_count'],2)

    def test_external_import_from_extension_rolls_back_as_a_batch(self):
        export = {'lists': [
            {'title': 'First', 'createdAt': '2024-06-01T09:15:00Z', 'cards': [
                {'url': 'https://example.test', 'title': 'Original', 'customTitle': 'Custom [title]'}]},
            {'title': 'Second', 'cards': [{'url': 'javascript:alert(1)'}]},
        ]}
        converted = subprocess.run(
            ['node', '--import', './extension/locale-setup.mjs', '--input-type=module', '-e',
             "import {readFileSync} from 'node:fs'; import {prepareImport} from './extension/import-export.js';"
             "process.stdout.write(JSON.stringify(prepareImport(readFileSync(0, 'utf8'))));"],
            cwd=Path(__file__).resolve().parent.parent, input=json.dumps(export),
            encoding='utf-8', capture_output=True, check=True, timeout=10,
        )
        request = json.loads(converted.stdout)
        existing = self.create()
        atomic = self.raf.atomic

        def fail_second_import(path, data):
            if path.name.endswith('--second.md'):
                raise OSError('simulated write failure')
            return atomic(path, data)

        with patch.object(self.raf, 'atomic', side_effect=fail_second_import):
            with self.assertRaisesRegex(OSError, 'simulated write failure'):
                self.raf.run(request)
        self.assertEqual([group['id'] for group in self.raf.run({'op': 'list'})['groups']], [existing['id']])
        self.assertFalse(list(self.raf.root.glob('trash/*.md')))

        self.assertEqual(self.raf.run(request), {'group_count': 2, 'tab_count': 2})
        groups = self.raf.run({'op': 'list'})['groups']
        first, second = (self.raf.run({'op': 'read', 'id': next(g['id'] for g in groups if g['name'] == name)})
                         for name in ('First', 'Second'))
        self.assertEqual(first['fields']['created'], '2024-06-01T09:15:00.000Z')
        self.assertEqual(first['tabs'][0]['title'], 'Custom [title]')
        self.assertEqual(second['tabs'][0]['url'], 'about:invalid')
        self.assertEqual(second['tabs'][0]['blocked_url'], 'javascript:alert(1)')

    def test_paging_and_conflict_detection(self):
        for i in range(35): self.raf.run({'op':'create','name':str(i)})
        page=self.raf.run({'op':'list','size':10})
        self.assertEqual(len(page['groups']),10)
        self.assertEqual(page['next_page'],1)
        conflict=self.raf.path('groups/x.sync-conflict-2026.md')
        conflict.write_text('x',encoding='utf-8')
        self.assertEqual(len(self.raf.run({'op':'conflicts'})['files']),1)

    def test_framing(self):
        stream=io.BytesIO(); send(stream,{'ok':True,'text':'é'})
        raw=stream.getvalue()
        self.assertEqual(struct.unpack('<I',raw[:4])[0],len(raw)-4)
        stream.seek(0)
        self.assertEqual(receive(stream),{'ok':True,'text':'é'})

    def test_native_process_roundtrip(self):
        script=Path(__file__).parent.parent/'host'/'raf.py'
        with subprocess.Popen([sys.executable,str(script),'--config',str(self.config)],
                              stdin=subprocess.PIPE,stdout=subprocess.PIPE) as process:
            def call(message):
                send(process.stdin,message)
                response=receive(process.stdout)
                self.assertTrue(response['ok'],response)
                return response['result']
            created=call({'op':'create','name':'Process','tabs':[{'title':'A','url':'https://a.test'}]})
            self.assertEqual(call({'op':'list'})['total'],1)
            changed=call({'op':'edit','id':created['id'],'expected_revision':1,
                          'expected_summary':created['summary'],'fields':{'starred':True}})
            self.assertTrue(changed['starred'])
            self.assertEqual(call({'op':'changes'})['files'],[created['file']])
            call({'op':'move_to_trash','id':created['id']})
            self.assertEqual(call({'op':'list'})['total'],0)

    def test_large_group_read_and_export_fit_native_frames(self):
        script = Path(__file__).parent.parent / 'host' / 'raf.py'
        urls = [f'https://example.test/{i}/' + 'é' * 480 for i in range(500)]
        with subprocess.Popen([sys.executable, str(script), '--config', str(self.config)],
                              stdin=subprocess.PIPE, stdout=subprocess.PIPE) as process:
            def call(message):
                payload = json.dumps({**message, '_raf_id': 1}, ensure_ascii=False).encode()
                process.stdin.write(struct.pack('<I', len(payload)) + payload)
                process.stdin.flush()
                response = receive(process.stdout)
                self.assertTrue(response['ok'], response)
                return response['result']

            item = call({'op': 'create', 'name': 'Large', 'tabs': [
                {'title': f'Tab {i}', 'url': url} for i, url in enumerate(urls)]})
            small = self.create()
            ident = item['id']
            another = call({'op': 'create', 'name': 'Another large group', 'tabs': [
                {'title': f'Tab {i}', 'url': url} for i, url in enumerate(urls)]})
            batch = call({'op': 'read_many', 'ids': [another['id'], ident, small['id']], 'paged': True})
            self.assertEqual(batch['remaining'], [ident])
            self.assertEqual(list(batch['documents']), [another['id'], small['id']])

            def read(view):
                request = {'op': 'read', 'id': ident, 'view': view, 'offset': 0}
                pages = []
                while True:
                    page = call(request)
                    pages.append(page['chunk'])
                    if page['next_offset'] is None:
                        break
                    request.update(offset=page['next_offset'], expected_summary=page['summary'])
                return pages

            first = call({'op': 'read', 'id': ident, 'view': 'document'})
            with self.assertRaisesRegex(ValueError, 'Revision conflict'):
                self.raf.run({'op': 'read', 'id': ident, 'view': 'document',
                              'offset': first['next_offset'], 'expected_summary': another['summary']})
            pages = read('document')
            self.assertGreater(len(pages), 1)
            document = json.loads(''.join(pages))
            self.assertEqual([tab['url'] for tab in document['tabs']], urls)
            markdown = ''.join(read('markdown'))
            self.assertEqual(markdown, self.raf.path(item['file']).read_text(encoding='utf-8'))
            self.assertEqual([tab['url'] for tab in parse(markdown)['tabs']], urls)

    def test_native_process_accepts_browser_arguments(self):
        script=Path(__file__).parent.parent/'host'/'raf.py'
        with subprocess.Popen([sys.executable,str(script),'--config',str(self.config),
                               'chrome-extension://test/', '--parent-window=1234'],
                              stdin=subprocess.PIPE,stdout=subprocess.PIPE) as process:
            send(process.stdin,{'op':'status'})
            response=receive(process.stdout)
            self.assertTrue(response['ok'],response)
            self.assertEqual(response['result']['host'],'raf_host')

    def test_import_dates_remain_unknown_through_merge_and_edit(self):
        sample='https://example.test/a | A\n'
        self.raf.run({'op':'import_onetab','text':sample})
        imported=self.raf.run({'op':'list'})['groups'][0]
        source=self.raf.run({'op':'read','id':imported['id']})
        tab=source['tabs'][0]
        self.assertIsNone(tab['added'])
        self.assertEqual(tab['source'],'onetab-import')
        self.assertTrue(tab['imported'])
        self.assertEqual(source['fields']['imported'],tab['imported'])
        changed=self.raf.run({'op':'edit','id':imported['id'],
            'expected_revision':source['fields']['revision'],'expected_summary':source['summary'],
            'fields':{'note':'keep'},'tabs':source['tabs']})
        self.assertIsNone(self.raf.run({'op':'read','id':changed['id']})['tabs'][0]['added'])
        normal=self.create()
        merged=self.raf.run({'op':'merge','ids':[changed['id'],normal['id']]})
        dates=[t['added'] for t in self.raf.run({'op':'read','id':merged['id']})['tabs']]
        self.assertIsNone(dates[0])
        self.assertIsNotNone(dates[1])

    def test_trash_cleanup_uses_recorded_disposal_time(self):
        item=self.create()
        moved=self.raf.run({'op':'move_to_trash','id':item['id']})
        path=self.raf.path(moved['file'])
        marker=path.with_suffix('.trash.json')
        self.assertTrue(marker.exists())
        old=(datetime.now(timezone.utc)-timedelta(days=31)).isoformat()
        marker.write_text(json.dumps({'trashed_at':old}),encoding='utf-8')
        os.utime(path,None)
        self.raf.run({'op':'write_settings','settings':{'trash_retention':'never'}})
        self.assertEqual(self.raf.run({'op':'prune_trash'})['deleted'],0)
        self.assertTrue(path.exists())
        self.raf.run({'op':'write_settings','settings':{'trash_retention':'30'}})
        self.assertEqual(self.raf.run({'op':'prune_trash'})['deleted'],1)
        self.assertFalse(path.exists())

    def test_future_schema_rejected(self):
        with self.assertRaisesRegex(ValueError,'schema'):
            parse('---\nschema: raf/v99\nid: x\n---\n')

    def test_conflict_merge_preserves_both_tabs(self):
        item=self.create()
        original=self.raf.group_path(item['id'])
        doc=parse(original.read_text(encoding='utf-8'))
        original_date=doc['tabs'][0]['added']
        right=render(doc['fields'],doc['tabs']+[{'title':'New','url':'https://new.test'}])
        conflict=original.with_name(original.stem+'.sync-conflict-test.md')
        conflict.write_text(right,encoding='utf-8')
        relative=conflict.relative_to(self.raf.root).as_posix()
        opened=self.raf.run({'op':'read_conflict','file':relative})
        self.raf.run({'op':'resolve_conflict','file':relative,'choice':'merge',
            'left_summary':opened['left_summary'],'right_summary':opened['right_summary']})
        merged_tabs=parse(original.read_text(encoding='utf-8'))['tabs']
        self.assertEqual(len(merged_tabs),2)
        self.assertEqual(merged_tabs[0]['added'],original_date)
        self.assertIsNone(merged_tabs[1]['added'])
        self.assertFalse(conflict.exists())

    def test_keep_right_accepts_the_confirmed_smaller_group(self):
        item = self.create()
        path = self.raf.group_path(item['id'])
        doc = parse(path.read_text(encoding='utf-8'))
        right = render(doc['fields'], [])
        conflict = path.with_name(path.stem + '.sync-conflict-test.md')
        conflict.write_text(right, encoding='utf-8')
        relative = conflict.relative_to(self.raf.root).as_posix()
        result = self.raf.run({'op': 'resolve_conflict', 'file': relative, 'choice': 'right',
                               'left_summary': item['summary'], 'right_summary': digest(right)})
        self.assertEqual(path.read_text(encoding='utf-8'), right)
        self.assertEqual(self.raf.path(result['quarantine']).read_text(encoding='utf-8'), right)
        self.assertEqual(self.raf.run({'op': 'conflicts'})['files'], [])

    def test_failed_quarantine_leaves_conflict_and_original_available(self):
        item = self.create()
        path = self.raf.group_path(item['id'])
        original = path.read_text(encoding='utf-8')
        doc = parse(original)
        right = render({**doc['fields'], 'name': 'Right'}, doc['tabs'])
        conflict = path.with_name(path.stem + '.sync-conflict-test.md')
        conflict.write_text(right, encoding='utf-8')
        relative = conflict.relative_to(self.raf.root).as_posix()
        replace = os.replace

        def fail_quarantine(source, destination):
            if source == conflict:
                raise OSError('quarantine failed')
            replace(source, destination)

        with patch('host.raf.os.replace', side_effect=fail_quarantine):
            with self.assertRaisesRegex(OSError, 'quarantine failed'):
                self.raf.run({'op': 'resolve_conflict', 'file': relative, 'choice': 'right',
                              'left_summary': item['summary'], 'right_summary': digest(right)})
        self.assertEqual(path.read_text(encoding='utf-8'), original)
        self.assertEqual(self.raf.run({'op': 'conflicts'})['files'], [relative])

    def test_tab_metadata_roundtrip_and_old_file(self):
        item=self.raf.run({'op':'create','name':'History','system':'windows','tabs':[
            {'title':'A','url':'https://a.test','last_opened':'2026-09-30T10:00:00+02:00',
             'open_count':3,'source_window':1,
             'tab_group':{'name':'Work','color':'blue','collapsed':True},
             'original_url':'https://a.test/?utm_source=x'}]})
        doc=self.raf.run({'op':'read','id':item['id']})
        self.assertEqual(doc['tabs'][0]['tab_group']['name'],'Work')
        self.assertEqual(doc['tabs'][0]['open_count'],3)
        self.assertIn('  - meta:',doc['text'])
        changed=self.raf.run({'op':'edit','id':item['id'],'expected_revision':1,
            'expected_summary':item['summary'],'fields':{},'tabs':doc['tabs']})
        after=self.raf.run({'op':'read','id':changed['id']})
        self.assertEqual(after['text'].count('  - meta:'),1)
        self.assertEqual(after['tabs'][0]['open_count'],3)
        legacy='---\nschema: raf/v2\nid: x\n---\n\n- [Old](<https://old.test>) <!-- id='+uid()+' -->\n'
        self.assertEqual(parse(legacy)['tabs'][0]['url'],'https://old.test')

    def test_startup_and_lists_skip_incomplete_records(self):
        folder = uid()
        missing_id = f'folders/{uid()}.json'
        bad_parent = uid()
        bad_parent_file = f'folders/{bad_parent}.md'
        records = {
            f'folders/{folder}.json': {'id': folder, 'name': 'Keep me'},
            missing_id: {'name': 'Missing id'},
            bad_parent_file: {'id': bad_parent, 'name': 'Broken parent', 'parent': []},
            'suggestions/2026-01/valid.json': {'author': 'ai', 'plan': {'ops': []}},
            'suggestions/2026-01/incomplete.json': {'author': 'ai', 'plan': {}},
            'organize-log/2026-01/valid.json': {
                'author': 'ai', 'ops': [], 'before': {}, 'after': {},
            },
            'organize-log/2026-01/incomplete.json': {'author': 'ai'},
            'organize-log/2026-01/wrong-type.json': {'author': 'ai', 'ops': [None]},
        }
        for relative, record in records.items():
            self.raf.write_json(self.raf.root / relative, record)
        broken_settings = self.raf.root / 'settings.md'
        broken_settings.write_bytes(b'{"half":')

        with self.assertLogs(level='WARNING') as logs:
            raf = Raf(self.config)
            self.assertEqual(raf.run({'op': 'startup'})['folders'], [records[f'folders/{folder}.json']])
            suggestions = raf.run({'op': 'list_suggestions'})['suggestions']
            self.assertEqual([item['file'] for item in suggestions], ['suggestions/2026-01/valid.json'])
            journals = raf.run({'op': 'organize_journals'})['journals']
            self.assertEqual([item['file'] for item in journals], ['organize-log/2026-01/valid.json'])
        for relative in ('settings.md', missing_id, bad_parent_file,
                         'suggestions/2026-01/incomplete.json', 'organize-log/2026-01/incomplete.json',
                         'organize-log/2026-01/wrong-type.json'):
            self.assertTrue(any(relative in line.replace('\\', '/') for line in logs.output), relative)
        self.assertEqual(broken_settings.read_bytes(), b'{"half":')

    def test_read_settings_validates_each_value_without_rewriting_files(self):
        current = self.raf.root / 'settings.md'
        old = self.raf.root / 'ayarlar.md'
        self.raf.write_json(old, {'autosave_count': 12, 'autosave_days': 30, 'open_batch_size': 9})
        future = {'nested': {'baslik': 'Keep this key verbatim'}}
        self.raf.write_json(current, {
            'autosave_count': True, 'autosave_days': 0, 'autosave_minutes': 0,
            'open_limit': 1001, 'open_batch_size': 4, 'show_tab_date': 'false',
            'confirm_open': False, 'open_target': ['current'], 'rules': [None],
            'color_meanings': {'red': 3}, 'excluded_domains': [1],
            'address_display': 'invalid', 'hide_from_ai': [], 'future': future,
        })
        os.utime(old, (1, 1))
        original = {path: path.read_bytes() for path in (old, current)}

        with self.assertLogs('host.settings_store', level='WARNING') as logs:
            settings = self.raf.run({'op': 'read_settings'})
        self.assertTrue(any('autosave_count' in line for line in logs.output))
        for key, expected in {
            'autosave_count': 12, 'autosave_days': 30, 'autosave_minutes': 0,
            'open_limit': 100, 'open_batch_size': 4, 'show_tab_date': True,
            'confirm_open': False, 'open_target': 'current', 'rules': [],
            'color_meanings': {}, 'excluded_domains': [], 'future': future,
        }.items():
            self.assertEqual(settings[key], expected, key)
        self.assertNotIn('address_display', settings)
        self.assertNotIn('hide_from_ai', settings)
        self.assertEqual({path: path.read_bytes() for path in original}, original)

    def test_lock_permission_error_names_lock_file(self):
        with patch('host.raf.os.open', side_effect=PermissionError('denied')):
            with self.assertLogs('host.raf', level='ERROR') as logs:
                with self.assertRaises(PermissionError):
                    self.raf.run({'op': 'backup'})
        self.assertTrue(any('Permission denied' in line and '.raf.lock' in line for line in logs.output))

    @unittest.skipUnless(os.name == 'posix', 'Requires POSIX umask')
    def test_lock_creation_follows_umask(self):
        for mask, mode in ((0o002, 0o664), (0o077, 0o600)):
            with self.subTest(mask=oct(mask)):
                path = self.raf.root / '.raf.lock'
                path.unlink(missing_ok=True)
                old_mask = os.umask(mask)
                try:
                    with self.raf.lock():
                        self.assertEqual(stat.S_IMODE(path.stat().st_mode), mode)
                finally:
                    os.umask(old_mask)

    def test_settings_folders_and_persistent_changes(self):
        settings=self.raf.run({'op':'write_settings','settings':{'autosave_count':7}})
        self.assertEqual(settings['autosave_count'],7)
        folder=self.raf.run({'op':'create_folder','name':'Work'})
        child=self.raf.run({'op':'create_folder','name':'Proje','parent':folder['id']})
        self.assertEqual(len(self.raf.run({'op':'list_folders'})['folders']),2)
        with self.assertRaisesRegex(ValueError,'not empty'):
            self.raf.run({'op':'delete_folder','id':folder['id']})
        self.raf.run({'op':'delete_folder','id':child['id']})
        item=self.create()
        self.assertEqual(self.raf.run({'op':'changes'})['files'],[item['file']])
        self.assertEqual(Raf(self.config).run({'op':'changes'})['files'],[])

    def test_duplicate_rejection_preserves_all_tabs(self):
        first=self.create()
        self.raf.run({'op':'write_settings','settings':{'duplicates':'refuse'}})
        with self.assertRaisesRegex(ValueError,messages.catalog('en')['duplicate_refused']):
            self.raf.run({'op':'create','tabs':[
                {'title':'A','url':'https://example.com/a|b) c'},
                {'title':'B','url':'https://new.test'}]})
        self.assertEqual(self.raf.run({'op':'list'})['total'],1)

    def test_duplicate_title_policy(self):
        self.create()
        kept=self.raf.run({'op':'create','tabs':[{'title':'New title','url':'https://example.com/a|b) c'}]})
        self.assertEqual(self.raf.run({'op':'read','id':kept['id']})['tabs'][0]['title'],'One')
        self.raf.run({'op':'write_settings','settings':{'duplicate_title':'update'}})
        updated=self.raf.run({'op':'create','tabs':[{'title':'New title','url':'https://example.com/a|b) c'}]})
        self.assertEqual(self.raf.run({'op':'read','id':updated['id']})['tabs'][0]['title'],'New title')

    def test_merge_moves_sources_to_trash(self):
        a=self.create()
        b=self.raf.run({'op':'create','name':'Second','tabs':[{'title':'B','url':'https://b.test'}]})
        merged=self.raf.run({'op':'merge','ids':[a['id'],b['id']],'name':'Combined'})
        doc=self.raf.run({'op':'read','id':merged['id']})
        self.assertEqual(len(doc['tabs']),2)
        self.assertEqual(doc['fields']['merged_from'],[a['id'],b['id']])
        self.assertEqual(len(self.raf.run({'op':'list_trash'})['groups']),2)

    def test_restored_group_keeps_reminders_under_its_new_id(self):
        run = self.raf.run
        item = run({'op': 'create', 'name': 'Later', 'fields': {'snooze_until': '2099-01-01T09:00:00Z'},
                    'tabs': [{'title': 'A', 'url': 'https://a.test/', 'snooze_until': '2099-01-02T09:00:00Z'},
                             {'title': 'B', 'url': 'https://b.test/'}]})
        run({'op': 'move_to_trash', 'id': item['id']})
        trash = run({'op': 'list_trash'})['groups'][0]['file']
        restored = run({'op': 'restore_trash', 'file': trash})
        doc = run({'op': 'read', 'id': restored['id']})
        self.assertEqual(doc['fields']['snooze_until'], '2099-01-01T09:00:00Z')
        self.assertEqual([tab.get('snooze_until') for tab in doc['tabs']], ['2099-01-02T09:00:00Z', None])
        self.assertTrue(all(tab['id'] for tab in doc['tabs']))

    def test_merge_restored_source_keeps_both_copies_independently_editable(self):
        run = self.raf.run
        first = run({'op': 'create', 'name': 'First',
                     'tabs': [{'title': 'A', 'url': 'https://a.test/', 'note': 'Original'}]})
        second = run({'op': 'create', 'name': 'Second',
                      'tabs': [{'title': 'B', 'url': 'https://b.test/'}]})
        merged = run({'op': 'merge', 'ids': [first['id'], second['id']]})
        source = next(group for group in run({'op': 'list_trash'})['groups'] if group['id'] == first['id'])
        restored = run({'op': 'restore_trash', 'file': source['file']})
        original_tab = run({'op': 'read', 'id': restored['id']})['tabs'][0]
        run({'op': 'edit', 'id': restored['id'], 'expected_revision': restored['revision'],
             'expected_summary': restored['summary'], 'tabs': [{**original_tab, 'note': 'Restored copy'}]})

        combined = run({'op': 'merge', 'ids': [merged['id'], restored['id']]})
        tabs = run({'op': 'read', 'id': combined['id']})['tabs']
        self.assertEqual([tab['url'] for tab in tabs], ['https://a.test/', 'https://b.test/', 'https://a.test/'])
        self.assertEqual(tabs[0]['id'], original_tab['id'])
        self.assertEqual(len({tab['id'] for tab in tabs}), 3)
        self.assertEqual([tab['note'] for tab in tabs], ['Original', '', 'Restored copy'])
        run({'op': 'edit', 'id': combined['id'], 'expected_revision': combined['revision'],
             'expected_summary': combined['summary'],
             'tabs': [{**tab, 'note': 'Edited copy'} if tab['id'] == tabs[-1]['id'] else tab for tab in tabs]})
        self.assertEqual([tab['note'] for tab in run({'op': 'read', 'id': combined['id']})['tabs']],
                         ['Original', '', 'Edited copy'])

    def test_line_breaks_from_a_page_title_do_not_block_saving(self):
        for char in '\r\n\v\f\x1c\x1d\x1e\x85\u2028\u2029':
            with self.subTest(char=hex(ord(char))):
                # Line feeds and carriage returns are refused in group names and addresses.
                kept='' if char in '\r\n' else char
                name=f'Group{kept}name'
                item=self.raf.run({'op':'create','name':name,'tabs':[
                    {'title':f'One{char}- [Two](<https://b.test/>)','url':f'https://a.test/{kept}x',
                     'note':f'First{char}second','source':f'c{char}d'}]})
                doc=self.raf.run({'op':'read','id':item['id']})
                self.assertEqual([(tab['title'],tab['note'],tab['source']) for tab in doc['tabs']],
                                 [('One - [Two](<https://b.test/>)','First second',f'c{char}d')])
                self.assertEqual(doc['fields']['name'],name)

    def test_last_save_record_survives_host_restart(self):
        item=self.create()
        self.raf.run({'op':'write_last_save','groups':[{'id':item['id'],'summary':item['summary']}]})
        record=Raf(self.config).run({'op':'read_last_save'})
        self.assertEqual(record['groups'][0]['id'],item['id'])
        self.raf.run({'op':'delete_last_save'})
        self.assertEqual(self.raf.run({'op':'read_last_save'})['groups'],[])

    def test_domain_rule_selects_real_folder(self):
        folder=self.raf.run({'op':'create_folder','name':'Documents'})
        self.raf.run({'op':'write_settings','settings':{'rules':[{'domain':'example.com','folder':folder['id']}]}})
        item=self.raf.run({'op':'create','tabs':[{'title':'A','url':'https://docs.example.com/a'}]})
        self.assertEqual(item['folder'],folder['id'])
        outside=self.raf.run({'op':'create','tabs':[{'title':'B','url':'https://badexample.com/b'}]})
        self.assertIsNone(outside['folder'])

    @unittest.skipUnless(sys.platform.startswith('win'), 'Windows installer test')
    def test_windows_installer_dry_run_uses_local_dir_and_full_python(self):
        script=Path(__file__).parent.parent/'install-windows.ps1'
        run=subprocess.run(['powershell','-NoProfile','-ExecutionPolicy','Bypass','-File',str(script),
                            '-WhatIf','-Python',sys.executable],capture_output=True,text=True,check=True)
        install=Path(os.environ['LOCALAPPDATA'])/'Raf'
        self.assertIn(str(install/'raf_host.json'),run.stdout)
        self.assertIn('Python: '+sys.executable,run.stdout)
        self.assertNotIn(str(script.parent/'raf_host.json'),run.stdout)


if __name__=='__main__': unittest.main()
