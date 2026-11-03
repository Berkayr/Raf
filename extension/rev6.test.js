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

test('tek sol tık önde, orta tık arkada ve kayıt korunarak açılır',async()=>{
  const left=chromeMock();
  await createLibraryTab(left.chrome,{adres:'https://a.test'},{background:false},null,
    {single:true},{uyuyan_ac:true,arka_planda_ac:false});
  assert.equal(left.calls[0][1].active,true);
  assert.equal(left.calls.some(([action])=>action==='discard'),false);
  const middle=chromeMock();
  await createLibraryTab(middle.chrome,{adres:'https://a.test'},{background:true},null,
    {single:true},{uyuyan_ac:true});
  assert.equal(middle.calls[0][1].active,false);
  assert.equal(middle.calls.some(([action])=>action==='discard'),false);
});

test('toplu açılışta adres yerleşmeden uyutulmaz',async()=>{
  const mock=chromeMock();
  const pending=createLibraryTab(mock.chrome,{adres:'https://a.test'},{background:false},null,
    {single:false},{uyuyan_ac:true});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(mock.calls.some(([action])=>action==='discard'),false);
  mock.commit();await pending;
  assert.equal(mock.calls.some(([action])=>action==='discard'),true);
});

test('boş grup açma reddedilir ve başlık yalnız listeyi katlar',()=>{
  assert.equal(hasTabs({sekme_sayisi:0}),false);
  assert.equal(hasTabs({sekme_sayisi:1}),true);
  assert.throws(()=>requireOpenTabs([]),/boş/);
  const list={hidden:false},title={dataset:{}},collapsed=new Set(),expanded=new Set();
  toggleGroupList('g',list,title,collapsed,expanded,false);
  assert.equal(list.hidden,true);assert.equal(title.dataset.collapsed,'1');
  toggleGroupList('g',list,title,collapsed,expanded,false);
  assert.equal(list.hidden,false);assert.equal(title.dataset.collapsed,'');
});

test('yeni grup sıralamaları',()=>{
  const rows=[
    {id:'a',ad:'A',sekme_sayisi:1,en_yeni_sekme:10,son_acilis:'2026-09-29',klasor:'z',olusturma:'2026'},
    {id:'b',ad:'B',sekme_sayisi:3,en_yeni_sekme:20,son_acilis:'2026-09-30',klasor:'a',olusturma:'2026'}];
  for(const mode of ['tab_count','newest_tab','last_opened','folder'])
    assert.equal(sortGroups(rows,mode)[0].id,'b');
});

test('kaydetme varsayılan olarak kütüphane sekmesi açmaz',async()=>{
  const calls=[];
  await prepareSavedGroups([{id:'g',ozet:'h'}],{},async payload=>calls.push(payload.islem),
    async()=>calls.push('library'));
  assert.deepEqual(calls,['son_kayit_yaz']);
  await prepareSavedGroups([{id:'g',ozet:'h'}],{kaydedince_kutuphane_ac:true},
    async payload=>calls.push(payload.islem),async()=>calls.push('library'));
  assert.deepEqual(calls.slice(1),['son_kayit_yaz','library']);
});
