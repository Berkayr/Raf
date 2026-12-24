import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {storagePolicy, trustedSender, validLocale} from './storage-policy.js';
import {savedUrl, typedUrl, errorQuery,consumeErrorQuery} from './saved-url.js';
import {createLibraryTab} from './tab-opening.js';
import {buildLiveTabs, eligible, saveWindows} from './core.js';
import {LOCALES} from './i18n.js';
import {exportHelper, importHelper, readHelperGroups} from './helper-transfer.js';
import {listedGroups, startupWithGroups} from './group-pages.js';
import {createLocalStore} from './local-store.js';
import {migrateOpenTabsWarningThreshold} from './settings-migration.js';

function storage(initial={}) {
  const state = {...initial};
  return {state, async get() { return structuredClone(state); },
    async set(patch) { Object.assign(state,patch); },
    async remove(key) { delete state[key]; }};
}

test('mode defaults to helper until install is classified, and pending calls see the installed mode', async () => {
  const fresh = storage();
  const policy=storagePolicy(fresh);
  assert.equal((await policy.read()).storageMode,'helper');
  assert.equal((await policy.read()).permitted,false);
  const reading=policy.read();
  const installing=policy.install('install');
  assert.equal((await reading).storageMode,'browser');
  await installing;
  assert.equal((await policy.read()).snapshots,false);
  assert.equal((await policy.read()).openLibraryAfterSaveDefault,true);
  await policy.install('update');
  assert.equal((await policy.read()).permitted,false);

  const legacy = storage();
  const updated=storagePolicy(legacy);
  await updated.install('update');
  assert.equal((await updated.read()).storageMode,'helper');
  assert.equal((await updated.read()).permitted,true);
  assert.equal((await updated.read()).consentNotice,true);
  await legacy.set({storageMode:'browser',consent:null,consentNotice:false});
  await updated.install('update');
  const after=await updated.read();
  assert.equal(after.storageMode,'browser');
  assert.equal(after.permitted,false);
  assert.equal(after.snapshots,false);
  assert.equal(after.openLibraryAfterSaveDefault,undefined);
  assert.equal(after.revoked,true);
});

test('reading during a pending install write waits instead of choosing the helper', async () => {
  const saved=storage();
  const set=saved.set;
  // Promise.withResolvers needs Node 22; the test matrix also runs Node 20.
  const gate={};
  gate.promise=new Promise(resolve=>{gate.resolve=resolve;});
  saved.set=async patch=>{await gate.promise;await set(patch);};
  const policy=storagePolicy(saved);
  const installing=policy.install('install');
  let resolved=false;
  const reading=policy.read().then(status=>{resolved=true;return status;});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(resolved,false);
  gate.resolve();
  await installing;
  assert.equal((await reading).storageMode,'browser');
});

test('private tabs are rejected before touching their address and private windows never save', async () => {
  const privateTab={id:2,incognito:true,get url(){throw Error('private URL read');}};
  const regular={id:1,url:'https://example.test',title:'Regular'};
  assert.equal(eligible(privateTab),false);
  const requests=[], closed=[];
  const result=await saveWindows([{tabs:[privateTab,regular]}, {incognito:true,tabs:[regular]}],
    async request=>{requests.push(request);return {id:'g',summary:'verified'};},
    async ids=>closed.push(ids), {excludedDomains:['private.test']});
  assert.equal(result.groups.length,1);
  assert.deepEqual(requests[0].tabs.map(tab=>tab.url),[regular.url]);
  assert.deepEqual(closed,[[1]]);
  assert.equal((await buildLiveTabs([], [privateTab,regular], async()=>({}))).length,1);
});

test('runtime sender must belong to the extension origin and a supported locale is canonical', () => {
  const runtime={id:'raf',getURL:()=> 'chrome-extension://raf/'};
  for(const sender of [
    {id:'other',url:'chrome-extension://raf/library.html'},
    {id:'raf',url:'https://raf.test'},
    {id:'raf',url:'chrome-extension://raf.evil/library.html'},
    {id:'raf',url:'chrome-extension://raf/library.html',tab:{incognito:true}},
    {id:'raf'}, null
  ]) assert.equal(trustedSender(runtime,sender),false);
  assert.equal(trustedSender(runtime,{id:'raf',url:'chrome-extension://raf/library.html'}),true);
  assert.equal(validLocale('zh-CN',LOCALES),true);
  assert.equal(validLocale('zh_CN',LOCALES),true);
  assert.equal(validLocale('en<script>',LOCALES),false);
  assert.equal(validLocale({toString:()=> 'en'},LOCALES),false);
});

test('only web and explicitly allowed saved file URLs can open', async () => {
  const blocked=['javascript:alert(1)','\njav\tascript:alert(1)','data:text/html,hi','about:blank',
    'blob:https://example.test/a','ftp://example.test','//example.test','chrome://settings','https://'];
  const api={tabs:{query:async()=>{throw Error('queried');},create:async()=>{throw Error('opened');}}};
  for(const url of blocked){
    assert.equal(savedUrl(url,true),null);
    await assert.rejects(createLibraryTab(api,{url},{},null));
  }
  assert.equal(savedUrl('file:///tmp/report.txt'),null);
  assert.equal(savedUrl('file:///tmp/report.txt',true),'file:///tmp/report.txt');
  assert.equal(savedUrl('https://example.test',''), 'https://example.test');
  const created=[];
  api.tabs.create=async input=>{created.push(input);return {id:3};};
  await createLibraryTab(api,{url:'https://example.test'},{},null,{single:true,matchExisting:false});
  assert.equal(created.length,1);
});

test('the error query is capped and written to the existing alert as text', () => {
  const hostile='<img src=x onerror=alert(1)>'+ 'x'.repeat(500);
  const read=errorQuery('?error='+encodeURIComponent(hostile));
  assert.equal(read,hostile.slice(0,500));
  const library=readFileSync(new URL('./library.js',import.meta.url),'utf8');
  assert.match(library,/const openingError=consumeErrorQuery\(location,history\)/);
  assert.doesNotMatch(library,/innerHTML[^\n]*[nN]otice/);
  let cleaned;
  const location={search:'?error=x&keep=1',href:'https://raf.test/library.html?error=x&keep=1'};
  assert.equal(consumeErrorQuery(location,{replaceState:(a,b,url)=>{cleaned=String(url);}}),'x');
  assert.equal(cleaned,'https://raf.test/library.html?keep=1');
});

test('the integration catalog uses the same message keys in all supported languages', () => {
  const catalog=locale=>JSON.parse(readFileSync(new URL(`./_locales/${locale}/messages.json`,import.meta.url)));
  const expected=Object.keys(catalog('en')).sort();
  for(const locale of LOCALES)assert.deepEqual(Object.keys(catalog(locale)).sort(),expected);
});

function memoryStore(){
  const state={};
  return createLocalStore({adapter:{
    load:async()=>state,
    commit:async({puts,deletes})=>{Object.assign(state,puts);for(const key of deletes)delete state[key];}
  }});
}

test('browser export and import preserve a migrated warning threshold and deletion resets it', async () => {
  const source=memoryStore(), destination=memoryStore();
  const legacy=storage({openTabsWarningThreshold:0});
  await migrateOpenTabsWarningThreshold(legacy,source.run);
  assert.deepEqual(legacy.state,{});
  await source.run({op:'create',name:'Library',tabs:[{url:'https://example.test'}]});
  await source.run({op:'save_snapshot',windows:[{tabs:[{url:'https://snapshot.test'}]}]});
  const {files}=await source.run({op:'export_library'});
  await destination.run({op:'import_library',files});
  const imported=await destination.run({op:'startup'});
  assert.equal(imported.total,1);
  assert.equal(imported.settings.open_tabs_warning_threshold,0);
  await source.run({op:'delete_all_data'});
  const deleted=await source.run({op:'startup'});
  assert.equal(deleted.total,0);
  assert.equal(deleted.settings.open_tabs_warning_threshold,undefined);
  assert.deepEqual((await source.run({op:'list_snapshots'})).records,[]);
  assert.deepEqual((await source.run({op:'list_backups'})).backups,[]);
});

test('helper transfer uses existing native operations and remaps parent and group folders', async () => {
  const a=memoryStore(), b=memoryStore();
  const parent=await a.run({op:'create_folder',name:'Parent'});
  const folder=await a.run({op:'create_folder',name:'Child',parent:parent.id});
  await a.run({op:'create',name:'Test',folder:folder.id,tabs:[{url:'https://example.test'}]});
  const {files}=await exportHelper(a.run);
  const result=await importHelper(b.run,files);
  assert.deepEqual(result,{group_count:1,folder_count:2,tab_count:1});
  const current=await b.run({op:'startup'});
  const importedFolder=current.folders.find(item=>item.name==='Child');
  assert.equal(importedFolder.parent,current.folders.find(item=>item.name==='Parent').id);
  assert.equal(current.groups[0].folder,importedFolder.id);
});

test('helper group batches fetch deferred documents without dropping their tabs', async () => {
  const document={fields:{name:'Deferred'},summary:'checked',tabs:[{url:'https://fixture.test'}]};
  const serialized=JSON.stringify(document);
  const result=await readHelperGroups(async request=>{
    if(request.op==='read_many'){
      assert.equal(request.paged,true);
      return {documents:{small:{tabs:[]}},remaining:['deferred']};
    }
    assert.equal(request.id,'deferred');
    assert.equal(request.view,'document');
    if(request.offset===0)return {chunk:serialized.slice(0,20),summary:'checked',next_offset:20};
    assert.equal(request.expected_summary,'checked');
    assert.equal(request.offset,20);
    return {chunk:serialized.slice(20),summary:'checked',next_offset:null};
  },['small','deferred']);
  assert.deepEqual(result,{documents:{small:{tabs:[]},deferred:document}});
});

test('helper export reconstructs Markdown across native response pages', async () => {
  const source=memoryStore();
  const group=await source.run({op:'create',name:'Long group',tabs:Array.from({length:500},(_,i)=>({
    title:'Tab '+i,url:'https://example.test/'+i+'/'+ 'x'.repeat(1000)
  }))});
  const expected=await source.run({op:'export_library'});
  const offsets=[];
  const result=await exportHelper(async request=>{
    if(request.op!=='read')return source.run(request);
    assert.equal(request.view,'markdown');
    const text=expected.files[group.file];
    const {summary}=group;
    const offset=request.offset;
    offsets.push(offset);
    if(offset)assert.equal(request.expected_summary,summary);
    const end=Math.min(offset+250_000,text.length);
    return {chunk:text.slice(offset,end),summary,next_offset:end===text.length?null:end};
  });
  assert.ok(offsets.length>1);
  assert.deepEqual(result,expected);
});

test('listing every group resumes after the last one returned, even from a trimmed page', async () => {
  const ids=['a','b','c','d','e','f','g'];
  const calls=[];
  // A page of 3 that the size limit trims to 2: the old `page` cursor skipped the third group.
  const run=async request=>{
    calls.push(request);
    const start=request.offset ?? request.page*request.size;
    const groups=ids.slice(start,start+Math.min(2,request.size)).map(id=>({id}));
    const end=start+groups.length;
    return {groups,next_page:request.page*request.size+groups.length<ids.length?request.page+1:null,
      next_offset:end<ids.length?end:null};
  };
  const seen=[];
  for await(const {id} of listedGroups(run,3))seen.push(id);
  assert.deepEqual(seen,ids);
  const old=async ({offset,...request})=>{const {next_offset,...rest}=await run(request);return rest;};
  const fallback=[];
  for await(const {id} of listedGroups(old,3))fallback.push(id);
  assert.deepEqual(fallback,['a','b','d','e','g'],'helpers without offset keep the old paging');
});

test('the browser store reports next_offset so a resumed listing sees every group', async () => {
  const store=memoryStore();
  for(let i=0;i<5;i++)await store.run({op:'create',name:'G'+i,tabs:[{title:'t',url:'https://example.test/'+i}]});
  const first=await store.run({op:'list',offset:0,size:2});
  assert.equal(first.groups.length,2);
  assert.equal(first.next_offset,2);
  const seen=[];
  for await(const {name} of listedGroups(request=>store.run(request),2))seen.push(name);
  assert.deepEqual(seen.sort(),['G0','G1','G2','G3','G4']);
});

test('a startup too large for one message fetches its group summaries page by page', async () => {
  const ids=Array.from({length:5},(_,i)=>'g'+i);
  const run=async request=>{
    if(request.op==='startup')return {settings:{},folders:[],groups:[],groups_paged:true,total:ids.length};
    const start=request.offset;
    const groups=ids.slice(start,start+2).map(id=>({id}));
    const end=start+groups.length;
    return {groups,next_offset:end<ids.length?end:null};
  };
  const result=await startupWithGroups(run);
  assert.deepEqual(result.groups.map(group=>group.id),ids);
  assert.equal(result.total,5);
  const small={settings:{},folders:[],groups:[{id:'x'}],total:1};
  assert.equal(await startupWithGroups(async()=>small),small);
});

test('Settings → Storage says open-tab notes are not exported', () => {
  const library=readFileSync(new URL('./library.js',import.meta.url),'utf8');
  assert.match(library,/t\('exportScope'\),'meta'\),text\('p',t\('exportScopePageNotes'\),'meta'\)/);
  const english=JSON.parse(readFileSync(new URL('./_locales/en/messages.json',import.meta.url),'utf8'));
  assert.match(english.exportScopePageNotes.message,/not in the export/);
});

test('a typed address gets https when it has no scheme and refuses what Raf cannot open',()=>{
  assert.equal(typedUrl(' example.com/a?b=1 '),'https://example.com/a?b=1');
  assert.equal(typedUrl('localhost:3000'),'https://localhost:3000/');
  assert.equal(typedUrl('http://example.com'),'http://example.com/');
  for(const value of ['','two words','javascript:alert(1)','mailto:someone@example.com','chrome://settings'])
    assert.equal(typedUrl(value),null,value);
});
