import io
import json
import os
import stat
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path
from unittest import mock

from host import agent
from host.raf import Raf

PROJECT = Path(__file__).resolve().parent.parent
RUN = 'a' * 32
SNAPSHOT = {'schema': 'sekme-snapshot/1', 'tabs': [{'tabId': 1, 'url': 'https://a.test/…', 'title': 'Örnek'}]}
PLAN = {'schema': 'sekme-plan/1', 'source': 'Test', 'actions': [{'type': 'keep', 'tabId': 1, 'url': 'https://a.test/…'}]}


class AgentTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.config = Path(temp.name) / 'config.json'
        self.config.write_text(json.dumps({'data_root': str(Path(temp.name) / 'data'), 'language': 'en'}), encoding='utf-8')
        self.raf = Raf(self.config)
        self.folder = Path(temp.name) / 'agent'
        self.exchange = agent.Exchange(self.folder)

    def sync(self, **fields):
        return self.raf.run({'op': 'agent_sync', 'run': RUN, 'seq': 1, 'label': 'Brave', 'snapshot': None,
                             'have': None, 'results': [], **fields})

    def test_a_plan_travels_to_the_browser_and_its_result_back(self):
        self.assertEqual(self.sync(), {'resend': True})
        self.assertEqual(self.sync(snapshot=SNAPSHOT), {'current': None, 'waiting': 0})
        shared, = self.exchange.tabs()
        self.assertEqual((shared['browser'], shared['tabs']), ('Brave', SNAPSHOT['tabs']))
        first, second = (self.exchange.propose(shared['snapshotId'], PLAN) for _ in range(2))
        reply = self.sync()
        self.assertEqual((reply['current'], reply['plan'], reply['seq'], reply['waiting']), (first, PLAN, 1, 2))
        self.assertNotIn('plan', self.sync(have=first, results=[{'id': first, 'status': 'waiting'}]))
        self.assertEqual(self.exchange.status(first)['status'], 'waiting')
        reply = self.sync(have=first, results=[{'id': first, 'status': 'applied', 'counts': {'closed': 2}}])
        self.assertEqual(reply['current'], second)
        self.assertEqual(self.exchange.status(first), {'id': first, 'status': 'applied', 'counts': {'closed': 2}})
        # A decision is final, even when the browser repeats an older answer.
        self.sync(results=[{'id': first, 'status': 'waiting'}])
        self.assertEqual(self.exchange.status(first)['status'], 'applied')

    def test_plans_sent_in_the_same_clock_tick_keep_their_order(self):
        self.sync(snapshot=SNAPSHOT)
        snapshot = self.exchange.tabs()[0]['snapshotId']
        with mock.patch.object(agent.time, 'time', return_value=time.time()):
            sent = [self.exchange.propose(snapshot, PLAN) for _ in range(agent.OPEN_PLANS)]
        self.assertEqual([plan['id'] for plan in self.exchange._plans(RUN)], sent)

    def test_the_library_is_untouched_and_other_accounts_cannot_read_the_list(self):
        before = sorted((self.config.parent / 'data').rglob('*'))
        self.sync(snapshot=SNAPSHOT)
        self.assertEqual(sorted((self.config.parent / 'data').rglob('*')), before)
        if os.name != 'nt':
            self.assertEqual(stat.S_IMODE(self.folder.stat().st_mode), 0o700)
            self.assertEqual({stat.S_IMODE(path.stat().st_mode) for path in self.folder.iterdir()}, {0o600})

    def test_a_closed_browser_is_not_offered(self):
        self.sync(snapshot=SNAPSHOT)
        snapshot = self.exchange.tabs()[0]['snapshotId']
        ident = self.exchange.propose(snapshot, PLAN)
        old = time.time() - agent.LIVE_SECONDS - 5
        os.utime(self.folder / f'tabs-{RUN}.json', (old, old))
        with self.assertRaisesRegex(agent.AgentError, 'Settings > AI'):
            self.exchange.tabs()
        with self.assertRaisesRegex(agent.AgentError, 'no longer available'):
            self.exchange.propose(snapshot, PLAN)
        self.assertEqual(self.exchange.status(ident)['status'], 'browser closed')

    def test_turning_the_setting_off_removes_the_list_and_open_plans(self):
        self.sync(snapshot=SNAPSHOT)
        self.exchange.propose(f'{RUN}-1', PLAN)
        self.raf.run({'op': 'agent_stop', 'run': RUN})
        self.assertEqual(list(self.folder.iterdir()), [])

    def test_bad_suggestions_are_refused_with_a_reason(self):
        self.sync(snapshot=SNAPSHOT)
        for snapshot, plan, reason in (('x', PLAN, 'snapshotId'), (f'{RUN}-2', PLAN, 'no longer'),
                                       ('../../etc-1', PLAN, 'snapshotId'), (f'{RUN}-1', [], 'schema'),
                                       (f'{RUN}-1', {**PLAN, 'summary': 'x' * agent.PLAN_LIMIT}, '256 KB')):
            with self.subTest(reason=reason), self.assertRaisesRegex(agent.AgentError, reason):
                self.exchange.propose(snapshot, plan)
        for _ in range(agent.OPEN_PLANS):
            self.exchange.propose(f'{RUN}-1', PLAN)
        with self.assertRaisesRegex(agent.AgentError, 'already wait'):
            self.exchange.propose(f'{RUN}-1', PLAN)
        with self.assertRaises(agent.AgentError):
            self.exchange.status('../config')

    def test_browser_requests_are_validated(self):
        for fields in ({'run': '../x'}, {'seq': -1}, {'label': 5}, {'snapshot': []},
                       {'results': [{'id': 'b' * 32, 'status': 'sent'}]},
                       {'results': [{'id': 'b' * 32, 'status': 'applied', 'counts': {'closed': 'x'}}]}):
            with self.subTest(fields=fields), self.assertRaises(ValueError):
                self.sync(**fields)

    def test_mcp_lists_tabs_and_waits_for_the_browser(self):
        self.sync(snapshot=SNAPSHOT)
        call = lambda ident, name, arguments: {'jsonrpc': '2.0', 'id': ident, 'method': 'tools/call',
                                               'params': {'name': name, 'arguments': arguments}}
        lines = [{'jsonrpc': '2.0', 'id': 1, 'method': 'initialize', 'params': {'protocolVersion': '2025-06-18'}},
                 {'jsonrpc': '2.0', 'method': 'notifications/initialized'},
                 {'jsonrpc': '2.0', 'id': 2, 'method': 'tools/list'}, call(3, 'list_open_tabs', {}),
                 call(4, 'suggest_tab_changes', {'snapshotId': f'{RUN}-1', 'plan': PLAN}),
                 call(5, 'tab_plan_status', {'id': 'nope'}), {'jsonrpc': '2.0', 'id': 6, 'method': 'other'}]
        source = 'not json\n' + ''.join(json.dumps(line) + '\n' for line in lines)

        def browser():
            while not (reply := self.sync()).get('current'):
                time.sleep(0.05)
            self.sync(have=reply['current'], results=[{'id': reply['current'], 'status': 'waiting'}])

        worker = threading.Thread(target=browser)
        worker.start()
        target = io.StringIO()
        agent.serve(self.exchange, io.StringIO(source), target)
        worker.join()
        parse_error, start, tools, tabs, sent, unknown, other = map(json.loads, target.getvalue().splitlines())
        self.assertEqual(parse_error['error']['code'], -32700)
        self.assertEqual(start['result']['protocolVersion'], '2025-06-18')
        self.assertEqual([tool['name'] for tool in tools['result']['tools']],
                         ['list_open_tabs', 'suggest_tab_changes', 'tab_plan_status'])
        self.assertIn('Örnek', tabs['result']['content'][0]['text'])
        self.assertEqual(json.loads(sent['result']['content'][0]['text'])['status'], 'waiting')
        self.assertTrue(unknown['result']['isError'])
        self.assertEqual(other['error']['code'], -32601)

    def test_command_line_reads_the_same_folder(self):
        self.sync(snapshot=SNAPSHOT)
        run = lambda *arguments: subprocess.run(
            [sys.executable, str(PROJECT / 'host' / 'raf.py'), '--config', str(self.config), *arguments],
            capture_output=True, encoding='utf-8')
        shown = run('agent-tabs')
        self.assertEqual(json.loads(shown.stdout)[0]['snapshotId'], f'{RUN}-1', shown.stderr)
        missing = run('agent-status', 'f' * 32)
        self.assertEqual((missing.returncode, missing.stderr.strip()), (1, 'Unknown plan id'))


if __name__ == '__main__':
    unittest.main()
