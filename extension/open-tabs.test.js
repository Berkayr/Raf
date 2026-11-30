import test from 'node:test';
import assert from 'node:assert/strict';
import {agentTabs,saveOrCloseAgentTabs} from './open-tabs.js';

test('agent tabs match group names case-insensitively and include blank tabs only when eligible', () => {
  const windows=[{id:1,tabs:[
    {id:1,groupTitle:'cOdEx',url:'https://example.test'},
    {id:2,url:'about:blank'},
    {id:3,url:'https://example.test',pinned:true},
    {id:4,url:'https://example.test',audible:true},
    {id:5,groupTitle:'Other',url:'https://example.test'}
  ]}];
  assert.deepEqual(agentTabs(windows,['Codex']).map(w=>w.tabs.map(t=>t.id)),[[1,2]]);
  assert.deepEqual(agentTabs(windows,[]).map(w=>w.tabs.map(t=>t.id)),[[2]]);
});

test('blank agent tabs close without being saved', async () => {
  const saved=[],closed=[];
  await saveOrCloseAgentTabs([
    {id:1,url:'about:blank',windowId:1}, {id:2,url:'',windowId:1}, {id:3,url:'https://fixture.test',windowId:1},
    {id:4,url:'https://fixture.test/b',windowId:1}, {id:5,url:'https://fixture.test/c',windowId:2}
  ],async tabs=>saved.push(tabs.map(tab=>tab.id)),async tab=>closed.push(tab.id));
  assert.deepEqual(saved,[[3,4],[5]]);
  assert.deepEqual(closed,[1,2]);
});
