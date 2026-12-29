// Rules for opening tabs from the library.
// Tabs open in the background by default, keeping focus on Raf.
// A single left click focuses an existing match even when new tabs open in the background.

import {t} from './i18n.js';
import {savedUrl} from './saved-url.js';
import {inTarget, openInContainer, targetContainer} from './tab-container.js';
import {createWindow} from './window-place.js';

export const opensInBackground = (settings = {}, mode = {}) =>
  Boolean(mode.background) || settings.open_in_background !== false;

const shownAddress = tab => String(tab?.blocked_url || tab?.url || '').slice(0, 200);

export async function focusBrowserTab(chrome, tab){
  await chrome.windows.update?.(tab.windowId,{focused:true});
  await chrome.tabs.update(tab.id,{active:true});
}

// Bulk opens create every tab inactive; in foreground mode the first opened tab takes focus afterwards.
export async function focusFirstOpened(chrome, opened, background){
  const first=opened.find(tab=>tab?.id!=null&&tab.windowId!=null);
  if(!background&&first)await focusBrowserTab(chrome,first);
}

export function discardWhenCommitted(chrome, tabId, timeout=8000){
  return new Promise(resolve=>{
    let finished=false;
    const finish=async ok=>{
      if(finished)return;finished=true;
      chrome.tabs.onUpdated.removeListener(listener);clearTimeout(timer);
      if(ok){try{const tab=await chrome.tabs.get(tabId);
        if(!tab.incognito&&!tab.active&&savedUrl(tab.url,true)){
          resolve(await chrome.tabs.discard(tabId));
          return;
        }}catch{}}
      resolve();
    };
    const listener=(id,info,tab)=>{
      if(id===tabId&&!tab.incognito&&savedUrl(info.url||tab.url,true))finish(true);
    };
    const timer=setTimeout(()=>finish(false),timeout);
    chrome.tabs.onUpdated.addListener(listener);
    chrome.tabs.get(tabId).then(tab=>{if(savedUrl(tab.url,true))finish(true);}).catch(()=>finish(false));
  });
}

export async function createLibraryTab(chrome, tab, mode, windowId, options={}, settings={}){
  const url=savedUrl(tab.url,true);
  if(!url)throw Error(t('errUnopenable',shownAddress(tab)));
  const target=options.target||settings.open_target||'current';
  const discard=options.discard??(settings.discard_tabs!==false);
  const single=options.single===true;
  const foreground=single&&!opensInBackground(settings,mode);
  // Bulk opening passes `serial` so tabs are created in source order while discard waits overlap.
  const serial=options.serial||(fn=>fn());
  const {existing,created}=await serial(async()=>{
    const container=await targetContainer(chrome,tab);
    const existing=options.matchExisting === false || target !== 'current' || mode.background ? null :
      (await chrome.tabs.query({})).find(t=>!t.incognito && t.url===url && (!t.pendingUrl||t.pendingUrl===url) &&
        inTarget(t,container));
    if(existing){
      if(single)await focusBrowserTab(chrome,existing);
      return {existing};
    }
    return {created:await openInContainer(container,place=>chrome.tabs.create({url,active:foreground,
      pinned:target==='pinned'||tab.pinned===true,...(windowId?{windowId}:{}),...place}),options.onContainerMissing)};
  });
  if(existing){
    options.onExisting?.();
    return existing;
  }
  if(discard&&chrome.tabs.discard&&!single&&!foreground&&options.matchExisting!==false){
    const discarded=await discardWhenCommitted(chrome,created.id);
    if(Number.isInteger(discarded?.id)&&discarded.id>=0)return discarded;
  }
  return created;
}

// Create target windows without focus when opening in the background.
// If focused:false is unsupported, the caller restores focus with keepFocus.
export async function openTargetWindow(chrome, background=true, place){
  // Safari on iPhone and iPad cannot open windows.
  if(!chrome.windows.create)return chrome.windows.getCurrent();
  if(background){
    try{return await createWindow(chrome,{focused:false},place);}catch{}
  }
  return createWindow(chrome,{},place);
}

// Restore focus to the Raf tab when running outside the sidebar.
export async function keepFocus(chrome, self){
  if(!self?.id)return false;
  try{
    await focusBrowserTab(chrome,self);
    return true;
  }catch{return false;}
}
