import test from 'node:test';
import assert from 'node:assert/strict';

const event=()=>({listener:null,addListener(listener){this.listener=listener;}});

function backgroundApi(){
  const opened=[], queries=[], posts=[], notices=[];
  const data={settingsSchema:'raf/v2'};
  const events={installed:event(),message:event(),alarm:event(),action:event(),created:event(),updated:event()};
  let granted=false;
  const storage={async get(){return {...data};},async set(patch){Object.assign(data,patch);}};
  const runtime={id:'raf',getURL:path=>'chrome-extension://raf/'+path,onInstalled:events.installed,
    onMessage:events.message,onStartup:event(),sendMessage:async value=>{notices.push(value);},
    connectNative(){
      const port={onMessage:event(),onDisconnect:event(),disconnect(){}};
      port.postMessage=request=>{
        posts.push(request);
        const result={status:{host:'helper'},read_settings:{autosave_minutes:15},
          save_snapshot:{saved:true}}[request.op];
        queueMicrotask(()=>port.onMessage.listener({ok:true,result,_raf_id:request._raf_id}));
      };
      return port;
    }};
  const normal={id:1,incognito:false}, privateWindow={id:2,incognito:true};
  const privateTab={incognito:true,get url(){throw Error('private URL read');}};
  const tab={id:1,windowId:1,url:'https://fixture.test',title:'Fixture'};
  const api={runtime,storage:{local:storage},i18n:{getUILanguage:()=> 'en'},
    permissions:{contains:async()=>granted},
    windows:{getAll:async options=>{assert.ok(!options?.populate);queries.push('windows');return [normal,privateWindow];},
      get:async id=>id===1?normal:privateWindow,getCurrent:async()=>normal,update:async()=>{},onRemoved:event()},
    tabs:{onCreated:events.created,onUpdated:events.updated,onMoved:event(),onAttached:event(),onDetached:event(),
      onRemoved:event(),query:async({windowId})=>{assert.equal(windowId,1);queries.push('tabs');return [privateTab,tab];},
      create:async options=>{opened.push(options);return {id:10,windowId:1};},update:async()=>({id:10,windowId:1})},
    action:{onClicked:events.action,setBadgeText:async()=>{},setBadgeBackgroundColor:async()=>{},setTitle:async()=>{}},
    commands:{onCommand:event()},contextMenus:{onClicked:event(),removeAll:async()=>{},create:()=>{}},
    alarms:{onAlarm:events.alarm,clear:async()=>{},create:async()=>{}},
    omnibox:{onInputChanged:event(),onInputEntered:event()},notifications:{onButtonClicked:event(),create:async()=>{}}
  };
  const sender={id:runtime.id,url:runtime.getURL('library.html')};
  const send=request=>new Promise(resolve=>events.message.listener(request,sender,resolve));
  return {api,data,events,opened,queries,posts,notices,sender,send,grant(){granted=true;}};
}

test('dispatcher blocks tab reads before consent, protects sender, and tracks only normal windows after consent', async()=>{
  const mock=backgroundApi();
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
    await events.alarm.listener({name:'autosave'});
    assert.deepEqual(queries,[]);
    await send({type:'set-consent',snapshots:true});
    await events.alarm.listener({name:'autosave'});
    assert.deepEqual(queries,['windows','tabs','windows','tabs']);
    assert.deepEqual(posts.find(request=>request.op==='save_snapshot').windows,
      [{tabs:[{url:'https://fixture.test',title:'Fixture'}]}]);
    assert.deepEqual(mock.notices,[{type:'changed'}]);
    await send({type:'set-consent',snapshots:null});
    await events.alarm.listener({name:'autosave'});
    assert.equal(queries.length,4);
    assert.equal(posts.filter(request=>request.op==='save_snapshot').length,1);
  } finally {
    delete globalThis.chrome;
  }
});
