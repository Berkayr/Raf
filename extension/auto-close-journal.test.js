import test from 'node:test';
import assert from 'node:assert/strict';
import {createAutoCloseJournal} from './auto-close-journal.js';

const url = 'https://duplicate.test/article';
const tab = (id, index) => ({id, index, url, windowId:1});
const batch = (id, tabs, createdAt = Date.now()) => ({id, epoch:'current', createdAt, tabs});

function fixture({permission = false, journal = []} = {}) {
  const tabs = new Map([1,2].map((id, index) => [id, tab(id,index)]));
  const recent = [{tab:{url,sessionId:'earlier'}}];
  const storage = {rafAutoCloseJournal:structuredClone(journal)};
  const calls = [];
  let refuseWrite = false;
  const api = {
    storage:{local:{
      get: async () => structuredClone(storage),
      set: async patch => {
        if (refuseWrite) throw Error('Journal storage full');
        Object.assign(storage,structuredClone(patch));
      }
    }},
    tabs:{
      get: async id => { if (!tabs.has(id)) throw Error('Tab gone'); return tabs.get(id); },
      remove: async id => {
        assert.ok(storage.rafAutoCloseJournal.at(-1).tabs.some(tab => tab.id === id && tab.pending));
        tabs.delete(id);
        recent.unshift({tab:{url,sessionId:'closed-' + id}});
      },
      move: async (...args) => calls.push(['move', ...args]),
      create: async options => calls.push(['create', options])
    },
    windows:{get: async id => ({id,type:'normal'}), getLastFocused: async () => ({id:1,type:'normal'})},
    permissions:{contains:async () => permission},
    sessions:{
      getRecentlyClosed: async () => structuredClone(recent),
      restore: async id => { calls.push(['restore',id]); return {tab:{id:99}}; }
    }
  };
  const reopened = [];
  return {api, calls, tabs, storage, reopened, create:() => createAutoCloseJournal({
    api, sessionToken:async () => 'current', isLiveWindow:() => false,
    listWindows:async () => [{tabs:[...tabs.values()]}], reopened:id => reopened.push(id)
  }), refuseWrites:() => { refuseWrite = true; }};
}

test('Undo restores the newly closed session for an exact URL and puts it back at its index', async () => {
  const {create, calls, tabs} = fixture({permission:true});
  tabs.delete(1);
  const journal = create();
  assert.deepEqual(await journal.close([tab(2,1)], async () => true), new Set([2]));
  const batch = await journal.status();
  assert.deepEqual(await journal.undo(batch.id), {restored:1, alreadyOpen:0, failed:0, journal:null});
  assert.deepEqual(calls, [
    ['restore','closed-2'], ['move',99,{windowId:1,index:1}]
  ]);
});

test('a full Undo journal prevents removal', async t => {
  t.mock.method(console, 'warn', () => {});
  const {create, tabs, refuseWrites} = fixture();
  refuseWrites();
  const journal = create();
  assert.deepEqual(await journal.close([tab(1,0)], async () => true), new Set());
  assert.equal(tabs.has(1), true);
  assert.equal(await journal.status(), null);
});

test('only tabs actually gone can be undone after a worker stops during removal', async () => {
  const {create, tabs, calls} = fixture({journal:[batch('pending',
    [{...tab(1,0),pending:true},{...tab(2,1),pending:true}])]});
  tabs.delete(1);
  tabs.get(2).url += '?other=1';
  const journal = create();
  assert.deepEqual(await journal.status(), {id:'pending',count:1,unverified:false});
  assert.deepEqual(await journal.undo('pending'), {restored:1,alreadyOpen:0,failed:0,journal:null});
  assert.deepEqual(calls, [['create',{url,windowId:1,index:0,active:false}]]);
  assert.ok(tabs.has(2));
});

test('journal retention is capped at the most recent 20 plans', async () => {
  const history = Array.from({length:20}, (_,id) => batch(String(id), [tab(1,0)]));
  const {create, storage} = fixture({journal:history});
  const journal = create();
  await journal.close([tab(2,1)], async () => true);
  assert.deepEqual(storage.rafAutoCloseJournal.slice(0,-1), history.slice(1));
  assert.equal(storage.rafAutoCloseJournal.length, 20);
  assert.equal((await journal.status()).id, storage.rafAutoCloseJournal.at(-1).id);
});

test('expired and undated batches cannot be undone and the next write prunes them', async () => {
  const fresh = batch('fresh', [tab(1,0)]);
  const expired = batch('expired', [tab(1,0)], Date.now() - 24 * 60 * 60 * 1000 - 1);
  const undated = {id:'undated', epoch:'current', tabs:[tab(1,0)]};
  const {create, storage, calls} = fixture({journal:[fresh, expired, undated]});
  const journal = create();
  assert.equal((await journal.status()).id, 'fresh');
  assert.equal((await journal.undo('expired')).restored, 0);
  assert.deepEqual(calls, []);
  await journal.close([tab(2,1)], async () => true);
  assert.deepEqual(storage.rafAutoCloseJournal.slice(0,-1), [fresh]);
  assert.ok(storage.rafAutoCloseJournal.at(-1).createdAt >= fresh.createdAt);
});

test('dismiss removes only the selected turn and reveals the previous Undo', async () => {
  const {create, storage} = fixture({journal:[batch('earlier',[tab(1,0)]), batch('latest',[tab(2,1)])]});
  assert.equal((await create().dismiss('latest')).id, 'earlier');
  assert.deepEqual(storage.rafAutoCloseJournal.map(entry => entry.id), ['earlier']);
});

test('Undo consumes a tab already reopened from browser history, including pending navigation', async () => {
  const {create, calls, tabs} = fixture({permission:true});
  tabs.delete(1);
  const journal = create();
  await journal.close([tab(2,1)], async () => true);
  const status = await journal.status();
  tabs.set(9, {...tab(9,0), url:'about:blank', pendingUrl:url, windowId:3});
  assert.deepEqual(await journal.undo(status.id), {restored:0,alreadyOpen:1,failed:0,journal:null});
  assert.deepEqual(calls, []);
});

test('turning off after withdrawn consent drops the journal, the setting and the sessions permission', async () => {
  const removed = [];
  const {api, storage, create} = fixture({journal:[batch('old', [])]});
  storage.autoCloseJunk = true;
  api.storage.local.remove = async keys => { for (const key of [].concat(keys)) delete storage[key]; };
  api.permissions.remove = async permission => { removed.push(permission); return true; };
  await create().turnOff();
  assert.equal(storage.rafAutoCloseJournal, undefined);
  assert.equal(storage.autoCloseJunk, undefined);
  assert.deepEqual(removed, [{permissions:['sessions']}]);
});

test('tabs brought back by Undo are reported so blank tracking never treats them as untouched', async () => {
  const {create, tabs, reopened} = fixture({permission:true});
  tabs.delete(1);
  const journal = create();
  await journal.close([tab(2,1)], async () => true);
  await journal.undo((await journal.status()).id);
  assert.deepEqual(reopened, [99]);
});
