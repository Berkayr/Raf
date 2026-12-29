import test from 'node:test';
import assert from 'node:assert/strict';
import {createLibraryTab,opensInBackground,openTargetWindow,keepFocus,focusFirstOpened} from './tab-opening.js';

function chromeMock(existing=[]){
  const calls=[];let current={id:7,url:'about:blank',active:false};let listener;
  const chrome={tabs:{query:async()=>existing,create:async input=>{calls.push(['create',input]);return current;},
    get:async()=>current,discard:async id=>calls.push(['discard',id]),
    onUpdated:{addListener:fn=>{listener=fn;},removeListener:()=>{listener=null;}},
    update:async(id,p)=>calls.push(['update',id,p])},
    windows:{update:async(id,p)=>calls.push(['window',id,p])}};
  return {chrome,calls,commit:()=>{current={...current,url:'https://a.test'};listener?.(7,{url:current.url},current);}};
}

test('background opening is enabled by default',()=>{
  assert.equal(opensInBackground({}),true);
  assert.equal(opensInBackground({open_in_background:true}),true);
  assert.equal(opensInBackground({open_in_background:false}),false);
  assert.equal(opensInBackground({open_in_background:false},{background:true}),true);
});

test('single left click keeps focus on Raf and does not discard the tab',async()=>{
  const mock=chromeMock();
  await createLibraryTab(mock.chrome,{url:'https://a.test'},{background:false},null,{single:true},{});
  assert.equal(mock.calls[0][0],'create');
  assert.equal(mock.calls[0][1].active,false);
  assert.equal(mock.calls.some(([action])=>action==='discard'||action==='update'||action==='window'),false);
});

test('a container saved by Firefox changes nothing in another browser',async()=>{
  const mock=chromeMock();
  await createLibraryTab(mock.chrome,{url:'https://a.test',container:'firefox-container-2'},{},null,{single:true},{});
  assert.deepEqual(mock.calls,[['create',{url:'https://a.test',active:false,pinned:false}]]);
});

test('a single left click focuses an existing match even when new tabs open in the background',async()=>{
  const open=[{id:3,windowId:2,url:'https://a.test'}];
  const background=chromeMock(open);
  const result=await createLibraryTab(background.chrome,{url:'https://a.test'},{},null,{single:true},{});
  assert.equal(result.id,3);
  assert.deepEqual(background.calls,[['window',2,{focused:true}],['update',3,{active:true}]]);
  const foreground=chromeMock(open);
  await createLibraryTab(foreground.chrome,{url:'https://a.test'},{},null,{single:true},{open_in_background:false});
  assert.deepEqual(foreground.calls,[['window',2,{focused:true}],['update',3,{active:true}]]);
});

test('bulk opening never focuses a tab',async()=>{
  for(const settings of [{},{open_in_background:false}]){
    const mock=chromeMock([{id:3,windowId:2,url:'https://a.test'}]);
    for(const url of ['https://a.test','https://b.test']){
      const pending=createLibraryTab(mock.chrome,{url},{},null,{single:false,discard:false},settings);
      await pending;
    }
    assert.ok(mock.calls.every(([action,input])=>action==='create'?input.active===false:false));
    assert.equal(mock.calls.length,1);
  }
});

test('background windows open unfocused with an API fallback',async()=>{
  const calls=[];
  const ok={windows:{create:async input=>{calls.push(input);return {id:5};}}};
  assert.equal((await openTargetWindow(ok,true)).id,5);
  assert.deepEqual(calls,[{focused:false}]);
  const fallback=[];
  const legacy={windows:{create:async input=>{fallback.push(input);
    if('focused' in input)throw Error('focused unsupported');return {id:6};}}};
  assert.equal((await openTargetWindow(legacy,true)).id,6);
  assert.deepEqual(fallback,[{focused:false},{}]);
  const foreground=[];
  await openTargetWindow({windows:{create:async input=>{foreground.push(input);return {id:1};}}},false);
  assert.equal('focused' in foreground[0],false);
});

test('focus returns to Raf and sidebars require no tab',async()=>{
  const mock=chromeMock();
  assert.equal(await keepFocus(mock.chrome,{id:9,windowId:4}),true);
  assert.deepEqual(mock.calls,[['window',4,{focused:true}],['update',9,{active:true}]]);
  assert.equal(await keepFocus(mock.chrome,undefined),false);
});

test('foreground bulk open focuses the first opened tab, background keeps focus', async () => {
  const calls=[];
  const chrome={windows:{update:async(id,info)=>calls.push(['window',id,info])},
    tabs:{update:async(id,info)=>calls.push(['tab',id,info])}};
  const opened=[undefined,{id:7,windowId:2},{id:8,windowId:2}];
  await focusFirstOpened(chrome,opened,true);
  assert.deepEqual(calls,[]);
  await focusFirstOpened(chrome,opened,false);
  assert.deepEqual(calls,[['window',2,{focused:true}],['tab',7,{active:true}]]);
  await focusFirstOpened(chrome,[],false);
  assert.equal(calls.length,2);
});

test('restoring keeps the saved pinned state; unpinned and legacy tabs open normally',async()=>{
  const created=async tab=>{
    const mock=chromeMock();
    await createLibraryTab(mock.chrome,tab,{},null,{single:true,discard:false},{});
    return mock.calls.find(([action])=>action==='create')[1].pinned;
  };
  assert.equal(await created({url:'https://a.test',pinned:true}),true);
  assert.equal(await created({url:'https://a.test',pinned:false}),false);
  assert.equal(await created({url:'https://a.test'}),false);
  // The "Pinned" opening target still pins everything, as before.
  const mock=chromeMock();
  await createLibraryTab(mock.chrome,{url:'https://a.test',pinned:false},{},null,{single:true,discard:false,target:'pinned'},{});
  assert.equal(mock.calls[0][1].pinned,true);
});

test('bulk opening reports a reused tab so the receipt does not count it as new',async()=>{
  const mock=chromeMock([{id:3,windowId:2,url:'https://a.test'}]);
  const reused=[];
  for(const url of ['https://a.test','https://b.test']){
    await createLibraryTab(mock.chrome,{url},{},null,{single:false,discard:false,onExisting:()=>reused.push(url)},{});
  }
  assert.deepEqual(reused,['https://a.test']);
  assert.deepEqual(mock.calls.filter(([action])=>action==='create').map(([,input])=>input.url),['https://b.test']);
});
