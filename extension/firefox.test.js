import test from 'node:test';
import assert from 'node:assert/strict';
import {eligible, tabGroupMeta, restoreGroups} from './core.js';

const event = () => ({listeners: [], addListener(fn) { this.listeners.push(fn); }});

// Firefox/LibreWolf benzeri API: söz tabanlı `browser`, sidePanel/tabGroups/readingList yok.
function firefoxApi(calls) {
  return {
    runtime: {getBrowserInfo: async () => ({name: 'Firefox'}), getURL: path => 'moz-extension://raf/' + path,
      connectNative() { throw Error('no host in test'); }, sendMessage: async () => {},
      onInstalled: event(), onStartup: event(), onMessage: event()},
    i18n: {getUILanguage: () => 'en-US'},
    storage: {local: {get: async () => ({})}, session: {get: async () => ({}), set: async () => {}}},
    windows: {getAll: async () => [], getCurrent: async () => ({id: 1}), onRemoved: event()},
    tabs: {onCreated: event(), onUpdated: event(), onMoved: event(), onAttached: event(), onDetached: event(),
      onRemoved: event(), query: async () => [], create: async input => { calls.push(['tabs.create', input]); return {id: 1}; }},
    action: {onClicked: event(), setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {}, setTitle: async () => {}},
    contextMenus: {onClicked: event(), removeAll: async () => {}, create: item => calls.push(['menu', item.id])},
    commands: {onCommand: event()}, alarms: {onAlarm: event(), clear: async () => {}, create: async () => {}},
    omnibox: {onInputChanged: event(), onInputEntered: event()},
    notifications: {onButtonClicked: event(), create: async (id, options) => { calls.push(['notify', options]); }},
    sidebarAction: {open: async () => { calls.push(['sidebar']); }}
  };
}

// platform.js modül önbelleğinde kalır; bu dosyadaki testler aynı Firefox nesnesini paylaşır.
const calls = [];
const browser = firefoxApi(calls);

test('Firefox: browser ad alanı seçilir, Chromium’a özgü özellikler kapatılır', async () => {
  globalThis.browser = browser;
  try {
    const {api, isFirefox, supports, openSidePanel} = await import('./platform.js');
    assert.equal(api, globalThis.browser);
    assert.equal(isFirefox, true);
    assert.deepEqual(supports, {favicon: false, notificationButtons: false, readingList: false, tabGroups: false});
    await openSidePanel(5);
    assert.deepEqual(calls.splice(0), [['sidebar']]);
  } finally { delete globalThis.browser; }
});

test('Firefox: arka plan betiği yüklenir; yan panel menüsü kenar çubuğunu açar', async () => {
  globalThis.browser = browser;
  try {
    await import('./background.js?firefox');
    for (const listener of browser.runtime.onInstalled.listeners) await listener({reason: 'update'});
    assert.ok(calls.some(([kind, id]) => kind === 'menu' && id === 'panel'));
    browser.contextMenus.onClicked.listeners[0]({menuItemId: 'panel'}, {windowId: 1});
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.ok(calls.some(([kind]) => kind === 'sidebar'));
  } finally { delete globalThis.browser; }
});

test('Firefox iç sayfaları (Raf’ın moz-extension sayfası dahil) kaydedilmez', () => {
  for (const url of ['moz-extension://abc/library.html', 'about:addons', 'resource://gre/x', 'view-source:https://a.test'])
    assert.equal(eligible({url}), false, url);
  assert.equal(eligible({url: 'https://a.test'}), true);
});

test('sekme grubu API’si yoksa grup bilgisi boş kalır ve gruplama atlanır', async () => {
  assert.deepEqual(await tabGroupMeta({tabs: {}}, {groupId: 4}), {sekme_grubu: null});
  await restoreGroups([{tab: {}, result: {id: 1}}], {tabs: {}}, 'Ad');
});
