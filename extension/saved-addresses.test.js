import test from 'node:test';
import assert from 'node:assert/strict';
import {createSavedAddresses, savedCheck} from './saved-addresses.js';

test('saved addresses read only changed groups and survive one unreadable group',async()=>{
  const documents={a:{tabs:[{url:'https://a.test/',original_url:'https://a.test/?utm_source=x'}]},
    b:{tabs:[{url:'https://b.test/'},{url:'https://a.test/'}]}};
  const reads=[];
  const saved=createSavedAddresses(async({ids})=>{
    reads.push(ids);
    if(ids.includes('broken'))throw Error('unreadable');
    return {documents};
  });
  const a={id:'a',summary:'1'},b={id:'b',summary:'1'};
  assert.deepEqual([...await saved([a,b,{id:'broken',summary:'1'}])],
    [['https://a.test/','a'],['https://a.test/?utm_source=x','a'],['https://b.test/','b']]);
  reads.length=0;
  documents.b={tabs:[]};
  assert.deepEqual([...(await saved([a,{id:'b',summary:'2'}])).values()],['a','a']);
  assert.deepEqual(reads,[['b']]);
  assert.equal((await saved([])).size,0);
});

test('a save skips kept addresses and later copies of its own tabs',()=>{
  const skips=(clean,...urls)=>urls.map(url=>savedCheck(['https://a.test/x'],clean)({url}));
  assert.deepEqual(skips(false,'https://a.test/x','https://a.test/x?utm_source=n','https://a.test/X'),[true,false,false]);
  assert.deepEqual(skips(true,'https://a.test/x?utm_source=n'),[true]);
  const saved=savedCheck([],true);
  assert.deepEqual(['https://b.test/?utm_source=1','https://b.test/?utm_source=2','https://c.test/'].map(url=>saved({url})),[false,true,false]);
});
