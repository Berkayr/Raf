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
    throw Error('Bu adres tarayıcıdan açılamıyor; panoya kopyalandı.');
  }
  const target=options.target||settings.acma_hedefi||'current';
  const discard=options.discard??(settings.uyuyan_ac!==false);
  const existing=(await chrome.tabs.query({})).find(t=>t.url===url);
  if(existing&&target==='current'&&!mode.background){
    await chrome.windows.update(existing.windowId,{focused:true});
    await chrome.tabs.update(existing.id,{active:true});
    return existing;
  }
  const single=options.single===true;
  const active=single?!mode.background:false;
  const created=await chrome.tabs.create({url,active,pinned:target==='pinned',
    ...(windowId?{windowId}:{})});
  if(discard&&!single&&!active)await discardWhenCommitted(chrome,created.id);
  return created;
}
