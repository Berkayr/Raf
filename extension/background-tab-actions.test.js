import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {redactUrl} from './plan.js';

const libraryUrl = 'chrome-extension://raf/library.html';
const tab = (id, url, options = {}) => ({id, url, title: `Tab ${id}`, windowId: 1,
  index: id, groupId: -1, ...options});
const event = () => ({listener: null, addListener(listener) { this.listener = listener; }});
// Plans name tabs by the redacted address the snapshot shows; redactUrl leaves an already redacted one alone.
const redactRef = ref => (typeof ref?.url === 'string' ? {...ref, url: redactUrl(ref.url)} : ref);
const plan = (actions, extras = {}) => JSON.stringify({schema: 'sekme-plan/1', source: 'test',
  actions: actions.map(action => ({...redactRef(action), ...(Array.isArray(action.tabs) ? {tabs: action.tabs.map(redactRef)} : {})})),
  ...extras});

async function browser(t, tabs, {consent = true, settings = {}, preferences = {}, groupTitle = 'Existing', sessions} = {}) {
  const open = new Map(tabs.map(entry => [entry.id, entry]));
  const windows = new Map([1, 2, 3].map(id => [id, {id, type: 'normal', incognito: id === 3}]));
  const calls = [], created = [], removed = [], grouped = [], moved = [], groupUpdates = [];
  const sessionData = {};
  let undo, failAt, beforeCreate = () => {}, failClose = () => false, cancelClose = () => false;
  let beforeJournal = () => {};
  const data = {storageMode: 'helper', settingsSchema: 'raf/v2', ...preferences,
    consent: consent ? {version: 1, at: '2026-11-30', snapshots: false} : null};
  const memory = stored => ({get: async () => structuredClone(stored), set: async patch => {
    if ('rafAutoCloseJournal' in patch) beforeJournal(patch.rafAutoCloseJournal);
    Object.assign(stored, JSON.parse(JSON.stringify(patch)));
  }, remove: async key => { delete stored[key]; }});
  const responses = {
    read_settings: () => settings,
    write_settings: ({settings: patch}) => Object.assign(settings, patch),
    list_folders: () => ({folders: []}),
    list: () => ({groups: [], next_page: null}),
    status: () => ({platform: 'linux'}),
    create: request => {
      beforeCreate(request);
      if (created.length === failAt) throw Error('disk failure');
      created.push(request);
      return {id: String(created.length), summary: 'hash', tab_count: request.tabs.length};
    },
    write_last_save: ({groups, tabs}) => { undo = structuredClone({groups, tabs}); return {}; },
    read_last_save: () => undo,
    move_to_trash: () => ({file: 'trash/group.md'}),
    delete_last_save: () => { undo = undefined; return {}; }
  };
  const onMessage = event();
  const newWindows = [];
  const chrome = {
    runtime: {id: 'raf', getURL: path => `chrome-extension://raf/${path}`, onMessage,
      onInstalled: event(), onStartup: event(), sendMessage: async () => {}, connectNative() {
        const port = {onMessage: event(), onDisconnect: event(), disconnect() {}};
        port.postMessage = request => {
          calls.push(request.op);
          let response;
          try { response = {ok: true, result: responses[request.op]?.(request)}; }
          catch (error) { response = {ok: false, error: error.message}; }
          queueMicrotask(() => port.onMessage.listener({...response, _raf_id: request._raf_id}));
        };
        return port;
      }},
    storage: {local: memory(data), session: memory(sessionData)}, sessions,
    i18n: {getUILanguage: () => 'en'}, permissions: {contains: async () => true},
    windows: {getAll: async () => [...windows.values()], get: async id => windows.get(id), onRemoved: event(),
      create: async options => {
        const id = windows.size + 1;
        const window = {id, type:'normal'};
        windows.set(id, window);
        newWindows.push({id, ...options});
        return window;
      }},
    tabs: {onCreated: event(), onActivated: event(), onUpdated: event(), onMoved: event(), onAttached: event(),
      onDetached: event(), onRemoved: event(), query: async ({windowId}) => [...open.values()]
        .filter(entry => entry.windowId === windowId).map(entry => ({...entry})),
      get: async id => {
        if (!open.has(id)) throw Error('Tab gone');
        return {...open.get(id)};
      }, remove: async id => {
        const ids = Array.isArray(id) ? id : [id];
        calls.push('remove');
        for (const tabId of ids) {
          if (failClose(tabId)) throw Error('Browser refused');
          if (cancelClose(tabId)) continue;
          assert.ok(open.delete(tabId));
          removed.push(tabId);
        }
      }, create: async options => calls.push(options),
      group: async options => { grouped.push(options); return 11; },
      move: async (ids, options) => moved.push({ids, ...options})},
    tabGroups: {get: async () => ({title: groupTitle}), query: async () =>
      [...new Set([...open.values()].map(tab => tab.groupId).filter(id => id >= 0))]
        .map(id => ({id, title:groupTitle})),
    update: async (id, options) => groupUpdates.push({id, ...options})},
    action: {onClicked: event(), setBadgeBackgroundColor: async () => {}, setBadgeText: async () => {},
      setTitle: async () => {}}, commands: {onCommand: event()}, contextMenus: {onClicked: event()},
    alarms: {onAlarm: event(), clear: async () => {}, create: async () => {}},
    omnibox: {onInputChanged: event(), onInputEntered: event()},
    notifications: {onButtonClicked: event(), create: async () => {}}
  };
  globalThis.chrome = chrome;
  const platform = await import('./platform.js');
  Object.assign(platform.api, chrome);
  const fetch = globalThis.fetch;
  const english = readFileSync(new URL('./_locales/en/messages.json', import.meta.url), 'utf8');
  globalThis.fetch = async () => new Response(english);
  t.after(() => { globalThis.fetch = fetch; delete globalThis.chrome; });
  const restart = () => import(`./background.js?${crypto.randomUUID()}`);
  await restart();
  const sender = {id: chrome.runtime.id, url: libraryUrl, documentId: 'library-1'};
  const send = (type, options, from = sender) => new Promise(resolve => onMessage.listener({type, ...options}, from, resolve));
  const cleanupPreview = async ids => {
    const listed = await send('cleanup-list');
    return send('cleanup-preview', {listId: listed.result.listId, tabIds: ids});
  };
  return {open, calls, responses, created, removed, grouped, moved, groupUpdates, sessionData, local: chrome.storage.local, data, newWindows,
    sender, send, cleanupPreview, restart, chrome, beforeJournal: fn => { beforeJournal = fn; },
    undo: () => undo, failCreate: index => { failAt = index; }, beforeCreate: fn => { beforeCreate = fn; },
    failClose: fn => { failClose = fn; }, cancelClose: fn => { cancelClose = fn; }};
}

test('the first helper export migrates the tab warning setting once', async t => {
  const mock = await browser(t, [], {preferences: {openTabsWarningThreshold: 42}});
  const exportSettings = async () => {
    const response = await mock.send('native', {payload: {op: 'export_library', _locale: 'en'}});
    assert.equal(response.ok, true, response.error);
    return JSON.parse(response.result.files['settings.json']);
  };
  assert.equal((await exportSettings()).open_tabs_warning_threshold, 42);
  await mock.restart();
  assert.equal((await exportSettings()).open_tabs_warning_threshold, 42);
  assert.equal(mock.calls.filter(op => op === 'write_settings').length, 1);
});

test('Delete all data reports a threshold migration failure and the queue still answers', {timeout: 2000}, async t => {
  const mock = await browser(t, [tab(1, 'https://a.test/')], {
    preferences: {storageMode: 'browser', openTabsWarningThreshold: 42}
  });
  const note = {tabId: 1, url: 'https://a.test/', text: 'Keep until deletion succeeds'};
  assert.equal((await mock.send('edit-open-tab-note', note)).ok, true);
  const get = mock.local.get;
  mock.local.get = async key => {
    if (key === 'openTabsWarningThreshold') throw Error('storage unavailable');
    return get(key);
  };
  const response = await mock.send('native', {payload: {op: 'delete_all_data', confirmation: 'DELETE', _locale: 'en'}});
  assert.deepEqual(response, {ok: false, error: 'Could not prepare to delete all data: storage unavailable'});
  const listed = await mock.send('list-open-tabs');
  assert.equal(listed.ok, true);
  assert.equal(listed.result[0].tabs[0].note, note.text);
});

test('tab reviews and note edits require consent and the Raf library sender', async t => {
  const mock = await browser(t, [tab(1, 'https://a.test/')], {consent: false});
  for (const type of ['cleanup-list', 'cleanup-preview', 'ai-tab-snapshot', 'ai-plan-preview', 'apply-tab-preview']) {
    assert.equal((await mock.send(type)).ok, false);
  }
  const note = {tabId:1, url:'https://a.test/', text:'Review the page'};
  assert.equal((await mock.send('edit-open-tab-note', note)).ok, false);
  assert.deepEqual(mock.calls, []);
  assert.equal((await mock.send('set-consent', {snapshots: false})).ok, true);
  assert.equal((await mock.send('cleanup-list', {}, {...mock.sender, url: 'chrome-extension://raf/other.html'})).ok, false);
  assert.equal((await mock.send('edit-open-tab-note', note, {...mock.sender, url: 'chrome-extension://raf/other.html'})).ok, false);
  assert.equal((await mock.send('cleanup-list')).ok, true);
  assert.ok(mock.sessionData.rafTabReviews);
  assert.equal((await mock.send('set-consent', {snapshots: null})).ok, true);
  assert.equal(mock.sessionData.rafTabReviews, undefined);
});

test('cleanup saves a group for each window and closes only verified tabs, with durable Undo', async t => {
  const mock = await browser(t, [
    tab(1, 'https://a.test/'), tab(2, 'https://b.test/', {windowId: 2}),
    tab(3, 'about:blank'), tab(4, 'https://pinned.test/', {pinned: true}),
    tab(5, 'https://a.test/audio', {audible: true}), tab(6, 'https://active.test/', {active: true}),
    tab(7, libraryUrl), tab(8, 'https://a.test/', {pendingUrl: 'https://web.telegram.org/'}),
    tab(9, 'https://private.test/', {windowId: 3, incognito: true}),
    tab(10, 'https://stale.test/'), tab(11, 'https://browser-refuses.test/'),
    tab(12, 'https://a.test/later'), tab(13, 'https://a.test/cancel')
  ]);
  const {result: review} = await mock.cleanupPreview([...mock.open.keys(), 999]);
  assert.deepEqual(review.close.map(({tab}) => tab.id), [1, 2, 3, 10, 11, 12, 13]);
  assert.deepEqual(review.rejected.map(({reason}) => reason),
    ['pinned', 'audible', 'active', 'own', 'allowlist', 'gone', 'gone']);
  assert.equal((await mock.send('apply-tab-preview', {previewId: review.previewId},
    {...mock.sender, documentId: 'library-2'})).ok, false);
  assert.deepEqual(mock.removed, []);
  await mock.restart();
  mock.open.get(10).url = 'https://stale.test/new';
  mock.beforeCreate(() => { mock.open.get(12).active = true; });
  mock.failClose(id => id === 11);
  mock.cancelClose(id => id === 13);
  const {result} = await mock.send('apply-tab-preview', {previewId: review.previewId});
  assert.equal(result.closed, 3);
  assert.equal(result.skipped, 11);
  assert.equal(result.undoable, true);
  assert.deepEqual(mock.removed.sort(), [1, 2, 3]);
  assert.deepEqual(mock.created.map(group => group.tabs.map(entry => entry.url)),
    [['https://a.test/', 'https://browser-refuses.test/', 'https://a.test/later', 'https://a.test/cancel'], ['https://b.test/']]);
  assert.ok(mock.calls.lastIndexOf('create') < mock.calls.indexOf('remove'));
  assert.deepEqual(mock.undo().tabs, [{url: 'https://a.test/', opened: false}, {url: 'https://b.test/', opened: false}]);
  assert.equal((await mock.send('apply-tab-preview', {previewId: review.previewId})).ok, false);
  await mock.restart();
  assert.equal((await mock.send('undo-save')).ok, true);
  assert.deepEqual(mock.calls.filter(call => typeof call === 'object').map(({url}) => url),
    ['https://a.test/', 'https://b.test/']);
});

test('a failed group save leaves addressed and blank tabs open', async t => {
  const mock = await browser(t, [tab(1, 'https://a.test/'), tab(2, 'https://b.test/', {windowId: 2}),
    tab(3, 'about:blank')]);
  mock.failCreate(1);
  const {result: review} = await mock.cleanupPreview([1, 2, 3]);
  const response = await mock.send('apply-tab-preview', {previewId: review.previewId});
  assert.equal(response.ok, false);
  assert.match(response.error, /disk failure/);
  assert.deepEqual(mock.removed, []);
  assert.ok(mock.calls.includes('move_to_trash'));
});

test('AI plan and Clean up show only safe labels for opaque tab addresses', async t => {
  const data = 'data:text/plain;charset=utf-8,fixture%20payload';
  const address = 'data:text/plain,…';
  const opaque = 'local:example-payload';
  const mock = await browser(t, [tab(1, data, {title: data}), tab(2, data),
    tab(3, opaque, {title: 'Preview ' + opaque, pendingUrl: data})]);
  const snapshot = (await mock.send('ai-tab-snapshot')).result;
  assert.deepEqual(snapshot.tabs.map(entry => entry.url), [address, address, 'local:']);
  assert.doesNotMatch(JSON.stringify(snapshot), /payload|charset/);
  const review = (await mock.send('ai-plan-preview', {text: plan([{type: 'keep', tabId: 1, url: address}])})).result;
  assert.equal(review.keep[0].tab.url, address);

  const listing = (await mock.send('cleanup-list')).result;
  assert.equal(listing.groups.duplicates[0].key, address);
  assert.deepEqual(Object.keys(listing).sort(), ['groups', 'listId']);
  assert.doesNotMatch(JSON.stringify(listing), /payload|charset/);
  const preview = (await mock.cleanupPreview([1, 2, 3])).result;
  assert.deepEqual(preview.rejected.map(entry => entry.tab.url), [address, address, 'local:']);
  assert.doesNotMatch(JSON.stringify(preview), /payload|charset/);
});

test('closing agent tabs leaves blank tabs that start loading a page open', async t => {
  const mock = await browser(t, [
    tab(1, 'about:blank'), tab(2, 'about:blank', {pendingUrl: 'https://a.test/'}),
    tab(3, 'about:blank'), tab(4, 'about:blank'), tab(5, 'about:blank')
  ]);
  const {result: [window]} = await mock.send('list-open-tabs');
  assert.equal(window.tabs.find(tab => tab.id === 2).pendingUrl, 'https://a.test/');
  mock.cancelClose(id => {
    if (id === 1) {
      mock.open.get(3).pendingUrl = 'https://b.test/';
      mock.open.get(4).url = 'https://c.test/';
      mock.open.get(5).status = 'loading';
    }
    return false;
  });
  const response = await mock.send('close-agent-tabs', {tabIds: [1, 2, 3, 4, 5]});
  assert.equal(response.ok, true);
  assert.deepEqual(mock.removed, [1]);
  assert.deepEqual([...mock.open.keys()], [2, 3, 4, 5]);
  assert.deepEqual(mock.created, []);
});

test('Save open tabs leaves a tab pinned during saving open and out of Undo', async t => {
  const mock = await browser(t, [
    tab(1, 'https://a.test/'), tab(2, 'https://b.test/'),
    tab(3, 'https://pinned.test/', {pinned: true})
  ]);
  mock.beforeCreate(() => { mock.open.get(2).pinned = true; });
  assert.equal((await mock.send('save-all')).ok, true);
  assert.deepEqual(mock.created[0].tabs.map(entry => entry.url), ['https://a.test/', 'https://b.test/']);
  assert.deepEqual(mock.removed, [1]);
  assert.equal(mock.open.get(2).pinned, true);
  assert.deepEqual(mock.undo().tabs, [{url: 'https://a.test/', opened: false}]);
});

test('one Undo reopens agent tabs closed across windows, even after a worker restart', async t => {
  const mock = await browser(t, [
    tab(1, 'https://a.test/', {groupId: 10}), tab(2, 'https://b.test/', {windowId: 2, groupId: 20}),
    tab(3, 'about:blank'), tab(4, 'https://keep.test/', {windowId: 2})
  ], {settings: {agent_tab_groups: 'Existing'}});
  const response = await mock.send('close-agent-tabs', {tabIds: [1, 2, 3]});
  assert.equal(response.ok, true);
  assert.deepEqual([...mock.open.keys()], [4]);
  assert.deepEqual(mock.created.map(group => group.tabs.map(entry => entry.url)),
    [['https://a.test/'], ['https://b.test/']]);
  assert.deepEqual(mock.undo().groups.map(group => group.id), ['1', '2']);
  await mock.restart();
  assert.equal((await mock.send('undo-save')).ok, true);
  assert.deepEqual(mock.calls.filter(call => typeof call === 'object').map(({url}) => url),
    ['https://a.test/', 'https://b.test/']);
});

test('workspace Undo closes only its sleeping tabs still in the switched window', async t => {
  const url = 'https://target.test/';
  const oldUrl = 'https://source.test/';
  const mock = await browser(t, [tab(1, oldUrl, {groupId: 10})],
    {settings: {agent_tab_groups: 'Existing'}});
  assert.equal((await mock.send('close-agent-tabs', {tabIds: [1]})).ok, true);
  for (const [id, options] of [[10, {}], [11, {}], [12, {windowId: 2}], [13, {pinned: true}],
    [14, {discarded: false}], [15, {active: true}], [16, {incognito: true}], [17, {url: 'https://else.test/', pendingUrl: url}]]) {
    mock.open.set(id, tab(id, url, {discarded: true, ...options}));
  }
  // 11 and 17 were never opened by the switch; 18 is a recorded tab that is already gone.
  mock.sessionData.rafSwitchUndo = {targetId: 'target', windowId: 1,
    openedIds: [10, 12, 13, 14, 15, 16, 18], openedUrls: [url]};
  await mock.restart();
  assert.equal((await mock.send('undo-save')).ok, true);
  assert.deepEqual(mock.removed, [1, 10]);
  assert.deepEqual([...mock.open.keys()], [11, 12, 13, 14, 15, 16, 17]);
  assert.ok(mock.calls.some(call => call?.url === oldUrl));
  assert.equal(mock.sessionData.rafSwitchUndo, undefined);
});

test('agent tabs with addresses stay open if saving a later window fails', async t => {
  const mock = await browser(t, [
    tab(1, 'https://a.test/', {groupId: 10}), tab(2, 'https://b.test/', {windowId: 2, groupId: 20})
  ], {settings: {agent_tab_groups: 'Existing'}});
  mock.failCreate(1);
  const response = await mock.send('close-agent-tabs', {tabIds: [1, 2]});
  assert.equal(response.ok, false);
  assert.match(response.error, /disk failure/);
  assert.deepEqual([...mock.open.keys()], [1, 2]);
  assert.ok(mock.calls.includes('move_to_trash'));
});

test('quick cleanup leaves the last exact copy open if its keeper disappears', async t => {
  const mock = await browser(t, [
    tab(1, 'https://a.test/'), tab(2, 'https://a.test/', {windowId: 2}),
    tab(3, 'https://b.test/'), tab(4, 'https://b.test/'),
    tab(5, 'https://c.test/'), tab(6, 'https://c.test/'), tab(7, 'about:blank')
  ]);
  const {result: {listId}} = await mock.send('cleanup-list');
  mock.open.get(4).url = 'https://b.test/?utm_source=test';
  const {result: review} = await mock.send('cleanup-preview', {listId, tabIds:[1,3,5,7], quick:true});
  assert.deepEqual(review.close.map(({tab}) => tab.id),[1,5,7]);
  assert.equal(review.close.some(action => 'keeper' in action),false);
  assert.deepEqual(review.rejected.map(({tab,reason}) => [tab.id,reason]),[[3,'no-copy']]);
  assert.deepEqual(mock.removed,[]);

  mock.beforeCreate(() => mock.open.delete(6));
  const {result} = await mock.send('apply-tab-preview', {previewId: review.previewId});
  assert.equal(result.closed,2);
  assert.equal(result.skipped,2);
  assert.deepEqual(mock.removed,[1,7]);
  assert.deepEqual(mock.undo().tabs,[{url:'https://a.test/',opened:false}]);
  assert.equal(mock.open.has(5),true);
});

test('AI plan uses the copied snapshot, discards stale actions and applies groups and ordering after confirmation', async t => {
  const mock = await browser(t, [tab(1, 'https://site.test/?token=old'),
    tab(2, 'https://site.test/two', {groupId: 8}), tab(3, 'https://site.test/three', {groupId: 8}),
    tab(4, 'https://site.test/four'), tab(5, 'https://site.test/five'), tab(6, 'https://site.test/six'),
    tab(7, 'blob:https://private.test/id'), tab(8, 'https://private.test/')],
    {settings: {hide_from_ai: 'private.test'}});
  assert.equal((await mock.send('ai-plan-preview', {text: 'nonsense'})).result.invalid, true);
  assert.equal((await mock.send('ai-plan-preview', {text: plan([])})).result.snapshotRequired, true);
  const {result: copied} = await mock.send('ai-tab-snapshot');
  assert.deepEqual(copied.tabs.map(entry => entry.tabId), [1, 2, 3, 4, 5, 6]);
  assert.equal(copied.tabs.find(entry => entry.tabId === 2).groupTitle, 'Existing');
  mock.open.get(1).url = 'https://site.test/?token=new';
  const {result: refreshed} = await mock.send('ai-tab-snapshot', {contextOnly: true});
  assert.equal(refreshed.tabs[0].url, copied.tabs[0].url);
  const ref = id => ({tabId: id, url: copied.tabs.find(entry => entry.tabId === id).url});
  const {result: review} = await mock.send('ai-plan-preview', {text: plan([
    {type: 'close', ...ref(1)}, {type: 'group', title: 'Reading', color: 'blue', collapsed:false, tabs: [ref(2), ref(3)], why: 'preview-only'},
    {type: 'reorder', tabs: [ref(5), ref(4)]}, {type: 'keep', ...ref(6)},
    {type: 'group', title: 'Stale', color: 'red', tabs: [ref(4), ref(6)]},
    {type: 'close', tabId: 8, url: 'https://private.test'}
  ], {reason: 'reason-preview-only', note: 'top-level-preview-only', why: 'why-preview-only'})});
  assert.equal(review.planReason, 'reason-preview-only');
  assert.equal(review.planNote, 'top-level-preview-only');
  assert.equal(review.planWhy, 'why-preview-only');
  assert.equal(review.group[0].why, 'preview-only');
  assert.deepEqual(review.rejected.map(({reason}) => reason), ['changed', 'gone']);
  assert.doesNotMatch(JSON.stringify(mock.sessionData), /preview-only|private\.test/);
  assert.deepEqual(mock.groupUpdates, []);
  assert.deepEqual(mock.moved, []);
  mock.open.get(6).pendingUrl = 'https://site.test/later';
  const {result} = await mock.send('apply-tab-preview', {previewId: review.previewId});
  assert.deepEqual({grouped: result.grouped, ordered: result.ordered, kept: result.kept, skipped: result.skipped},
    {grouped: 2, ordered: 2, kept: 0, skipped: 4});
  assert.deepEqual(mock.groupUpdates, [{id: 8, title: 'Reading', color: 'blue', collapsed:false}]);
  assert.deepEqual(mock.grouped, []);
  assert.deepEqual(mock.moved, [{ids: [5, 4], index: 4}]);
  assert.deepEqual(mock.removed, []);
});

test('AI confirmation saves and closes tabs, creates a new group and retains a kept tab', async t => {
  const mock = await browser(t, [tab(1, 'https://example.test/done'), tab(2, 'about:blank'),
    tab(3, 'https://example.test/read'), tab(4, 'https://example.test/reference'),
    tab(5, 'https://example.test/reorder-first'), tab(6, 'https://example.test/reorder-second')]);
  const {result: copied} = await mock.send('ai-tab-snapshot');
  const ref = id => ({tabId: id, url: copied.tabs.find(entry => entry.tabId === id).url});
  const {result: review} = await mock.send('ai-plan-preview', {text: plan([
    {type: 'close', ...ref(1)}, {type: 'close', ...ref(2)},
    {type: 'group', title: 'Read later', color: 'green', tabs: [ref(3)]}, {type: 'keep', ...ref(4)},
    {type: 'order', tabs: [ref(6), ref(5)]}
  ])});
  assert.deepEqual(mock.removed, []);
  assert.deepEqual(mock.created, []);
  const {result} = await mock.send('apply-tab-preview', {previewId: review.previewId});
  assert.deepEqual(result, {closed: 2, skipped: 0, groups: [{id: '1', summary: 'hash', tab_count: 1}],
    grouped: 1, ordered: 2, kept: 1, undoable: true});
  assert.deepEqual(mock.created[0].tabs.map(entry => entry.url), ['https://example.test/done']);
  assert.deepEqual(mock.removed, [1, 2]);
  assert.deepEqual(mock.undo().tabs, [{url: 'https://example.test/done', opened: false}]);
  assert.deepEqual(mock.grouped, [{tabIds: [3], createProperties: {windowId: 1}}]);
  assert.deepEqual(mock.groupUpdates, [{id: 11, title: 'Read later', color: 'green'}]);
  assert.deepEqual(mock.moved, [{ids: [6, 5], index: 5}]);
  assert.ok(mock.open.has(4));
});

test('approved AI notes follow the exact page address across browser sessions', async t => {
  const mock = await browser(t, [
    tab(1, 'https://example.test/article?token=first'), tab(2, 'https://example.test/reference'),
    tab(3, 'https://example.test/article?token=second')
  ]);
  const notesInOpenTabs = async () => {
    const {result} = await mock.send('list-open-tabs');
    return result.flatMap(window => window.tabs).map(({note}) => note);
  };
  const {result: copied} = await mock.send('ai-tab-snapshot');
  const {result: review} = await mock.send('ai-plan-preview', {text: plan([
    {type: 'note', tabId: 1, url: copied.tabs[0].url, reason: 'Finish this article'},
    {type: 'note', tabId: 2, url: copied.tabs[1].url, reason: 'Review the reference'}
  ])});
  assert.equal(review.note.length, 2);
  assert.deepEqual(await notesInOpenTabs(), [undefined, undefined, undefined]);
  mock.open.get(2).url = 'https://example.test/other';
  await mock.restart();
  const {result} = await mock.send('apply-tab-preview', {previewId: review.previewId});
  assert.equal(result.noted, 1);
  assert.equal(result.skipped, 1);
  assert.deepEqual(mock.removed, []);
  await mock.restart();
  assert.deepEqual(await notesInOpenTabs(), ['Finish this article', undefined, undefined]);
  const {result: nextSnapshot} = await mock.send('ai-tab-snapshot');
  assert.doesNotMatch(JSON.stringify(nextSnapshot), /Finish this article/);

  mock.open.get(1).pendingUrl = 'https://example.test/next';
  assert.deepEqual(await notesInOpenTabs(), [undefined, undefined, undefined]);
  for (const key of Object.keys(mock.sessionData)) delete mock.sessionData[key];
  mock.open.delete(1);
  mock.open.set(4, tab(4, 'https://example.test/article?token=first', {windowId: 2}));
  await mock.restart();
  assert.deepEqual(await notesInOpenTabs(), [undefined, undefined, 'Finish this article']);
  assert.equal((await mock.send('set-storage-mode', {mode: 'browser'})).ok, true);
  assert.deepEqual(await notesInOpenTabs(), [undefined, undefined, 'Finish this article']);
  assert.equal((await mock.send('set-consent', {snapshots: null})).ok, true);
  assert.equal((await mock.send('set-consent', {snapshots: false})).ok, true);
  assert.deepEqual(await notesInOpenTabs(), [undefined, undefined, undefined]);
});

test('AI note review skips blank pages and tabs navigating to a different address', async t => {
  const mock = await browser(t, [
    tab(1, 'about:blank'), tab(2, 'https://example.test/old', {pendingUrl: 'https://example.test/new'})
  ]);
  const {result: copied} = await mock.send('ai-tab-snapshot');
  const {result: review} = await mock.send('ai-plan-preview', {text: plan(copied.tabs.map(({tabId, url}) =>
    ({type: 'note', tabId, url, reason: 'Finish this page'})))});
  assert.equal(copied.tabs.length, 2);
  assert.deepEqual(review.note, []);
  assert.deepEqual(review.rejected.map(({reason}) => reason), ['unavailable', 'unavailable']);
});

test('concurrent note edits from two library documents both persist', async t => {
  const first = tab(1, 'https://example.test/first');
  const second = tab(2, 'https://example.test/second');
  const mock = await browser(t, [first, second]);
  const edit = ({id, url}, text, sender) => mock.send('edit-open-tab-note', {tabId: id, url, text}, sender);
  const secondary = {...mock.sender, documentId: 'library-2'};
  const replies = await Promise.all([
    edit(first, 'First note', mock.sender),
    edit(second, 'Second note', secondary)
  ]);
  assert.deepEqual(replies, [{ok: true}, {ok: true}]);
  const {result: [window]} = await mock.send('list-open-tabs');
  assert.deepEqual(window.tabs.map(({id, note}) => [id, note]), [[1, 'First note'], [2, 'Second note']]);
});

test('a note written in Open tabs is editable and follows the exact page across sessions', async t => {
  const url = 'https://example.test/article';
  const mock = await browser(t, [
    tab(1, url), tab(2, url, {windowId: 2}), tab(3, url + '?edition=2')
  ]);
  const notes = async () => (await mock.send('list-open-tabs')).result
    .flatMap(window => window.tabs).map(({note}) => note);
  const edit = (id, text) => mock.send('edit-open-tab-note', {tabId:id, url, text});
  assert.equal((await edit(1, '  Review the introduction  ')).ok, true);
  assert.deepEqual(await notes(), ['Review the introduction', undefined, 'Review the introduction']);
  assert.equal((await edit(2, 'Read the conclusion')).ok, true);
  assert.equal((await mock.send('edit-open-tab-note', {
    tabId: 3, url: url + '?edition=2', text: 'Alternate edition'
  })).ok, true);
  assert.deepEqual(await notes(), ['Read the conclusion', 'Alternate edition', 'Read the conclusion']);
  assert.equal((await edit(2, '   ')).ok, true);
  assert.deepEqual(await notes(), [undefined, 'Alternate edition', undefined]);
  mock.open.delete(1);
  mock.open.delete(2);
  mock.open.set(4, tab(4, url));
  await mock.restart();
  assert.deepEqual(await notes(), ['Alternate edition', undefined]);
  assert.doesNotMatch(JSON.stringify((await mock.send('ai-tab-snapshot')).result), /Alternate edition/);
});

test('an open-tab note is not saved for a stale page or a private tab', async t => {
  const oldUrl = 'https://example.test/old';
  const privateUrl = 'https://example.test/private';
  const mock = await browser(t, [
    tab(1, 'https://example.test/new'),
    tab(2, oldUrl, {pendingUrl:'https://example.test/next'}),
    tab(3, privateUrl, {windowId: 3, incognito: true}),
    tab(4, oldUrl), tab(5, privateUrl)
  ]);
  for (const [tabId, url] of [[1, oldUrl], [2, oldUrl], [3, privateUrl]]) {
    assert.equal((await mock.send('edit-open-tab-note', {tabId, url, text:'Stale note'})).ok, false);
  }
  const {result} = await mock.send('list-open-tabs');
  assert.deepEqual(result.flatMap(window => window.tabs).filter(({note}) => note), []);
});

test('auto close is opt-in and only closes verified safe actions with a durable journal', async t => {
  const url = 'https://duplicate.test/article';
  const now = Date.now();
  const blank = tab(2, 'about:blank', {title:'about:blank', index:0});
  const visited = tab(6, 'about:blank', {title:'about:blank'});
  const mock = await browser(t, [
    tab(1, url, {index:2, lastAccessed:now - 25 * 60 * 60 * 1000}),
    blank, tab(3, 'https://unique.test/'), tab(4, url, {lastAccessed:now, active:true}),
    tab(5, 'chrome://newtab/'), visited
  ]);
  mock.chrome.tabs.onCreated.listener(blank);
  mock.chrome.tabs.onCreated.listener(visited);
  mock.chrome.tabs.onUpdated.listener(6, {pendingUrl:'https://visited.test/'}, visited);
  const {result: snapshot} = await mock.send('ai-tab-snapshot');
  const text = plan(snapshot.tabs.filter(item => [1,2,3,6].includes(item.tabId))
    .map(({tabId, url}) => ({type:'close', tabId, url})));
  assert.equal((await mock.send('ai-plan-preview', {text})).result.close.length, 4);
  assert.deepEqual(mock.removed, []);
  assert.equal(mock.data.rafAutoCloseJournal, undefined);

  mock.data.autoCloseJunk = true;
  await mock.restart();
  assert.equal((await mock.send('ai-plan-preview', {text:'bad JSON'})).result.invalid, true);
  assert.deepEqual(mock.removed, []);
  mock.beforeJournal(history => {
    for (const entry of (history.at(-1)?.tabs ?? []).filter(entry => entry.pending))
      assert.ok(mock.open.has(entry.id), 'pending storage precedes tab removal');
  });
  const {result: preview} = await mock.send('ai-plan-preview', {text});
  assert.equal(preview.automaticallyClosed, 2);
  assert.deepEqual(preview.close.map(({tab}) => tab.id), [3,6]);
  assert.deepEqual(preview.rejected, []);
  assert.deepEqual(mock.removed, [1,2]);
  assert.ok(mock.open.has(5), 'safe tabs absent from the plan remain open');
  assert.deepEqual(mock.created, []);
  assert.equal(mock.undo(), undefined);

  visited.url = 'https://visited.test/';
  await mock.restart();
  assert.deepEqual((await mock.send('auto-close-status')).result, preview.journal);
  assert.equal((await mock.send('undo-auto-close', {id:preview.journal.id},
    {...mock.sender, url:'chrome-extension://raf/other.html'})).ok, false);
  const {result} = await mock.send('undo-auto-close', {id:preview.journal.id});
  assert.deepEqual(result, {restored:1, alreadyOpen:1, failed:0, journal:null});
  assert.deepEqual(mock.calls.filter(call => typeof call === 'object'), [
    {url:'about:blank', windowId:1, index:0, active:false}
  ]);
  assert.deepEqual((await mock.send('undo-auto-close', {id:preview.journal.id})).result,
    {restored:0, alreadyOpen:0, failed:0, journal:null});
});

test('auto close Undo leaves a same-address tab open and clears the journal', async t => {
  const url = 'https://duplicate.test/article';
  const now = Date.now();
  const mock = await browser(t, [
    tab(1, url, {lastAccessed:now - 25 * 60 * 60 * 1000}),
    tab(2, url, {windowId:2, lastAccessed:now, active:true}),
    tab(3, 'https://other.test/', {active:true})
  ], {preferences:{autoCloseJunk:true}});
  await mock.send('ai-tab-snapshot');
  const {result: preview} = await mock.send('ai-plan-preview', {
    text:plan([{type:'close', tabId:1, url}])
  });
  assert.deepEqual(mock.removed, [1]);
  const {result} = await mock.send('undo-auto-close', {id:preview.journal.id});
  assert.deepEqual(result, {restored:0, alreadyOpen:1, failed:0, journal:null});
  assert.deepEqual([...mock.open.keys()], [2,3]);
  assert.deepEqual(mock.calls.filter(call => typeof call === 'object'), []);
  assert.deepEqual(mock.newWindows, []);
  assert.deepEqual(mock.data.rafAutoCloseJournal, []);
});

test('auto close leaves a duplicate for preview if its keeper disappears before removal', async t => {
  const url = 'https://duplicate.test/article';
  const mock = await browser(t, [
    tab(1, url, {lastAccessed:Date.now()-25*60*60*1000}),
    tab(2, url, {lastAccessed:Date.now()}), tab(3, 'https://other.test/')
  ], {preferences:{autoCloseJunk:true}});
  await mock.send('ai-tab-snapshot');
  mock.beforeJournal(history => {
    if (history.at(-1)?.tabs[0]?.pending) mock.open.delete(2);
  });
  const {result} = await mock.send('ai-plan-preview', {text:plan([{type:'close', tabId:1, url}])});
  assert.deepEqual(mock.removed, []);
  assert.deepEqual(result.close.map(({tab}) => tab.id), [1]);
  assert.equal((await mock.send('auto-close-status')).result, null);
});

test('after browser restart, an interrupted batch is unverified and Undo uses a new window', async t => {
  const mock = await browser(t, [tab(1, 'https://current.test/')], {preferences:{
    rafAutoCloseJournal:[{id:'interrupted', epoch:'old-session', createdAt:Date.now(), tabs:[
      {id:1, windowId:1, index:2, url:'https://old.test/'},
      {id:2, windowId:1, index:0, url:'about:blank', pending:true}
    ]}]
  }});
  assert.deepEqual((await mock.send('auto-close-status')).result, {
    id:'interrupted', count:2, unverified:true
  });
  const {result} = await mock.send('undo-auto-close', {id:'interrupted'});
  assert.deepEqual(result, {restored:2, alreadyOpen:0, failed:0, journal:null});
  assert.deepEqual(mock.newWindows, [{id:4, url:'about:blank', focused:false}]);
  assert.deepEqual(mock.calls.filter(call => typeof call === 'object'), [
    {url:'https://old.test/', windowId:4, index:2, active:false}
  ]);
  assert.equal(mock.open.get(1).url, 'https://current.test/');
});

test('a same-address keeper scheduled for closure cannot justify automatic closure', async t => {
  const url = 'https://duplicate.test/article';
  const mock = await browser(t, [
    tab(1, url, {lastAccessed:Date.now()-25*60*60*1000}),
    tab(2, url, {lastAccessed:Date.now()}), tab(3, 'https://other.test/')
  ], {preferences:{autoCloseJunk:true}});
  await mock.send('ai-tab-snapshot');
  const {result} = await mock.send('ai-plan-preview', {text:plan([1,2].map(tabId => ({type:'close',tabId,url})))});
  assert.deepEqual(mock.removed, []);
  assert.deepEqual(result.close.map(({tab}) => tab.id), [1,2]);
});

test('automatic closure queries all groups and excludes a newer Playwright copy as keeper', async t => {
  const url = 'https://duplicate.test/article';
  const mock = await browser(t, [
    tab(1, url, {lastAccessed:Date.now()-25*60*60*1000}), tab(2, 'https://other.test/')
  ], {preferences:{autoCloseJunk:true}});
  await mock.send('ai-tab-snapshot');
  mock.open.set(3, tab(3, url, {windowId:2, groupId:8, lastAccessed:Date.now()}));
  const queries = [];
  mock.chrome.tabGroups.query = async query => {
    queries.push(query);
    return [{id:9, title:'Reading'}, {id:8, title:'Playwright · test'}];
  };
  const {result} = await mock.send('ai-plan-preview', {text:plan([{type:'close',tabId:1,url}])});
  assert.deepEqual(queries, [{}]);
  assert.deepEqual(mock.removed, []);
  assert.deepEqual(result.close.map(({tab}) => tab.id), [1]);
});

test('a discarded duplicate stays open if optional sessions permission is lost during preview', async t => {
  const url = 'https://duplicate.test/article';
  const mock = await browser(t, [
    tab(1, url, {discarded:true,lastAccessed:Date.now()-25*60*60*1000}),
    tab(2, url, {lastAccessed:Date.now()}), tab(3, 'https://other.test/')
  ], {preferences:{autoCloseJunk:true}, sessions:{getRecentlyClosed:async () => []}});
  let revocations = 0;
  mock.beforeJournal(history => {
    if (history.at(-1)?.tabs[0]?.pending) {
      revocations++;
      mock.chrome.permissions.contains = async () => false;
    }
  });
  await mock.send('ai-tab-snapshot');
  const {result} = await mock.send('ai-plan-preview', {text:plan([{type:'close',tabId:1,url}])});
  assert.equal(revocations, 1);
  assert.deepEqual(mock.removed, []);
  assert.deepEqual(result.close.map(({tab}) => tab.id), [1]);
  assert.equal((await mock.send('auto-close-status')).result, null);
});

test('only the pristine new tab auto closes and Dismiss persists across worker restarts', async t => {
  const url = 'chrome://newtab/';
  const fresh = tab(1, url);
  const activated = tab(2, url);
  const mock = await browser(t, [fresh, activated, tab(3, 'https://other.test/')], {preferences:{autoCloseJunk:true}});
  mock.chrome.tabs.onCreated.listener(fresh);
  mock.chrome.tabs.onCreated.listener(activated);
  mock.chrome.tabs.onActivated.listener({tabId:activated.id});
  const {result:snapshot} = await mock.send('ai-tab-snapshot');
  const {result} = await mock.send('ai-plan-preview', {text:plan(snapshot.tabs.filter(item => item.url === redactUrl(url))
    .map(({tabId,url}) => ({type:'close',tabId,url})))});
  assert.deepEqual(mock.removed, [1]);
  const {id} = result.journal;
  assert.equal((await mock.send('dismiss-auto-close', {id},
    {...mock.sender, url:'chrome-extension://raf/other.html'})).ok, false);
  assert.deepEqual(await mock.send('dismiss-auto-close', {id}), {ok:true, result:null});
  await mock.restart();
  assert.equal((await mock.send('auto-close-status')).result, null);
  assert.equal((await mock.send('undo-auto-close', {id})).result.restored, 0);
});

test('AI safe close supports agent data tabs and keeps a live library window for manual review', async t => {
  const agentUrl = 'data:text/plain,ok';
  const liveBlank = tab(3, 'about:blank', {windowId:2,title:'about:blank'});
  const mock = await browser(t, [
    tab(1, agentUrl, {groupId:8, openerTabId:2, lastAccessed:Date.now()-11*60*1000}),
    tab(2, 'https://agent.test/', {groupId:8}),
    liveBlank, tab(4, 'https://live.test/', {windowId:2,active:true})
  ], {preferences:{autoCloseJunk:true}, groupTitle:'Playwright · test'});
  mock.chrome.tabs.onCreated.listener(liveBlank);
  mock.sessionData.rafLiveBindings = {'library-group':2};
  await mock.send('ai-tab-snapshot');
  await mock.restart();
  const {result} = await mock.send('ai-plan-preview', {text:plan([
    {type:'close', tabId:1, url:agentUrl},
    {type:'close', tabId:3, url:liveBlank.url}
  ])});
  assert.equal(result.automaticallyClosed,1);
  assert.deepEqual(mock.removed,[1]);
  assert.deepEqual(result.close.map(({tab}) => tab.id),[3]);
  assert.deepEqual(mock.created,[]);
});

test('the address bar finds open tabs, every group and saved tabs, and goes to the open copy', async t => {
  const mock = await browser(t, [tab(1, 'https://docs.test/kitchen', {title: 'Kitchen <plan>'}),
    tab(2, 'chrome-extension://raf/library.html', {title: 'Kitchen library'}), tab(3, 'https://other.test/')]);
  // The 101st group was never suggested while only the first page of groups was read.
  const groups = Array.from({length: 101}, (_, index) => ({id: `g${index}`, name: `Group ${index}`, tab_count: 1}));
  groups.push({id: 'k', name: 'Kitchen & co', tab_count: 2}, {id: 'empty', name: 'Kitchen empty', tab_count: 0});
  mock.responses.list = ({offset = 0}) => ({groups: groups.slice(offset, offset + 100),
    next_offset: offset + 100 < groups.length ? offset + 100 : null});
  const rows = [{id: 'r1', group: 'k', group_name: 'Kitchen & co', title: 'Kitchen scale', url: 'https://shop.test/scale'},
    {id: 'r2', group: 'k', group_name: 'Kitchen & co', title: 'Same page', url: 'https://docs.test/kitchen'},
    {id: 'r3', group: 'k', group_name: 'Kitchen & co', title: 'Unrelated', url: 'https://x.test/'}];
  mock.responses.time_list = () => ({rows, next_page: null});
  const suggest = text => new Promise(resolve => mock.chrome.omnibox.onInputChanged.listener(text, resolve));
  assert.deepEqual(await suggest('kitchen'), [
    {content: 'https://docs.test/kitchen', description: 'Open tab: Kitchen &lt;plan&gt; · docs.test'},
    {content: 'k', description: 'Group: Kitchen &amp; co'},
    {content: 'https://shop.test/scale', description: 'Saved tab: Kitchen scale · Kitchen &amp; co'}]);
  assert.deepEqual((await suggest('group 100')).map(item => item.content), ['g100']);

  const focused = [];
  mock.chrome.windows.update = async (id, options) => focused.push({window: id, ...options});
  mock.chrome.tabs.update = async (id, options) => focused.push({tab: id, ...options});
  const enter = async text => {
    const before = mock.calls.length;
    await mock.chrome.omnibox.onInputEntered.listener(text);
    return mock.calls.slice(before).filter(call => typeof call === 'object');
  };
  assert.deepEqual(await enter('https://docs.test/kitchen'), []);
  assert.deepEqual(focused, [{window: 1, focused: true}, {tab: 1, active: true}]);
  assert.deepEqual(await enter('https://shop.test/scale'), [{url: 'https://shop.test/scale'}]);
  // An address typed by hand that Raf has not saved only searches the library.
  assert.deepEqual(await enter('https://unknown.test/'),
    [{url: 'chrome-extension://raf/library.html?q=https%3A%2F%2Funknown.test%2F'}]);
  assert.deepEqual(await enter('javascript:alert(1)'),
    [{url: 'chrome-extension://raf/library.html?q=javascript%3Aalert(1)'}]);
});

test('the address bar shows no open tabs before consent and drops an outdated answer', async t => {
  const mock = await browser(t, [tab(1, 'https://a.test/kitchen', {title: 'Kitchen'})], {consent: false});
  mock.responses.list = () => ({groups: [{id: 'k', name: 'Kitchen', tab_count: 1}], next_offset: null});
  mock.responses.time_list = () => ({rows: [], next_page: null});
  const answers = [];
  const first = mock.chrome.omnibox.onInputChanged.listener('kitc', items => answers.push(['first', items]));
  await mock.chrome.omnibox.onInputChanged.listener('kitchen', items => answers.push(['second', items]));
  await first;
  assert.deepEqual(answers, [['second', [{content: 'k', description: 'Group: Kitchen'}]]]);
});
