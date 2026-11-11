import {HOST, saveWindows, eligible, cleanUrl, ensureLibrary, undoGroups, tabGroupMeta, buildLiveTabs, prepareSavedGroups, tabsToDiscard} from './core.js';
import {initI18n, t, tp, bcp47} from './i18n.js';
import {api as chrome, supports, openSidePanel} from './platform.js';

// Handlers displaying text wait for the locale catalog.
let i18nReady = initI18n(chrome);

let lastSave;
let undoPending;
const windowCache = new Map();
const closingForSave = new Set();
const liveBindings = new Map();
const liveTimers = new Map();
let liveSession;
let autosaveMinutes=15;
let lastAutosaveSignature;
const libraryUrl = chrome.runtime.getURL('library.html');
  const mutating = new Set(['create','edit','move_to_trash','empty_trash','restore_trash','restore_trash_tab',
  'import_onetab','merge','write_settings','create_folder','edit_folder','delete_folder',
  'prune_trash','save_snapshot','write_last_save','delete_last_save','resolve_conflict','organize',
  'undo_organize','backup','restore_backup','keep_cleanup','cleanup_by_rules','accept_suggestion','reject_suggestion']);
function announceChanged(){chrome.runtime.sendMessage({type:'changed'}).catch(()=>{});}
async function showSaveError(error){
  await i18nReady;
  const message=error?.message||String(error);
  await chrome.action.setBadgeBackgroundColor({color:'#c53030'});
  await chrome.action.setBadgeText({text:'!'});
  await chrome.action.setTitle({title:`Raf: ${message}`});
  try{
    const tab=await showLibrary();
    await chrome.tabs.update(tab.id,{url:libraryUrl+'?error='+encodeURIComponent(message)});
  }catch{}
  await notify(t('saveFailed',message)).catch(()=>{});
}
async function showSaveSuccess(count){
  await i18nReady;
  await chrome.action.setBadgeBackgroundColor({color:'#247a48'});
  await chrome.action.setBadgeText({text:`+${count}`});
  await chrome.action.setTitle({title:`Raf: ${tp('tabsSavedTitle',count)}`});
  setTimeout(()=>chrome.action.setBadgeText({text:''}).catch(()=>{}),5000);
}
async function sessionToken(){
  if(liveSession)return liveSession;
  const value=await chrome.storage.session.get('rafLiveSession');
  liveSession=value.rafLiveSession||crypto.randomUUID();
  if(!value.rafLiveSession)await chrome.storage.session.set({rafLiveSession:liveSession});
  return liveSession;
}
async function loadLiveBindings(){
  const stored=await chrome.storage.session.get(['rafLiveSession','rafLiveBindings']);
  if(stored.rafLiveBindings){
    for(const [id,windowId] of Object.entries(stored.rafLiveBindings))liveBindings.set(id,windowId);
    return;
  }
  // One-time upgrade from sessions created before live bindings were cached.
  if(!stored.rafLiveSession)return;
  liveSession=stored.rafLiveSession;
  const result=await call({op:'startup'});
  for(const group of result.groups)if(group.live_window!=null&&group.live_session===liveSession)
    liveBindings.set(group.id,group.live_window);
  await chrome.storage.session.set({rafLiveBindings:Object.fromEntries(liveBindings)});
}
loadLiveBindings().catch(()=>{});
async function syncLive(groupId,windowId){
  if(liveBindings.get(groupId)!==windowId)return;
  const current=await call({op:'read',id:groupId});
  if(current.fields.live_window!==windowId || current.fields.live_session!==await sessionToken())return;
  const tabs=await chrome.tabs.query({windowId});
  const updated=await buildLiveTabs(current.tabs,tabs,tabMeta);
  if(JSON.stringify(updated)===JSON.stringify(current.tabs))return;
  await call({op:'edit',id:groupId,expected_revision:current.fields.revision,
    expected_summary:current.summary,fields:{},tabs:updated});
}
function scheduleLive(windowId){
  for(const [groupId,boundWindow] of liveBindings)if(boundWindow===windowId){
    clearTimeout(liveTimers.get(groupId));
    liveTimers.set(groupId,setTimeout(()=>syncLive(groupId,windowId).catch(()=>chrome.action.setBadgeText({text:'!'})),1000));
  }
}
async function setLive(groupId,windowId){
  const current=await call({op:'read',id:groupId});
  const token=windowId==null?null:await sessionToken();
  await call({op:'edit',id:groupId,expected_revision:current.fields.revision,
    expected_summary:current.summary,fields:{live_window:windowId,live_session:token}});
  if(windowId==null)liveBindings.delete(groupId);
  else {liveBindings.set(groupId,windowId);scheduleLive(windowId);}
  await chrome.storage.session.set({rafLiveBindings:Object.fromEntries(liveBindings)});
}
const windowTimers = new Map();
async function cacheWindow(windowId){
  if(windowId==null)return;
  try{
    const tabs=await chrome.tabs.query({windowId});
    windowCache.set(windowId,tabs.filter(eligible).map(t=>({title:t.title||t.url,url:t.url})));
  }catch{windowCache.delete(windowId);}
}
function scheduleWindow(windowId){
  if(windowId==null)return;
  clearTimeout(windowTimers.get(windowId));
  windowTimers.set(windowId,setTimeout(()=>{
    windowTimers.delete(windowId);cacheWindow(windowId).catch(()=>{});
  },500));
}
chrome.windows.getAll({populate:true}).then(windows=>{
  for(const win of windows)windowCache.set(win.id,(win.tabs||[]).filter(eligible)
    .map(t=>({title:t.title||t.url,url:t.url})));
}).catch(()=>{});
chrome.tabs.onCreated.addListener(tab=>scheduleWindow(tab.windowId));
chrome.tabs.onUpdated.addListener((id,changes,tab)=>{
  if('url' in changes || 'title' in changes)scheduleWindow(tab.windowId);
});
chrome.tabs.onMoved.addListener((id,info)=>scheduleWindow(info.windowId));
chrome.tabs.onAttached.addListener((id,info)=>scheduleWindow(info.newWindowId));
chrome.tabs.onDetached.addListener((id,info)=>scheduleWindow(info.oldWindowId));
chrome.tabs.onRemoved.addListener((id,info)=>{if(!info.isWindowClosing)scheduleWindow(info.windowId);});
chrome.windows.onRemoved.addListener(id=>{
  for(const [groupId,boundWindow] of liveBindings)if(boundWindow===id)setLive(groupId,null).catch(()=>{});
  clearTimeout(windowTimers.get(id));windowTimers.delete(id);
  const tabs=windowCache.get(id);windowCache.delete(id);
  if(closingForSave.delete(id)||!tabs?.length)return;
  call({op:'save_snapshot',windows:[{tabs:tabs}]}).catch(()=>chrome.action.setBadgeText({text:'!'}));
});
chrome.tabs.onCreated.addListener(tab=>scheduleLive(tab.windowId));
chrome.tabs.onUpdated.addListener((id,changes,tab)=>{
  if('url' in changes || 'title' in changes)scheduleLive(tab.windowId);
});
chrome.tabs.onMoved.addListener((id,info)=>scheduleLive(info.windowId));
chrome.tabs.onRemoved.addListener((id,info)=>{if(!info.isWindowClosing)scheduleLive(info.windowId);});
chrome.tabs.onAttached.addListener((id,info)=>scheduleLive(info.newWindowId));
chrome.tabs.onDetached.addListener((id,info)=>scheduleLive(info.oldWindowId));
async function showLibrary() {
  return ensureLibrary(chrome,libraryUrl);
}

async function tabMeta(tab) {
  const meta=await tabGroupMeta(chrome,tab);
  if(/^https:\/\/www\.youtube\.com\/watch/i.test(tab.url)){
    try{
      if(!await chrome.permissions.contains({permissions:['scripting'],origins:['https://www.youtube.com/*']}))return meta;
      const result=await chrome.scripting.executeScript({target:{tabId:tab.id},
        func:()=>document.querySelector('video')?.currentTime||0});
      meta.youtubeSeconds=result[0]?.result||0;
    }catch{}
  }
  return meta;
}

async function saveOptions() {
  const settings = await call({op: 'read_settings'});
  const status = await call({op: 'status'});
  return {tabMeta, system: status.platform,
    cleanTracking: !!settings.clean_tracking,
    excludedDomains: settings.excluded_domains || [],
    prepare: groups => prepareSavedGroups(groups,settings,call,showLibrary),
    rollback: group => call({op: 'move_to_trash', id: group.id, expected_summary: group.summary})};
}
async function scheduleAutosave() {
  const settings=await call({op:'read_settings'});
  autosaveMinutes=Number(settings.autosave_minutes);
  await chrome.alarms.clear('autosave');
  if(autosaveMinutes>0)await chrome.alarms.create('autosave',{periodInMinutes:Math.max(1,autosaveMinutes)});
}

function undoSave() {
  if(!undoPending)undoPending=resumeUndoSave().finally(()=>{undoPending=null;});
  return undoPending;
}
async function resumeUndoSave() {
  let saved=lastSave;
  if(!saved){
    const record=await call({op:'read_last_save'});
    if(!record.groups.length)throw Error(t('errNothingToUndo'));
    if(record.tabs)saved=record;
    else {
      const docs=await Promise.all(record.groups.map(g=>call({op:'read',id:g.id})));
      saved={groups:record.groups,tabs:docs.flatMap(d=>d.tabs.map(t=>({url:t.original_url||t.url})))};
    }
  }
  lastSave=saved;
  await undoGroups(saved, group => call({op:'move_to_trash',id:group.id,expected_summary:group.summary}),
    tab => chrome.tabs.create({url:tab.url,active:false}),
    progress => call({op:'write_last_save',
      groups:progress.groups.map(({id,summary,trash_file})=>({id,summary,trash_file})),
      tabs:progress.tabs.map(({url,opened})=>({url,opened}))}));
  await call({op:'delete_last_save'});
  lastSave = null;
  await notify(t('undoDone'));
}

let nativePort;
let nextNativeId=0;
let nativeIdleTimer;
const pendingNative=new Map();
function closeIdlePort(){
  clearTimeout(nativeIdleTimer);
  if(nativePort && !pendingNative.size){
    const old=nativePort;nativePort=null;old.disconnect();
  }
}
function scheduleNativeIdle(){
  clearTimeout(nativeIdleTimer);
  if(nativePort && !pendingNative.size){
    nativeIdleTimer=setTimeout(closeIdlePort,30000);
    nativeIdleTimer.unref?.();
  }
}
function nativeConnection(){
  if(nativePort)return nativePort;
  const port=chrome.runtime.connectNative(HOST);
  nativePort=port;
  port.onMessage.addListener(response=>{
    const entry=pendingNative.get(response?._raf_id);
    if(!entry)return;
    pendingNative.delete(response._raf_id);
    if(response.ok){
      entry.resolve(response.result);
      if(mutating.has(entry.request.op) &&
          (entry.request.op!=='prune_trash'||response.result?.deleted))announceChanged();
    }else entry.reject(Error(response.error||t('errHelperNoResponse')));
    scheduleNativeIdle();
  });
  port.onDisconnect.addListener(()=>{
    if(nativePort!==port)return;
    nativePort=null;clearTimeout(nativeIdleTimer);
    // Firefox reports port errors on port.error; Chromium uses runtime.lastError.
    const error=Error(port.error?.message||chrome.runtime.lastError?.message||t('errHelperDisconnected'));
    const interrupted=[...pendingNative.values()];pendingNative.clear();
    for(const entry of interrupted){
      if(!mutating.has(entry.request.op) && !entry.retried){
        entry.retried=true;sendNative(entry);
      }else entry.reject(error);
    }
  });
  return port;
}
function sendNative(entry){
  let id;
  try{
    const port=nativeConnection();
    id=++nextNativeId;
    pendingNative.set(id,entry);
    clearTimeout(nativeIdleTimer);
    // Use the UI locale for host-generated names and errors.
    port.postMessage({_locale:bcp47(),...entry.request,_raf_id:id});
  }catch(error){if(id)pendingNative.delete(id);entry.reject(error);}
}
const call=request=>new Promise((resolve,reject)=>sendNative({request,resolve,reject,retried:false}));

async function notify(message, undo = false) {
  await i18nReady;
  await chrome.notifications.create('raf-status', {type: 'basic', iconUrl: 'icons/icon-128.png', title: 'Raf', message,
    ...(undo && supports.notificationButtons ? {buttons: [{title: t('undo')}]} : {})});
}

async function saveTabs(tabs, name) {
  await i18nReady;
  const result = await saveWindows([{tabs}], call, async ids => {
    const all=await chrome.tabs.query({windowId:tabs[0].windowId});
    if(all.length===ids.length)closingForSave.add(tabs[0].windowId);
    await chrome.tabs.remove(ids);
  },
    {...await saveOptions(), name: name || t('autoNameTabs',new Date().toLocaleString(bcp47())), autoNamed: !name});
  if (result.groups.length) lastSave = {groups: result.groups, tabs: result.savedTabs};
  if(result.groups.length)await showSaveSuccess(result.groups.reduce((n,g)=>n+g.tab_count,0));
  return result;
}

async function saveAll() {
  await i18nReady;
  const windows = await chrome.windows.getAll({populate: true});
  const result = await saveWindows(windows, call, async ids => {
    const win=windows.find(w=>w.tabs?.some(t=>ids.includes(t.id)));
    if(win && (await chrome.tabs.query({windowId:win.id})).length===ids.length)closingForSave.add(win.id);
    await chrome.tabs.remove(ids);
  }, await saveOptions());
  if (result.groups.length) lastSave = {groups: result.groups, tabs: result.savedTabs};
  const count = result.groups.reduce((n, g) => n + g.tab_count, 0);
  await showSaveSuccess(count);
  await notify(t('savedSummary',tp('nTabs',count),tp('nTabs',result.skipped)), !!count).catch(()=>{});
  return result;
}

async function saveSelection(mode, info, tab) {
  const current = tab || (await chrome.tabs.query({active: true, currentWindow: true}))[0];
  const all = await chrome.tabs.query({windowId: current.windowId});
  let selected = all;
  if (mode === 'tab') selected = [current];
  if (mode === 'other') selected = all.filter(t => t.id !== current.id);
  if (mode === 'left') selected = all.filter(t => t.index < current.index);
  if (mode === 'right') selected = all.filter(t => t.index > current.index);
  if (mode === 'selected') selected = all.filter(t => t.highlighted);
  if (mode === 'group') selected = all.filter(t => t.groupId >= 0 && t.groupId === current.groupId);
  if (mode === 'link') {
    const settings = await call({op: 'read_settings'});
    const system=(await call({op:'status'})).platform;
    const saved = await call({op: 'create', name: info.linkUrl, system:system,
      tabs: [{title: info.linkUrl, ...cleanUrl(info.linkUrl, settings.clean_tracking),system:system}]});
    await showSaveSuccess(1);
    return {groups: [saved], skipped: 0};
  }
  return saveTabs(selected);
}

chrome.action.onClicked.addListener(() => saveAll().catch(showSaveError));
chrome.notifications.onButtonClicked.addListener((id, index) => {if(id === 'raf-status' && index === 0) undoSave().catch(e => notify(e.message));});
const MENU_IDS=['window','tab','other','left','right','selected','group','link','exclude','library','panel'];
async function createMenus(){
  await i18nReady;
  await chrome.contextMenus.removeAll();
  for (const id of MENU_IDS) chrome.contextMenus.create({id, title: t('menu_'+id),
    contexts:['library','panel'].includes(id)?['action']:id === 'link' ? ['link'] : ['page']});
  if(supports.tabDiscard)chrome.contextMenus.create({id:'sleep-other',title:t('menu_sleepOther'),contexts:['action']});
}
chrome.runtime.onInstalled.addListener(async details => {
  await createMenus();
  chrome.alarms.clear('refresh').catch(()=>{});
  chrome.alarms.create('daily-cleanup',{periodInMinutes:1440});
  scheduleAutosave().catch(()=>chrome.alarms.create('autosave',{periodInMinutes:15}));
  if(details.reason==='install')chrome.tabs.create({url:libraryUrl+'?welcome=1'});
});
chrome.runtime.onStartup.addListener(()=>{
  chrome.alarms.clear('refresh').catch(()=>{});
  chrome.alarms.create('daily-cleanup',{periodInMinutes:1440});
  scheduleAutosave().catch(()=>{});
});
chrome.alarms.clear('refresh').catch(()=>{});
chrome.contextMenus.onClicked.addListener((info, tab) => {
  if(info.menuItemId==='sleep-other'){
    (async()=>{const current=tab|| (await chrome.tabs.query({active:true,currentWindow:true}))[0];
      if(!current)return;
      const candidates=tabsToDiscard(await chrome.tabs.query({windowId:current.windowId}),current.windowId);
      const discarded=await Promise.all(candidates.map(item=>chrome.tabs.discard(item.id).then(()=>true,()=>false)));
      await notify(t('sleepResult',discarded.filter(Boolean).length));})().catch(e=>notify(e.message));return;
  }
  if(info.menuItemId==='library'){showLibrary().catch(showSaveError);return;}
  if(info.menuItemId==='panel'){
    // Firefox requires sidebarAction.open during the user gesture, before awaiting.
    if(chrome.sidebarAction){openSidePanel().catch(showSaveError);return;}
    (async()=>{const windowId=tab?.windowId||(await chrome.windows.getCurrent()).id;
      await openSidePanel(windowId);})().catch(showSaveError);return;
  }
  if (info.menuItemId === 'exclude') {
    let domain;
    try { domain = new URL(tab.url).hostname; } catch { notify(t('errNoDomain')); return; }
    if(!domain){notify(t('errNoDomain'));return;}
    call({op:'read_settings'}).then(settings => call({op:'write_settings', settings:{...settings, excluded_domains:[...new Set([...(settings.excluded_domains || []), domain])]}}))
      .then(() => notify(t('domainExcluded',domain))).catch(e => notify(e.message));
  } else saveSelection(info.menuItemId, info, tab).catch(e => notify(e.message));
});
chrome.commands.onCommand.addListener(command => {
  if (command === 'open-library') chrome.tabs.create({url: chrome.runtime.getURL('library.html')});
  if (command === 'save-window') saveSelection('window').catch(e => notify(e.message));
});
chrome.runtime.onMessage.addListener((request, sender, reply) => {
  if(request.type==='changed'||request.type==='show-error')return false;
  if (request.type === 'native') call(request.payload).then(result => reply({ok: true, result}), e => reply({ok: false, error: e.message}));
  if (request.type === 'save-all') saveAll().then(result => reply({ok: true, result}), e => reply({ok: false, error: e.message}));
  if (request.type === 'undo-save') undoSave().then(() => reply({ok:true}), e => reply({ok:false,error:e.message}));
  if (request.type === 'settings-changed') {
    // Reload the catalog and menu titles after language changes.
    i18nReady = initI18n(chrome);
    Promise.all([scheduleAutosave(), createMenus()]).then(() => reply({ok:true}), e => reply({ok:false,error:e.message}));
  }
  if (request.type === 'schedule-reminder') {
    chrome.alarms.create(`reminder:${request.groupId}:${request.tabId || 'all'}`,{when:request.when})
      .then(() => reply({ok:true}), e => reply({ok:false,error:e.message}));
  }
  if(request.type==='bind-live')setLive(request.groupId,request.windowId).then(()=>reply({ok:true}),e=>reply({ok:false,error:e.message}));
  return true;
});
chrome.alarms.onAlarm.addListener(async alarm => {
  if(alarm.name.startsWith('reminder:')){
    const [,groupId,tabId]=alarm.name.split(':');
    try{
      const doc=await call({op:'read',id:groupId});
      const tab=tabId==='all'?null:doc.tabs.find(t=>t.id===tabId);
      await notify(t('reminderDue',tab?tab.title:doc.fields.name));
      const tabs=tab?doc.tabs.map(t=>t.id===tabId?{...t,snooze_until:null}:t):undefined;
      await call({op:'edit',id:groupId,expected_revision:doc.fields.revision,
        expected_summary:doc.summary,fields:tab?{}:{snooze_until:null},...(tabs?{tabs:tabs}:{})});
    }catch(e){await notify(t('errReminder',e.message));}
    return;
  }
  if (alarm.name === 'autosave') {
    try {
      if(autosaveMinutes===0)return;
      const windows = await chrome.windows.getAll({populate:true});
      const snapshots=windows.map(w=>({tabs:(w.tabs||[]).filter(eligible)
        .map(t=>({title:t.title||t.url,url:t.url}))}));
      const signature=JSON.stringify(snapshots);
      if(signature===lastAutosaveSignature)return;
      const saved=await call({op:'save_snapshot',windows:snapshots});
      if(saved.saved)lastAutosaveSignature=signature;
    } catch (e) { await chrome.action.setBadgeText({text:'!'}); }
  }
  if (alarm.name === 'daily-cleanup') {
    try { await call({op:'prune_trash'}); }
    catch { await chrome.action.setBadgeText({text:'!'}); }
  }
});
chrome.omnibox.onInputChanged.addListener(async (text, suggest) => {
  try {
    const result = await call({op: 'list', size: 100});
    suggest(result.groups.filter(g => g.name.toLocaleLowerCase(bcp47()).includes(text.toLocaleLowerCase(bcp47())))
      .slice(0, 5).map(g => ({content: g.id, description: g.name})));
  } catch {}
});
chrome.omnibox.onInputEntered.addListener(async text => {
  if (/^[0-9A-HJKMNP-TV-Z]{26}$/.test(text)) chrome.tabs.create({url: chrome.runtime.getURL('library.html') + '#'+ text});
  else chrome.tabs.create({url: chrome.runtime.getURL('library.html') + '?q=' + encodeURIComponent(text)});
});
