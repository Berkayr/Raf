import test from 'node:test';
import assert from 'node:assert/strict';
import {createLibraryTab,opensInBackground,openTargetWindow,keepFocus} from './tab-opening.js';

function chromeMock(existing=[]){
  const calls=[];let current={id:7,url:'about:blank',active:false};let listener;
  const chrome={tabs:{query:async()=>existing,create:async input=>{calls.push(['create',input]);return current;},
    get:async()=>current,discard:async id=>calls.push(['discard',id]),
    onUpdated:{addListener:fn=>{listener=fn;},removeListener:()=>{listener=null;}},
    update:async(id,p)=>calls.push(['update',id,p])},
    windows:{update:async(id,p)=>calls.push(['window',id,p])}};
  return {chrome,calls,commit:()=>{current={...current,url:'https://a.test'};listener?.(7,{url:current.url},current);}};
}

test('arka plan varsayılan: ayar yoksa veya true ise sekme arka planda açılır',()=>{
  assert.equal(opensInBackground({}),true);
  assert.equal(opensInBackground({arka_planda_ac:true}),true);
  assert.equal(opensInBackground({arka_planda_ac:false}),false);
  assert.equal(opensInBackground({arka_planda_ac:false},{background:true}),true);
});

test('tek sol tık varsayılan ayarda odağı Raf’ta bırakır ve sekmeyi uyutmaz',async()=>{
  const mock=chromeMock();
  await createLibraryTab(mock.chrome,{adres:'https://a.test'},{background:false},null,{single:true},{});
  assert.equal(mock.calls[0][0],'create');
  assert.equal(mock.calls[0][1].active,false);
  assert.equal(mock.calls.some(([action])=>action==='discard'||action==='update'||action==='window'),false);
});

test('zaten açık sekme arka plan modunda odaklanmaz, ön plan modunda odaklanır',async()=>{
  const open=[{id:3,windowId:2,url:'https://a.test'}];
  const background=chromeMock(open);
  const result=await createLibraryTab(background.chrome,{adres:'https://a.test'},{},null,{single:true},{});
  assert.equal(result.id,3);
  assert.deepEqual(background.calls,[]);
  const foreground=chromeMock(open);
  await createLibraryTab(foreground.chrome,{adres:'https://a.test'},{},null,{single:true},{arka_planda_ac:false});
  assert.deepEqual(foreground.calls,[['window',2,{focused:true}],['update',3,{active:true}]]);
});

test('toplu açılış ayardan bağımsız olarak hiçbir sekmeyi öne getirmez',async()=>{
  for(const settings of [{},{arka_planda_ac:false}]){
    const mock=chromeMock([{id:3,windowId:2,url:'https://a.test'}]);
    for(const adres of ['https://a.test','https://b.test']){
      const pending=createLibraryTab(mock.chrome,{adres},{},null,{single:false,discard:false},settings);
      await pending;
    }
    assert.ok(mock.calls.every(([action,input])=>action==='create'?input.active===false:false));
    assert.equal(mock.calls.length,1);
  }
});

test('yeni pencere arka plan modunda odaksız açılır; desteklenmezse normal açılır',async()=>{
  const calls=[];
  const ok={windows:{create:async input=>{calls.push(input);return {id:5};}}};
  assert.equal((await openTargetWindow(ok,{incognito:false},true)).id,5);
  assert.equal(calls[0].focused,false);
  const fallback=[];
  const legacy={windows:{create:async input=>{fallback.push(input);
    if('focused' in input)throw Error('focused unsupported');return {id:6};}}};
  assert.equal((await openTargetWindow(legacy,{incognito:true},true)).id,6);
  assert.deepEqual(fallback.map(input=>'focused' in input),[true,false]);
  assert.equal(fallback[1].incognito,true);
  const foreground=[];
  await openTargetWindow({windows:{create:async input=>{foreground.push(input);return {id:1};}}},{},false);
  assert.equal('focused' in foreground[0],false);
});

test('odak Raf sekmesine geri döner; yan panelde (sekme yok) bir şey yapmaz',async()=>{
  const mock=chromeMock();
  assert.equal(await keepFocus(mock.chrome,{id:9,windowId:4}),true);
  assert.deepEqual(mock.calls,[['window',4,{focused:true}],['update',9,{active:true}]]);
  assert.equal(await keepFocus(mock.chrome,undefined),false);
});
