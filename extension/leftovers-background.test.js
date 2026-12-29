import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {setTimeout as sleep} from 'node:timers/promises';

const event = () => ({listener: null, addListener(listener) { this.listener = listener; }});
const keyed = (data) => ({
  async get(key) { return typeof key === 'string' ? {[key]: data[key]} : {...data}; },
  async set(patch) { Object.assign(data, patch); },
  async remove(keys) { for (const key of [keys].flat()) delete data[key]; }
});

// A browser with consent already given and the helper as storage.
async function load(name, {native = () => undefined, session = {}, tabs, settings = {}} = {}) {
  const posts = [], opened = [];
  const data = {settingsSchema: 'raf/v2', storageMode: 'helper', consent: {version: 1, at: '2026-01-01', snapshots: false}};
  const open = new Map((tabs ?? [{id: 1, url: 'https://one.test/', title: 'One'}])
    .map((tab, index) => [tab.id, {windowId: 1, index, incognito: false, ...tab}]));
  const events = {message: event(), updated: event()};
  const runtime = {id: 'raf', getURL: path => 'chrome-extension://raf/' + path, onMessage: events.message,
    onInstalled: event(), onStartup: event(), sendMessage: async () => {},
    connectNative() {
      const port = {onMessage: event(), onDisconnect: event(), disconnect() {}};
      port.postMessage = request => {
        posts.push(request);
        const result = native(request) ?? {status: {platform: 'linux'}, read_settings: settings,
          create: {id: 'saved', summary: 'verified', tab_count: open.size},
          list: {groups: [], next_offset: null}, startup: {groups: []}}[request.op] ?? {};
        queueMicrotask(() => port.onMessage.listener({ok: true, result, _raf_id: request._raf_id}));
      };
      return port;
    }};
  const window = {id: 1, incognito: false, type: 'normal'};
  const api = {runtime, storage: {local: keyed(data), session: keyed(session)}, i18n: {getUILanguage: () => 'en'},
    permissions: {contains: async () => true},
    windows: {getAll: async () => [window], get: async () => window, getCurrent: async () => window,
      update: async () => {}, onRemoved: event()},
    tabs: {onCreated: event(), onUpdated: events.updated, onMoved: event(), onAttached: event(),
      onDetached: event(), onRemoved: event(), query: async () => [...open.values()],
      get: async id => { if (!open.has(id)) throw Error('No tab'); return open.get(id); },
      remove: async ids => { for (const id of [ids].flat()) open.delete(id); },
      create: async options => { opened.push(options); return {id: 100 + opened.length, windowId: 1}; },
      update: async () => ({id: 101, windowId: 1})},
    tabGroups: {get: async () => ({title: 'Claude', color: 'grey'})},
    action: {onClicked: event(), setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {},
      setTitle: async () => {}},
    commands: {onCommand: event()}, contextMenus: {onClicked: event(), removeAll: async () => {}, create() {}},
    alarms: {onAlarm: event(), clear: async () => {}, create: async () => {}},
    omnibox: {onInputChanged: event(), onInputEntered: event()},
    notifications: {onButtonClicked: event(), create: async () => {}}};
  const sender = {id: runtime.id, url: runtime.getURL('library.html')};
  const send = request => new Promise(resolve => events.message.listener(request, sender, resolve));
  const english = readFileSync(new URL('./_locales/en/messages.json', import.meta.url), 'utf8');
  const fetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(english);
  globalThis.chrome = api;
  Object.assign((await import('./platform.js')).api, api);
  const start = () => import('./background.js?' + name);
  return {api, start, send, events, posts, opened, open, done() { globalThis.fetch = fetch; delete globalThis.chrome; }};
}

const live = (rows) => request => request.op === 'read' ? {summary: 's', tabs: rows,
  fields: {revision: 1, live_window: 1, live_session: 'session'}} : undefined;
const liveSession = {rafLiveSession: 'session', rafLiveBindings: {g: 1}};

test('the tab change that wakes the worker reaches its live group', async context => {
  const mock = await load('wake', {native: live([]), session: {...liveSession}});
  context.after(mock.done);
  // As after a real wake-up: the event is delivered before storage has answered with the bindings.
  const read = mock.api.storage.session.get;
  mock.api.storage.session.get = async key => { await sleep(100); return read(key); };
  await mock.start();
  mock.events.updated.listener(1, {url: 'https://one.test/'}, mock.open.get(1));
  await sleep(2500);
  assert.equal(mock.posts.some(request => request.op === 'edit' && request.id === 'g'), true);
});

test('a live group records which tab a new one was opened from', async context => {
  const row = {id: 'root-row', url: 'https://one.test/', title: 'One', note: 'mine'};
  const mock = await load('live-openers', {native: live([row]), session: {...liveSession}, tabs: [
    {id: 1, url: 'https://one.test/', title: 'One'}, {id: 2, url: 'https://two.test/', title: 'Two', openerTabId: 1},
    {id: 3, url: 'https://three.test/', title: 'Three'}]});
  context.after(mock.done);
  await mock.start();
  await sleep(50);
  mock.events.updated.listener(2, {url: 'https://two.test/'}, mock.open.get(2));
  await sleep(1300);
  const {tabs} = mock.posts.find(request => request.op === 'edit');
  assert.deepEqual(tabs[0], row);
  assert.deepEqual([tabs[1].url, tabs[1].opener], ['https://two.test/', 'root-row']);
  assert.match(tabs[1].id, /^[0-9A-Z]{26}$/);
  assert.equal('id' in tabs[2] || 'opener' in tabs[2], false);
});

test('a live group keeps its tabs when the window answers with none while closing', async context => {
  const mock = await load('closing', {native: live([{url: 'https://one.test/', title: 'One'}]),
    session: {...liveSession}, tabs: []});
  context.after(mock.done);
  await mock.start();
  await sleep(50);
  mock.events.updated.listener(1, {title: 'x'}, {windowId: 1});
  await sleep(1300);
  assert.equal(mock.posts.some(request => request.op === 'edit'), false);
});

test('Close agent tabs leaves the sites on the never-close list open', async context => {
  const mock = await load('agents', {settings: {never_close_sites: 'keep.test'}, tabs: [
    {id: 1, url: 'https://keep.test/chat', title: 'Keep', groupId: 5},
    {id: 2, url: 'https://done.test/', title: 'Done', groupId: 5}]});
  context.after(mock.done);
  await mock.start();
  const reply = await mock.send({type: 'close-agent-tabs', tabIds: [1, 2]});
  assert.equal(reply.ok, true, reply.error);
  assert.deepEqual([...mock.open.keys()], [1]);
});

test('Undo reopens the tabs that closed when the browser refused the rest', async context => {
  const mock = await load('partial', {tabs: [{id: 1, url: 'https://one.test/', title: 'One'},
    {id: 2, url: 'https://two.test/', title: 'Two'}]});
  context.after(mock.done);
  mock.api.tabs.remove = async () => { mock.open.delete(1); throw Error('Tabs cannot be edited right now'); };
  await mock.start();
  const saved = await mock.send({type: 'save-all'});
  assert.equal(saved.ok, true, saved.error);
  const undone = await mock.send({type: 'undo-save'});
  assert.equal(undone.ok, true, undone.error);
  assert.deepEqual(mock.opened.map(tab => tab.url), ['https://one.test/']);
});

test('Undo after restoring a backup reads the restored record, not the cached one', async context => {
  const mock = await load('restored');
  context.after(mock.done);
  await mock.start();
  await mock.send({type: 'save-all'});
  await mock.send({type: 'native', payload: {op: 'restore_backup', file: 'b'}});
  await mock.send({type: 'undo-save'});
  assert.equal(mock.posts.some(request => request.op === 'read_last_save'), true);
});

test('before consent the toolbar button opens Raf again if its tab was navigated away', async context => {
  const mock = await load('navigated', {tabs: [{id: 1, url: 'https://one.test/', title: 'One'}]});
  context.after(mock.done);
  await mock.api.storage.local.remove('consent');
  await mock.start();
  await mock.send({type: 'save-window', windowId: 1});
  mock.open.set(101, {id: 101, windowId: 1, url: 'https://elsewhere.test/'});
  await mock.send({type: 'save-window', windowId: 1});
  assert.equal(mock.opened.length, 2);
});

test('Delete all data restarts snapshot tracking', () => {
  const source = readFileSync(new URL('./background.js', import.meta.url), 'utf8');
  const block = source.slice(source.indexOf("if(payload.op==='delete_all_data'){"),
    source.indexOf("if(['startup','read_settings'"));
  // resetTracking stops snapshots; only startTracking turns them back on for the running worker.
  assert.match(block, /await resetTracking\(\);\s*await startTracking\(\);/);
});

test('a window whose tabs did not all close is still kept as a snapshot when it closes later', async context => {
  const mock = await load('refused', {tabs: [{id: 1, url: 'https://one.test/', title: 'One'},
    {id: 2, url: 'https://two.test/', title: 'Two'}]});
  context.after(mock.done);
  await mock.start();
  await mock.send({type: 'set-consent', snapshots: true});
  mock.api.tabs.remove = async () => { mock.open.delete(1); throw Error('Tabs cannot be edited right now'); };
  assert.equal((await mock.send({type: 'save-all'})).ok, true);
  mock.open.set(3, {id: 3, windowId: 1, index: 1, incognito: false, url: 'https://later.test/', title: 'Later'});
  mock.events.updated.listener(3, {url: 'https://later.test/'}, mock.open.get(3));
  await sleep(1500);
  mock.posts.length = 0;
  await mock.api.windows.onRemoved.listener(1);
  const snapshots = mock.posts.filter(request => request.op === 'save_snapshot');
  assert.deepEqual(snapshots.map(({windows}) => windows[0].tabs.map(tab => tab.url)), [['https://two.test/', 'https://later.test/']]);
});
