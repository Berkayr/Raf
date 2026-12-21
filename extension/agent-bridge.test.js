import test from 'node:test';
import assert from 'node:assert/strict';
import {agentBridgeSetting, AGENT_ALARM, createAgentBridge} from './agent-bridge.js';

const area = data => ({
  data,
  async get(key) { return structuredClone(key in data ? {[key]: data[key]} : {}); },
  async set(patch) { Object.assign(data, structuredClone(patch)); },
  async remove(key) { delete data[key]; }
});
const tab = (id, url, extra) => ({id, windowId: 1, url, title: 'Tab ' + id, ...extra});
const plan = (source = 'Codex') => ({schema: 'sekme-plan/1', source, actions: [{type: 'keep', tabId: 1, url: 'https://a.test/…'}]});

// Follows host/agent.py: the first undecided plan is offered until the browser reports a decision.
function fixture() {
  const host = {plans: [], requests: [], hasList: false, fail: null};
  const alarms = new Set(), shown = [];
  const state = {allowed: true, tabs: [tab(1, 'https://a.test/one')]};
  const local = area({}), session = area({});
  const api = {storage: {local, session}, alarms: {create: async name => alarms.add(name), clear: async name => alarms.delete(name)}};
  const bridge = createAgentBridge({api, label: 'Test', allowed: async () => state.allowed, onPlan: async item => shown.push(item),
    readTabs: async () => ({tabs: state.tabs, snapshot: {updatedAt: String(Math.random()),
      tabs: state.tabs.map(({id}) => ({tabId: id, url: 'https://a.test/…'}))}}),
    send: async request => {
      if (host.fail) throw Error(host.fail);
      host.requests.push(structuredClone(request));
      if (request.op === 'agent_stop') return {stopped: true};
      if (request.snapshot) host.hasList = true;
      if (!host.hasList) return {resend: true};
      for (const {id, status} of request.results)
        if (status !== 'waiting') host.plans = host.plans.filter(item => item.id !== id);
      const first = host.plans[0];
      return first ? {current: first.id, waiting: host.plans.length,
        ...(first.id === request.have ? {} : {plan: first.plan, seq: first.seq})} : {current: null, waiting: 0};
    }});
  return {bridge, host, alarms, shown, state, local, session};
}

test('nothing leaves the browser until the setting is on and allowed', async () => {
  const {bridge, host, state, alarms, local} = fixture();
  await bridge.sync();
  await bridge.schedule();
  assert.deepEqual(host.requests, []);
  assert.equal(await bridge.current(), null);
  await bridge.start();
  assert.equal(host.requests.length, 1);
  assert.ok(alarms.has(AGENT_ALARM));
  state.allowed = false;
  await bridge.sync();
  assert.equal(host.requests.length, 1);
  state.allowed = true;
  await bridge.stop();
  assert.equal(host.requests.at(-1).op, 'agent_stop');
  assert.equal(local.data[agentBridgeSetting], undefined);
  assert.equal(alarms.size, 0);
});

test('a helper that refuses the first list leaves the setting off', async () => {
  const {bridge, host, alarms, local} = fixture();
  host.fail = 'Unknown operation';
  await assert.rejects(bridge.start(), /Unknown operation/);
  assert.equal(local.data[agentBridgeSetting], undefined);
  assert.equal(alarms.size, 0);
});

test('an unchanged list is only refreshed, and sent again when the helper lost it', async () => {
  const {bridge, host, state} = fixture();
  await bridge.start();
  await bridge.sync();
  assert.equal(host.requests.at(-1).snapshot, null);
  assert.equal(host.requests.at(-1).seq, 1);
  host.hasList = false;
  await bridge.sync();
  assert.ok(host.requests.at(-1).snapshot);
  // The masked list looks the same, but the page behind it changed.
  state.tabs = [tab(1, 'https://a.test/two')];
  await bridge.sync();
  assert.equal(host.requests.at(-1).seq, 2);
  assert.ok(host.requests.at(-1).snapshot);
});

test('a plan is announced once and its decision reaches the helper', async () => {
  const {bridge, host, shown} = fixture();
  await bridge.start();
  host.plans.push({id: 'p1', seq: 1, plan: plan()}, {id: 'p2', seq: 1, plan: plan('Claude')});
  await bridge.sync();
  await bridge.sync();
  assert.deepEqual(shown, [{id: 'p1', source: 'Codex'}]);
  assert.deepEqual(host.requests.flatMap(request => request.results), [{id: 'p1', status: 'waiting'}]);
  await bridge.decide('other', 'applied');
  assert.equal((await bridge.current()).id, 'p1');
  await bridge.decide('p1', 'applied', {closed: 1});
  assert.ok(host.requests.some(({results}) => results.some(item => item.id === 'p1' && item.counts?.closed === 1)));
  assert.deepEqual(shown.at(-1), {id: 'p2', source: 'Claude'});
});

test('a malformed plan is answered with its errors and never shown', async () => {
  const {bridge, host, shown} = fixture();
  await bridge.start();
  host.plans.push({id: 'bad', seq: 1, plan: {...plan(), actions: [{type: 'erase'}]}}, {id: 'good', seq: 1, plan: plan()});
  await bridge.sync();
  const invalid = host.requests.flatMap(request => request.results).find(item => item.id === 'bad');
  assert.equal(invalid.status, 'invalid');
  assert.match(invalid.errors[0], /unknown type/);
  assert.deepEqual(shown, [{id: 'good', source: 'Codex'}]);
});

test('a decision survives a helper that is briefly unreachable', async t => {
  const {bridge, host} = fixture();
  t.mock.method(console, 'warn', () => {});
  await bridge.start();
  host.plans.push({id: 'p1', seq: 1, plan: plan()});
  await bridge.sync();
  host.fail = 'gone';
  await bridge.decide('p1', 'rejected');
  assert.equal(await bridge.current(), null);
  host.fail = null;
  await bridge.sync();
  assert.deepEqual(host.requests.at(-1).results, [{id: 'p1', status: 'rejected'}]);
  assert.deepEqual(host.plans, []);
});

test('review hides the address of a tab that changed after the list was read', async () => {
  const {bridge, host, state} = fixture();
  state.tabs.push(tab(2, 'https://b.test/'));
  await bridge.start();
  state.tabs = [tab(1, 'https://a.test/two'), tab(2, 'https://b.test/'), tab(3, 'https://c.test/')];
  host.plans.push({id: 'p1', seq: 1, plan: plan()});
  await bridge.sync();
  const {copied, text} = await bridge.review('p1');
  assert.deepEqual(copied.map(({id, url}) => [id, url]), [[1, null], [2, 'https://b.test/'], [3, null]]);
  assert.equal(JSON.parse(text).source, 'Codex');
  assert.equal(await bridge.review('other'), null);
});
