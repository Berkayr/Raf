import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {filterOpenTabs} from './open-tabs.js';

const event=()=>({listener:null,addListener(listener){this.listener=listener;}});

function backgroundApi(handleNative = () => undefined){
  const opened=[], queries=[], posts=[], notices=[], notifications=[];
  const data={settingsSchema:'raf/v2'};
  const events={installed:event(),startup:event(),message:event(),alarm:event(),action:event(),created:event(),updated:event()};
  let granted=false;
  let windowOpen=true;
  let windowClosed;
  const storage={async get(){return {...data};},async set(patch){Object.assign(data,patch);}};
  const runtime={id:'raf',getURL:path=>'chrome-extension://raf/'+path,onInstalled:events.installed,
    onMessage:events.message,onStartup:events.startup,sendMessage:async value=>{notices.push(value);},
    connectNative(){
      const port={onMessage:event(),onDisconnect:event(),disconnect(){}};
      port.postMessage=request=>{
        posts.push(request);
        const result=handleNative(request) ?? {status:{host:'helper'},read_settings:{autosave_minutes:15,open_target:'incognito'},
          create:{id:'saved',summary:'verified',tab_count:1},save_snapshot:{saved:true},
          list:{groups:[{id:'g',name:`Q&A <"docs">'new'`,tab_count:1}],next_offset:null},
          time_list:{rows:[],next_page:null}}[request.op];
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

test('startup restores future group and tab reminders without duplicating an existing alarm', async t=>{
  const when=Date.now()+86400000, future=new Date(when).toISOString();
  const past=new Date(0).toISOString();
  const documents={
    a:{fields:{snooze_until:future},tabs:[{id:'tab',snooze_until:future},{id:'old',snooze_until:past}]},
    b:{fields:{snooze_until:future},tabs:[{id:'invalid',snooze_until:'invalid'}]}
  };
  const mock=backgroundApi(request=>{
    if(request.op==='list')return request.page===0 ? {groups:[{id:'a'}],next_page:1} :
      {groups:[{id:'b'}],next_page:null};
    if(request.op==='read')return documents[request.id];
  });
  mock.data.storageMode='helper';
  const alarms=new Map([['reminder:a:all',{name:'reminder:a:all',scheduledTime:when}]]);
  const created=[];
  mock.api.alarms.getAll=async()=>[...alarms.values()];
  mock.api.alarms.create=async(name,options)=>{
    created.push([name,options]);
    alarms.set(name,{name,scheduledTime:options.when});
  };
  globalThis.chrome=mock.api;
  t.after(()=>{delete globalThis.chrome;});
  await import('./background.js?startup-reminders');
  await mock.events.startup.listener();
  assert.deepEqual(mock.posts,[]);
  assert.deepEqual([...alarms.keys()].filter(name=>name.startsWith('reminder:')),['reminder:a:all']);
  mock.grant();
  await mock.events.startup.listener();
  await mock.events.startup.listener();
  assert.deepEqual(created.filter(([name])=>name.startsWith('reminder:')),[
    ['reminder:a:tab',{when}],['reminder:b:all',{when}]
  ]);
  assert.deepEqual(mock.notifications,[]);
  assert.equal(mock.posts.some(({op})=>op==='edit'),false);
});

test('dispatcher blocks tab reads before consent, protects sender, and tracks only normal windows after consent', async()=>{
  const mock=backgroundApi();
  const fetch=globalThis.fetch;
  const english=readFileSync(new URL('./_locales/en/messages.json',import.meta.url),'utf8');
  globalThis.fetch=async url=>{
    assert.equal(url,mock.api.runtime.getURL('_locales/en/messages.json'));
    return new Response(english);
  };
  globalThis.chrome=mock.api;
  Object.assign((await import('./platform.js')).api,mock.api);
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
    assert.equal((await send({type:'close-open-tab',tabId:1,url:'https://fixture.test'})).ok,false);
    assert.equal((await send({type:'close-agent-tabs',tabIds:[1]})).ok,false);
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
    assert.deepEqual(suggestions,[{content:'g',description:'Group: Q&amp;A &lt;&quot;docs&quot;&gt;&apos;new&apos;'}]);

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
    const listedTab=result[0].tabs[0];
    const close={type:'close-open-tab',tabId:listedTab.id,url:listedTab.url,pendingUrl:listedTab.pendingUrl};
    tabs[0].pendingUrl='https://fixture.test/loading';
    assert.deepEqual(await send(close),{ok:false,error:'Tab address changed'});
    delete tabs[0].pendingUrl;
    tabs[0].url='https://fixture.test/navigated';
    assert.deepEqual(await send(close),{ok:false,error:'Tab address changed'});
    tabs[0].url=listedTab.url;
    assert.equal((await send(close)).ok,true);
    assert.equal((await send({type:'focus-open-tab',tabId:40})).ok,false);
    assert.equal((await send({...close,tabId:50})).ok,false);
    assert.deepEqual(calls,[['window',3,{focused:true}],['tab',30,{active:true}],['remove',10]]);
  } finally {
    Object.assign(api.windows,originalWindows);
    Object.assign(api.tabs,originalTabs);
  }
}

test('undo after a background restart reopens only tabs the save closed', async t => {
  const tabs = [
    {id:1, windowId:1, url:'https://fixture.test/closed'},
    {id:2, windowId:1, url:'https://fixture.test/old'},
    {id:3, windowId:1, url:'https://fixture.test/pending'}
  ];
  let record;
  const mock=backgroundApi(request=>{
    if(request.op==='write_last_save'){
      const {groups,tabs}=request;
      record=structuredClone({groups,tabs});
      return {};
    }
    if(request.op==='read_last_save')return record;
    if(request.op==='read')return {tabs};
    if(request.op==='move_to_trash')return {file:'trash/group.md'};
  });
  const removed=[];
  mock.api.tabs.query=async()=>tabs;
  mock.api.tabs.get=async id=>id===2 ? {...tabs[1],url:'https://fixture.test/new'} :
    id===3 ? {...tabs[2],pendingUrl:'https://fixture.test/next'} : tabs[0];
  mock.api.tabs.remove=async ids=>removed.push(...ids);
  mock.grant();
  mock.data.storageMode='helper';
  mock.data.consent={version:1,at:'2026-11-30',snapshots:false};
  globalThis.chrome=mock.api;
  Object.assign((await import('./platform.js')).api,mock.api);
  t.after(()=>{delete globalThis.chrome;});
  await import('./background.js?undo-save');
  assert.equal((await mock.send({type:'save-all'})).ok,true);
  assert.deepEqual(removed,[1]);
  assert.deepEqual(record.tabs,[{url:tabs[0].url,opened:false}]);
  await import('./background.js?undo-restarted');
  assert.equal((await mock.send({type:'undo-save'})).ok,true);
  assert.deepEqual(mock.opened.map(tab=>tab.url),[tabs[0].url]);
});

test('a removed tab reminder leaves the group reminder intact', async t => {
  const due='2026-12-01T09:00:00+00:00';
  const doc={fields:{name:'Group',revision:1,snooze_until:due},tabs:[],summary:'current'};
  const mock=backgroundApi(request=>{
    if(request.op==='read')return doc;
    if(request.op==='edit'){Object.assign(doc.fields,request.fields);return {};}
  });
  mock.grant();
  mock.data.storageMode='helper';
  globalThis.chrome=mock.api;
  Object.assign((await import('./platform.js')).api,mock.api);
  t.after(()=>{delete globalThis.chrome;});
  await import('./background.js?reminder');
  await mock.events.alarm.listener({name:'reminder:g:removed',scheduledTime:Date.parse(due)});
  assert.deepEqual(mock.notifications,[]);
  assert.equal(doc.fields.snooze_until,due);
  await mock.events.alarm.listener({name:'reminder:g:all',scheduledTime:Date.parse(due)});
  assert.equal(mock.notifications.length,1);
  assert.equal(doc.fields.snooze_until,null);
});

test('a delivered reminder stays when its date cannot be cleared', async t => {
  const due='2026-12-01T09:00:00+00:00';
  const doc={fields:{name:'Group',revision:1,snooze_until:due},tabs:[{id:'tab',title:'Tab',snooze_until:due}],summary:'current'};
  const mock=backgroundApi(request=>{
    if(request.op==='read')return doc;
    if(request.op==='edit')throw Error('changed elsewhere');
  });
  mock.grant();
  mock.data.storageMode='helper';
  globalThis.chrome=mock.api;
  Object.assign((await import('./platform.js')).api,mock.api);
  t.after(()=>{delete globalThis.chrome;});
  await import('./background.js?undeleted-reminder');
  for(const name of ['reminder:g:all','reminder:g:tab'])
    await mock.events.alarm.listener({name,scheduledTime:Date.parse(due)});
  assert.equal(mock.notifications.length,2);
  assert.ok(mock.notifications.every(message=>!message.includes('changed elsewhere')));
});

test('group reminders use the same site labels as automatically named library cards', async t => {
  const due='2026-12-01T10:00:00.000Z';
  const doc={fields:{name:'Tabs 1',name_source:'automatic',revision:1,snooze_until:due},
    tabs:['www.alpha','beta','alpha','gamma','delta'].map(site=>({url:`https://${site}.test/`})),summary:'current'};
  const mock=backgroundApi(request=>{
    if(request.op==='read')return doc;
    if(request.op==='edit')return {};
  });
  mock.grant();
  mock.data.storageMode='helper';
  const fetch=globalThis.fetch;
  const english=readFileSync(new URL('./_locales/en/messages.json',import.meta.url),'utf8');
  globalThis.fetch=async()=>new Response(english);
  globalThis.chrome=mock.api;
  Object.assign((await import('./platform.js')).api,mock.api);
  t.after(()=>{globalThis.fetch=fetch;delete globalThis.chrome;});
  await import('./background.js?automatic-group-reminder');

  await mock.events.alarm.listener({name:'reminder:g:all',scheduledTime:Date.parse(due)});
  assert.deepEqual(mock.notifications,['Reminder: Alpha, Beta, Gamma']);
});

test('an earlier Snooze alarm preserves the updated group or tab reminder', async t => {
  const due='2026-12-01T10:00:00.000Z';
  const doc={fields:{name:'Group',revision:1,snooze_until:due},
    tabs:[{id:'tab',title:'Saved tab',url:'https://fixture.test/',snooze_until:due}],summary:'current'};
  const mock=backgroundApi(request=>{
    if(request.op==='read')return doc;
    if(request.op==='edit'){
      Object.assign(doc.fields,request.fields);
      if(request.tabs)doc.tabs=request.tabs;
      return {};
    }
  });
  mock.grant();
  mock.data.storageMode='helper';
  globalThis.chrome=mock.api;
  Object.assign((await import('./platform.js')).api,mock.api);
  t.after(()=>{delete globalThis.chrome;});
  await import('./background.js?rescheduled-reminder');

  const scheduledTime=Date.parse(due);
  const alarms=['reminder:g:all','reminder:g:tab'];
  for(const name of alarms)await mock.events.alarm.listener({name,scheduledTime:scheduledTime-3600000});
  assert.deepEqual(mock.notifications,[]);
  assert.equal(doc.fields.snooze_until,due);
  assert.equal(doc.tabs[0].snooze_until,due);

  for(const name of alarms)await mock.events.alarm.listener({name,scheduledTime});
  assert.equal(mock.notifications.length,2);
  assert.equal(doc.fields.snooze_until,null);
  assert.equal(doc.tabs[0].snooze_until,null);

  await mock.events.alarm.listener({name:alarms[0],scheduledTime});
  assert.equal(mock.notifications.length,2);
});

test('a repeating reminder moves to its next round instead of ending', async t => {
  const due=Date.now()-1000, iso=new Date(due).toISOString();
  const doc={fields:{name:'Group',revision:1,snooze_until:iso,snooze_repeat:'weekly'},
    tabs:[{id:'tab',title:'Saved tab',snooze_until:iso,snooze_repeat:'daily'}],summary:'current'};
  let failing=false;
  const mock=backgroundApi(request=>{
    if(request.op==='read')return doc;
    if(request.op==='edit'){
      if(failing)throw Error('changed elsewhere');
      Object.assign(doc.fields,request.fields);
      if(request.tabs)doc.tabs=request.tabs;
      return {};
    }
  });
  mock.grant();
  mock.data.storageMode='helper';
  const created=[];
  mock.api.alarms.create=async(name,options)=>{if(name.startsWith('reminder:'))created.push([name,options.when]);};
  globalThis.chrome=mock.api;
  Object.assign((await import('./platform.js')).api,mock.api);
  t.after(()=>{delete globalThis.chrome;});
  await import('./background.js?repeating-reminder');
  const round=(days,from=due)=>{const next=new Date(from);next.setDate(next.getDate()+days);return next.getTime();};
  for(const name of ['reminder:g:all','reminder:g:tab'])await mock.events.alarm.listener({name,scheduledTime:due});
  assert.equal(mock.notifications.length,2);
  assert.deepEqual(created,[['reminder:g:all',round(7)],['reminder:g:tab',round(1)]]);
  assert.equal(Date.parse(doc.fields.snooze_until),round(7));
  assert.equal(doc.fields.snooze_repeat,'weekly');
  assert.equal(Date.parse(doc.tabs[0].snooze_until),round(1));
  assert.equal(doc.tabs[0].snooze_repeat,'daily');
  // Even when the new date cannot be written, the next round is still announced.
  failing=true;created.length=0;doc.fields.snooze_until=iso;
  await mock.events.alarm.listener({name:'reminder:g:all',scheduledTime:due});
  assert.deepEqual(created,[['reminder:g:all',round(7)]]);
});

test('startup delivers what came due while the browser was closed', async t => {
  const day=86400000, ago=days=>new Date(Date.now()-days*day).toISOString();
  const documents={g:{fields:{snooze_until:ago(30),snooze_repeat:'monthly'},
    tabs:[{id:'missed',snooze_until:ago(2)},{id:'stale',snooze_until:ago(9)}]}};
  const mock=backgroundApi(request=>{
    if(request.op==='list')return {groups:[{id:'g'}],next_page:null};
    if(request.op==='read')return documents[request.id];
  });
  mock.grant();
  mock.data.storageMode='helper';
  const created=[];
  mock.api.alarms.getAll=async()=>[];
  mock.api.alarms.create=async(name,options)=>{if(name.startsWith('reminder:'))created.push([name,options.when]);};
  globalThis.chrome=mock.api;
  Object.assign((await import('./platform.js')).api,mock.api);
  t.after(()=>{delete globalThis.chrome;});
  await import('./background.js?missed-reminders');
  const before=Date.now();
  await mock.events.startup.listener();
  assert.deepEqual(created.map(([name])=>name),['reminder:g:all','reminder:g:missed']);
  assert.ok(created.every(([,when])=>when>=before-1000&&when<=Date.now()));
});

test('a helper that never answers a read is cut off so the next request still gets through', async t => {
  const mock=backgroundApi();
  mock.grant();
  mock.data.storageMode='helper';
  mock.data.consent={version:1,at:'2026-11-30',snapshots:false};
  const ports=[];
  mock.api.runtime.connectNative=()=>{
    const port={onMessage:event(),onDisconnect:event(),posts:[],disconnected:false,
      disconnect(){port.disconnected=true;}};
    // The first helper hangs (for example on a file lock); later ones answer.
    const answers=ports.length>0;
    port.postMessage=request=>{
      port.posts.push(request.op);
      if(answers)queueMicrotask(()=>port.onMessage.listener({ok:true,result:{host:'helper'},_raf_id:request._raf_id}));
    };
    ports.push(port);
    return port;
  };
  globalThis.chrome=mock.api;
  Object.assign((await import('./platform.js')).api,mock.api);
  t.after(()=>{delete globalThis.chrome;});
  await import('./background.js?native-timeout');
  t.mock.timers.enable({apis:['setTimeout']});
  const stuck=mock.send({type:'native',payload:{op:'status',_locale:'en'}});
  for(let i=0;i<50 && !ports[0]?.posts.length;i++)await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(ports[0].posts,['status']);
  t.mock.timers.tick(60000);
  const first=await stuck;
  assert.equal(first.ok,false);
  assert.equal(ports[0].disconnected,true);
  const next=mock.send({type:'native',payload:{op:'status',_locale:'en'}});
  for(let i=0;i<50 && !ports[1]?.posts.length;i++)await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual((await next).result,{host:'helper'});
});

test('a write past its time limit keeps the helper running until it answers', async t => {
  const mock=backgroundApi();
  mock.grant();
  mock.data.storageMode='helper';
  mock.data.consent={version:1,at:'2026-11-30',snapshots:false};
  const ports=[];
  const notices=[];
  mock.api.runtime.sendMessage=async value=>{notices.push(value);};
  mock.api.runtime.connectNative=()=>{
    const port={onMessage:event(),onDisconnect:event(),posts:[],disconnected:false,
      disconnect(){port.disconnected=true;}};
    port.postMessage=request=>port.posts.push(request);
    ports.push(port);
    return port;
  };
  globalThis.chrome=mock.api;
  Object.assign((await import('./platform.js')).api,mock.api);
  t.after(()=>{delete globalThis.chrome;});
  await import('./background.js?write-timeout');
  t.mock.timers.enable({apis:['setTimeout']});
  const slow=mock.send({type:'native',payload:{op:'create',name:'Slow',tabs:[],_locale:'en'}});
  for(let i=0;i<50 && !ports[0]?.posts.length;i++)await new Promise(resolve=>setImmediate(resolve));
  assert.equal(ports[0].posts[0].op,'create');
  t.mock.timers.tick(600000);
  assert.equal((await slow).ok,false);
  t.mock.timers.tick(60000);
  assert.equal(ports[0].disconnected,false,'the helper is not closed while the write may still run');
  ports[0].onMessage.listener({ok:true,result:{id:'late'},_raf_id:ports[0].posts[0]._raf_id});
  assert.ok(notices.some(notice=>notice.type==='changed'));
});
