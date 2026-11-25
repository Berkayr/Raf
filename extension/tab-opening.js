// Rules for opening tabs from the library.
// Tabs open in the background by default, keeping focus on Raf.
// With that setting disabled, a single left click focuses the tab.

import {t} from './i18n.js';
import {savedUrl} from './saved-url.js';

export const opensInBackground = (settings = {}, mode = {}) =>
  Boolean(mode.background) || settings.open_in_background !== false;

const shownAddress = tab => String(tab?.blocked_url || tab?.url || '').slice(0, 200);

export function discardWhenCommitted(chrome, tabId, timeout=8000){
  return new Promise(resolve=>{
    let finished=false;
    const finish=async ok=>{
      if(finished)return;finished=true;
      chrome.tabs.onUpdated.removeListener(listener);clearTimeout(timer);
      if(ok){try{const tab=await chrome.tabs.get(tabId);
        if(!tab.incognito&&!tab.active&&savedUrl(tab.url,true))await chrome.tabs.discard(tabId);}catch{}}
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
    const existing=options.matchExisting === false || target !== 'current' || mode.background ? null :
      (await chrome.tabs.query({})).find(t=>!t.incognito && t.url===url);
    if(existing&&target==='current'&&!mode.background){
      // Focus an existing tab only when foreground opening was requested.
      if(foreground){
        await chrome.windows.update(existing.windowId,{focused:true});
        await chrome.tabs.update(existing.id,{active:true});
      }
      return {existing};
    }
    return {created:await chrome.tabs.create({url,active:foreground,pinned:target==='pinned',
      ...(windowId?{windowId}:{})})};
  });
  if(existing)return existing;
  if(discard&&!single&&!foreground&&options.matchExisting!==false&&target!=='incognito')await discardWhenCommitted(chrome,created.id);
  return created;
}

// Create target windows without focus when opening in the background.
// If focused:false is unsupported, the caller restores focus with keepFocus.
export async function openTargetWindow(chrome, {incognito=false,tabs=[]}={}, background=true){
  const bad=tabs.find(tab=>!savedUrl(tab.url,true));
  if(bad)throw Error(t('errUnopenable',shownAddress(bad)));
  const urls=tabs.map(tab=>savedUrl(tab.url,true));
  const options={incognito,...(urls.length?{url:urls}:{})};
  if(background){
    try{return await chrome.windows.create({...options,focused:false});}catch{}
  }
  return chrome.windows.create(options);
}

// Restore focus to the Raf tab when running outside the sidebar.
export async function keepFocus(chrome, self){
  if(!self?.id)return false;
  try{
    await chrome.windows.update(self.windowId,{focused:true});
    await chrome.tabs.update(self.id,{active:true});
    return true;
  }catch{return false;}
}
