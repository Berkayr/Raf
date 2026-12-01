import test from 'node:test';
import assert from 'node:assert/strict';
import {agentTabs,cleanupChoices,saveOrCloseAgentTabs,updateOpenTabCount,
  DEFAULT_OPEN_TABS_WARNING_THRESHOLD} from './open-tabs.js';

test('open tab count spans windows and warns only above the default threshold', () => {
  const status = {textContent: ''};
  const windows = [{tabs: Array(18).fill({})}, {tabs: Array(12).fill({})}];
  updateOpenTabCount(status, windows, DEFAULT_OPEN_TABS_WARNING_THRESHOLD);
  assert.equal(status.textContent, 'Open tabs across all windows (30).');
  windows[1].tabs.push({});
  updateOpenTabCount(status, windows, DEFAULT_OPEN_TABS_WARNING_THRESHOLD);
  assert.equal(status.textContent, 'Open tabs across all windows (31). Above your threshold of 30.');
  windows[1].tabs.pop();
  updateOpenTabCount(status, windows, DEFAULT_OPEN_TABS_WARNING_THRESHOLD);
  assert.equal(status.textContent, 'Open tabs across all windows (30).');
});

test('custom thresholds and a disabled warning use the same live count', () => {
  const status = {textContent: ''};
  const windows = [{tabs: [{}, {}]}];
  updateOpenTabCount(status, windows, 1);
  assert.equal(status.textContent, 'Open tabs across all windows (2). Above your threshold of 1.');
  updateOpenTabCount(status, windows, 0);
  assert.equal(status.textContent, 'Open tabs across all windows (2).');
  updateOpenTabCount(status, [], 1);
  assert.equal(status.textContent, 'Open tabs across all windows (0).');
  updateOpenTabCount(status, null, 1);
  assert.equal(status.textContent, '');
});

test('cleanup search includes pending addresses and displays only duplicate extras as choices', () => {
  const keep = {id:1,title:'Reference',url:'https://example.test/current'};
  const extra = {id:2,title:'Loading',pendingUrl:'https://example.test/next'};
  const groups = {
    domains:[{domain:'example.test',tabs:[keep,extra]}],
    duplicates:[{key:'https://example.test/current',keep,extras:[extra]}],
    blank:[{id:3,title:'New tab'}]
  };
  const selected = cleanupChoices(groups,'NEXT','en');
  assert.deepEqual(selected.domains[0].tabs,[extra]);
  assert.deepEqual(selected.duplicates[0].tabs,[extra]);
  assert.equal(selected.duplicates[0].keep,keep);
  assert.deepEqual(selected.blank,[]);
  assert.deepEqual(cleanupChoices(groups,'reference','en').duplicates,[]);
});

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
