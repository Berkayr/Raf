import test from 'node:test';
import assert from 'node:assert/strict';
import {createLocalStore} from './local-store.js';

const event = () => ({listener: null, addListener(listener) { this.listener = listener; }});
const memory = stored => ({get: async () => structuredClone(stored),
  set: async patch => { Object.assign(stored, structuredClone(patch)); },
  remove: async key => { for (const name of [key].flat()) delete stored[name]; }});
const until = async (label, check) => {
  for (const end = Date.now() + 5000; Date.now() < end; await new Promise(resolve => setTimeout(resolve, 20))) {
    const value = await check();
    if (value) return value;
  }
  assert.fail('timed out: ' + label);
};

// The helper is a real store kept in memory, so revisions, row ids and undo records behave as they do for users.
async function browser(t, tabs, {consent = true} = {}) {
  const open = new Map(tabs.map((tab, index) => [tab.id, {windowId: 1, index, groupId: -1, title: 'Tab ' + tab.id, ...tab}]));
  const data = {}, session = {}, reopened = [], notices = [], errors = [], linked = [];
  let menu = [], seen = 0;
  const store = createLocalStore({adapter: {load: async () => structuredClone(data), commit: async ({puts, deletes}) => {
    Object.assign(data, structuredClone(puts));
    for (const key of deletes) delete data[key];
  }}, now: () => new Date(Date.UTC(2026, 11, 21) + seen++ * 1000)});
  const local = {storageMode: 'helper', settingsSchema: 'raf/v2',
    consent: consent ? {version: 1, at: '2026-12-21', snapshots: false} : null};
  const onMessage = event();
  const chrome = {
    runtime: {id: 'raf', getURL: path => 'chrome-extension://raf/' + path, onMessage, onInstalled: event(),
      onStartup: event(), sendMessage: async () => {}, connectNative() {
        const port = {onMessage: event(), onDisconnect: event(), disconnect() {}};
        port.postMessage = ({_raf_id, _locale, ...request}) => store.run(request)
          .then(result => ({ok: true, result}), error => ({ok: false, error: error.message}))
          .then(response => port.onMessage.listener({...response, _raf_id}));
        return port;
      }},
    storage: {local: memory(local), session: memory(session)}, i18n: {getUILanguage: () => 'en'},
    permissions: {contains: async ({permissions}) => permissions[0] === 'nativeMessaging'},
    windows: {getAll: async () => [{id: 1, type: 'normal'}], get: async id => ({id, type: 'normal'}),
      getCurrent: async () => ({id: 1, type: 'normal'}), onRemoved: event()},
    tabs: {onCreated: event(), onActivated: event(), onUpdated: event(), onMoved: event(), onAttached: event(),
      onDetached: event(), onRemoved: event(), onReplaced: event(), query: async () => [...open.values()].map(tab => ({...tab})),
      get: async id => ({...open.get(id)}), remove: async ids => { for (const id of [ids].flat()) open.delete(id); },
      update: async (id, {url, openerTabId}) => {
        if (url) errors.push(url);
        if (openerTabId) linked.push([id, openerTabId]);
        return {id, windowId: 1};
      },
      create: async ({url}) => { reopened.push(url); return {id: 90 + reopened.length, windowId: 1}; }},
    action: {onClicked: event(), setBadgeBackgroundColor: async () => {}, setBadgeText: async () => {}, setTitle: async () => {}},
    commands: {onCommand: event()},
    contextMenus: {onClicked: event(), removeAll: async () => { menu = []; }, create: item => {
      assert.ok(!menu.some(({id}) => id === item.id), 'duplicate menu id ' + item.id);
      menu.push(item);
    }},
    alarms: {onAlarm: event(), clear: async () => {}, create: async () => {}},
    omnibox: {onInputChanged: event(), onInputEntered: event()},
    notifications: {onButtonClicked: event(), create: async (id, options) => notices.push(options)}
  };
  globalThis.chrome = chrome;
  Object.assign((await import('./platform.js')).api, chrome);
  const {readFileSync} = await import('node:fs');
  const fetch = globalThis.fetch;
  const english = readFileSync(new URL('./_locales/en/messages.json', import.meta.url), 'utf8');
  globalThis.fetch = async () => new Response(english);
  t.after(() => { globalThis.fetch = fetch; delete globalThis.chrome; });
  const restart = () => import('./background.js?' + crypto.randomUUID());
  await restart();
  const sender = {id: 'raf', url: 'chrome-extension://raf/library.html'};
  const send = (type, fields) => new Promise(resolve => onMessage.listener({type, ...fields}, sender, resolve));
  const native = async (op, fields) => {
    const {ok, result, error} = await send('native', {payload: {op, ...fields}});
    assert.ok(ok, error);
    return result;
  };
  const read = id => native('read', {id});
  const edit = async (id, fields, tabs) => {
    const doc = await read(id);
    return native('edit', {id, expected_revision: doc.fields.revision, expected_summary: doc.summary, fields, tabs});
  };
  return {open, session, reopened, notices, errors, linked, tabs: chrome.tabs, send, native, read, edit, restart,
    create: (name, urls = [], fields = {}) => native('create', {name, fields, tabs: urls.map(url => ({title: url, url}))}),
    targets: () => menu.filter(item => item.parentId === 'add-to').map(item => item.title),
    parent: () => menu.find(item => item.id === 'add-to'),
    click: (id, info = {}, tab = [...open.values()][0]) =>
      chrome.contextMenus.onClicked.listener({menuItemId: 'add-to:' + id, ...info}, {...tab})};
}
const urls = doc => doc.tabs.map(tab => tab.url);

test('the submenu offers starred groups first, then the latest, without archived and live ones', async t => {
  const mock = await browser(t, []);
  await mock.create('Old', ['https://old.test/']);
  await mock.create('Kept & loved', ['https://loved.test/'], {starred: true});
  await mock.create('Archived', ['https://archived.test/'], {archived: true});
  const live = await mock.create('Live', ['https://live.test/'], {live_window: 1, live_session: 'x'});
  const latest = await mock.create('Latest', ['https://latest.test/']);
  assert.deepEqual(await until('submenu', () => mock.targets().length === 3 && mock.targets()),
    ['Kept && loved', 'Latest', 'Old']);
  assert.deepEqual(mock.parent().contexts, ['page', 'link']);
  await mock.edit(latest.id, {name: 'Renamed'});
  await mock.edit(live.id, {live_window: null, live_session: null});
  await until('renamed', () => mock.targets().includes('Renamed') && mock.targets().includes('Live'));
});

test('group names leave the menu when access is withdrawn', async t => {
  const mock = await browser(t, []);
  await mock.create('Private name', ['https://a.test/']);
  await until('submenu', () => mock.targets().length);
  assert.equal((await mock.send('set-consent', {snapshots: null})).ok, true);
  await until('no submenu', () => !mock.parent());
});

test('adding the current tab extends the group, closes the tab, and Undo takes back only that', async t => {
  const mock = await browser(t, [{id: 1, url: 'https://new.test/', title: 'New'}, {id: 2, url: 'https://other.test/'}]);
  const {id} = await mock.create('Project', ['https://first.test/']);
  mock.click(id);
  await until('tab closed', () => !mock.open.has(1));
  const doc = await mock.read(id);
  assert.deepEqual(urls(doc), ['https://first.test/', 'https://new.test/']);
  assert.equal(doc.tabs[1].title, 'New');
  assert.ok(Date.parse(doc.tabs[1].added));
  assert.equal((await mock.native('list')).total, 1);
  const notice = await until('notice', () => mock.notices.at(-1));
  assert.match(notice.message, /Project/);
  assert.equal(notice.buttons.length, 1);
  await mock.restart();
  assert.equal((await mock.send('undo-save')).ok, true);
  assert.deepEqual(urls(await mock.read(id)), ['https://first.test/']);
  assert.deepEqual(mock.reopened, ['https://new.test/']);
  assert.equal((await mock.native('list')).total, 1);
});

test('Undo keeps an added row that was changed since', async t => {
  const mock = await browser(t, [{id: 1, url: 'https://new.test/'}]);
  const {id} = await mock.create('Project', ['https://first.test/']);
  mock.click(id);
  await until('tab closed', () => !mock.open.size);
  const doc = await mock.read(id);
  await mock.edit(id, {}, doc.tabs.map((tab, index) => index ? {...tab, note: 'Read chapter 2'} : tab));
  assert.equal((await mock.send('undo-save')).ok, true);
  assert.equal((await mock.read(id)).tabs[1].note, 'Read chapter 2');
  assert.deepEqual(mock.reopened, ['https://new.test/']);
});

test('Undo of a later save leaves the group that was added to alone', async t => {
  const mock = await browser(t, [{id: 1, url: 'https://new.test/'}, {id: 2, url: 'https://later.test/', active: true}]);
  const {id} = await mock.create('Project', ['https://first.test/']);
  mock.click(id);
  await until('tab closed', () => !mock.open.has(1));
  assert.equal((await mock.send('save-window', {windowId: 1})).ok, true);
  assert.equal((await mock.send('undo-save')).ok, true);
  assert.deepEqual(mock.reopened, ['https://later.test/']);
  assert.deepEqual(urls(await mock.read(id)), ['https://first.test/', 'https://new.test/']);
});

test('all highlighted tabs go when the clicked one is among them', async t => {
  const mock = await browser(t, [{id: 1, url: 'https://a.test/', highlighted: true},
    {id: 2, url: 'https://b.test/', highlighted: true}, {id: 3, url: 'https://c.test/', highlighted: false}]);
  const {id} = await mock.create('Project');
  mock.click(id);
  await until('tabs closed', () => mock.open.size === 1);
  assert.deepEqual(urls(await mock.read(id)), ['https://a.test/', 'https://b.test/']);
});

test('a link is added without closing the page', async t => {
  const mock = await browser(t, [{id: 1, url: 'https://page.test/'}]);
  const {id} = await mock.create('Project');
  mock.click(id, {linkUrl: 'https://link.test/x'});
  await until('link added', async () => (await mock.read(id)).tabs.length);
  assert.deepEqual(urls(await mock.read(id)), ['https://link.test/x']);
  assert.equal(mock.open.size, 1);
  assert.equal((await until('notice', () => mock.notices.at(-1))).buttons, undefined);
});

test('a group linked to a window since the menu was built keeps the tab open and reports why', async t => {
  const mock = await browser(t, [{id: 1, url: 'https://new.test/'}]);
  const {id} = await mock.create('Project', ['https://first.test/'], {live_window: 7, live_session: 'x'});
  mock.click(id);
  await until('error', () => mock.errors.length);
  assert.match(decodeURIComponent(mock.errors[0]), /linked to an open window/);
  assert.equal(mock.open.size, 1);
  assert.deepEqual(urls(await mock.read(id)), ['https://first.test/']);
});

test('selected text becomes the note of its page, and more text joins that note', async t => {
  const mock = await browser(t, [{id: 1, url: 'https://a.test/', title: 'Article'}, {id: 2, url: 'https://b.test/'}]);
  const tabs = [...mock.open.values()];
  const quote = (text, tab) => mock.click('', {menuItemId: 'quote', selectionText: text}, tab);
  const saved = async count => {
    await until('notice ' + count, () => mock.notices.length === count);
    const {groups} = await mock.native('list');
    return groups.filter(group => !group.archived);
  };
  quote(' First point ', tabs[0]);
  const [{id, name}] = await saved(1);
  assert.equal(name, 'Page quotes');
  quote('Second point', tabs[0]);
  await saved(2);
  quote('Elsewhere', tabs[1]);
  assert.equal((await saved(3)).length, 1);
  assert.deepEqual((await mock.read(id)).tabs.map(tab => [tab.title, tab.url, tab.note]),
    [['Article', 'https://a.test/', 'First point · Second point'], ['Tab 2', 'https://b.test/', 'Elsewhere']]);
  assert.equal(mock.open.size, 2);

  await mock.edit(id, {archived: true});
  quote('After archiving', tabs[0]);
  const [fresh] = await saved(4);
  assert.notEqual(fresh.id, id);
  const {summary} = await mock.read(fresh.id);
  await mock.native('move_to_trash', {id: fresh.id, expected_summary: summary});
  quote('After deleting', tabs[0]);
  const [last] = await saved(5);
  assert.notEqual(last.id, fresh.id);
  assert.equal((await mock.read(last.id)).tabs[0].note, 'After deleting');

  await mock.native('write_settings', {settings: {excluded_domains: ['b.test']}});
  quote('Private', tabs[1]);
  await saved(6);
  assert.equal((await mock.read(last.id)).tabs.length, 1);
});

test('a saved window remembers which tab opened which, and Undo tells the browser again', async t => {
  const mock = await browser(t, [{id: 1, url: 'https://root.test/', active: true}, {id: 2, url: 'https://child.test/'},
    {id: 3, url: 'https://blank-page.test/'}, {id: 4, url: 'https://pinned.test/', pinned: true},
    {id: 5, url: 'https://from-pinned.test/', openerTabId: 4}]);
  mock.tabs.onCreated.listener({id: 2, windowId: 1, openerTabId: 1, url: '', pendingUrl: ''});
  mock.tabs.onCreated.listener({id: 3, windowId: 1, openerTabId: 1, url: '', pendingUrl: 'chrome://newtab/'});
  await until('openers stored', () => mock.session.rafTabOpeners?.length === 2);
  await mock.restart();
  assert.equal((await mock.send('save-window', {windowId: 1})).ok, true);
  const [{id}] = (await mock.native('list')).groups;
  const {tabs} = await mock.read(id);
  assert.deepEqual(tabs.map(tab => tab.url), ['https://root.test/', 'https://child.test/', 'https://blank-page.test/', 'https://from-pinned.test/']);
  assert.deepEqual(tabs.map(tab => tab.opener), [undefined, tabs[0].id, undefined, undefined]);
  await mock.restart();
  assert.equal((await mock.send('undo-save')).ok, true);
  assert.deepEqual(mock.reopened, tabs.map(tab => tab.url));
  assert.deepEqual(mock.linked, [[92, 91], [94, 4]]);
});

test('only the library page can link tabs to their opener', async t => {
  const mock = await browser(t, []);
  assert.equal((await mock.send('link-openers', {pairs: [[2, 1]]})).ok, true);
  assert.deepEqual(mock.linked, [[2, 1]]);
  for (const pairs of [undefined, [[1]], [['2', 1]]]) assert.equal((await mock.send('link-openers', {pairs})).ok, false);
});
