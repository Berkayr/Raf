import {HOST, STATUS_NOTIFICATION_ID, helperErrorMessage, reminderNotificationId, handleNotificationButton, handleNotificationClick, saveWindows, eligible, excludedSite, cleanUrl, ensureLibrary, undoGroups, youtubePlaybackSeconds, tabGroupMeta, buildLiveTabs, prepareSavedGroups, tabsToDiscard, automaticGroupLabel, reminders, nextReminder} from './core.js';
import {initI18n, t, tp, bcp47, LOCALES} from './i18n.js';
import {api as chrome, isFirefox, supports, hasSidePanel, openSidePanel} from './platform.js';
import {createLocalStore, idGenerator, localOperations, localWrites} from './local-store.js';
import {idbAdapter} from './local-store-idb.js';
import {exportHelper, importHelper, readHelperGroup, readHelperGroups, readHelperRecord} from './helper-transfer.js';
import {listedGroups, startupWithGroups} from './group-pages.js';
import {createSavedAddresses, savedCheck, skipSavedSetting} from './saved-addresses.js';
import {storagePolicy, trustedSender, validLocale} from './storage-policy.js';
import {savedUrl} from './saved-url.js';
import {findSavedTabs, tabMatcher} from './search-matching.js';
import {migrateOpeningSettings,migrateOpenTabsWarningThreshold} from './settings-migration.js';
import {focusBrowserTab} from './tab-opening.js';
import {agentTabs,saveOrCloseAgentTabs} from './open-tabs.js';
import {createTabActions} from './tab-actions.js';
import {sameTabAddress, DEFAULT_ALLOWLIST, matchesAllowlist} from './cleanup.js';
import {devReloadCheck} from './dev-reload.js';
import {runFolderBackup} from './folder-backup.js';
import {backupHandle} from './folder-mirror.js';
import {switchWindow} from './workspace-switch.js';
import {createPristineBlankTracker} from './auto-close.js';
import {createOpenerTracker} from './tab-openers.js';
import {linkRows} from './tab-tree.js';
import {createAutoCloseJournal} from './auto-close-journal.js';
import {createLiveRelink} from './live-relink.js';
import {UNDO_LAYOUT, createUndoLayout, undoLayout} from './undo-layout.js';
import {rememberPlace, windowPlace, windowPlaces} from './window-place.js';
import {addressInContainer, containerField, followContainer, openInContainer, targetContainer} from './tab-container.js';
import {addTargets, appendTabs, removeAppended} from './add-to-group.js';
import {saveQuote} from './page-quotes.js';
import {IDLE_SLEEP_ALARM, IDLE_SLEEP_HOURS, createIdleSleep} from './idle-sleep.js';
import {AGENT_ALARM,createAgentBridge} from './agent-bridge.js';

// Handlers displaying text wait for the locale catalog.
let i18nReady = initI18n(chrome);

let lastSave;
const SWITCH_UNDO='rafSwitchUndo', ADD_UNDO='rafAddUndo';
let undoPending;
const windowCache = new Map();
const windowCacheKey = 'rafWindowCache';
let windowCacheLoaded = false;
const closingForSave = new Set();
const liveBindings = new Map();
const liveTimers = new Map();
let liveSession;
let lastAutosaveSignature;
let cacheSnapshots=false;
let libraryTab;
let localStore;
const libraryUrl = chrome.runtime.getURL('library.html');
const policy = storagePolicy(chrome.storage.local,supports);
const isLiveWindow = id => [...liveBindings.values()].includes(id);
const autoClose = createAutoCloseJournal({api: chrome, sessionToken, isLiveWindow,
  listWindows: () => normalWindows('normal')});
// Knowledge about open tabs that must outlive the worker but not the browser session.
function sessionTracker(key, create, stored, label) {
  let ready = Promise.resolve(chrome.storage.session?.get(key))
    .then(saved => create(saved?.[key]))
    .catch(error => {
      console.warn(label, error);
      return create();
    });
  return {
    ready: () => ready,
    track(method, ...args) {
      ready = ready.then(async tracker => {
        if (!tracker[method](...args)) return tracker;
        await chrome.storage.session?.set({[key]: stored(tracker)});
        return tracker;
      }).catch(async error => {
        console.warn(label, error);
        await chrome.storage.session?.remove(key).catch(error => console.warn(label, error));
        return create();
      });
      // Firefox copies what an event listener returns, and a tracker cannot be copied.
      return ready.then(() => {});
    }
  };
}
const pristine = sessionTracker('rafPristineBlankTabs', createPristineBlankTracker, tracker => tracker.ids(), 'Raf blank tab tracking:');
const openers = sessionTracker('rafTabOpeners', createOpenerTracker, tracker => tracker.entries(), 'Raf tab opener tracking:');
const newRowId = idGenerator(() => new Date());
// The browser refuses an opener in another window or one that is gone; that tab simply has none.
async function linkOpeners(pairs) {
  for (const [id, openerTabId] of pairs) {
    try { await chrome.tabs.update(id, {openerTabId}); } catch { continue; }
    await openers.track('linked', id, openerTabId);
  }
}
// Activation may allow typing on a new tab without a navigation event.
chrome.tabs.onActivated?.addListener(({tabId}) => pristine.track('removed', tabId));
const tabActions = createTabActions({api:chrome,libraryUrl,listWindows:()=>normalWindows('normal'),
  getGroupTitles:openGroupTitles,getSettings:()=>call({op:'read_settings'}),save:saveTabWindows,
  autoClose,isLiveWindow,isPristineBlank:async id=>(await pristine.ready()).isPristine(id)});
const idleSleep = createIdleSleep({api:chrome,listWindows:()=>normalWindows('normal'),ownUrl:libraryUrl,
  permitted:async()=>supports.tabDiscard&&(await policy.read()).permitted,getSettings:()=>call({op:'read_settings'})});
async function sendToAgentStore(request){
  try{return await call({...request,_locale:'en'});}
  catch(error){throw error.message==='Unknown operation' ? Error(t('errHelperOutdated')) : error;}
}
const agentBridge = createAgentBridge({api:chrome,readTabs:()=>tabActions.agentTabs(),send:sendToAgentStore,
  allowed:async()=>{
    const {permitted,storageMode}=await policy.read();
    return permitted&&storageMode==='helper'&&hasHelperPermission();
  },
  label:browserName(),
  onPlan:async plan=>{
    // An open library shows the plan itself.
    chrome.runtime.sendMessage({type:'agent-plan'}).catch(()=>{});
    await notify(t('agentPlanArrived',plan.source)).catch(()=>{});
  }});
const mutating = new Set([...localWrites, 'resolve_conflict', 'undo_organize', 'accept_suggestion', 'reject_suggestion']);
// Leave space for the locale and frame correlation fields added by sendNative.
const NATIVE_IMPORT_LIMIT = 16_000_000 - 100;
let work = Promise.resolve();
function exclusive(run) {
  const result = work.then(run);
  work = result.catch(() => {});
  return result;
}
const nativePermission = {permissions: ['nativeMessaging']};
const hasHelperPermission = () => chrome.permissions.contains(nativePermission);
const liveRelink = createLiveRelink({storage: chrome.storage, exclusive, bindings: liveBindings, link: setLive,
  mode: async () => (await policy.read()).storageMode, read: id => call({op: 'read', id}),
  listWindows: () => normalWindows('normal')});
const skipSave = () => ({groups: [], skipped: 0});
const liveKey = mode => mode === 'browser' ? 'rafBrowserLiveBindings' : 'rafLiveBindings';
function announceChanged(details){chrome.runtime.sendMessage({type:'changed',...details}).catch(()=>{});}
async function showSaveError(error){
  await i18nReady;
  const message=(error?.message||String(error)).slice(0,500);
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
  if(!chrome.storage.session)return liveSession=crypto.randomUUID();
  const value=await chrome.storage.session.get('rafLiveSession');
  liveSession=value.rafLiveSession||crypto.randomUUID();
  if(!value.rafLiveSession)await chrome.storage.session.set({rafLiveSession:liveSession});
  return liveSession;
}
async function loadLiveBindings(mode){
  if(!chrome.storage.session)return;
  const key=liveKey(mode);
  const stored=await chrome.storage.session.get(['rafLiveSession',key]);
  if(stored[key]){
    for(const [id,windowId] of Object.entries(stored[key]))liveBindings.set(id,windowId);
    return;
  }
  // Recover helper sessions created before live bindings were cached.
  if(mode!=='helper'||!stored.rafLiveSession)return;
  liveSession=stored.rafLiveSession;
  const result=await startupWithGroups(call);
  for(const group of result.groups)if(group.live_window!=null&&group.live_session===liveSession)
    liveBindings.set(group.id,group.live_window);
  await chrome.storage.session.set({[key]:Object.fromEntries(liveBindings)});
}
async function syncLive(groupId,windowId){
  if(!(await policy.read()).permitted||liveBindings.get(groupId)!==windowId)return;
  const current=await call({op:'read',id:groupId});
  if(current.fields.live_window!==windowId || current.fields.live_session!==await sessionToken())return;
  const tabs=await normalTabs(windowId);
  // An open window always has a tab: an empty answer means it is closing.
  if(!tabs?.length)return;
  await keepPlace(groupId,windowPlace(await normalWindow(windowId)));
  const tracker=await openers.ready();
  const open=tabs.filter(eligible);
  const rows=(await buildLiveTabs(current.tabs,tabs,tabMeta)).map((row,index)=>followContainer(row,open[index]));
  const updated=linkRows(open,rows,tab=>tracker.opener(tab),newRowId);
  if(JSON.stringify(updated)===JSON.stringify(current.tabs))return;
  await call({op:'edit',id:groupId,expected_revision:current.fields.revision,
    expected_summary:current.summary,fields:{},tabs:updated,
    allowed_decrease:Math.max(0,current.tabs.length-updated.length)});
}
let trackingStarted=false;
function scheduleLive(windowId){
  // The event that wakes the worker arrives before the saved bindings are loaded; look again after them.
  if(!trackingStarted){
    exclusive(async()=>{if(trackingStarted)scheduleLive(windowId);}).catch(()=>{});
    return;
  }
  for(const [groupId,boundWindow] of liveBindings)if(boundWindow===windowId){
    clearTimeout(liveTimers.get(groupId));
    liveTimers.set(groupId,setTimeout(()=>{
      liveTimers.delete(groupId);
      exclusive(()=>syncLive(groupId,windowId)).catch(()=>chrome.action.setBadgeText({text:'!'}));
    },1000));
  }
}
async function setLive(groupId,windowId,{windowClosed=false}={}){
  if(windowId!=null && (!(await policy.read()).permitted || !await normalWindow(windowId)))
    throw Error(t('errWindowNotFound'));
  const current=await call({op:'read',id:groupId});
  const token=windowId==null?null:await sessionToken();
  await call({op:'edit',id:groupId,expected_revision:current.fields.revision,
    expected_summary:current.summary,fields:{live_window:windowId,live_session:token}});
  if(windowId==null)liveBindings.delete(groupId);
  else {liveBindings.set(groupId,windowId);scheduleLive(windowId);}
  const key=liveKey((await policy.read()).storageMode);
  await chrome.storage.session?.set({[key]:Object.fromEntries(liveBindings)});
  if(windowId!=null)await liveRelink.remember(groupId);
  else if(!windowClosed)await liveRelink.forget(groupId);
  scheduleAddMenu();
}
const windowTimers = new Map();
async function normalWindow(windowId) {
  const window = await chrome.windows.get(windowId).catch(() => null);
  return window && !window.incognito ? window : null;
}
async function normalTabs(windowId) {
  if (!await normalWindow(windowId)) return null;
  return (await chrome.tabs.query({windowId})).filter(tab => !tab.incognito);
}
async function openGroupTitles(windows) {
  const titles=new Map();
  for(const {tabs} of windows)for(const tab of tabs)if(tab.groupId>=0&&chrome.tabGroups&&!titles.has(tab.groupId))
    titles.set(tab.groupId,(await chrome.tabGroups.get(tab.groupId).catch(()=>({}))).title);
  return titles;
}
async function withGroupTitles(windows) {
  const titles=await openGroupTitles(windows);
  return windows.map(window=>({...window,tabs:window.tabs.map(tab=>titles.get(tab.groupId) ? {...tab,groupTitle:titles.get(tab.groupId)} : tab)}));
}

async function normalWindows(windowType) {
  const windows = (await chrome.windows.getAll(windowType ? {windowTypes:[windowType]} : {}))
    .filter(window => !window.incognito && (!windowType || !window.type || window.type === windowType));
  const results = await Promise.all(windows.map(async window => {
    const tabs=await normalTabs(window.id);
    return tabs && {...window,tabs};
  }));
  return results.filter(Boolean);
}
const snapshotTabs = tabs => tabs.filter(eligible).map(tab => ({title: tab.title || tab.url, url: tab.url}));
async function loadWindowCache(){
  if(windowCacheLoaded||!chrome.storage.session)return;
  const stored=await chrome.storage.session.get(windowCacheKey);
  for(const [id,tabs] of Object.entries(stored[windowCacheKey]||{})){
    if(!windowCache.has(Number(id)))windowCache.set(Number(id),tabs);
  }
  windowCacheLoaded=true;
}
async function persistWindowCache(){
  await chrome.storage.session?.set({[windowCacheKey]:Object.fromEntries(windowCache)})
    .catch(error=>console.warn('Raf window cache:',error));
}
async function cacheWindow(windowId){
  if(!(await policy.read()).snapshots)return;
  const tabs=await normalTabs(windowId);
  if(!tabs?.length)return;
  await loadWindowCache().catch(error=>console.warn('Raf window cache:',error));
  windowCache.set(windowId,snapshotTabs(tabs));
  if(windowCacheLoaded)await persistWindowCache();
}
function scheduleWindow(windowId){
  if(windowId==null)return;
  clearTimeout(windowTimers.get(windowId));
  windowTimers.set(windowId,setTimeout(()=>{
    windowTimers.delete(windowId);
    exclusive(()=>cacheWindow(windowId)).catch(()=>{});
  },500));
}
function trackWindow(windowId){
  if(cacheSnapshots)scheduleWindow(windowId);
  scheduleLive(windowId);
}
chrome.tabs.onCreated.addListener(tab=>{
  if(tab.incognito)return;
  pristine.track('created',tab);
  openers.track('created',tab);
  trackWindow(tab.windowId);
  liveRelink.changed();
});
chrome.tabs.onUpdated.addListener((id,changes,tab)=>{
  if(tab.incognito)return;
  pristine.track('updated',id,changes,tab);
  if('url' in changes || 'title' in changes || 'pinned' in changes)trackWindow(tab.windowId);
  if('url' in changes)liveRelink.changed();
});
chrome.tabs.onMoved.addListener((id,info)=>trackWindow(info.windowId));
chrome.tabs.onAttached.addListener((id,info)=>trackWindow(info.newWindowId));
chrome.tabs.onDetached.addListener((id,info)=>trackWindow(info.oldWindowId));
chrome.tabs.onReplaced?.addListener((id,oldId)=>openers.track('replaced',id,oldId));
chrome.tabs.onRemoved.addListener((id,info)=>{
  pristine.track('removed',id);
  openers.track('removed',id);
  if(!info.isWindowClosing)trackWindow(info.windowId);
});
// Firefox has no such event; there the place is read with the next tab change.
chrome.windows.onBoundsChanged?.addListener(({id})=>scheduleLive(id));
chrome.windows.onRemoved?.addListener(id=>{
  clearTimeout(windowTimers.get(id));windowTimers.delete(id);
  return exclusive(async()=>{
    const settings=await policy.read();
    const saved=closingForSave.delete(id);
    try{
      if(settings.snapshots){
        await loadWindowCache().catch(error=>console.warn('Raf window cache:',error));
        const tabs=windowCache.get(id);
        if(windowCache.delete(id)&&windowCacheLoaded)await persistWindowCache();
        if(!saved&&tabs?.length)await call({op:'save_snapshot',windows:[{tabs}]});
      }
    }finally{
      if(settings.permitted){
        const linked=[...liveBindings].filter(([,boundWindow])=>boundWindow===id).map(([groupId])=>groupId);
        for(const groupId of linked)await setLive(groupId,null,{windowClosed:true});
        liveRelink.closed(linked);
      }
    }
  }).catch(()=>chrome.action.setBadgeText({text:'!'}));
});
async function showLibrary(onboarding = false) {
  const settings=await policy.read();
  if(onboarding || !settings.permitted){
    const url=onboarding&&settings.revoked ? libraryUrl+'?onboarding=1' : libraryUrl;
    if(libraryTab){
      try {
        // The remembered tab may have been navigated to another page since.
        const shown=await chrome.tabs.get(libraryTab.id);
        const address=shown.pendingUrl||shown.url;
        if(address&&!address.startsWith(libraryUrl))throw Error('navigated away');
        await chrome.windows.update?.(libraryTab.windowId,{focused:true});
        return await chrome.tabs.update(libraryTab.id,{active:true,...(onboarding&&settings.revoked?{url}:{})});
      }catch{libraryTab=undefined;}
    }
    try {
      return libraryTab=await chrome.tabs.create({url,active:true});
    } catch {
      const window=await chrome.windows.create({url});
      return libraryTab=window.tabs?.[0];
    }
  }
  return libraryTab=await ensureLibrary(chrome,libraryUrl);
}
async function maySave(tab) {
  if(tab?.incognito)return false;
  if((await policy.read()).permitted)return true;
  await showLibrary(true);
  return false;
}

async function tabMeta(tab) {
  const meta={...await tabGroupMeta(chrome,tab),...containerField(tab)};
  if(/^https:\/\/www\.youtube\.com\/watch(?:[?#]|$)/.test(tab.url)){
    try{
      if(!await chrome.permissions.contains({permissions:['scripting'],origins:['https://www.youtube.com/*']}))return meta;
      const result=await chrome.scripting.executeScript({target:{tabId:tab.id},
        func:youtubePlaybackSeconds});
      meta.youtubeSeconds=result[0]?.result||0;
    }catch{}
  }
  return meta;
}

const keepPlace = (groupId, place) => rememberPlace(chrome.storage.local, groupId, place)
  .catch(error => console.warn('Raf window place:', error));
async function saveOptions(skipSaved) {
  const settings = await call({op: 'read_settings'});
  const status = await call({op: 'status'});
  const tabGroups = new Map(), tabOpeners = new Map(), isSaved = skipSaved ? await savedTabCheck(settings) : undefined;
  const tracker = await openers.ready(), places = await windowPlaces(chrome);
  const remember = (tab, group) => { tabGroups.set(tab.id, group); tabOpeners.set(tab.id, tracker.opener(tab)); };
  return {getTab: id => chrome.tabs.get(id), system: status.platform,
    cleanTracking: !!settings.clean_tracking,
    excludedDomains: settings.excluded_domains || [],
    includePinned: settings.include_pinned === true,
    isSaved: isSaved && (async tab => {
      if(!isSaved(tab))return false;
      remember(tab,(await tabGroupMeta(chrome,tab)).tab_group);
      return true;
    }),
    tabMeta: async tab => {
      const meta = await tabMeta(tab);
      remember(tab, meta.tab_group);
      return meta;
    },
    linkRows: (tabs, rows) => linkRows(tabs, rows, tab => tabOpeners.get(tab.id), newRowId),
    onGroup: (group, window) => keepPlace(group.id, places.get(window.id)),
    prepare: async groups => {
      await chrome.storage.session?.remove([SWITCH_UNDO,ADD_UNDO]).catch(()=>{});
      await prepareSavedGroups(groups,settings,call,showLibrary);
      lastSave = {groups, tabs:[]};
    },
    checkpoint: async (groups,tabs) => {
      lastSave = {groups,tabs:tabs.map(({url})=>({url}))};
      await storeLayout(undoLayout(tabs, tabGroups, tabOpeners, places));
      await writeUndoRecord(lastSave);
    },
    rollback: group => call({op: 'move_to_trash', id: group.id, expected_summary: group.summary})};
}
// Daily independent backup (folder or Downloads/Raf). Silent: failures are stored and shown in the library.
async function backupToFolder() {
  const status = await policy.read();
  if (status.storageMode !== 'browser' || !status.permitted) return;
  await runFolderBackup({storage: chrome.storage.local, getDir: () => backupHandle.get(),
    getDownloads: async () => await chrome.permissions.contains({permissions: ['downloads']}) ? chrome.downloads : null,
    exportFiles: async () => (await call({op: 'export_library'})).files});
}
async function scheduleAutosave() {
  await chrome.alarms.clear('autosave');
  if(!(await policy.read()).snapshots)return;
  const minutes=Number((await call({op:'read_settings'})).autosave_minutes);
  if(minutes>0)await chrome.alarms.create('autosave',{periodInMinutes:Math.max(1,minutes)});
}

const reminderName=(groupId,tabId='all')=>`reminder:${groupId}:${tabId}`;

// Firefox forgets alarms when it closes, so one that came due meanwhile is delivered at startup.
// An older one-time reminder is a leftover the user has long passed.
const MISSED_REMINDER_AGE=7*24*60*60*1000;
async function restoreReminders() {
  const active=new Set((await chrome.alarms.getAll()).map(alarm=>alarm.name));
  for await(const {id} of listedGroups(call,30)){
    for(const {tabId,when,repeat} of reminders(await call({op:'read',id}))){
      const name=reminderName(id,tabId), now=Date.now();
      if(active.has(name)||(now-when>MISSED_REMINDER_AGE&&!nextReminder(when,repeat,now)))continue;
      await chrome.alarms.create(name,{when:Math.max(when,now)});
      active.add(name);
    }
  }
}

function restoreSessionReminders() {
  return exclusive(async()=>{
    const session=chrome.storage.session;
    const key='rafRemindersRestored';
    if((await session?.get(key))?.[key])return;
    if((await policy.read()).storageMode==='helper' && !await hasHelperPermission())return;
    await restoreReminders();
    await session?.set({[key]:true});
  }).catch(()=>console.warn('Raf: could not restore reminders at startup'));
}

function undoSave() {
  if(!undoPending)undoPending=exclusive(resumeUndoSave).finally(()=>{undoPending=null;});
  return undoPending;
}
function writeUndoRecord({groups,tabs}) {
  return call({op:'write_last_save',
    groups:groups.map(({id,summary,trash_file})=>({id,summary,trash_file})),
    tabs:tabs.map(({url,opened})=>({url,opened:Boolean(opened)}))});
}
// Without the layout Undo still reopens every tab, in the current window.
async function storeLayout(layout) {
  await chrome.storage.session?.set({[UNDO_LAYOUT]:layout})
    .catch(error=>console.warn('Raf undo layout:',error));
}
// Undoing a window switch also drops the live link to the target group and closes its untouched sleeping tabs,
// so the reopened tabs are not written into the target group.
async function undoSwitchLink() {
  const stored=(await chrome.storage.session?.get(SWITCH_UNDO))?.[SWITCH_UNDO];
  if(!stored)return;
  await chrome.storage.session.remove(SWITCH_UNDO);
  if(liveBindings.get(stored.targetId)===stored.windowId)await setLive(stored.targetId,null);
  // Matching addresses do not prove the switch opened those tabs.
  for(const id of stored.openedIds){
    const tab=await chrome.tabs.get(id).catch(()=>null);
    if(tab?.windowId===stored.windowId&&tab.discarded&&!tab.active&&!tab.pinned&&!tab.incognito)
      await chrome.tabs.remove(id).catch(()=>{});
  }
}
// Adding to a saved group creates no group to trash; its rows are taken back one by one.
async function undoAddedRows() {
  const added=(await chrome.storage.session?.get(ADD_UNDO))?.[ADD_UNDO];
  if(!added)return;
  await removeAppended(added,call).catch(error=>console.warn('Raf add undo:',error));
  await chrome.storage.session.remove(ADD_UNDO);
}
async function saveForSwitch(windows, close) {
  await i18nReady;
  const options=await saveOptions();
  return saveWindows(windows, call, close, {...options, includePinned:false,
    name:t('autoNameTabs',new Date().toLocaleString(bcp47())), autoNamed:true,
    // Take the undo record before any tab closes; skip the "open library after save" step.
    prepare: async groups => {
      lastSave={groups,tabs:[]};
      await writeUndoRecord(lastSave);
    }});
}
function switchThisWindow(request) {
  return switchWindow(request,{api:chrome,call,t,
    permitted:async()=>(await policy.read()).permitted,
    normalWindow,normalTabs,
    liveSource:async windowId=>{
      for(const [id,bound] of liveBindings){
        if(bound!==windowId)continue;
        const doc=await call({op:'read',id}).catch(()=>null);
        if(doc&&doc.fields.live_window===windowId&&doc.fields.live_session===await sessionToken())return {id,doc};
      }
      return null;
    },
    showLinked:async groupId=>{
      const linked=liveBindings.get(groupId);
      if(linked===undefined||!await normalWindow(linked))return false;
      await chrome.windows.update?.(linked,{focused:true});
      return true;
    },
    syncLive,saveNewGroup:saveForSwitch,linkOpeners,
    recordLiveUndo:async tabs=>{
      await chrome.storage.session?.remove(ADD_UNDO);
      const groups=await Promise.all(tabs.map(async tab=>[tab.id,(await tabGroupMeta(chrome,tab)).tab_group]));
      const tracker=await openers.ready();
      await storeLayout(undoLayout(tabs,new Map(groups),new Map(tabs.map(tab=>[tab.id,tracker.opener(tab)]))));
      lastSave={groups:[],tabs:tabs.map(({url})=>({url}))};
      await writeUndoRecord(lastSave);
    },
    unlink:groupId=>setLive(groupId,null),
    link:setLive,
    remember:value=>chrome.storage.session?.set({[SWITCH_UNDO]:value})});
}
async function resumeUndoSave() {
  let saved=lastSave;
  if(!saved){
    const record=await call({op:'read_last_save'});
    if(!record.groups.length&&!record.tabs?.length)throw Error(t('errNothingToUndo'));
    if(record.tabs)saved=record;
    else {
      const docs=await Promise.all(record.groups.map(g=>call({op:'read',id:g.id})));
      saved={groups:record.groups,tabs:docs.flatMap(d=>d.tabs.map(t=>({url:t.original_url||t.url})))};
    }
  }
  lastSave=saved;
  await undoSwitchLink();
  if(!saved.groups.length)await undoAddedRows();
  const stored=await chrome.storage.session?.get(UNDO_LAYOUT).catch(()=>null);
  const layout=createUndoLayout(chrome,stored?.[UNDO_LAYOUT],saved.tabs,storeLayout);
  await undoGroups(saved, group => call({op:'move_to_trash',id:group.id,expected_summary:group.summary}),
    tab => {
      const url=savedUrl(tab.url,true);
      if(!url)throw Error(t('errUnopenable',String(tab.blocked_url||tab.url||'').slice(0,200)));
      return layout.reopen(tab,url);
    },
    writeUndoRecord).finally(async()=>{
    await layout.regroup().catch(error=>console.warn('Raf undo tab groups:',error));
    await linkOpeners(layout.openers());
  });
  await chrome.storage.session?.remove(UNDO_LAYOUT).catch(()=>{});
  await call({op:'delete_last_save'});
  lastSave = null;
  await notify([t('undoDone'),containerNotice(layout.containersMissing())].filter(Boolean).join(' '));
}

let nativePort;
let nextNativeId=0;
// A helper that keeps the connection open but never answers (for example while it waits on a
// file lock) must not hold the shared message queue forever. Reads give up after a minute and
// restart the helper; writes get ten minutes and are never interrupted mid-write.
const NATIVE_READ_TIMEOUT=60000, NATIVE_WRITE_TIMEOUT=600000;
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
    clearTimeout(entry.timer);
    // A write that answered after its time limit still changed the library: tell open pages.
    if(entry.stranded&&response.ok)announceChanged({});
    if(response.ok)entry.resolve(response.result);
    else entry.reject(Error(response.error||t('errHelperNoResponse')));
    scheduleNativeIdle();
  });
  port.onDisconnect.addListener(()=>{
    if(nativePort!==port)return;
    // Firefox reports port errors on port.error; Chromium uses runtime.lastError.
    nativeInterrupted(Error(helperErrorMessage(port.error?.message||chrome.runtime.lastError?.message,t)));
  });
  return port;
}
function nativeInterrupted(error){
  nativePort=null;clearTimeout(nativeIdleTimer);
  const interrupted=[...pendingNative.values()];pendingNative.clear();
  for(const entry of interrupted){
    clearTimeout(entry.timer);
    if(!mutating.has(entry.request.op) && !entry.retried){
      entry.retried=true;sendNative(entry);
    }else entry.reject(error);
  }
}
function sendNative(entry){
  let id;
  try{
    const port=nativeConnection();
    id=++nextNativeId;
    pendingNative.set(id,entry);
    clearTimeout(nativeIdleTimer);
    const write=mutating.has(entry.request.op);
    // The helper answers in order, so a read queued behind other requests gets the long limit.
    const limit=write||pendingNative.size>1?NATIVE_WRITE_TIMEOUT:NATIVE_READ_TIMEOUT;
    entry.timer=setTimeout(()=>{
      if(pendingNative.get(id)!==entry)return;
      entry.reject(Error(t('errHelperNoResponse')));
      if(write){
        // The write may still finish: keep it on record so the helper is not closed under it.
        entry.stranded=true;entry.resolve=entry.reject=()=>{};
        return;
      }
      pendingNative.delete(id);
      // A stuck read is safe to cut off: restart the helper so later requests reach a fresh one.
      // Never while a write is (or may still be) in flight on the same helper.
      const writing=[...pendingNative.values()].some(other=>mutating.has(other.request.op));
      if(!writing && nativePort===port){
        port.disconnect();
        nativeInterrupted(Error(t('errHelperNoResponse')));
      }else scheduleNativeIdle();
    },limit);
    entry.timer.unref?.();
    // Use the UI locale for host-generated names and errors.
    port.postMessage({_locale:bcp47(),...entry.request,_raf_id:id});
  }catch(error){if(id)pendingNative.delete(id);entry.reject(Error(helperErrorMessage(error?.message,t)));}
}
const nativeCall=request=>new Promise((resolve,reject)=>sendNative({request,resolve,reject,retried:false}));
async function call(request) {
  await i18nReady;
  const {storageMode,openLibraryAfterSaveDefault} = await policy.read();
  let result;
  if (storageMode === 'browser') {
    localStore ??= createLocalStore({adapter: idbAdapter(), t, openLibraryAfterSaveDefault});
    result = await localStore.run(request);
  } else {
    if (!await hasHelperPermission()) throw Error(t('errHelperPermission'));
    if (['delete_all_data', 'apply_folder_changes'].includes(request.op)) throw Error(t('browserDataOnly'));
    const run = payload => nativeCall({...payload, _locale: request._locale ?? bcp47()});
    if (request.op === 'export_library') result = await exportHelper(run);
    else if (request.op === 'import_library') result = await importHelper(run, request.files);
    else if (request.op === 'read') result = await readHelperGroup(run, request.id);
    else if (request.op === 'read_many') result = await readHelperGroups(run, request.ids);
    else if (request.op === 'read_last_save') result = await readHelperRecord(run);
    else if (request.op === 'import_external') {
      if (new TextEncoder().encode(JSON.stringify(request)).length > NATIVE_IMPORT_LIMIT)
        throw Error(t('errImportHelperLimit'));
      result = await run(request);
    }
    else result = await nativeCall(request);
  }
  const changed = request.op === 'prune_trash' ? Boolean(result?.deleted) :
    request.op === 'apply_folder_changes' ? Boolean(result?.imported || result?.updated || result?.trashed || result?.copied) :
    true;
  if (mutating.has(request.op) && !request.dry_run && changed) {
    announceChanged(request.op === 'apply_folder_changes' ? {op: request.op} : {});
    // Live groups are not offered, and their constant syncs would reload the list for nothing.
    if (!MENU_UNAFFECTED.has(request.op) && !liveBindings.has(request.id)) scheduleAddMenu();
  }
  if(request.op==='startup'&&result?.settings)return {...result,settings:migrateOpeningSettings(result.settings)};
  if(request.op==='read_settings')return migrateOpeningSettings(result);
  return result;
}

function browserName(){
  if(isFirefox)return 'Firefox';
  // Node 20 runs the tests without a navigator.
  const browser=globalThis.navigator;
  if(browser?.brave)return 'Brave';
  const brands=(browser?.userAgentData?.brands??[]).map(({brand})=>brand);
  return ['Microsoft Edge','Google Chrome','Vivaldi'].find(name=>brands.includes(name))??'Chromium';
}
async function notify(message, undo = false, id = STATUS_NOTIFICATION_ID) {
  await i18nReady;
  // Without notifications the message stays readable as the toolbar button's tooltip.
  if(!supports.notifications)return chrome.action.setTitle({title:`Raf: ${message}`});
  await chrome.notifications.create(id, {type: 'basic', iconUrl: 'icons/icon-128.png', title: 'Raf', message,
    ...(undo && supports.notificationButtons ? {buttons: [{title: t('undo')}]} : {})});
}

// Skip is kept per browser: the settings file is shared with helpers that may not know the choice.
const readSavedAddresses=createSavedAddresses(call,addressInContainer);
async function savedTabCheck(settings) {
  if((await chrome.storage.local.get(skipSavedSetting))[skipSavedSetting]!==true)return;
  const session=await sessionToken(), groups=[];
  // Closing a tab in a linked window also removes it from its group, so that group is no lasting copy.
  for await(const group of listedGroups(call))
    if(group.special!=='cleanup'&&(group.live_window==null||group.live_session!==session))groups.push(group);
  return savedCheck((await readSavedAddresses(groups)).keys(),!!settings.clean_tracking,addressInContainer);
}
const undoable=({groups,savedTabs})=>groups.length+savedTabs.length>0;
const containerNotice=count=>count ? t('containerMissing',tp('nTabs',count)) : '';
const alreadySaved=({known})=>known ? t('savedAlready',tp('nTabs',known)) : '';

async function saveTabWindows(windows, close, name) {
  await i18nReady;
  return saveWindows(windows, call, close,
    {...await saveOptions(true), name: name || t('autoNameTabs',new Date().toLocaleString(bcp47())), autoNamed: !name});
}

// A failed close may still have closed some tabs; report those so Undo can reopen them.
async function removeTabs(ids) {
  try{await chrome.tabs.remove(ids);}
  catch(error){
    const left=await Promise.all(ids.map(id=>chrome.tabs.get(id).catch(()=>null)));
    const closed=ids.filter((id,index)=>!left[index]);
    // The window stays open, so its next close must still save a snapshot.
    for(const tab of left)if(tab)closingForSave.delete(tab.windowId);
    if(!closed.length)throw error;
    return closed;
  }
}

function closeSavedTabs(windows) {
  const windowIds=new Map(windows.flatMap(({id,tabs})=>tabs.map(tab=>[tab.id,id])));
  return async ids => {
    const windowId=windowIds.get(ids[0]);
    const all=await normalTabs(windowId);
    if(all?.length===ids.length)closingForSave.add(windowId);
    return removeTabs(ids);
  };
}

async function saveTabs(windows) {
  const result = await saveTabWindows(windows, closeSavedTabs(windows));
  if(result.groups.length){
    await showSaveSuccess(result.groups.reduce((n,g)=>n+g.tab_count,0));
  }
  if(result.known)await notify(alreadySaved(result),undoable(result)).catch(()=>{});
  else if(!result.groups.length)await notify(t('noTabsSaved')).catch(()=>{});
  return result;
}

async function saveAll(tab) {
  await i18nReady;
  if(!await maySave(tab))return skipSave();
  const windows = await normalWindows();
  const result = await saveWindows(windows, call, async ids => {
    const win=windows.find(w=>w.tabs?.some(t=>ids.includes(t.id)));
    if(win && (await normalTabs(win.id))?.length===ids.length)closingForSave.add(win.id);
    return removeTabs(ids);
  }, await saveOptions(true));
  const count = result.groups.reduce((n, g) => n + g.tab_count, 0);
  if(count)await showSaveSuccess(count);
  await notify([count&&t('savedSummary',tp('nTabs',count),tp('nTabs',result.skipped)),alreadySaved(result)]
    .filter(Boolean).join(' ')||t('noTabsSaved'),undoable(result))
    .catch(()=>{});
  return result;
}

// Same tab rules, closing and undo as a save, but the rows land in a group that already exists.
async function addToGroup(id, info, tab) {
  if(!await maySave(tab))return;
  const target=await call({op:'read',id});
  if(target.fields.live_window!=null)throw Error(t('errAddToLive'));
  const {name}=target.fields;
  if(info.linkUrl){
    if(!savedUrl(info.linkUrl,true))throw Error(t('errUnopenable',info.linkUrl.slice(0,200)));
    const settings=await call({op:'read_settings'});
    await appendTabs(target,[{title:info.linkUrl,...cleanUrl(info.linkUrl,settings.clean_tracking)}],call);
    await showSaveSuccess(1);
    return notify(t('addedToGroup',name));
  }
  const all=await normalTabs(tab.windowId);
  const current=all?.find(item=>item.id===tab.id);
  if(!current)return;
  const windows=[{id:tab.windowId,tabs:current.highlighted ? all.filter(item=>item.highlighted) : [current]}];
  const options=await saveOptions();
  let added;
  const {groups}=await saveWindows(windows, async ({tabs}) => {
    added=await appendTabs(target,tabs,call);
    return {...added,tab_count:added.rows.length};
  }, closeSavedTabs(windows), {...options, onGroup: undefined,
    prepare: async () => {
      await chrome.storage.session?.remove(SWITCH_UNDO);
      await chrome.storage.session?.set({[ADD_UNDO]:added});
      lastSave={groups:[],tabs:[]};
      await writeUndoRecord(lastSave);
    },
    checkpoint: (_, tabs) => options.checkpoint([],tabs),
    rollback: () => removeAppended(added,call)});
  if(!groups.length)return notify(t('noTabsSaved'));
  await showSaveSuccess(groups[0].tab_count);
  await notify(t('addedToGroup',name),true).catch(()=>{});
}

async function savePageQuote(info, tab) {
  if(!await maySave(tab))return;
  const settings=await call({op:'read_settings'});
  if(!info.selectionText?.trim()||!savedUrl(tab?.url,true)||excludedSite(tab.url,settings.excluded_domains))
    return notify(t('noTabsSaved'));
  const {platform:system}=await call({op:'status'});
  const {quotesGroup}=await chrome.storage.local.get('quotesGroup');
  const saved=await saveQuote({id:quotesGroup,name:t('quotesGroup'),text:info.selectionText,system,
    tab:{title:tab.title||tab.url,...cleanUrl(tab.url,settings.clean_tracking),...containerField(tab)}},call);
  if(saved.id!==quotesGroup)await chrome.storage.local.set({quotesGroup:saved.id});
  await showSaveSuccess(1);
  await notify(t('quoteSaved',saved.name));
}

async function saveSelection(mode, info, tab) {
  if(!await maySave(tab))return skipSave();
  const window = tab ? {id:tab.windowId} : await chrome.windows.getCurrent();
  if(window.incognito)return skipSave();
  const all = await normalTabs(window.id);
  const current = tab?.id!=null ? all?.find(candidate=>candidate.id===tab.id) : all?.find(tab=>tab.active);
  if(!all || !current)return skipSave();
  let selected = all;
  if (mode === 'tab') selected = [current];
  if (mode === 'other') selected = all.filter(t => t.id !== current.id);
  if (mode === 'left') selected = all.filter(t => t.index < current.index);
  if (mode === 'right') selected = all.filter(t => t.index > current.index);
  if (mode === 'selected') selected = all.filter(t => t.highlighted);
  if (mode === 'group') selected = all.filter(t => t.groupId >= 0 && t.groupId === current.groupId);
  if (mode === 'link') {
    if(!savedUrl(info.linkUrl,true))throw Error(t('errUnopenable',String(info.linkUrl||'').slice(0,200)));
    const settings = await call({op: 'read_settings'});
    const system=(await call({op:'status'})).platform;
    const saved = await call({op: 'create', name: info.linkUrl, system:system,
      tabs: [{title: info.linkUrl, ...cleanUrl(info.linkUrl, settings.clean_tracking),system:system}]});
    await showSaveSuccess(1);
    return {groups: [saved], skipped: 0};
  }
  return saveTabs([{id:window.id,tabs:selected}]);
}

chrome.action.onClicked.addListener(tab => exclusive(()=>saveAll(tab)).catch(showSaveError));
chrome.notifications?.onButtonClicked?.addListener((id, index) => {
  handleNotificationButton(id, index, () => {
    chrome.notifications.clear?.(id)?.catch?.(()=>{});
    return undoSave();
  }, e => notify(e.message).catch(()=>{}));
});
chrome.notifications?.onClicked?.addListener(id => {
  handleNotificationClick(id,
    targetId => chrome.notifications.clear?.(targetId)?.catch?.(()=>{}),
    async groupId => {
      const tab = await showLibrary();
      if (tab?.id != null && /^[0-9A-HJKMNP-TV-Z]{26}$/.test(groupId || '') && (await policy.read()).permitted) {
        await chrome.tabs.update(tab.id, {url: `${libraryUrl}#${groupId}`, active: true}).catch(()=>{});
      }
    }
  ).catch(()=>{});
});
const MENU_IDS=['window','tab','other','left','right','selected','group','link','exclude','library','panel'];
const ADD_MENU='add-to', MENU_UNAFFECTED=new Set(['save_snapshot','write_last_save','delete_last_save','write_settings','backup']);
let addMenu, addMenuTimer, menuWork=Promise.resolve();
// removeAll and the creates after it must not interleave with another rebuild.
function createMenus(){
  if(!supports.contextMenus)return Promise.resolve();
  return menuWork=menuWork.catch(()=>{}).then(buildMenus);
}
function scheduleAddMenu(){
  clearTimeout(addMenuTimer);
  addMenuTimer=setTimeout(()=>refreshAddMenu().catch(error=>console.warn('Raf menu:',error)),1000);
  addMenuTimer.unref?.();
}
async function refreshAddMenu(){
  if(!supports.contextMenus)return;
  const groups=[];
  if((await policy.read()).permitted)for await(const group of listedGroups(call))groups.push(group);
  const targets=addTargets(groups);
  if(JSON.stringify(targets)===JSON.stringify(addMenu))return;
  addMenu=targets;
  await createMenus();
}
async function buildMenus(){
  await i18nReady;
  await chrome.contextMenus.removeAll();
  for (const id of MENU_IDS) {
    if(id==='panel'&&!hasSidePanel(chrome))continue;
    if(id==='group'&&!supports.tabGroupChoices)continue;
    chrome.contextMenus.create({id, title: t('menu_'+id),
      contexts:['library','panel'].includes(id)?['action']:id === 'link' ? ['link'] : ['page']});
  }
  if(addMenu?.length){
    const contexts=['page','link'];
    chrome.contextMenus.create({id:ADD_MENU,title:t('menu_addTo'),contexts});
    for(const {id,title} of addMenu)chrome.contextMenus.create({id:`${ADD_MENU}:${id}`,parentId:ADD_MENU,title,contexts});
  }
  chrome.contextMenus.create({id:'quote',title:t('menu_quote'),contexts:['selection']});
  if(supports.tabDiscard)chrome.contextMenus.create({id:'sleep-other',title:t('menu_sleepOther'),contexts:['action']});
}
async function startTracking(reschedule = true) {
  const settings=await policy.read();
  cacheSnapshots=settings.snapshots;
  if(settings.permitted){
    await loadLiveBindings(settings.storageMode).catch(()=>{});
    await liveRelink.begin().catch(error=>console.warn('Raf live link:',error));
  }
  trackingStarted=true;
  if(reschedule)await scheduleAutosave().catch(()=>{});
  if(settings.snapshots){
    await loadWindowCache().catch(error=>console.warn('Raf window cache:',error));
    for(const window of await normalWindows()){
      if(window.tabs.length)windowCache.set(window.id,snapshotTabs(window.tabs));
    }
    if(windowCacheLoaded)await persistWindowCache();
  }
}
async function resetTracking() {
  cacheSnapshots=false;
  liveRelink.stop();
  for(const timer of [...liveTimers.values(),...windowTimers.values()])clearTimeout(timer);
  liveTimers.clear();windowTimers.clear();windowCache.clear();liveBindings.clear();
  windowCacheLoaded=false;
  await chrome.storage.session?.remove(windowCacheKey).catch(error=>console.warn('Raf window cache:',error));
  lastAutosaveSignature=undefined;
  await chrome.alarms.clear('autosave');
}
chrome.runtime.onInstalled.addListener(details => {
  const ready=policy.install(details.reason);
  return exclusive(async()=>{
    await ready;
    if(details.reason==='install')await showLibrary(true);
    await createMenus();
    scheduleAddMenu();
    await chrome.alarms.clear('refresh');
    await chrome.alarms.create('daily-cleanup',{periodInMinutes:1440});
    await startTracking();
  }).catch(showSaveError);
});
chrome.runtime.onStartup.addListener(()=>{
  chrome.alarms.create('daily-cleanup',{periodInMinutes:1440}).catch(()=>{});
  exclusive(scheduleAutosave).catch(()=>{});
  exclusive(backupToFolder).catch(()=>{});
  scheduleAddMenu();
  return restoreSessionReminders();
});
chrome.alarms.clear('refresh').catch(()=>{});
devReloadCheck(chrome).then(state=>state==='absent'?chrome.alarms.clear('dev-reload'):chrome.alarms.create('dev-reload',{periodInMinutes:1})).catch(()=>{});
exclusive(()=>startTracking(false)).catch(()=>{});
exclusive(()=>agentBridge.schedule()).catch(()=>{});
exclusive(()=>idleSleep.schedule()).catch(()=>{});
// Reconcile on the first worker start even if the browser did not dispatch onStartup.
if(chrome.storage.session && chrome.alarms.getAll)restoreSessionReminders();
chrome.contextMenus?.onClicked.addListener((info, tab) => {
  if(tab?.incognito)return;
  if(info.menuItemId==='sleep-other'){
    exclusive(async()=>{
      if(!await maySave(tab))return;
      const window=tab ? {id:tab.windowId} : await chrome.windows.getCurrent();
      const tabs=await normalTabs(window.id);
      if(!tabs)return;
      const candidates=tabsToDiscard(tabs,window.id);
      const discarded=await Promise.all(candidates.map(item=>chrome.tabs.discard(item.id).then(()=>true,()=>false)));
      await notify(t('sleepResult',discarded.filter(Boolean).length));}).catch(e=>notify(e.message));return;
  }
  if(info.menuItemId==='library'){showLibrary().catch(showSaveError);return;}
  if(info.menuItemId==='panel'){
    // Firefox requires sidebarAction.open during the user gesture, before awaiting.
    if(chrome.sidebarAction){openSidePanel().catch(showSaveError);return;}
    (async()=>{const windowId=tab?.windowId||(await chrome.windows.getCurrent()).id;
      await openSidePanel(windowId);})().catch(showSaveError);return;
  }
  exclusive(async()=>{
    if(String(info.menuItemId).startsWith(ADD_MENU+':'))
      return addToGroup(info.menuItemId.slice(ADD_MENU.length+1),info,tab);
    if(info.menuItemId==='quote')return savePageQuote(info,tab);
    if(info.menuItemId!=='exclude')return saveSelection(info.menuItemId,info,tab);
    if(!await maySave(tab))return;
    let domain;
    try { domain=new URL(tab.url).hostname; } catch { throw Error(t('errNoDomain')); }
    if(!domain)throw Error(t('errNoDomain'));
    const settings=await call({op:'read_settings'});
    await call({op:'write_settings',settings:{excluded_domains:[...new Set([...(settings.excluded_domains || []),domain])]}});
    await notify(t('domainExcluded',domain));
  }).catch(showSaveError);
});
chrome.commands.onCommand.addListener((command, tab) => {
  if (command === 'open-library') showLibrary().catch(showSaveError);
  if (command === 'save-window') exclusive(()=>saveSelection('window')).catch(showSaveError);
  if (command === 'save-selected') exclusive(()=>saveSelection('selected',undefined,tab)).catch(showSaveError);
  if (command === 'undo-save') undoSave().catch(e=>notify(e.message)).catch(()=>{});
});

async function setConsent(snapshots, before) {
  const consent=snapshots===null ? null :
    {version:1,at:before.consent?.at ?? new Date().toISOString(),snapshots};
  await chrome.storage.local.set({consent,consentNotice:false});
  if(!consent){
    await tabActions.clear({forgetNotes:true});
    await autoClose.turnOff();
    await liveRelink.clear();
    await agentBridge.stop();
  }
  await resetTracking();
  await startTracking();
  scheduleAddMenu();
}

async function control(request, sender) {
  await i18nReady;
  if(request.modeAtRequest!==undefined && request.modeAtRequest!==(await policy.read()).storageMode)
    throw Error(t('errStorageChanged'));
  switch(request.type) {
    case 'storage-state': {
      const status=await policy.read();
      return {...status, helperPermission:status.storageMode==='helper' && await hasHelperPermission()};
    }
    case 'set-storage-mode': {
      if(!['browser',...(supports.helper?['helper']:[])].includes(request.mode))throw Error(t('errInvalidRequest'));
      if((await policy.read()).storageMode===request.mode)return;
      await agentBridge.stop();
      await chrome.storage.local.set({storageMode:request.mode});
      lastSave=undefined;
      await tabActions.clear();
      await resetTracking();
      await startTracking();
      return;
    }
    case 'set-consent':
      if(request.snapshots!==null && typeof request.snapshots!=='boolean')throw Error(t('errInvalidRequest'));
      return setConsent(request.snapshots,await policy.read());
    case 'dismiss-consent-notice':
      return chrome.storage.local.set({consentNotice:false});
    case 'export-complete':
      return chrome.storage.local.set({lastExport:new Date().toISOString()});
    case 'list-open-tabs': {
      if(!(await policy.read()).permitted)return null;
      const windows=await normalWindows('normal');
      const notes=await tabActions.notesFor(windows.flatMap(window=>window.tabs));
      return (await withGroupTitles(windows)).map(({id,tabs})=>({id,tabs:tabs.map(tab=>({
        id:tab.id,title:tab.title||'',url:tab.url||'',pendingUrl:tab.pendingUrl,status:tab.status,
        ...(notes.has(tab.id) ? {note:notes.get(tab.id)} : {}),
        ...(tab.groupTitle ? {groupTitle:tab.groupTitle} : {}),
        pinned:!!tab.pinned,audible:!!tab.audible,
        ...(!supports.favicon && tab.favIconUrl?.startsWith('data:image/') ? {favicon:tab.favIconUrl} : {})
      }))}));
    }
    case 'cleanup-list':
    case 'cleanup-preview':
    case 'ai-tab-snapshot':
    case 'ai-plan-preview':
    case 'auto-close-status':
    case 'dismiss-auto-close':
    case 'undo-auto-close':
    case 'edit-open-tab-note':
    case 'apply-tab-preview': {
      if(!(await policy.read()).permitted)throw Error(t('reviewConsent'));
      const page=sender.url.split(/[?#]/,1)[0];
      if(page!==libraryUrl)throw Error(t('errInvalidRequest'));
      if(request.type==='auto-close-status')return autoClose.status();
      if(request.type==='undo-auto-close'||request.type==='dismiss-auto-close'){
        if(typeof request.id!=='string')throw Error(t('errInvalidRequest'));
        return request.type==='undo-auto-close' ? autoClose.undo(request.id) : autoClose.dismiss(request.id);
      }
      if(request.type==='edit-open-tab-note')return tabActions.editNote(request);
      const result=await tabActions.run(request,sender);
      if(request.type==='apply-tab-preview'&&request.agentPlan){
        const {closed,grouped,ordered,kept,skipped,noted=0}=result;
        await agentBridge.decide(request.agentPlan,'applied',{closed,grouped,ordered,kept,noted,skipped});
      }
      return result;
    }
    case 'link-openers':
      if(sender.url.split(/[?#]/,1)[0]!==libraryUrl||!Array.isArray(request.pairs)||
        !request.pairs.every(pair=>Array.isArray(pair)&&pair.length===2&&pair.every(Number.isInteger)))
        throw Error(t('errInvalidRequest'));
      return linkOpeners(request.pairs);
    case 'set-idle-sleep':
      if(sender.url.split(/[?#]/,1)[0]!==libraryUrl||(request.hours!==0&&!IDLE_SLEEP_HOURS.includes(request.hours)))
        throw Error(t('errInvalidRequest'));
      return idleSleep.set(request.hours);
    case 'agent-plan-status':
      return agentBridge.current();
    case 'set-agent-bridge':
    case 'agent-plan-preview':
    case 'agent-plan-reject': {
      if(sender.url.split(/[?#]/,1)[0]!==libraryUrl)throw Error(t('errInvalidRequest'));
      if(request.type==='set-agent-bridge')return request.enabled===true ? agentBridge.start() : agentBridge.stop();
      if(typeof request.id!=='string')throw Error(t('errInvalidRequest'));
      if(request.type==='agent-plan-reject')return agentBridge.decide(request.id,'rejected');
      if(!(await policy.read()).permitted)throw Error(t('reviewConsent'));
      const plan=await agentBridge.review(request.id);
      return plan ? tabActions.run({type:'ai-plan-preview',scope:request.scope,text:plan.text},sender,plan.copied) : null;
    }
    case 'focus-open-tab':
    case 'close-open-tab': {
      if(!Number.isInteger(request.tabId))throw Error(t('errInvalidRequest'));
      if(!(await policy.read()).permitted)throw Error(t('reviewConsent'));
      const tab=await chrome.tabs.get(request.tabId).catch(()=>null);
      const window=tab && !tab.incognito && await normalWindow(tab.windowId);
      if(!window || (window.type && window.type!=='normal'))throw Error(t('errTabNotFound'));
      if(request.type==='focus-open-tab')return focusBrowserTab(chrome,tab);
      if(typeof request.url!=='string' || (request.pendingUrl!==undefined && typeof request.pendingUrl!=='string'))
        throw Error(t('errInvalidRequest'));
      if(!sameTabAddress(request,tab))throw Error(t('cleanupProtectedChanged'));
      await chrome.tabs.remove(tab.id);
      return;
    }
    case 'close-agent-tabs': {
      if(!(await policy.read()).permitted)throw Error(t('reviewConsent'));
      const settings=await call({op:'read_settings'});
      const names=String(settings.agent_tab_groups||'Claude, Codex, Gemini, Agent').split(',');
      const kept=typeof settings.never_close_sites==='string' ? settings.never_close_sites.split(',') : DEFAULT_ALLOWLIST;
      const windows=await withGroupTitles(await normalWindows('normal'));
      const selected=new Set(Array.isArray(request.tabIds)?request.tabIds.filter(Number.isInteger):[]);
      const agents=agentTabs(windows,names).flatMap(window=>window.tabs.map(tab=>({...tab,windowId:window.id})))
        .filter(tab=>selected.has(tab.id)&&!matchesAllowlist(tab.url,kept));
      await saveOrCloseAgentTabs(agents,saveTabs,async tab=>{
        const current=await chrome.tabs.get(tab.id).catch(()=>null);
        if(current && !current.incognito && !current.pinned && !current.audible &&
            current.windowId===tab.windowId && current.status!=='loading' && sameTabAddress(tab,current))
          await chrome.tabs.remove(tab.id);
      });
      return agents.length;
    }
    case 'first-save': {
      const before=await policy.read();
      if(sender.url.split(/[?#]/,1)[0]!==libraryUrl || before.storageMode!=='browser' ||
          before.permitted || before.revoked)throw Error(t('errInvalidRequest'));
      await setConsent(false,before);
      return saveAll(sender.tab);
    }
    case 'save-all':
      if(!(await policy.read()).permitted && sender.tab?.id!=null && sender.url.startsWith(libraryUrl)){
        libraryTab=sender.tab;
      }
      return saveAll(sender.tab);
    case 'save-window':
      if(!(await policy.read()).permitted && sender.tab?.id!=null && sender.url.startsWith(libraryUrl)){
        libraryTab=sender.tab;
      }
      return saveSelection('window',null,request.windowId===undefined ? undefined :
        {windowId:request.windowId});
    case 'settings-changed':
      i18nReady=initI18n(chrome);
      await Promise.all([scheduleAutosave(),createMenus()]);
      scheduleAddMenu();
      return;
    case 'schedule-reminder':
      return chrome.alarms.create(reminderName(request.groupId,request.tabId || undefined),{when:request.when});
    case 'bind-live':
      return setLive(request.groupId,request.windowId);
    case 'switch-window': {
      if(sender.url.split(/[?#]/,1)[0]!==libraryUrl)throw Error(t('errInvalidRequest'));
      return switchThisWindow({windowId:request.windowId,targetId:request.groupId});
    }
    case 'native': {
      const payload=request.payload;
      if(!payload || typeof payload.op!=='string' || !localOperations.has(payload.op) ||
        !validLocale(payload._locale,LOCALES))throw Error(t('errInvalidRequest'));
      const migrateThreshold=()=>migrateOpenTabsWarningThreshold(chrome.storage.local,
        request=>call({...request,_locale:payload._locale}));
      if(payload.op==='save_snapshot')throw Error(t('errInvalidRequest'));
      if(payload.op==='apply_folder_changes'){
        const status=await policy.read();
        if(!sender.url.startsWith(libraryUrl)||!status.permitted)throw Error(t('errInvalidRequest'));
      }
      if(payload.op==='delete_all_data'){
        if(payload.confirmation!=='DELETE')throw Error(t('errInvalidRequest'));
        if((await policy.read()).storageMode==='browser')await migrateThreshold().catch(error=>{
          throw Error(t('errDeleteDataMigration',error?.message||String(error)),{cause:error});
        });
        const result=await call(payload);
        lastSave=undefined;
        await tabActions.clear({forgetNotes:true});
        await autoClose.turnOff();
        await chrome.storage.session?.remove(liveKey('browser'));
        await liveRelink.clear();
        await resetTracking();
        await startTracking();
        return result;
      }
      if(['startup','read_settings','write_settings','export_library'].includes(payload.op))await migrateThreshold().catch(error=>console.warn('Raf threshold migration:',error));
      const result=await call(payload);
      if(payload.op==='restore_backup'){lastSave=undefined;lastAutosaveSignature=undefined;}
      if(['import_library','import_external','restore_backup'].includes(payload.op))await scheduleAutosave().catch(()=>{});
      return result;
    }
    default:
      throw Error(t('errInvalidRequest'));
  }
}
chrome.runtime.onMessage.addListener((request, sender, reply) => {
  if(!trustedSender(chrome.runtime,sender)||!request||['changed','show-error'].includes(request.type))return false;
  const result=request.type==='undo-save' ? undoSave() : exclusive(()=>control(request,sender));
  result.then(result=>reply(result===undefined?{ok:true}:{ok:true,result}), e=>reply({ok:false,error:e.message}));
  return true;
});
chrome.alarms.onAlarm.addListener(async alarm => {
  if(alarm.name==='dev-reload'){await devReloadCheck(chrome).catch(()=>{});return}
  if(alarm.name===AGENT_ALARM){
    await exclusive(()=>agentBridge.sync()).catch(error=>console.warn('Raf agent bridge:',error.message));
    return;
  }
  if(alarm.name===IDLE_SLEEP_ALARM){
    await exclusive(()=>idleSleep.run()).catch(error=>console.warn('Raf idle tabs:',error));
    return;
  }
  if(alarm.name.startsWith('reminder:')){
    // Showing a reminder clears it; one that cannot be shown keeps its date in the library.
    if(!supports.notifications)return;
    const [,groupId,tabId]=alarm.name.split(':');
    const notificationId=reminderNotificationId(alarm.name);
    try{await exclusive(async()=>{
      const doc=await call({op:'read',id:groupId});
      const tab=tabId==='all'?null:doc.tabs.find(t=>t.id===tabId);
      if(tabId!=='all'&&!tab)return;
      const reminder=tab??doc.fields;
      const due=Date.parse(reminder.snooze_until);
      if(!Number.isFinite(due)||due>alarm.scheduledTime)return;
      const label=tab?tab.title:automaticGroupLabel(doc.fields,doc.tabs)||doc.fields.name;
      await notify(t('reminderDue',label),false,notificationId);
      const next=nextReminder(due,reminder.snooze_repeat);
      if(next)await chrome.alarms.create(alarm.name,{when:next});
      const patch={snooze_until:next&&new Date(next).toISOString()};
      const tabs=tab?doc.tabs.map(t=>t.id===tabId?{...t,...patch}:t):undefined;
      // The reminder is already on screen; an error under the same id would replace it.
      await call({op:'edit',id:groupId,expected_revision:doc.fields.revision,
        expected_summary:doc.summary,fields:tab?{}:patch,...(tabs?{tabs:tabs}:{})})
        .catch(()=>console.warn('Raf: could not clear a delivered reminder'));
    });}catch(e){await notify(t('errReminder',e.message),false,notificationId);}
    return;
  }
  if (alarm.name === 'autosave') {
    await exclusive(async()=>{
      if(!(await policy.read()).snapshots)return;
      const windows=await normalWindows();
      const snapshots=windows.map(win=>({tabs:snapshotTabs(win.tabs)}));
      const signature=JSON.stringify(snapshots);
      if(signature===lastAutosaveSignature)return;
      const saved=await call({op:'save_snapshot',windows:snapshots});
      if(saved.saved)lastAutosaveSignature=signature;
    }).catch(()=>chrome.action.setBadgeText({text:'!'}));
  }
  if (alarm.name === 'daily-cleanup') {
    await exclusive(()=>call({op:'prune_trash'})).catch(()=>chrome.action.setBadgeText({text:'!'}));
    await exclusive(backupToFolder).catch(()=>{});
  }
});
const xmlEntities={'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'};
// Firefox shows suggestion text as typed; Chromium reads it as XML.
const suggestionText=text=>isFirefox ? text : text.replace(/[&<>"']/g,c=>xmlEntities[c]);
const siteName=address=>{try{return new URL(address).hostname||address;}catch{return address;}};
async function openTabsMatching(matches){
  if(!(await policy.read()).permitted)return [];
  const own=chrome.runtime.getURL('');
  return (await normalWindows('normal')).flatMap(window=>window.tabs)
    .filter(tab=>tab.url&&!tab.url.startsWith(own)&&matches(tab));
}
let omniboxSearch=0;
chrome.omnibox?.onInputChanged.addListener(async (text, suggest) => {
  const current=++omniboxSearch;
  const query=text.trim();
  if(!query)return;
  try {
    await i18nReady;
    const matches=tabMatcher(query,{});
    const groups=[];
    for await (const group of listedGroups(call)){
      if(current!==omniboxSearch)return;
      if(group.tab_count&&matches({},{name:group.name}))groups.push(group);
    }
    const [open,saved]=await Promise.all([openTabsMatching(matches).catch(()=>[]),
      query.length>1 ? findSavedTabs(call,query,6).catch(()=>[]) : []]);
    if(current!==omniboxSearch)return;
    const openUrls=new Set(open.map(tab=>tab.url));
    // The address is what the browser fills in while the user moves through the list.
    suggest([
      ...open.slice(0,3).map(tab=>({content:tab.url,
        description:suggestionText(`${t('paletteOpenTab',tab.title||tab.url)} · ${siteName(tab.url)}`)})),
      ...groups.slice(0,3).map(group=>({content:group.id,description:suggestionText(t('paletteGroup',group.name))})),
      ...saved.filter(row=>!openUrls.has(row.url)).slice(0,3).map(row=>({content:row.url,
        description:suggestionText(`${t('paletteSavedTab',row.title||row.url)} · ${row.group_name}`)}))]);
  } catch {}
});
async function openSavedAddress({id, group, url}) {
  // Search results do not name the container.
  const doc = isFirefox ? await call({op: 'read', id: group}).catch(() => null) : null;
  const row = doc?.tabs.find(tab => tab.id === id);
  await openInContainer(await targetContainer(chrome, row ?? {}), place => chrome.tabs.create({url, ...place}),
    () => notify(containerNotice(1)));
}
chrome.omnibox?.onInputEntered.addListener(async text => {
  if (/^[0-9A-HJKMNP-TV-Z]{26}$/.test(text)) {
    chrome.tabs.create({url: chrome.runtime.getURL('library.html') + '#'+ text});
    return;
  }
  if (savedUrl(text, true)) {
    // An address from a suggestion: go to the tab where it is open, else open the saved copy.
    const [tab] = await openTabsMatching(open => open.url === text).catch(() => []);
    if (tab) return focusBrowserTab(chrome, tab);
    const saved = await findSavedTabs(call, text, 50).catch(() => []);
    const row = saved.find(row => row.url === text);
    if (row) return openSavedAddress(row);
  }
  chrome.tabs.create({url: chrome.runtime.getURL('library.html') + '?q=' + encodeURIComponent(text)});
});
