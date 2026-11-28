import test from 'node:test';
import assert from 'node:assert/strict';
import {matchesColorAndTag, sortGroups} from './core.js';

test('priority, color, tag and due-date sorting with combined filters',()=>{
  const groups=[
    {id:'a',name:'A',priority:2,color:'red',tags:['okul'],due_date:'2026-10-03',topic:'z'},
    {id:'b',name:'B',priority:5,color:'blue',tags:['work'],due_date:'2026-10-01',topic:'a'},
    {id:'c',name:'C',priority:1,color:'blue',tags:['okul'],due_date:null,topic:'m'}
  ];
  assert.deepEqual(sortGroups(groups,'importance').map(g=>g.id),['b','a','c']);
  assert.deepEqual(sortGroups(groups,'color').map(g=>g.id),['b','c','a']);
  assert.deepEqual(sortGroups(groups,'topic').map(g=>g.id),['b','c','a']);
  assert.deepEqual(sortGroups(groups,'due').map(g=>g.id),['b','a','c']);
  assert.deepEqual(groups.filter(g=>matchesColorAndTag(g,'blue','okul')).map(g=>g.id),['c']);
});

test('six updates read one window and idle periods do not start the host',async()=>{
  const oldSet=globalThis.setTimeout,oldClear=globalThis.clearTimeout;
  let clock=0,nextTimer=0,starts=0,windowReads=0,dropNext=false;
  const posts=[];
  const cacheWrites=[];
  const timers=new Map();
  globalThis.setTimeout=(fn,delay)=>{const id=++nextTimer;timers.set(id,{when:clock+delay,fn});return id;};
  globalThis.clearTimeout=id=>timers.delete(id);
  const event=()=>({listeners:[],addListener(fn){this.listeners.push(fn);}});
  const runtime={id:'test',getURL:path=>'chrome-extension://test/'+path,connectNative(){
    starts++;
    const port={onMessage:event(),onDisconnect:event(),postMessage(request){
      posts.push(request.op);
      if(dropNext){dropNext=false;queueMicrotask(()=>port.disconnect());return;}
      queueMicrotask(()=>{const result=request.op==='list'?{groups:[],next_page:null}:
        request.op==='read_settings'?{autosave_minutes:15}:{saved:true};
        for(const fn of port.onMessage.listeners)fn({_raf_id:request._raf_id,ok:true,result});});
    },disconnect(){for(const fn of port.onDisconnect.listeners)fn();}};
    return port;
  },sendMessage:()=>Promise.resolve(),onInstalled:event(),onStartup:event(),onMessage:event()};
  const chrome={runtime,storage:{local:{get:async()=>({legacyConsent:true,settingsSchema:'raf/v2'})},
    session:{get:async()=>({}),set:async patch=>{
      if(patch.rafWindowCache)cacheWrites.push(patch.rafWindowCache);
    }}},permissions:{contains:async()=>true},
    windows:{getAll:async()=>[],get:async id=>({id}),onRemoved:event()},
    tabs:{onCreated:event(),onUpdated:event(),onMoved:event(),onAttached:event(),
      onDetached:event(),onRemoved:event(),query:async()=>{
        windowReads++;return [{url:'https://example.org',title:'Example'}];
      }},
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
    await new Promise(resolve=>setImmediate(resolve));
    const initialStarts=starts;
    const initialWrites=cacheWrites.length;
    assert.equal(initialStarts,0);
    const changes=[{status:'loading'},{favIconUrl:'x'},{url:'https://example.org'},
      {status:'complete'},{title:'Example'},{favIconUrl:'y'}];
    for(const change of changes)for(const fn of chrome.tabs.onUpdated.listeners)
      fn(1,change,{windowId:4});
    await advance(500);
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(windowReads,1);
    assert.deepEqual(cacheWrites.slice(initialWrites),[{4:[{url:'https://example.org',title:'Example'}]}]);
    await advance(600000);
    assert.equal(starts,initialStarts);
    const native=payload=>new Promise(resolve=>{
      chrome.runtime.onMessage.listeners[0]({type:'native',payload},{id:'test',url:runtime.getURL('library.html')},resolve);
    });
    dropNext=true;
    const read=await native({op:'status'});
    assert.equal(read.ok,true);
    assert.equal(posts.filter(x=>x==='status').length,2);
    dropNext=true;
    const write=await native({op:'create'});
    assert.equal(write.ok,false);
    assert.equal(posts.filter(x=>x==='create').length,1);
  }finally{
    globalThis.setTimeout=oldSet;globalThis.clearTimeout=oldClear;
    delete globalThis.chrome;
  }
});
