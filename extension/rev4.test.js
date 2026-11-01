import test from 'node:test';
import assert from 'node:assert/strict';
import {matchesColorAndTag, sortGroups} from './core.js';

test('Önem, Renk, Etiket ve Son tarih sıralaması; birleşik süzgeç',()=>{
  const groups=[
    {id:'a',ad:'A',onem:2,renk:'red',etiketler:['okul'],son_tarih:'2026-10-03',konu:'z'},
    {id:'b',ad:'B',onem:5,renk:'blue',etiketler:['iş'],son_tarih:'2026-10-01',konu:'a'},
    {id:'c',ad:'C',onem:1,renk:'blue',etiketler:['okul'],son_tarih:null,konu:'m'}
  ];
  assert.deepEqual(sortGroups(groups,'importance').map(g=>g.id),['b','a','c']);
  assert.deepEqual(sortGroups(groups,'color').map(g=>g.id),['b','c','a']);
  assert.deepEqual(sortGroups(groups,'topic').map(g=>g.id),['b','c','a']);
  assert.deepEqual(sortGroups(groups,'due').map(g=>g.id),['b','a','c']);
  assert.deepEqual(groups.filter(g=>matchesColorAndTag(g,'blue','okul')).map(g=>g.id),['c']);
});

test('arka plan 6 güncellemeden tek pencere okur ve 10 dakika boşta host açmaz',async()=>{
  const oldSet=globalThis.setTimeout,oldClear=globalThis.clearTimeout;
  let clock=0,nextTimer=0,starts=0,windowReads=0,dropNext=false;
  const posts=[];
  const timers=new Map();
  globalThis.setTimeout=(fn,delay)=>{const id=++nextTimer;timers.set(id,{when:clock+delay,fn});return id;};
  globalThis.clearTimeout=id=>timers.delete(id);
  const event=()=>({listeners:[],addListener(fn){this.listeners.push(fn);}});
  const runtime={getURL:path=>'chrome-extension://test/'+path,connectNative(){
    starts++;
    const port={onMessage:event(),onDisconnect:event(),postMessage(request){
      posts.push(request.islem);
      if(dropNext){dropNext=false;queueMicrotask(()=>port.disconnect());return;}
      queueMicrotask(()=>{const sonuc=request.islem==='listele'?{gruplar:[],sonraki_sayfa:null}:
        request.islem==='ayar_oku'?{anlik_dakika:15}:{kaydedildi:true};
        for(const fn of port.onMessage.listeners)fn({_raf_id:request._raf_id,ok:true,sonuc});});
    },disconnect(){for(const fn of port.onDisconnect.listeners)fn();}};
    return port;
  },sendMessage:()=>Promise.resolve(),onInstalled:event(),onStartup:event(),onMessage:event()};
  const chrome={runtime,storage:{session:{get:async()=>({}),set:async()=>{}}},
    windows:{getAll:async()=>[],onRemoved:event()},
    tabs:{onCreated:event(),onUpdated:event(),onMoved:event(),onAttached:event(),
      onDetached:event(),onRemoved:event(),query:async()=>{windowReads++;return [];}},
    action:{onClicked:event(),setBadgeText:async()=>{},setBadgeBackgroundColor:async()=>{},setTitle:async()=>{}},
    contextMenus:{onClicked:event()},commands:{onCommand:event()},
    alarms:{onAlarm:event(),clear:async()=>{},create:async()=>{}},
    omnibox:{onInputChanged:event(),onInputEntered:event()},notifications:{onButtonClicked:event()}};
  globalThis.chrome=chrome;
  const advance=async ms=>{
    const end=clock+ms;
    while(true){
      const item=[...timers].sort((a,b)=>a[1].when-b[1].when)[0];
      if(!item||item[1].when>end)break;
      clock=item[1].when;timers.delete(item[0]);item[1].fn();await Promise.resolve();
    }
    clock=end;
  };
  try{
    await import('./background.js');
    await new Promise(resolve=>queueMicrotask(resolve));
    await new Promise(resolve=>queueMicrotask(resolve));
    const initialStarts=starts;
    assert.equal(initialStarts,0);
    const changes=[{status:'loading'},{favIconUrl:'x'},{url:'https://example.org'},
      {status:'complete'},{title:'Example'},{favIconUrl:'y'}];
    for(const change of changes)for(const fn of chrome.tabs.onUpdated.listeners)
      fn(1,change,{windowId:4});
    await advance(500);
    assert.equal(windowReads,1);
    await advance(600000);
    assert.equal(starts,initialStarts);
    const native=payload=>new Promise(resolve=>{
      chrome.runtime.onMessage.listeners[0]({type:'native',payload},null,resolve);
    });
    dropNext=true;
    const read=await native({islem:'durum'});
    assert.equal(read.ok,true);
    assert.equal(posts.filter(x=>x==='durum').length,2);
    dropNext=true;
    const write=await native({islem:'olustur'});
    assert.equal(write.ok,false);
    assert.equal(posts.filter(x=>x==='olustur').length,1);
  }finally{
    globalThis.setTimeout=oldSet;globalThis.clearTimeout=oldClear;
    delete globalThis.chrome;
  }
});
