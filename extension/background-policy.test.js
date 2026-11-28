import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {filterOpenTabs} from './open-tabs.js';

const event=()=>({listener:null,addListener(listener){this.listener=listener;}});

function backgroundApi(){
  const opened=[], queries=[], posts=[], notices=[], notifications=[];
  const data={settingsSchema:'raf/v2'};
  const events={installed:event(),message:event(),alarm:event(),action:event(),created:event(),updated:event()};
  let granted=false;
  let windowOpen=true;
  let windowClosed;
  const storage={async get(){return {...data};},async set(patch){Object.assign(data,patch);}};
  const runtime={id:'raf',getURL:path=>'chrome-extension://raf/'+path,onInstalled:events.installed,
    onMessage:events.message,onStartup:event(),sendMessage:async value=>{notices.push(value);},
    connectNative(){
      const port={onMessage:event(),onDisconnect:event(),disconnect(){}};
      port.postMessage=request=>{
        posts.push(request);
        const result={status:{host:'helper'},read_settings:{autosave_minutes:15,open_target:'incognito'},
          create:{id:'saved',summary:'verified',tab_count:1},save_snapshot:{saved:true},
          list:{groups:[{id:'g',name:`Q&A <"docs">'new'`}]}}[request.op];
        queueMicrotask(()=>port.onMessage.listener({ok:true,result,_raf_id:request._raf_id}));
      };
      return port;
    }};
  const normal={id:1,incognito:false}, privateWindow={id:2,incognito:true};
  const privateTab={incognito:true,get url(){throw Error('private URL read');}};
  const tab={id:1,windowId:1,url:'https://fixture.test',title:'Fixture'};
  const api={runtime,storage:{local:storage},i18n:{getUILanguage:()=> 'en'},
    permissions:{contains:async()=>granted},
    windows:{getAll:async options=>{
      assert.ok(!options?.populate);queries.push('windows');return windowOpen?[normal,privateWindow]:[privateWindow];
    },get:async id=>{
      if(id===1&&!windowOpen)throw Error('Window closed');
      return id===1?normal:privateWindow;
    },getCurrent:async()=>normal,update:async()=>{},onRemoved:event()},
    tabs:{onCreated:events.created,onUpdated:events.updated,onMoved:event(),onAttached:event(),onDetached:event(),
      onRemoved:event(),query:async({windowId})=>{
        assert.equal(windowId,1);queries.push('tabs');return windowOpen?[privateTab,tab]:[];
      },get:async()=>tab,remove:async()=>{windowOpen=false;windowClosed=api.windows.onRemoved.listener(1);},
      create:async options=>{opened.push(options);return {id:10,windowId:1};},update:async()=>({id:10,windowId:1})},
    action:{onClicked:events.action,setBadgeText:async()=>{},setBadgeBackgroundColor:async()=>{},setTitle:async()=>{}},
    commands:{onCommand:event()},contextMenus:{onClicked:event(),removeAll:async()=>{},create:()=>{}},
    alarms:{onAlarm:events.alarm,clear:async()=>{},create:async()=>{}},
    omnibox:{onInputChanged:event(),onInputEntered:event()},
    notifications:{onButtonClicked:event(),create:async(id,notification)=>notifications.push(notification.message)}
  };
  const sender={id:runtime.id,url:runtime.getURL('library.html')};
  const send=request=>new Promise(resolve=>events.message.listener(request,sender,resolve));
  return {api,data,events,opened,queries,posts,notices,notifications,sender,send,grant(){granted=true;},
    setWindowOpen(open){windowOpen=open;},waitForClose:()=>windowClosed};
}

test('dispatcher blocks tab reads before consent, protects sender, and tracks only normal windows after consent', async()=>{
  const mock=backgroundApi();
  const fetch=globalThis.fetch;
  const english=readFileSync(new URL('./_locales/en/messages.json',import.meta.url),'utf8');
  globalThis.fetch=async url=>{
    assert.equal(url,mock.api.runtime.getURL('_locales/en/messages.json'));
    return new Response(english);
  };
  globalThis.chrome=mock.api;
  try{
    await import('./background.js');
    const {events,opened,queries,posts,sender,send}=mock;
    const install=events.installed.listener({reason:'install'});
    const reading=send({type:'storage-state'});
    await install;
    assert.equal((await reading).result.storageMode,'browser');
    assert.deepEqual(opened,[{url:sender.url,active:true}]);
    events.created.listener({windowId:1,get url(){throw Error('read before consent');}});
    events.updated.listener(1,{url:'redacted'},{windowId:1});
    await events.alarm.listener({name:'autosave'});
    await send({type:'save-all'});
    await send({type:'save-window',windowId:1});
    assert.equal((await send({type:'list-open-tabs'})).result,null);
    assert.equal((await send({type:'focus-open-tab',tabId:1})).ok,false);
    assert.equal((await send({type:'close-open-tab',tabId:1})).ok,false);
    assert.deepEqual(queries,[]);
    assert.deepEqual(posts,[]);

    const invalid=[{id:'other',url:sender.url},{...sender,url:'https://fixture.test'},
      {...sender,tab:{incognito:true}}];
    for(const entry of invalid){
      assert.equal(events.message.listener({type:'native',payload:{op:'status'}},entry,
        ()=>assert.fail('untrusted sender got a reply')),false);
    }
    assert.equal((await send({type:'native',payload:{op:'constructor'}})).ok,false);
    assert.equal((await send({type:'native',payload:{op:'status',_locale:'en_US-invalid'}})).ok,false);

    assert.equal((await send({type:'set-storage-mode',mode:'helper'})).ok,true);
    const denied=await send({type:'native',payload:{op:'status'}});
    assert.equal(denied.ok,false);
    assert.equal(posts.length,0);
    mock.grant();
    assert.equal((await send({type:'native',payload:{op:'status'}})).result.host,'helper');

    await send({type:'set-consent',snapshots:false});
    assert.equal((await send({type:'storage-state'})).result.permitted,true);
    await checkOpenTabs(mock);
    await events.alarm.listener({name:'autosave'});
    assert.deepEqual(queries,[]);
    await send({type:'set-consent',snapshots:true});
    await events.alarm.listener({name:'autosave'});
    assert.deepEqual(queries,['windows','tabs','windows','tabs']);
    assert.deepEqual(posts.find(request=>request.op==='save_snapshot').windows,
      [{tabs:[{url:'https://fixture.test',title:'Fixture'}]}]);
    assert.deepEqual(mock.notices,[{type:'changed'}]);
    await mock.api.windows.onRemoved.listener(1);
    assert.equal(posts.filter(request=>request.op==='save_snapshot').length,2);
    await send({type:'set-consent',snapshots:null});
    await events.alarm.listener({name:'autosave'});
    assert.equal(queries.length,4);
    assert.equal(posts.filter(request=>request.op==='save_snapshot').length,2);

    const session={};
    mock.api.storage.session={
      get:async()=>structuredClone(session),
      set:async patch=>Object.assign(session,structuredClone(patch)),
      remove:async key=>{delete session[key];}
    };
    await send({type:'set-consent',snapshots:true});
    assert.deepEqual(session.rafWindowCache,{1:[{url:'https://fixture.test',title:'Fixture'}]});
    mock.setWindowOpen(false);
    await import('./background.js?restarted');
    await mock.api.windows.onRemoved.listener(1);
    assert.equal(posts.filter(request=>request.op==='save_snapshot').length,3);
    assert.deepEqual(posts.filter(request=>request.op==='save_snapshot').at(-1).windows,
      [{tabs:[{url:'https://fixture.test',title:'Fixture'}]}]);
    assert.deepEqual(session.rafWindowCache,{});

    const empty=await send({type:'save-all'});
    assert.deepEqual(empty.result.groups,[]);
    assert.equal(mock.notifications.at(-1),'No tabs were saved.');
    assert.equal((await send({type:'native',payload:{op:'read_settings'}})).result.open_target,'new');
    let suggestions;
    await mock.api.omnibox.onInputChanged.listener('q&a',items=>{suggestions=items;});
    assert.deepEqual(suggestions,[{content:'g',description:'Q&amp;A &lt;&quot;docs&quot;&gt;&apos;new&apos;'}]);

    mock.setWindowOpen(true);
    await send({type:'set-consent',snapshots:true});
    const saved=await send({type:'save-all'});
    await mock.waitForClose();
    assert.equal(saved.result.groups.length,1);
    assert.equal(posts.filter(request=>request.op==='save_snapshot').length,3);
    assert.deepEqual(session.rafWindowCache,{});
    await send({type:'set-consent',snapshots:false});
    assert.equal(session.rafWindowCache,undefined);
  } finally {
    globalThis.fetch=fetch;
    delete globalThis.chrome;
  }
});

async function checkOpenTabs({api,send}) {
  const windows = [
    {id:1,type:'normal'}, {id:3,type:'normal'}, {id:4,type:'normal',incognito:true}, {id:5,type:'popup'}
  ];
  const fixture = (id, windowId, title, url) => ({id,windowId,title,url});
  const duplicate='https://fixture.test/shared';
  const tabs = [
    fixture(10,1,'Ortak Sekme',duplicate),
    fixture(11,1,'Case one','https://fixture.test/same-window'),
    fixture(12,1,'Case two','https://fixture.test/same-window'),
    fixture(30,3,'Another title',duplicate),
    {...fixture(40,4,'Private',duplicate),incognito:true},
    fixture(50,5,'Popup',duplicate)
  ];
  const calls=[];
  const originalWindows={...api.windows}, originalTabs={...api.tabs};
  Object.assign(api.windows,{
    getAll:async options=>{assert.deepEqual(options,{windowTypes:['normal']});return windows;},
    get:async id=>windows.find(window=>window.id===id),
    update:async (...args)=>calls.push(['window',...args])
  });
  Object.assign(api.tabs,{
    query:async ({windowId})=>{
      assert.ok([1,3].includes(windowId));
      return tabs.filter(tab=>tab.windowId===windowId);
    },
    get:async id=>tabs.find(tab=>tab.id===id),
    update:async (...args)=>calls.push(['tab',...args]),
    remove:async id=>calls.push(['remove',id])
  });
  try {
    const {result}=await send({type:'list-open-tabs'});
    assert.deepEqual(result.map(window=>window.id),[1,3]);
    const titleMatch=filterOpenTabs(result,'  ORTAK  ','tr');
    assert.deepEqual(titleMatch.map(window=>window.tabs.map(tab=>[tab.id,tab.duplicate])),[[[10,true]]]);
    const addressMatch=filterOpenTabs(result,'FIXTURE.TEST/SHARED','en');
    assert.deepEqual(addressMatch.map(window=>window.tabs.map(tab=>[tab.id,tab.duplicate])),
      [[[10,true]],[[30,true]]]);
    const sameWindow=filterOpenTabs(result,'same-window','en');
    assert.deepEqual(sameWindow.flatMap(window=>window.tabs.map(tab=>tab.duplicate)),[false,false]);
    assert.deepEqual(filterOpenTabs(result,'absent','en'),[]);
    assert.equal((await send({type:'focus-open-tab',tabId:30})).ok,true);
    assert.equal((await send({type:'close-open-tab',tabId:10})).ok,true);
    assert.equal((await send({type:'focus-open-tab',tabId:40})).ok,false);
    assert.equal((await send({type:'close-open-tab',tabId:50})).ok,false);
    assert.deepEqual(calls,[['window',3,{focused:true}],['tab',30,{active:true}],['remove',10]]);
  } finally {
    Object.assign(api.windows,originalWindows);
    Object.assign(api.tabs,originalTabs);
  }
}
