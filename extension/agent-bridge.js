import {validatePlan} from './plan.js';
import {sameTabAddress} from './cleanup.js';

export const agentBridgeSetting = 'agentBridge';
export const AGENT_ALARM = 'agent-bridge';
const stateKey = 'rafAgentBridge';
// One call may answer a malformed plan and fetch the next; the helper keeps at most five.
const MAX_ROUNDS = 7;

const newRun = () => crypto.randomUUID().replaceAll('-', '');

// Hands the masked tab list to the local helper and collects plans from local agents.
// Plans only reach the review dialog. Callers run every method on the background's exclusive queue.
export function createAgentBridge({api, readTabs, send, allowed, label, onPlan}) {
  const session = api.storage.session;
  const local = api.storage.local;
  let lastSent;

  const read = async () => (await session.get(stateKey))[stateKey] ??
    {run: newRun(), seq: 0, tabs: [], results: []};
  const write = state => session.set({[stateKey]: state});
  const enabled = async () => Boolean(session) &&
    (await local.get(agentBridgeSetting))[agentBridgeSetting] === true && await allowed();

  // The masked list cannot tell two pages of one site apart, so Raf remembers since which
  // list each tab has shown its real address. A plan made from an older list skips the tab.
  function stampTabs(state, tabs, seq) {
    const known = new Map(state.tabs.map(tab => [tab.id, tab]));
    return tabs.map(tab => {
      const before = known.get(tab.id);
      const same = before && before.windowId === tab.windowId && sameTabAddress(before, tab);
      return {...tab, since: same ? before.since : seq};
    });
  }

  async function exchange(state, snapshot) {
    const {results, plan} = state;
    const reply = await send({op: 'agent_sync', run: state.run, seq: state.seq, label,
      snapshot, results, have: plan?.id ?? null});
    if (reply.resend) return reply;
    state.results = [];
    if (state.plan?.id !== reply.current) state.plan = undefined;
    if (reply.plan) {
      const checked = validatePlan(reply.plan);
      state.results = [checked.ok ? {id: reply.current, status: 'waiting'}
        : {id: reply.current, status: 'invalid', errors: checked.errors.slice(0, 20)}];
      if (checked.ok) state.plan = {id: reply.current, seq: reply.seq, plan: checked.plan};
    }
    await write(state);
    return {arrived: state.plan && state.plan.id !== plan?.id};
  }

  async function sync() {
    if (!await enabled()) return;
    const state = await read();
    const {tabs, snapshot} = await readTabs();
    const next = stampTabs(state, tabs, state.seq + 1);
    const content = JSON.stringify([state.run, {...snapshot, updatedAt: ''}]);
    const changed = content !== lastSent || next.some(tab => tab.since > state.seq);
    if (changed) state.seq++;
    state.tabs = next;
    // Stored first: a list the helper already published must never be newer than this record.
    await write(state);
    lastSent = undefined;
    let arrived = false;
    let resend = changed;
    for (let round = 0; round < MAX_ROUNDS; round++) {
      const reply = await exchange(state, resend ? snapshot : null);
      if (reply.resend) {
        if (resend) throw Error('The helper did not keep the tab list');
        resend = true;
        continue;
      }
      resend = false;
      arrived ||= reply.arrived;
      if (!state.results.length) break;
    }
    lastSent = content;
    if (arrived) await onPlan(describe(state.plan));
  }

  function describe(plan) {
    return plan ? {id: plan.id, source: plan.plan.source.trim().slice(0, 60)} : null;
  }

  async function schedule() {
    if (await enabled()) await api.alarms.create(AGENT_ALARM, {periodInMinutes: 0.5});
    else await api.alarms.clear(AGENT_ALARM);
  }

  async function stop() {
    if (!(await local.get(agentBridgeSetting))[agentBridgeSetting]) return;
    await local.remove(agentBridgeSetting);
    await api.alarms.clear(AGENT_ALARM);
    if (!session) return;
    const {[stateKey]: state} = await session.get(stateKey);
    await session.remove(stateKey);
    lastSent = undefined;
    // Without this call the helper forgets the list two minutes after the last refresh.
    if (state) await send({op: 'agent_stop', run: state.run}).catch(() => {});
  }

  return {
    sync, schedule, stop,
    async start() {
      await local.set({[agentBridgeSetting]: true});
      try {
        await sync();
      } catch (error) {
        await stop();
        throw error;
      }
      await schedule();
    },
    async current() {
      return await enabled() ? describe((await read()).plan) : null;
    },
    // The plan text and the tabs as its author saw them; a page opened since then never matches.
    async review(id) {
      const {plan, tabs} = await read();
      if (!plan || plan.id !== id) return null;
      return {text: JSON.stringify(plan.plan),
        copied: tabs.map(({since, ...tab}) => since <= plan.seq ? tab : {...tab, url: null, pendingUrl: null})};
    },
    async decide(id, status, counts) {
      const state = await read();
      if (state.plan?.id !== id) return;
      state.plan = undefined;
      state.results.push({id, status, ...(counts ? {counts} : {})});
      await write(state);
      await sync().catch(error => console.warn('Raf agent bridge:', error.message));
    }
  };
}
