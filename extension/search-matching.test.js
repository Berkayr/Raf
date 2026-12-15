import test from 'node:test';
import assert from 'node:assert/strict';
import {helperTimeMatches,searchedTabs,searchHelperFolders,searchMatcher} from './search-matching.js';

test('a search shows only matching titles, addresses and notes, in stable order',()=>{
  const otherTabs=Array.from({length:51},(_,index)=>({title:`Tab ${index}`}));
  const matches=[{title:'Bug report'}, {url:'https://example.test/report'},
    {note:'REPORT'}, {blocked_url:'about:report'}];
  const tabs=[...otherTabs,...matches,{title:'Reporting'}];
  assert.deepEqual(searchedTabs(tabs,searchMatcher('report',{whole_word:true})),matches);
  assert.equal(tabs[0],otherTabs[0]);
});

test('a group found only by its name keeps all its tabs',()=>{
  const tabs=[{title:'Kiprun shoes'},{title:'Running socks'}];
  assert.deepEqual(searchedTabs(tabs,searchMatcher('decathlon',{})),tabs);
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
