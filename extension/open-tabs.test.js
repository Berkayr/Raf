import test from 'node:test';
import assert from 'node:assert/strict';
import {agentTabs,cleanupChoices,filterOpenTabs,quickCleanupIds,saveOrCloseAgentTabs,updateOpenTabCount,
  DEFAULT_OPEN_TABS_WARNING_THRESHOLD} from './open-tabs.js';
import {groupTabs} from './cleanup.js';

test('quick cleanup leaves one of each exact address and excludes protected or navigating tabs', () => {
  const url = 'https://example.test/article';
  const variant = url + '?utm_source=test';
  const groups = groupTabs([
    {id:1,url,pinned:true,protectionReason:'pinned'},
    {id:2,url},
    {id:3,url:variant},
    {id:4,url:variant},
    {id:5,url:url + '#section'},
    {id:6,url,pendingUrl:'https://example.test/other'},
    {id:7,url:'about:blank'},
    {id:8,url:'about:newtab',active:true,protectionReason:'active'},
    {id:9,url:'about:blank',pendingUrl:url},
    {id:10,url:'https://example.test/other'}
  ]);
  assert.deepEqual(quickCleanupIds(groups),[7,2,4]);
});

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

test('open tab search matches the approved note as well as the title and address', () => {
  const windows = [{id:1,tabs:[
    {id:1,title:'Handbook',url:'https://example.test/guide',note:'İnceleme için açık'},
    {id:2,title:'Reference',url:'https://example.test/appendix'}
  ]}];
  const ids = query => filterOpenTabs(windows,query,'tr').flatMap(window => window.tabs.map(tab => tab.id));
  assert.deepEqual(ids('  İNCELEME  '),[1]);
  assert.deepEqual(ids('reference'),[2]);
  assert.deepEqual(ids('appendix'),[2]);
});

test('the notes filter combines with search and preserves window numbers and duplicate badges', () => {
  const url = 'https://example.test/';
  const windows = [{id:5,tabs:[{id:1,title:'Article',url}]},{id:8,tabs:[
    {id:2,title:'Article',url,note:'Read before the meeting'},
    {id:3,title:'Appendix',url:'https://example.test/appendix',note:'Check the figures'}
  ]}];
  const filters = {withNotesOnly:true};
  const result = filterOpenTabs(windows,'Article','en',filters);
  assert.deepEqual(result,[{id:8,number:2,tabs:[{...windows[1].tabs[0],duplicate:true}]}]);
  assert.deepEqual(filterOpenTabs(windows,'','en',filters)[0].tabs.map(tab => tab.id),[2,3]);
  assert.deepEqual(filterOpenTabs(windows,'unknown','en',filters),[]);
});

test('the agent filter follows the badges and combines with notes and search across windows', () => {
  const url = 'https://example.test/guide';
  const windows = [{id:5,tabs:[
    {id:1,url,title:'Guide',note:'Review'},
    {id:2,url:'about:blank'}
  ]},{id:8,tabs:[
    {id:3,url,title:'Guide',groupTitle:'Research',note:'Review'},
    {id:4,url:'https://example.test/report',title:'Report',groupTitle:'Research'},
    {id:5,url:'https://example.test/audio',groupTitle:'Research',audible:true}
  ]}];
  const onlyIds = new Set(agentTabs(windows,['research']).flatMap(window => window.tabs.map(tab => tab.id)));
  const filtered = filterOpenTabs(windows,'','en',{onlyIds});
  assert.deepEqual(filtered.map(window => window.tabs.map(tab => tab.id)),[[2],[3,4]]);
  assert.deepEqual(filterOpenTabs(windows,'review','en',{withNotesOnly:true,onlyIds}),[
    {id:8,number:2,tabs:[{...windows[1].tabs[0],duplicate:true}]}
  ]);
  assert.deepEqual(filterOpenTabs(windows,'','en',{onlyIds:new Set()}),[]);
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

test('open tab and cleanup searches accept the library operators', () => {
  const tabs = [{id:1,title:'Song mix',url:'https://www.video.test/a',note:'evening'},
    {id:2,title:'Lecture',url:'https://video.test/b',groupTitle:'School work'},
    {id:3,title:'About video.test',url:'https://blog.test/'},
    {id:4,title:'Loading',url:'',pendingUrl:'https://video.test/c'}];
  const ids = query => filterOpenTabs([{id:1,tabs}],query,'en').flatMap(window => window.tabs.map(tab => tab.id));
  assert.deepEqual(ids('site:video.test'),[1,2,4]);
  assert.deepEqual(ids('site:video.test -song'),[2,4]);
  assert.deepEqual(ids('note:evening'),[1]);
  assert.deepEqual(ids('group:"school work"'),[2]);
  const choices = cleanupChoices({domains:[{domain:'video.test',tabs}],duplicates:[],blank:[{id:5,title:'New tab'}]},'site:video.test -lecture','en');
  assert.deepEqual(choices.domains[0].tabs.map(tab => tab.id),[1,4]);
  assert.deepEqual(choices.blank,[]);
});

test('agent tabs match group names case-insensitively and include blank tabs only when eligible', () => {
  const windows=[{id:1,tabs:[
    {id:1,groupTitle:'cOdEx',url:'https://example.test'},
    {id:2,url:'about:blank'},
    {id:3,url:'https://example.test',pinned:true},
    {id:4,url:'https://example.test',audible:true},
    {id:5,groupTitle:'Other',url:'https://example.test'},
    {id:6,url:'about:blank',pendingUrl:'https://example.test'},
    {id:7,url:'about:blank',status:'loading'},
    {id:8,groupTitle:'Codex',url:'https://example.test',status:'loading'}
  ]}];
  assert.deepEqual(agentTabs(windows,['Codex']).map(w=>w.tabs.map(t=>t.id)),[[1,2]]);
  assert.deepEqual(agentTabs(windows,[]).map(w=>w.tabs.map(t=>t.id)),[[2]]);
});

test('blank agent tabs close directly and addressed tabs are saved in one batch by window', async () => {
  const saved=[],closed=[];
  await saveOrCloseAgentTabs([
    {id:1,url:'about:blank',windowId:1}, {id:2,url:'',windowId:1}, {id:3,url:'https://fixture.test',windowId:1},
    {id:4,url:'https://fixture.test/b',windowId:1}, {id:5,url:'https://fixture.test/c',windowId:2}
  ],async windows=>saved.push(windows.map(({id,tabs})=>({id, tabs:tabs.map(tab=>tab.id)}))),async tab=>closed.push(tab.id));
  assert.deepEqual(saved,[[{id:1,tabs:[3,4]},{id:2,tabs:[5]}]]);
  assert.deepEqual(closed,[1,2]);
});

test('blank agent tabs stay open when saving the addressed tabs fails', async () => {
  const closed=[];
  await assert.rejects(saveOrCloseAgentTabs([{id:1,url:'about:blank',windowId:1},{id:2,url:'https://fixture.test',windowId:1}],
    async()=>{throw Error('disk failure');},async tab=>closed.push(tab.id)),/disk failure/);
  assert.deepEqual(closed,[]);
});
