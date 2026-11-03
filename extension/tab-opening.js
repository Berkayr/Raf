// Kütüphaneden sekme açma kuralları.
// Varsayılan olarak sekmeler arka planda açılır ve odak Raf'ta kalır (ayar: arka_planda_ac).
// Ayar kapalıysa tek bir sekmeye sol tık onu öne getirir; toplu açılış her zaman arka plandadır.

import {t} from './i18n.js';

export const opensInBackground = (settings = {}, mode = {}) =>
  Boolean(mode.background) || settings.arka_planda_ac !== false;

export function discardWhenCommitted(chrome, tabId, timeout=8000){
  return new Promise(resolve=>{
    let finished=false;
    const finish=async ok=>{
      if(finished)return;finished=true;
      chrome.tabs.onUpdated.removeListener(listener);clearTimeout(timer);
      if(ok){try{const tab=await chrome.tabs.get(tabId);
        if(!tab.active&&/^(https?:|file:)/i.test(tab.url||''))await chrome.tabs.discard(tabId);}catch{}}
      resolve();
    };
    const listener=(id,info,tab)=>{
      if(id===tabId&&/^(https?:|file:)/i.test(info.url||tab.url||''))finish(true);
    };
    const timer=setTimeout(()=>finish(false),timeout);
    chrome.tabs.onUpdated.addListener(listener);
    chrome.tabs.get(tabId).then(tab=>{if(/^(https?:|file:)/i.test(tab.url||''))finish(true);}).catch(()=>finish(false));
  });
}

export async function createLibraryTab(chrome, tab, mode, windowId, options={}, settings={}, clipboard){
  const url=tab.adres;
  if(!/^(https?:|file:)/i.test(url)){
    await clipboard.writeText(url);
    throw Error(t('errUnopenable'));
  }
  const target=options.target||settings.acma_hedefi||'current';
  const discard=options.discard??(settings.uyuyan_ac!==false);
  const single=options.single===true;
  const foreground=single&&!opensInBackground(settings,mode);
  const existing=(await chrome.tabs.query({})).find(t=>t.url===url);
  if(existing&&target==='current'&&!mode.background){
    // Zaten açık: yalnız öne getirme istendiyse odakla; arka plan modunda odağı değiştirme.
    if(foreground){
      await chrome.windows.update(existing.windowId,{focused:true});
      await chrome.tabs.update(existing.id,{active:true});
    }
    return existing;
  }
  const created=await chrome.tabs.create({url,active:foreground,pinned:target==='pinned',
    ...(windowId?{windowId}:{})});
  if(discard&&!single&&!foreground)await discardWhenCommitted(chrome,created.id);
  return created;
}

// Yeni/gizli pencere hedefi. Arka plan modunda pencere odaksız açılır; tarayıcı
// focused:false desteklemiyorsa normal açılır ve çağıran keepFocus ile odağı geri alır.
export async function openTargetWindow(chrome, {incognito=false}={}, background=true){
  if(background){
    try{return await chrome.windows.create({url:'about:blank',incognito,focused:false});}catch{}
  }
  return chrome.windows.create({url:'about:blank',incognito});
}

// Raf sekmesini (yan panelde değilse) yeniden öne getirir.
export async function keepFocus(chrome, self){
  if(!self?.id)return false;
  try{
    await chrome.windows.update(self.windowId,{focused:true});
    await chrome.tabs.update(self.id,{active:true});
    return true;
  }catch{return false;}
}
