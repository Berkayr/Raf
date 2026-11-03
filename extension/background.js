import {HOST, saveWindows, eligible, cleanUrl, ensureLibrary, undoGroups, tabGroupMeta, buildLiveTabs, prepareSavedGroups} from './core.js';
import {initI18n, t, tp, bcp47} from './i18n.js';
import {api as chrome, supports, openSidePanel} from './platform.js';

// Dil kataloğu arka planda yüklenir; metin kullanan işleyiciler bunu bekler.
let i18nReady = initI18n(chrome);

let lastSave;
const windowCache = new Map();
const closingForSave = new Set();
const liveBindings = new Map();
const liveTimers = new Map();
let liveSession;
let autosaveMinutes=15;
let lastAutosaveSignature;
const libraryUrl = chrome.runtime.getURL('library.html');
  const mutating = new Set(['olustur','degistir','cope_tasi','copu_bosalt','copu_geri_al','copten_sekme_geri_al',
  'onetab_aktar','birlestir','ayar_yaz','klasor_olustur','klasor_degistir','klasor_sil',
  'copu_temizle','anlik_kaydet','son_kayit_yaz','son_kayit_sil','cakisma_coz','duzen',
  'duzen_geri_al','yedek','yedekten_don','ayiklama_tut','kuralla_ayikla','oneri_kabul','oneri_ret']);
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
  const result=await call({islem:'baslangic'});
  for(const group of result.gruplar)if(group.canli_pencere!=null&&group.canli_oturum===liveSession)
    liveBindings.set(group.id,group.canli_pencere);
  await chrome.storage.session.set({rafLiveBindings:Object.fromEntries(liveBindings)});
}
loadLiveBindings().catch(()=>{});
async function syncLive(groupId,windowId){
  if(liveBindings.get(groupId)!==windowId)return;
  const current=await call({islem:'oku',id:groupId});
  if(current.alanlar.canli_pencere!==windowId || current.alanlar.canli_oturum!==await sessionToken())return;
  const tabs=await chrome.tabs.query({windowId});
  const updated=await buildLiveTabs(current.sekmeler,tabs,tabMeta);
  if(JSON.stringify(updated)===JSON.stringify(current.sekmeler))return;
  await call({islem:'degistir',id:groupId,beklenen_revizyon:current.alanlar.revizyon,
    beklenen_ozet:current.ozet,alanlar:{},sekmeler:updated});
}
function scheduleLive(windowId){
  for(const [groupId,boundWindow] of liveBindings)if(boundWindow===windowId){
    clearTimeout(liveTimers.get(groupId));
    liveTimers.set(groupId,setTimeout(()=>syncLive(groupId,windowId).catch(()=>chrome.action.setBadgeText({text:'!'})),1000));
  }
}
async function setLive(groupId,windowId){
  const current=await call({islem:'oku',id:groupId});
  const token=windowId==null?null:await sessionToken();
  await call({islem:'degistir',id:groupId,beklenen_revizyon:current.alanlar.revizyon,
    beklenen_ozet:current.ozet,alanlar:{canli_pencere:windowId,canli_oturum:token}});
  if(windowId==null)liveBindings.delete(groupId);
  else {liveBindings.set(groupId,windowId);scheduleLive(windowId);}
  await chrome.storage.session.set({rafLiveBindings:Object.fromEntries(liveBindings)});
}
const windowTimers = new Map();
async function cacheWindow(windowId){
  if(windowId==null)return;
  try{
    const tabs=await chrome.tabs.query({windowId});
    windowCache.set(windowId,tabs.filter(eligible).map(t=>({baslik:t.title||t.url,adres:t.url})));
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
    .map(t=>({baslik:t.title||t.url,adres:t.url})));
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
  call({islem:'anlik_kaydet',pencereler:[{sekmeler:tabs}]}).catch(()=>chrome.action.setBadgeText({text:'!'}));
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
  const settings = await call({islem: 'ayar_oku'});
  const status = await call({islem: 'durum'});
  return {tabMeta, system: status.platform,
    cleanTracking: !!settings.takip_temizle,
    excludedDomains: settings.dislanan_alanlar || [],
    prepare: groups => prepareSavedGroups(groups,settings,call,showLibrary),
    rollback: group => call({islem: 'cope_tasi', id: group.id, beklenen_ozet: group.ozet})};
}
async function scheduleAutosave() {
  const settings=await call({islem:'ayar_oku'});
  autosaveMinutes=Number(settings.anlik_dakika);
  await chrome.alarms.clear('autosave');
  if(autosaveMinutes>0)await chrome.alarms.create('autosave',{periodInMinutes:Math.max(1,autosaveMinutes)});
}

async function undoSave() {
  let saved=lastSave;
  if(!saved){
    const record=await call({islem:'son_kayit_oku'});
    if(!record.gruplar.length)throw Error(t('errNothingToUndo'));
    const docs=await Promise.all(record.gruplar.map(g=>call({islem:'oku',id:g.id})));
    saved={groups:record.gruplar,tabs:docs.flatMap(d=>d.sekmeler.map(t=>({url:t.ozgun_adres||t.adres})))};
  }
  await undoGroups(saved, group => call({islem:'cope_tasi',id:group.id,beklenen_ozet:group.ozet}),
    tab => chrome.tabs.create({url:tab.url,active:false}));
  lastSave = null;
  await call({islem:'son_kayit_sil'});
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
      entry.resolve(response.sonuc);
      if(mutating.has(entry.request.islem) &&
          (entry.request.islem!=='copu_temizle'||response.sonuc?.silinen))announceChanged();
    }else entry.reject(Error(response.hata||t('errHelperNoResponse')));
    scheduleNativeIdle();
  });
  port.onDisconnect.addListener(()=>{
    if(nativePort!==port)return;
    nativePort=null;clearTimeout(nativeIdleTimer);
    // Firefox nedeni port.error'da, Chromium runtime.lastError'da verir.
    const error=Error(port.error?.message||chrome.runtime.lastError?.message||t('errHelperDisconnected'));
    const interrupted=[...pendingNative.values()];pendingNative.clear();
    for(const entry of interrupted){
      if(!mutating.has(entry.request.islem) && !entry.retried){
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
    // _dil: yardımcının ürettiği adlar ve hata metinleri arayüz dilinde olsun.
    port.postMessage({_dil:bcp47(),...entry.request,_raf_id:id});
  }catch(error){if(id)pendingNative.delete(id);entry.reject(error);}
}
const call=request=>new Promise((resolve,reject)=>sendNative({request,resolve,reject,retried:false}));

async function notify(message, undo = false) {
  await i18nReady;
  await chrome.notifications.create('raf-status', {type: 'basic', iconUrl: 'icon.png', title: 'Raf', message,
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
  if(result.groups.length)await showSaveSuccess(result.groups.reduce((n,g)=>n+g.sekme_sayisi,0));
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
  const count = result.groups.reduce((n, g) => n + g.sekme_sayisi, 0);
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
    const settings = await call({islem: 'ayar_oku'});
    const system=(await call({islem:'durum'})).platform;
    const saved = await call({islem: 'olustur', ad: info.linkUrl, sistem:system,
      sekmeler: [{baslik: info.linkUrl, ...cleanUrl(info.linkUrl, settings.takip_temizle),sistem:system}]});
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
  if(info.menuItemId==='library'){showLibrary().catch(showSaveError);return;}
  if(info.menuItemId==='panel'){
    // Firefox: sidebarAction.open yalnız kullanıcı eylemi sırasında çalışır; await etmeden çağır.
    if(chrome.sidebarAction){openSidePanel().catch(showSaveError);return;}
    (async()=>{const windowId=tab?.windowId||(await chrome.windows.getCurrent()).id;
      await openSidePanel(windowId);})().catch(showSaveError);return;
  }
  if (info.menuItemId === 'exclude') {
    let domain;
    try { domain = new URL(tab.url).hostname; } catch { notify(t('errNoDomain')); return; }
    if(!domain){notify(t('errNoDomain'));return;}
    call({islem:'ayar_oku'}).then(settings => call({islem:'ayar_yaz', ayarlar:{...settings, dislanan_alanlar:[...new Set([...(settings.dislanan_alanlar || []), domain])]}}))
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
    // Dil değişmiş olabilir: kataloğu yeniden yükle ve menü başlıklarını yenile.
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
      const doc=await call({islem:'oku',id:groupId});
      const tab=tabId==='all'?null:doc.sekmeler.find(t=>t.id===tabId);
      await notify(t('reminderDue',tab?tab.baslik:doc.alanlar.ad));
      const tabs=tab?doc.sekmeler.map(t=>t.id===tabId?{...t,erteleme:null}:t):undefined;
      await call({islem:'degistir',id:groupId,beklenen_revizyon:doc.alanlar.revizyon,
        beklenen_ozet:doc.ozet,alanlar:tab?{}:{erteleme:null},...(tabs?{sekmeler:tabs}:{})});
    }catch(e){await notify(t('errReminder',e.message));}
    return;
  }
  if (alarm.name === 'autosave') {
    try {
      if(autosaveMinutes===0)return;
      const windows = await chrome.windows.getAll({populate:true});
      const pencereler=windows.map(w=>({sekmeler:(w.tabs||[]).filter(eligible)
        .map(t=>({baslik:t.title||t.url,adres:t.url}))}));
      const signature=JSON.stringify(pencereler);
      if(signature===lastAutosaveSignature)return;
      const saved=await call({islem:'anlik_kaydet',pencereler});
      if(saved.kaydedildi)lastAutosaveSignature=signature;
    } catch (e) { await chrome.action.setBadgeText({text:'!'}); }
  }
  if (alarm.name === 'daily-cleanup') {
    try { await call({islem:'copu_temizle'}); }
    catch { await chrome.action.setBadgeText({text:'!'}); }
  }
});
chrome.omnibox.onInputChanged.addListener(async (text, suggest) => {
  try {
    const result = await call({islem: 'listele', boyut: 100});
    suggest(result.gruplar.filter(g => g.ad.toLocaleLowerCase(bcp47()).includes(text.toLocaleLowerCase(bcp47())))
      .slice(0, 5).map(g => ({content: g.id, description: g.ad})));
  } catch {}
});
chrome.omnibox.onInputEntered.addListener(async text => {
  if (/^[0-9A-HJKMNP-TV-Z]{26}$/.test(text)) chrome.tabs.create({url: chrome.runtime.getURL('library.html') + '#'+ text});
  else chrome.tabs.create({url: chrome.runtime.getURL('library.html') + '?q=' + encodeURIComponent(text)});
});
