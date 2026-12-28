import test from 'node:test';
import assert from 'node:assert/strict';
import {findSavedTabs,helperTimeMatches,nameMatcher,searchedTabs,searchHelperFolders,splitSiteTerm,tabMatcher} from './search-matching.js';

test('a search shows only matching titles, addresses and notes, in stable order',()=>{
  const otherTabs=Array.from({length:51},(_,index)=>({title:`Tab ${index}`}));
  const matches=[{title:'Bug report'}, {url:'https://example.test/report'},
    {note:'REPORT'}, {blocked_url:'about:report'}];
  const tabs=[...otherTabs,...matches,{title:'Reporting'}];
  assert.deepEqual(searchedTabs(tabs,tabMatcher('report',{whole_word:true})),matches);
  assert.equal(tabs[0],otherTabs[0]);
});

test('saved tab search keeps one newest row per address whose own text matches',async()=>{
  const row=(id,title,url,group='g')=>({id,title,url,group,group_name:'Reading'});
  const pages=[
    {rows:[row('1','Other page','https://a.test/'),row('2','Kitchen recipes','https://b.test/'),
      row('3','Kitchen again','https://b.test/'),row('4','Kitchen tool','javascript:alert(1)')],next_page:1},
    {rows:[row('5','No','https://c.test/kitchen'),row('6','Kitchen file','file:///tmp/kitchen.html')],next_page:2},
    {rows:[row('7','Kitchen later','https://d.test/')],next_page:3},
    {rows:[row('8','Kitchen never read','https://e.test/')],next_page:null}];
  const requests=[];
  const ask=async request=>{requests.push(request);return pages[request.page];};
  const found=await findSavedTabs(ask,'kitchen',10);
  assert.deepEqual(found.map(item=>item.id),['2','5','6','7']);
  assert.deepEqual(requests.map(request=>request.page),[0,1,2]);
  assert.deepEqual(requests[0],{op:'time_list',filter:{query:'kitchen'},page:0});
  requests.length=0;
  assert.deepEqual((await findSavedTabs(ask,'kitchen',1)).map(item=>item.id),['2']);
  assert.equal(requests.length,1);
});

test('several words match in any order and across the tab and its group',()=>{
  const shoes={title:'Erkek koşu AYAKKABISI',url:'https://shop.test/'},group={name:'Decathlon'};
  assert.equal(tabMatcher('ayakkabisi kosu',{})(shoes),true);
  assert.equal(tabMatcher('decathlon kosu',{})(shoes,group),true);
  assert.equal(tabMatcher('decathlon bisiklet',{})(shoes,group),false);
  assert.equal(tabMatcher('kosu ayakkabisi',{case_sensitive:true})(shoes),false);
  assert.equal(tabMatcher('AYAKKABISI koşu',{case_sensitive:true})(shoes),true);
  assert.equal(tabMatcher('  ',{})(shoes),true);
  assert.equal(nameMatcher('ayarlar ac')('Aç: Ayarlar'),true);
});

test('palette results need one word of the query in the tab itself',async()=>{
  const ask=async()=>({rows:[{title:'Trail shoes',url:'https://a.test/'},{title:'Tent',url:'https://b.test/'}],next_page:null});
  assert.deepEqual((await findSavedTabs(ask,'decathlon shoes',5)).map(row=>row.title),['Trail shoes']);
});

test('an older helper still finds folders for several words',async()=>{
  const ask=async request=>({ids:request.folder?['in-folder']:[],limited:false});
  assert.deepEqual(await searchHelperFolders(ask,{op:'search',query:'C++ Research'},[{id:'folder',name:'C++ Research'}]),
    {ids:['in-folder'],limited:false});
});

test('a group found only by its name keeps all its tabs',()=>{
  const tabs=[{title:'Kiprun shoes'},{title:'Running socks'}];
  assert.deepEqual(searchedTabs(tabs,tabMatcher('decathlon',{})),tabs);
});

test('helper folder search retains filters, deduplicates matches and reports truncation',async()=>{
  const ids=Array.from({length:500},(_,index)=>String(index));
  const payload={op:'search',query:'Research',whole_word:true,starred:true};
  const requests=[];
  const ask=async request=>{
    requests.push(request);
    return {ids:request.folder?['0','extra']:ids,limited:false};
  };
  const result=await searchHelperFolders(ask,payload,[{id:'folder',name:'C++ Research'}]);
  assert.deepEqual(requests,[payload,{...payload,folder:'folder',query:'',whole_word:false}]);
  assert.deepEqual(result,{ids,limited:true});
});

test('helper timeline includes folder and tab matches in the native order across pages',async()=>{
  const rows=[{group:'a',title:'Other'},{group:'b',title:'Research'},
    {group:'c',title:'Other'},{group:'a',title:'One more'}];
  const request={op:'time_list',sort:'oldest',filter:{groups:['a','b','c'],query:'Research',site:'example.test'}};
  const groups=[{id:'a',folder:'folder'},{id:'b'},{id:'c'}];
  const ask=async input=>{
    assert.deepEqual(input.filter,{...request.filter,query:''});
    return {rows:rows.slice(input.page*2,input.page*2+2),next_page:input.page===0?1:null};
  };
  assert.deepEqual(await helperTimeMatches(ask,request,groups,[{id:'folder',name:'Research'}],()=>true),
    [rows[0],rows[1],rows[3]]);
});

test('operators narrow the tabs shown in a group and leave folder lookups to the store',async()=>{
  const tabs=[{title:'Trail shoes',url:'https://shop.test/a'},{title:'Socks',url:'https://shop.test/b'}];
  const group={name:'Decathlon',note:'Order',folderName:'Sport'};
  const shown=query=>searchedTabs(tabs,tabMatcher(query,{}),group).map(tab=>tab.title);
  assert.deepEqual(shown('decathlon -socks'),['Trail shoes']);
  assert.deepEqual(shown('group:sport title:socks'),['Socks']);
  assert.deepEqual(shown('group:sport'),['Trail shoes','Socks']);
  assert.equal(tabMatcher('site:shop.test',{})({url:'not an address'}),false);

  const requests=[], ask=async request=>{requests.push(request);return {ids:['a'],limited:false,operators:true};};
  const folders=[{id:'folder',name:'-socks'}];
  await searchHelperFolders(ask,{op:'search',query:'shoes -socks'},folders);
  assert.equal(requests.length,1);
  assert.equal(await helperTimeMatches(ask,{filter:{query:'shoes -socks',groups:[]}},[],folders,()=>true),null);
});

test('only a single positive site term becomes the site filter',()=>{
  assert.deepEqual(splitSiteTerm('site:"Example.test" bread'),{site:'example.test',query:'bread'});
  assert.deepEqual(splitSiteTerm('bread -site:a.test site:b.test'),{site:'b.test',query:'bread -site:a.test'});
  for(const query of ['site:a.test site:b.test','"see site:a.test"','-site:a.test','bread'])
    assert.deepEqual(splitSiteTerm(query),{site:null,query});
});
