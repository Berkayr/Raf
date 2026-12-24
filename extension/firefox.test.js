import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {eligible, tabGroupMeta, restoreGroups} from './core.js';

const event = () => ({listeners: [], addListener(fn) { this.listeners.push(fn); }});

// Mock a Firefox Promise API without Chromium-specific features.
function firefoxApi(calls) {
  const local = {};
  const session = {};
  const storage = data => ({
    get: async () => ({...data}), set: async patch => { Object.assign(data,patch); },
    remove: async key => { delete data[key]; }
  });
  return {
    runtime: {id:'raf@raf.local',getBrowserInfo: async () => ({name: 'Firefox'}), getURL: path => 'moz-extension://raf/' + path,
      connectNative() { throw Error('no host in test'); }, sendMessage: async () => {},
      onInstalled: event(), onStartup: event(), onMessage: event()},
    i18n: {getUILanguage: () => 'en-US'},
    storage: {local: storage(local), session: storage(session)},
    permissions: {contains: async () => true},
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

// Tests in this file share the cached platform module and Firefox mock.
const calls = [];
const browser = firefoxApi(calls);

test('Firefox selects the browser namespace and disables unsupported features', async () => {
  globalThis.browser = browser;
  try {
    const {api, isFirefox, supports, openSidePanel} = await import('./platform.js');
    assert.equal(api, globalThis.browser);
    assert.equal(isFirefox, true);
    assert.deepEqual(supports, {favicon: false, notifications: true, notificationButtons: false, readingList: false,
      bookmarks: true, downloads: true, sessions: true, helper: true, tabGroupChoices: true, newWindow: false, tabGroups: false,
      tabDiscard: false, contextMenus: true});
    await openSidePanel(5);
    assert.deepEqual(calls.splice(0), [['sidebar']]);
  } finally { delete globalThis.browser; }
});

test('Firefox background loads and the panel menu opens the sidebar', async () => {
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

test('Firefox internal and extension pages are excluded', () => {
  for (const url of ['moz-extension://abc/library.html', 'about:addons', 'resource://gre/x', 'view-source:https://a.test'])
    assert.equal(eligible({url}), false, url);
  assert.equal(eligible({url: 'https://a.test'}), true);
});

test('missing tab group APIs leave metadata empty and skip grouping', async () => {
  assert.deepEqual(await tabGroupMeta({tabs: {}}, {groupId: 4}), {tab_group: null});
  await restoreGroups([{tab: {}, result: {id: 1}}], {tabs: {}}, 'Ad');
});

test('Firefox 128 can clean up tabs and apply an AI plan with unsupported groups skipped', async () => {
  // Imported here: tab-actions loads platform.js, which must first see the Firefox globals above.
  const {createTabActions} = await import('./tab-actions.js');
  const libraryUrl = 'moz-extension://raf/library.html';
  const sender = {url: libraryUrl};
  const window = {id: 1, type: 'normal'};
  const tabs = new Map([1, 2, 3, 4].map(id => [id, {
    id, windowId: 1, index: id, url: 'https://example.test/' + id
  }]));
  const saved = [];
  const api = {
    // Automatic closure is off: the AI plan path reads that setting from storage.local.
    storage: {local: {get: async () => ({})}}, windows: {get: async () => window},
    tabs: {get: async id => {
      if (!tabs.has(id)) throw Error('Tab closed');
      return tabs.get(id);
    }, remove: async id => { tabs.delete(id); }}
  };
  const actions = createTabActions({
    api, libraryUrl, listWindows: async () => [{...window, tabs: [...tabs.values()]}],
    getGroupTitles: async () => new Map(), getSettings: async () => ({}),
    save: async (windows, close) => {
      const tabIds = windows.flatMap(window => window.tabs.map(tab => tab.id));
      saved.push(...tabIds);
      await close(tabIds);
      return {groups: [{id: 'saved'}]};
    }
  });
  const run = (type, fields) => actions.run({type, ...fields}, sender);
  const {listId} = await run('cleanup-list');
  const {previewId} = await run('cleanup-preview', {listId, tabIds: [1]});
  assert.equal((await run('apply-tab-preview', {previewId})).closed, 1);
  const snapshot = await run('ai-tab-snapshot');
  const refs = snapshot.tabs.map(({tabId, url}) => ({tabId, url}));
  const preview = await run('ai-plan-preview', {text: JSON.stringify({
    schema: 'sekme-plan/1', source: 'test',
    actions: [{type: 'group', title: 'Reading', color: 'blue', tabs: refs.slice(1)}, {type: 'close', ...refs[0]}]
  })});
  assert.deepEqual(preview.group, []);
  assert.deepEqual(preview.rejected.map(({reason}) => reason), ['unsupported']);
  assert.equal((await run('apply-tab-preview', {previewId: preview.previewId})).closed, 1);
  assert.deepEqual(saved, [1, 2]);
  assert.deepEqual([...tabs.keys()], [3, 4]);
});

test('undo worker checkpoints partial progress, serializes clicks and clears the completed record', async () => {
  let record={groups:[{id:'g',summary:'verified'}]};
  let firstAttempt=true;
  const attempts=[],operations=[];
  const originalConnect=browser.runtime.connectNative, originalCreate=browser.tabs.create;
  browser.runtime.connectNative=()=>{
    const port={onMessage:event(),onDisconnect:event(),disconnect(){}};
    port.postMessage=request=>queueMicrotask(()=>{
      let result;
      operations.push(request.op);
      switch(request.op){
        case 'read_last_save':result=structuredClone(record);break;
        case 'list':result={groups:[],next_page:null};break;
        case 'read':
          assert.equal(record.groups[0].trash_file,undefined,'trashed groups must not be reread');
          result={tabs:[1,2,3,4].map(n=>({url:`https://${n}.test`}))};break;
        case 'write_last_save':record=structuredClone({groups:request.groups,tabs:request.tabs});result={};break;
        case 'move_to_trash':result={file:'trash/g.md'};break;
        case 'delete_last_save':record={groups:[]};result={deleted:true};break;
        default:throw Error(`Unexpected operation ${request.op}`);
      }
      for(const listener of port.onMessage.listeners)listener({ok:true,result,_raf_id:request._raf_id});
    });
    return port;
  };
  browser.tabs.create=async tab=>{
    attempts.push(tab.url);
    if(firstAttempt && ['https://2.test','https://4.test'].includes(tab.url))throw Error('injected');
    return {id:attempts.length};
  };
  const request=listener=>new Promise(resolve=>listener({type:'undo-save'},
    {id:browser.runtime.id,url:browser.runtime.getURL('library.html')},resolve));
  await browser.storage.local.set({consent:{version:1,at:new Date().toISOString(),snapshots:false}});
  globalThis.browser=browser;
  try{
    await import('./background.js?undo-first');
    let listener=browser.runtime.onMessage.listeners.at(-1);
    const replies=await Promise.all([request(listener),request(listener)]);
    assert.ok(replies.every(reply=>!reply.ok));
    assert.equal(attempts.length,4);
    assert.deepEqual(record.tabs.map(tab=>!!tab.opened),[true,false,true,false]);
    assert.equal(operations.filter(op=>op==='move_to_trash').length,1);
    firstAttempt=false;attempts.length=0;
    // A fresh module has no lastSave cache, like a restarted service worker.
    await import('./background.js?undo-restart');
    listener=browser.runtime.onMessage.listeners.at(-1);
    assert.deepEqual(await request(listener),{ok:true});
    assert.deepEqual(attempts,['https://2.test','https://4.test']);
    assert.deepEqual(record,{groups:[]});
    assert.equal(operations.filter(op=>op==='move_to_trash').length,1);
    attempts.length=0;
    const third=await request(listener);
    assert.equal(third.ok,false);
    assert.deepEqual(attempts,[]);
    assert.equal(operations.filter(op=>op==='delete_last_save').length,1);
  } finally {
    browser.runtime.connectNative=originalConnect;
    browser.tabs.create=originalCreate;
    delete globalThis.browser;
  }
});

test('Firefox address bar suggestions show names as typed', async () => {
  const originalConnect=browser.runtime.connectNative;
  browser.runtime.connectNative=()=>{
    const port={onMessage:event(),onDisconnect:event(),disconnect(){}};
    port.postMessage=request=>queueMicrotask(()=>{
      const result=request.op==='list'?{groups:[{id:'g',name:'Q&A <docs>',tab_count:1}],next_offset:null}
        :request.op==='time_list'?{rows:[],next_page:null}:{};
      for(const listener of port.onMessage.listeners)listener({ok:true,result,_raf_id:request._raf_id});
    });
    return port;
  };
  const fetch=globalThis.fetch;
  const english=readFileSync(new URL('./_locales/en/messages.json',import.meta.url),'utf8');
  globalThis.fetch=async()=>new Response(english);
  globalThis.browser=browser;
  try{
    await import('./background.js?omnibox');
    const changed=browser.omnibox.onInputChanged.listeners.at(-1);
    assert.deepEqual(await new Promise(resolve=>changed('q&a',resolve)),[{content:'g',description:'Group: Q&A <docs>'}]);
  } finally {
    browser.runtime.connectNative=originalConnect;
    globalThis.fetch=fetch;
    delete globalThis.browser;
  }
});
