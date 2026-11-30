import test from 'node:test';
import assert from 'node:assert/strict';
import {createLibraryTab} from './tab-opening.js';
import {requireOpenTabs,toggleGroupList,sortGroups,prepareSavedGroups,hasTabs} from './core.js';

function chromeMock(){
  const calls=[];let current={id:7,url:'about:blank',active:false};let listener;
  const chrome={tabs:{query:async()=>[],create:async input=>{calls.push(['create',input]);return current;},
    get:async()=>current,discard:async id=>calls.push(['discard',id]),
    onUpdated:{addListener:fn=>{listener=fn;},removeListener:()=>{listener=null;}},
    update:async(id,p)=>calls.push(['update',id,p])},windows:{update:async()=>{}}};
  return {chrome,calls,commit:()=>{current={...current,url:'https://a.test'};listener?.(7,{url:current.url},current);}};
}

test('foreground left click and background middle click retain records',async()=>{
  const left=chromeMock();
  await createLibraryTab(left.chrome,{url:'https://a.test'},{background:false},null,
    {single:true},{discard_tabs:true,open_in_background:false});
  assert.equal(left.calls[0][1].active,true);
  assert.equal(left.calls.some(([action])=>action==='discard'),false);
  const middle=chromeMock();
  await createLibraryTab(middle.chrome,{url:'https://a.test'},{background:true},null,
    {single:true},{discard_tabs:true});
  assert.equal(middle.calls[0][1].active,false);
  assert.equal(middle.calls.some(([action])=>action==='discard'),false);
});

test('bulk opening waits for URL commitment before discarding',async()=>{
  const mock=chromeMock();
  const pending=createLibraryTab(mock.chrome,{url:'https://a.test'},{background:false},null,
    {single:false},{discard_tabs:true});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(mock.calls.some(([action])=>action==='discard'),false);
  mock.commit();await pending;
  assert.equal(mock.calls.some(([action])=>action==='discard'),true);
});

test('empty groups reject opening and title clicks only collapse lists',()=>{
  assert.equal(hasTabs({tab_count:0}),false);
  assert.equal(hasTabs({tab_count:1}),true);
  assert.throws(()=>requireOpenTabs([]),/group is empty/);
  const list={hidden:false},title={dataset:{}},collapsed=new Set(),expanded=new Set();
  toggleGroupList('g',list,title,collapsed,expanded,false);
  assert.equal(list.hidden,true);assert.equal(title.dataset.collapsed,'1');
  toggleGroupList('g',list,title,collapsed,expanded,false);
  assert.equal(list.hidden,false);assert.equal(title.dataset.collapsed,'');
});

test('additional group sort modes',()=>{
  const rows=[
    {id:'a',name:'A',tab_count:1,newest_tab:10,last_opened:'2026-09-29',folder:'z',created:'2026'},
    {id:'b',name:'B',tab_count:3,newest_tab:20,last_opened:'2026-09-30',folder:'a',created:'2026'}];
  for(const mode of ['tab_count','newest_tab','last_opened','folder'])
    assert.equal(sortGroups(rows,mode)[0].id,'b');
});

test('saving keeps the library closed by default',async()=>{
  const calls=[];
  await prepareSavedGroups([{id:'g',summary:'h'}],{},async payload=>calls.push(payload.op),
    async()=>calls.push('library'));
  assert.deepEqual(calls,['write_last_save']);
  await prepareSavedGroups([{id:'g',summary:'h'}],{open_library_after_save:true},
    async payload=>calls.push(payload.op),async()=>calls.push('library'));
  assert.deepEqual(calls.slice(1),['library','write_last_save']);
});

test('serial bulk opening creates tabs in source order even when lookups finish out of order',async()=>{
  const created=[],delays=[30,0,10];let n=0,id=0;
  const chrome={tabs:{query:async()=>{await new Promise(r=>setTimeout(r,delays[n++]));return [];},
    create:async input=>{created.push(input.url);return {id:++id,url:'about:blank',active:false};},
    get:async()=>({url:'about:blank',active:false}),discard:async()=>{},
    onUpdated:{addListener:()=>{},removeListener:()=>{}}}};
  let chain=Promise.resolve();
  const serial=fn=>{const step=chain.then(fn);chain=step.catch(()=>{});return step;};
  const urls=['https://a.test','https://b.test','https://c.test'];
  await Promise.all(urls.map(url=>createLibraryTab(chrome,{url},{},null,{single:false,discard:false,serial},{})));
  assert.deepEqual(created,urls);
});
