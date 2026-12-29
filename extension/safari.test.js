import test from 'node:test';
import assert from 'node:assert/strict';
import {eligible, ensureLibrary} from './core.js';
import {protectedReason} from './cleanup.js';
import {storagePolicy} from './storage-policy.js';

const event = () => ({listeners: [], addListener(fn) { this.listeners.push(fn); }});

// Mock Safari on iPhone and iPad, which lacks the most APIs: no notifications, omnibox, context menus,
// side panel, tab groups, sleeping tabs or window creation.
function safariApi(calls) {
  const storage = data => ({
    get: async () => ({...data}), set: async patch => { Object.assign(data, patch); },
    remove: async key => { delete data[key]; }
  });
  return {
    runtime: {id: 'raf', getURL: path => 'safari-web-extension://raf/' + path, sendMessage: async () => {},
      connectNative() { throw Error('Safari only reaches its own app'); },
      onInstalled: event(), onStartup: event(), onMessage: event()},
    i18n: {getUILanguage: () => 'en-US'},
    storage: {local: storage({storageMode: 'browser', consent: {version: 1, at: '2026-01-01', snapshots: false}}),
      session: storage({})},
    permissions: {contains: async () => false},
    windows: {getAll: async () => [], getCurrent: async () => ({id: 1}), get: async id => ({id})},
    tabs: {onCreated: event(), onUpdated: event(), onMoved: event(), onAttached: event(), onDetached: event(),
      onRemoved: event(), query: async () => [], update: async () => {},
      create: async input => { calls.push(['tabs.create', input]); return {id: 1, windowId: 1}; }},
    action: {onClicked: event(), setBadgeText: async ({text}) => { calls.push(['badge', text]); },
      setBadgeBackgroundColor: async () => {}, setTitle: async ({title}) => { calls.push(['title', title]); }},
    commands: {onCommand: event()},
    alarms: {onAlarm: event(), clear: async () => {}, create: async () => {}}
  };
}

const calls = [];
const browser = safariApi(calls);
globalThis.browser = browser;
const settle = () => new Promise(resolve => setTimeout(resolve, 20));

test('Safari is recognized by its extension address and reports what it lacks', async () => {
  const {isFirefox, supports, hasSidePanel} = await import('./platform.js');
  assert.equal(isFirefox, false);
  assert.equal(hasSidePanel(browser), false);
  for (const name of ['favicon', 'notifications', 'tabGroups', 'tabDiscard', 'contextMenus', 'bookmarks', 'readingList',
    'downloads', 'sessions', 'helper', 'tabGroupChoices', 'newWindow'])
    assert.equal(supports[name], false, name);
});

test('the background starts without optional APIs and still opens the library', async () => {
  await import('./background.js?safari');
  for (const listener of browser.runtime.onInstalled.listeners) await listener({reason: 'install'});
  assert.deepEqual(calls.filter(([kind]) => kind === 'tabs.create').map(([, input]) => input.url),
    ['safari-web-extension://raf/library.html']);
  assert.equal(calls.some(([kind, text]) => kind === 'badge' && text === '!'), false);
});

test('a message that cannot be a notification becomes the toolbar tooltip', async () => {
  calls.length = 0;
  // Node has no IndexedDB, so this save fails and must report it.
  browser.windows.get = async () => { throw Error('gone'); };
  browser.windows.getCurrent = async () => { throw Error('No window'); };
  browser.commands.onCommand.listeners[0]('save-window');
  await settle();
  assert.ok(calls.some(([kind, text]) => kind === 'badge' && text === '!'));
  // Without a catalog in Node the message is its key.
  assert.equal(calls.filter(([kind]) => kind === 'title').at(-1)[1], 'Raf: saveFailed');
});

test('a due reminder that cannot be shown is left alone', async () => {
  calls.length = 0;
  await browser.alarms.onAlarm.listeners[0]({name: 'reminder:01ARZ3NDEKTSV4RRFFQ69G5FAV:all', scheduledTime: Date.now()});
  assert.deepEqual(calls, []);
});

test('Safari extension pages are never saved, and the library tab is protected in Clean up', () => {
  const url = 'safari-web-extension://ABC/library.html';
  assert.equal(eligible({url}), false);
  assert.equal(protectedReason({id: 1, url}, {}, {}), protectedReason({id: 1, url: 'moz-extension://abc/library.html'}, {}, {}));
});

test('focusing works where windows cannot be raised', async () => {
  // Imported here: tab-opening loads platform.js, which must first see the Safari globals above.
  const {focusBrowserTab} = await import('./tab-opening.js');
  const updates = [];
  const api = {windows: {}, tabs: {update: async (id, change) => updates.push([id, change]),
    query: async () => [{id: 4, windowId: 1, url: 'safari-web-extension://raf/library.html'}]}};
  await focusBrowserTab(api, {id: 3, windowId: 1});
  assert.equal((await ensureLibrary(api, 'safari-web-extension://raf/library.html')).id, 4);
  assert.deepEqual(updates, [[3, {active: true}], [4, {active: true}]]);
});

test('tabs open in the current window where new windows are not possible', async () => {
  const {openTargetWindow} = await import('./tab-opening.js');
  const {createUndoLayout} = await import('./undo-layout.js');
  const created = [];
  const api = {windows: {getCurrent: async () => ({id: 1}), get: async () => { throw Error('closed'); }},
    tabs: {create: async input => { created.push(input); return {id: created.length, windowId: 1}; }}};
  assert.equal((await openTargetWindow(api)).id, 1);
  const tabs = [{url: 'https://a.test'}, {url: 'https://b.test'}];
  const layout = createUndoLayout(api, tabs.map((tab, index) => ({...tab, windowId: 9, index})), tabs);
  for (const tab of tabs) await layout.reopen(tab, tab.url);
  assert.deepEqual(created.map(({url, windowId}) => [url, windowId]), [['https://a.test', undefined], ['https://b.test', 1]]);
});

test('the library always stays in the browser where the helper cannot run', async () => {
  for (const saved of [{}, {storageMode: 'helper'}]) for (const reason of ['install', 'update']) {
    const data = structuredClone(saved);
    const policy = storagePolicy({get: async () => ({...data}), set: async patch => { Object.assign(data, patch); }}, {helper: false});
    assert.equal((await policy.read()).storageMode, 'browser');
    await policy.install(reason);
    const {storageMode, permitted} = await policy.read();
    assert.deepEqual({storageMode, permitted}, {storageMode: 'browser', permitted: false});
  }
  const sender = {id: 'raf', url: 'safari-web-extension://raf/library.html'};
  const ask = request => new Promise(resolve => browser.runtime.onMessage.listeners[0](request, sender, resolve));
  assert.equal((await ask({type: 'set-storage-mode', mode: 'helper'})).ok, false);
  assert.equal((await ask({type: 'storage-state'})).result.storageMode, 'browser');
});

test('automatic closing asks for no permission that the browser does not have', async () => {
  const {saveAutoCloseSetting} = await import('./settings-dialog.js');
  const saved = {}, refuse = () => { throw Error('unknown permission'); };
  const api = {permissions: {request: refuse, remove: refuse},
    storage: {local: {set: async patch => { Object.assign(saved, patch); }}}};
  for (const enabled of [true, false]) {
    await saveAutoCloseSetting(api, enabled);
    assert.deepEqual(Object.values(saved), [enabled]);
  }
});
