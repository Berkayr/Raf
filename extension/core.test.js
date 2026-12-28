import test from 'node:test';
import assert from 'node:assert/strict';
import {saveWindows, eligible, siteName, openMode, restoreTabs, cleanUrl, ensureLibrary, restoreGroups, undoGroups, reminderTime, dueReminders, nextReminder, reminderRepeat, localDateTime, youtubePlaybackSeconds, tabGroupMeta, buildLiveTabs, reconcileGroupCards, computeStatistics, timeBuckets, openingPlan, tabsToDiscard} from './core.js';

test('playback position is read only on the YouTube watch page at injection time',()=>{
  const video = {querySelector:()=>({currentTime:42})};
  const unreadable = {querySelector:()=>assert.fail('unexpected page read')};
  assert.equal(youtubePlaybackSeconds(new URL('https://www.youtube.com/watch?v=demo'),video),42);
  for(const url of ['https://www.youtube.com/watchlater','https://example.test/watch']){
    assert.equal(youtubePlaybackSeconds(new URL(url),unreadable),0);
  }
});

test('bulk opening confirmation uses the configurable threshold',()=>{
  assert.equal(openingPlan(8,false).confirm,false);
  assert.equal(openingPlan(9,false).confirm,true);
  assert.equal(openingPlan(9,true).confirm,false);
  assert.equal(openingPlan(9,false,{confirm_open:false}).confirm,false);
  assert.equal(openingPlan(4,false,{open_confirmation_threshold:3}).confirm,true);
  assert.equal(openingPlan(9,false).target,'current');
  assert.equal(openingPlan(9,false).discard,true);
  assert.throws(()=>openingPlan(101,false),/At most 100/);
});

test('statistics keep undated imports separate without inventing dates',()=>{
  const now=new Date('2026-09-30T12:00:00Z').getTime();
  const groups=[{id:'g',folder:'Work',starred:true}];
  const docs=[{tabs:[
    {url:'https://a.test/1',added:null,source:'onetab-import',open_count:0},
    {url:'https://a.test/2',added:'2026-09-29T12:00:00Z',open_count:2,last_opened:'2026-09-30T10:00:00Z'}]}];
  const stats=computeStatistics(groups,docs,now);
  assert.equal(stats.undated,1);
  assert.equal(stats.thisWeek,1);
  assert.equal(stats.neverOpened,1);
  assert.deepEqual(stats.sites,[['a.test',2]]);
  assert.equal(timeBuckets(stats,'30d',now).reduce((n,row)=>n+row.saved,0),1);
});

test('refreshing identical data preserves card DOM nodes',()=>{
  const root={children:[],insertBefore(node,anchor){
    const old=this.children.indexOf(node);if(old>=0)this.children.splice(old,1);
    const at=anchor?this.children.indexOf(anchor):-1;
    this.children.splice(at<0?this.children.length:at,0,node);
  }};
  const card=id=>({dataset:{groupId:id},remove(){root.children.splice(root.children.indexOf(this),1);},
    replaceWith(next){root.children.splice(root.children.indexOf(this),1,next);}});
  const groups=[{id:'a'},{id:'b'}];
  reconcileGroupCards(root,groups,new Set(),group=>card(group.id));
  const first=[...root.children];
  reconcileGroupCards(root,groups,new Set(),()=>{throw Error('Card recreated');});
  assert.strictEqual(root.children[0],first[0]);
  assert.strictEqual(root.children[1],first[1]);
  reconcileGroupCards(root,groups,new Set(['b']),group=>card(group.id));
  assert.strictEqual(root.children[0],first[0]);
  assert.notStrictEqual(root.children[1],first[1]);
});

test('tabs whose address is already saved close without another copy',async()=>{
  const written=[],closed=[],checkpoints=[];
  const tabs=[{id:1,url:'https://old.test/'},{id:2,url:'https://new.test/'},{id:3,url:'https://old.test/',pinned:true}];
  const run=windows=>saveWindows(windows,async payload=>{written.push(payload.tabs.map(tab=>tab.url));return{id:'g',summary:'s'};},
    async ids=>{closed.push(ids);},{includePinned:true,isSaved:tab=>tab.url==='https://old.test/',
      checkpoint:(groups,saved)=>checkpoints.push([groups.length,saved.map(tab=>tab.id)])});
  let result=await run([{tabs}]);
  assert.deepEqual([written,closed,result.known],[[['https://new.test/']],[[1,2]],2]);
  // Undo needs the closed tabs even when no group was created.
  result=await run([{tabs:[tabs[0]]}]);
  assert.deepEqual([result.groups.length,result.known,written.length,checkpoints.at(-1)],[0,1,1,[0,[1]]]);
  result=await run([{tabs:[tabs[2]]}]);
  assert.deepEqual([result.savedTabs,closed.length,checkpoints.length],[[],2,2]);
});

test('write failure leaves every window open', async()=>{
  const closed=[]; let count=0;
  const windows=[{tabs:[{id:1,url:'https://a.test'}]},{tabs:[{id:2,url:'https://b.test'}]}];
  await assert.rejects(saveWindows(windows, async()=>{if(++count===2)throw Error('disk');return{id:'x',summary:'ok'};}, ids=>closed.push(ids)),/disk/);
  assert.deepEqual(closed,[]);
});
test('pinned and internal tabs are excluded and writes precede closing',async()=>{
  const events=[];
  const result=await saveWindows([{tabs:[{id:1,url:'https://a.test'},{id:2,url:'https://b.test',pinned:true},{id:3,url:'brave://settings'}]}],
    async()=>{events.push('write');return{id:'x',summary:'ok'};},async ids=>{events.push('close:'+ids.join(','));});
  assert.deepEqual(events,['write','close:1']);assert.equal(result.skipped,2);
});
test('left click removes, middle click retains, locked groups retain tabs',async()=>{
  const tab={id:'t'};let removed=0;
  const create=async()=>({id:99});const remove=async()=>{removed++;};
  await restoreTabs([tab],create,remove,openMode({button:0}));
  await restoreTabs([tab],create,remove,openMode({button:1}));
  await restoreTabs([tab],create,remove,openMode({button:0},true),true);
  assert.equal(removed,1);
});
test('failed tab opening preserves the saved record',async()=>{
  let removed=false;
  await assert.rejects(restoreTabs([{id:'t'}],async()=>{throw Error('closed');},async()=>{removed=true;},openMode({button:0})),/closed/);
  assert.equal(removed,false);
});

test('bulk restore limits concurrency, preserves create order, and reports progress',async()=>{
  const tabs=[0,1,2].map(id=>({id}));
  const calls=[],progress=[];
  const start=Date.now();
  await restoreTabs(tabs,async tab=>{
    calls.push(tab.id);
    await new Promise(resolve=>setTimeout(resolve,45));
    return {id:tab.id+10};
  },async()=>{}, {keep:true},false,{concurrency:3,onProgress:(done,total)=>progress.push([done,total])});
  assert.ok(Date.now()-start<120,'three waits should overlap instead of taking three timeouts');
  assert.deepEqual(calls,[0,1,2]);
  assert.deepEqual(progress,[[1,3],[2,3],[3,3]]);
});

test('library opens before closing the final eligible window tab',async()=>{
  const events=[];
  const windows=[{tabs:[{id:1,url:'https://a.test'}]}];
  const api={tabs:{query:async()=>[],create:async({url})=>{events.push('library:'+url);return{id:2,url};}},windows:{update:async()=>{}}};
  await saveWindows(windows,async()=>{events.push('write');return {id:'g',summary:'hash'};},
    async ids=>events.push('close:'+ids.join(',')),{prepare:()=>ensureLibrary(api,'chrome-extension://raf/library.html')});
  assert.deepEqual(events,['write','library:chrome-extension://raf/library.html','close:1']);
});

test('an existing library tab is focused and retained',async()=>{
  const calls=[];
  const api={tabs:{query:async()=>[{id:9,windowId:3,url:'chrome-extension://raf/library.html'}],
    update:async id=>calls.push('focus:'+id),create:async()=>calls.push('create')},
    windows:{update:async id=>calls.push('window:'+id)}};
  await ensureLibrary(api,'chrome-extension://raf/library.html');
  assert.deepEqual(calls,['window:3','focus:9']);
});

test('failure in a second window rolls back the first and leaves tabs open',async()=>{
  const events=[];let n=0;
  await assert.rejects(saveWindows([{tabs:[{id:1,url:'https://a.test'}]},{tabs:[{id:2,url:'https://b.test'}]}],
    async()=>{if (++n===2)throw Error('disk');return{id:'first',summary:'hash'};},
    async()=>events.push('close'),{rollback:async group=>events.push('trash:'+group.id)}),/incomplete save was rolled back/);
  assert.deepEqual(events,['trash:first']);
});

test('library opening failure rolls back the file and leaves tabs open',async()=>{
  const calls=[];
  await assert.rejects(saveWindows([{tabs:[{id:1,url:'https://a.test'}]}],async()=>({id:'g',summary:'h'}),
    async()=>calls.push('close'),{prepare:async()=>{throw Error('page failed to open');},
      rollback:async()=>calls.push('trash')}),/incomplete save was rolled back/);
  assert.deepEqual(calls,['trash']);
});

test('save requests preserve browser tab group metadata',async()=>{
  let payload;
  const api={tabGroups:{get:async id=>{assert.equal(id,2);return{title:'Research',color:'blue',collapsed:true};}}};
  await saveWindows([{tabs:[{id:7,url:'https://a.test',groupId:2}]}],async p=>{payload=p;return{id:'g',summary:'h'};},async()=>{},
    {system:'windows',tabMeta:tab=>tabGroupMeta(api,tab)});
  assert.deepEqual(payload.tabs[0].tab_group,{name:'Research',color:'blue',collapsed:true});
  assert.equal(payload.tabs[0].source_window,0);
});

test('tracking cleanup preserves the original URL',()=>{
  assert.deepEqual(cleanUrl('https://a.test/?utm_source=x&fbclid=1&q=2',true),
    {url:'https://a.test/?q=2',original_url:'https://a.test/?utm_source=x&fbclid=1&q=2'});
});

test('restore browser groups with their names and colors',async()=>{
  const calls=[];let id=10;
  const api={tabs:{group:async x=>{calls.push(x);return id++;}},tabGroups:{update:async(i,x)=>calls.push([i,x])}};
  await restoreGroups([
    {tab:{tab_group:{name:'Work',color:'blue'}},result:{id:1}},
    {tab:{tab_group:{name:'Work',color:'blue'}},result:{id:2}},
    {tab:{tab_group:{name:'Home',color:'red'}},result:{id:3}}],api,'Other',true);
  assert.deepEqual(calls,[{tabIds:[1,2]},[10,{title:'Work',color:'blue',collapsed:true}],
    {tabIds:[3]},[11,{title:'Home',color:'red',collapsed:true}]]);
});

test('restored groups stay in the window their tabs opened in',async()=>{
  const calls=[],api={tabs:{group:async args=>{calls.push(args);return 1;}},tabGroups:{update:async()=>{}}};
  await restoreGroups([{tab:{},result:{id:1,windowId:7}},{tab:{},result:{id:2,windowId:7}}],api,'Work');
  assert.deepEqual(calls,[{tabIds:[1,2],createProperties:{windowId:7}}]);
});

test('undo trashes groups before reopening tabs',async()=>{
  const calls=[];
  await undoGroups({groups:[{id:'g'}],tabs:[{url:'https://a.test'}]},
    async g=>calls.push('trash:'+g.id),async t=>calls.push('open:'+t.url));
  assert.deepEqual(calls,['trash:g','open:https://a.test']);
});

test('a restored group lists the reminders still ahead for the group and its tabs',()=>{
  const now=Date.parse('2026-12-15T10:00:00Z');
  const doc={fields:{snooze_until:'2026-12-16T09:00:00Z'},tabs:[
    {id:'a',snooze_until:'2026-12-15T09:00:00Z'},{id:'b',snooze_until:'2026-12-20T09:00:00Z'},
    {id:'c'},{snooze_until:'2026-12-20T09:00:00Z'}]};
  assert.deepEqual(dueReminders(doc,now),[
    {tabId:undefined,when:Date.parse('2026-12-16T09:00:00Z')},{tabId:'b',when:Date.parse('2026-12-20T09:00:00Z')}]);
  assert.deepEqual(dueReminders({fields:{snooze_until:null},tabs:[]},now),[]);
});

test('reminders calculate one hour, tomorrow and Monday',()=>{
  const sunday=new Date('2026-10-04T10:00:00Z');
  assert.equal(reminderTime('one_hour',sunday),new Date('2026-10-04T11:00:00Z').getTime());
  assert.equal(new Date(reminderTime('monday_09',sunday)).getUTCDay(),1);
  assert.ok(reminderTime('tomorrow_09',sunday)>sunday.getTime());
});

test('repeating reminders keep the wall clock and the day of the month, and skip missed rounds',()=>{
  const at=(...parts)=>new Date(...parts).getTime();
  const due=at(2026,0,31,9,30);
  assert.equal(nextReminder(due,'daily',due),at(2026,1,1,9,30));
  assert.equal(nextReminder(due,'weekly',due),at(2026,1,7,9,30));
  assert.equal(nextReminder(due,'weekly',at(2026,1,20)),at(2026,1,21,9,30));
  assert.equal(nextReminder(due,'monthly',due),at(2026,1,28,9,30));
  // The stored February date alone would move every later reminder to the 28th.
  const repeat=reminderRepeat('monthly',due);
  assert.equal(repeat,'monthly-31');
  const february=nextReminder(due,repeat,due);
  assert.equal(february,at(2026,1,28,9,30));
  assert.equal(nextReminder(february,repeat,february),at(2026,2,31,9,30));
  assert.equal(reminderRepeat('monthly',at(2026,0,5)),'monthly');
  assert.equal(reminderRepeat('weekly',due),'weekly');
  assert.equal(reminderRepeat('',due),null);
  for(const unknown of [null,undefined,'','yearly'])assert.equal(nextReminder(due,unknown,due),null);
  assert.equal(nextReminder(NaN,'daily',due),null);
});

test('a restored group picks its repeating reminder up at the next round',()=>{
  const day=86400000, now=Date.now();
  const missed=new Date(now-10*day).toISOString();
  const [due,...rest]=dueReminders({fields:{snooze_until:missed,snooze_repeat:'weekly'},tabs:[{id:'a',snooze_until:missed}]},now);
  assert.deepEqual(rest,[]);
  assert.equal(due.when,nextReminder(now-10*day,'weekly',now));
});

test('the date picker value is the same local minute',()=>{
  const when=new Date(2026,11,5,7,4).getTime();
  assert.equal(localDateTime(when),'2026-12-05T07:04');
  assert.equal(reminderTime(localDateTime(when)),when);
});

test('YouTube playback position is added to the saved URL',async()=>{
  let payload;
  await saveWindows([{tabs:[{id:1,url:'https://www.youtube.com/watch?v=abc',groupId:-1}]}],
    async p=>{payload=p;return{id:'g',summary:'hash'};},async()=>{},
    {tabMeta:async()=>({youtubeSeconds:123.8})});
  assert.equal(payload.tabs[0].url,'https://www.youtube.com/watch?v=abc&t=123s');
});

test('live collections preserve tab identities and history',async()=>{
  const updated=await buildLiveTabs([{id:'old',url:'https://a.test',title:'Old',open_count:4,
    added:'2024-01-01T00:00:00Z'}],
    [{id:1,url:'https://a.test',title:'New'},{id:2,url:'https://b.test',title:'B'},
     {id:3,url:'brave://settings',title:'Settings'}],async()=>({tab_group:null}),'2026-09-30T00:00:00Z');
  assert.equal(updated.length,2);assert.equal(updated[0].id,'old');
  assert.equal(updated[0].open_count,4);assert.equal(updated[0].title,'New');
  assert.equal(updated[0].added,'2024-01-01T00:00:00Z');
  assert.equal(updated[1].added,'2026-09-30T00:00:00Z');
});

test('sites merge www and bare hosts and sort by count',async()=>{
  const {mergeSites}=await import('./core.js');
  assert.deepEqual(mergeSites([['www.youtube.com',6],['github.com',2],['YouTube.com',1],['a.test',2]]),
    [['youtube.com',7],['a.test',2],['github.com',2]]);
  assert.deepEqual(mergeSites(undefined),[]);
  const {siteTotals}=await import('./core.js');
  assert.deepEqual(siteTotals([['www.example.test',1],['example.test',1],['docs.example.test',1],['notexample.test',1]]),
    [['example.test',3],['docs.example.test',1],['notexample.test',1]]);
});

test('sleep candidates exclude active, pinned, audible, discarded and other-window tabs',()=>{
  const tabs=[
    {id:1,windowId:1}, {id:2,windowId:1,active:true}, {id:3,windowId:1,pinned:true},
    {id:4,windowId:1,audible:true}, {id:5,windowId:1,discarded:true}, {id:6,windowId:2}
  ];
  assert.deepEqual(tabsToDiscard(tabs,1).map(tab=>tab.id),[1]);
});

test('helper errors are translated and reminder notifications never trigger undo', async () => {
  const {helperErrorMessage, handleNotificationButton, handleNotificationClick, normalizeNumericSettings} =
    await import('./core.js');
  const key = name => name;
  assert.equal(helperErrorMessage('Specified native messaging host not found.', key), 'errHelperNotFound');
  assert.equal(helperErrorMessage('', key), 'errHelperDisconnected');
  let undone = 0;
  assert.equal(await handleNotificationButton('reminder:g:all', 0, () => undone++), false);
  assert.equal(await handleNotificationButton('raf-status', 0, () => undone++), true);
  assert.equal(undone, 1);
  let opened;
  await handleNotificationClick('reminder:g1:all', () => {}, id => { opened = id; });
  assert.equal(opened, 'g1');
  const n = normalizeNumericSettings({open_batch_size: -3, open_limit: 'x', autosave_count: 9999});
  assert.deepEqual([n.open_batch_size, n.open_limit, n.autosave_count], [1, 100, 500]);
});

test('a tab that navigates during saving stays open and is left out of undo', async () => {
  const tabs = [{id: 1, url: 'https://a.test/'}, {id: 2, url: 'https://b.test/'}, {id: 3, url: 'https://c.test/'}];
  const now = {1: {url: 'https://a.test/'}, 2: {url: 'https://moved.test/'},
    3: {url: 'https://c.test/', pendingUrl: 'https://next.test/'}};
  const closed = [];
  const result = await saveWindows([{tabs}], async () => ({id: 'g', summary: 'h'}), async ids => closed.push(...ids),
    {getTab: async id => now[id]});
  assert.deepEqual(closed, [1]);
  assert.deepEqual(result.savedTabs.map(tab => tab.id), [1]);
});

test('saved windows are named after their most common sites', () => {
  const tabs = ['https://www.youtube.com/a','https://youtube.com/b','https://github.com/x','https://a.test','https://b.test','brave://settings']
    .map(url => ({url}));
  assert.equal(siteName(tabs), 'youtube.com, github.com +2');
  assert.equal(siteName([{url:'https://only.test/a'}]), 'only.test');
  assert.equal(siteName([{url:'not a url'}]), '');
});

test('includePinned saves pinned tabs with their real state and never closes them', async () => {
  const windows = [{tabs: [{id: 1, url: 'https://a.test'}, {id: 2, url: 'https://b.test', pinned: true},
    {id: 3, url: 'brave://settings', pinned: true}]}];
  const run = async options => {
    const payloads = [], closed = [];
    const result = await saveWindows(windows, async payload => { payloads.push(payload); return {id: 'g', summary: 'h'}; },
      async ids => { closed.push(...ids); }, options);
    return {payloads, closed, result};
  };
  const on = await run({includePinned: true});
  assert.deepEqual(on.payloads[0].tabs.map(tab => [tab.url, tab.pinned]), [['https://a.test', false], ['https://b.test', true]]);
  assert.deepEqual(on.closed, [1]);
  assert.equal(on.result.skipped, 1);
  assert.deepEqual(on.result.savedTabs.map(tab => tab.id), [1]);

  // Default behavior is unchanged: pinned tabs are skipped and every saved tab is recorded as unpinned.
  const off = await run({});
  assert.deepEqual(off.payloads[0].tabs.map(tab => [tab.url, tab.pinned]), [['https://a.test', false]]);
  assert.deepEqual(off.closed, [1]);
  assert.equal(off.result.skipped, 2);
  assert.equal((await run({includePinned: 'yes'})).payloads[0].tabs.length, 1);
});

test('pinned tabs stay open even when only pinned tabs are saved, and recheck blocks late pinning', async () => {
  const closed = [];
  const tabs = [{id: 1, url: 'https://a.test', pinned: true}];
  await saveWindows([{tabs}], async () => ({id: 'g', summary: 'h'}), async ids => { closed.push(...ids); },
    {includePinned: true, getTab: async id => ({...tabs[0], id})});
  assert.deepEqual(closed, []);
  const late = [{id: 5, url: 'https://c.test'}];
  await saveWindows([{tabs: late}], async () => ({id: 'g', summary: 'h'}), async ids => { closed.push(...ids); },
    {includePinned: true, getTab: async id => ({id, url: 'https://c.test', pinned: true})});
  assert.deepEqual(closed, []);
});

test('Array#filter can still use eligible directly', () => {
  const tabs = [{url: 'https://a.test'}, {url: 'https://b.test'}, {url: 'https://c.test', pinned: true}];
  assert.equal(tabs.filter(eligible).length, 2);
});

test('saving leaves addresses Raf cannot reopen as open tabs', async () => {
  const {eligible} = await import('./core.js');
  for (const url of ['data:text/html,x', 'blob:https://a.test/1', 'javascript:void 0', 'edge://settings', 'vivaldi://about'])
    assert.equal(eligible({url}), false, url);
  assert.equal(eligible({url: 'https://a.test/'}), true);
});

test('a live group keeps notes when the open address differs from the saved one', async () => {
  const {buildLiveTabs} = await import('./core.js');
  const existing = [
    {url: 'https://www.youtube.com/watch?v=a&t=90s', title: 'Video', note: 'one'},
    {url: 'https://a.test/', original_url: 'https://a.test/?utm_source=x', title: 'A', note: 'two'},
    {url: 'about:invalid', blocked_url: 'ftp://b.test/', title: 'B', note: 'three'}];
  const result = await buildLiveTabs(existing, [
    {url: 'https://www.youtube.com/watch?v=a', title: 'Video'},
    {url: 'https://a.test/?utm_source=x', title: 'A'},
    {url: 'ftp://b.test/', title: 'B'}], async () => ({}));
  assert.deepEqual(result.map(tab => tab.note), ['one', 'two', 'three']);
});

test('a live group gives each open tab the row saved with its exact address first', async () => {
  const {buildLiveTabs} = await import('./core.js');
  const video = 'https://www.youtube.com/watch?v=a';
  const notes = async (rows, urls) => (await buildLiveTabs(rows, urls.map(url => ({url, title: 'Video'})),
    async () => ({}))).map(tab => tab.note);
  const rows = [{url: video + '&t=90s', title: 'Video', note: 'later'}, {url: video, title: 'Video', note: 'start'}];
  assert.deepEqual(await notes(rows, [video, video + '&t=90s']), ['start', 'later']);
  assert.deepEqual(await notes(rows, [video + '&t=90s', video + '&t=90s']), ['later', 'start']);
});

test('saving continues when a tab group disappears during the save', async () => {
  const {tabGroupMeta} = await import('./core.js');
  const api = {tabGroups: {get: async () => { throw Error('No group'); }}};
  assert.deepEqual(await tabGroupMeta(api, {groupId: 3}), {tab_group: null});
});

test('a one-hour reminder is one hour away across a clock change, and charts skip future dates', async () => {
  const {reminderTime, timeBuckets} = await import('./core.js');
  const zone = process.env.TZ;
  process.env.TZ = 'Europe/Warsaw';
  try {
    const before = new Date('2026-03-29T00:30:00Z');
    assert.equal(reminderTime('one_hour', before) - before.getTime(), 3600000);
    const autumn = new Date('2026-10-25T00:30:00Z');
    assert.equal(reminderTime('one_hour', autumn) - autumn.getTime(), 3600000);
  } finally {
    if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone;
  }
  const now = Date.parse('2026-12-01T12:00:00Z');
  const buckets = timeBuckets({savedDates: [now - 1000, now + 40 * 86400000], openedDates: []}, '12m', now);
  assert.equal(buckets.reduce((sum, bucket) => sum + bucket.saved, 0), 1);
});

test('a library tab that is leaving Raf is not reused', async () => {
  const {ensureLibrary} = await import('./core.js');
  const {createLibraryTab} = await import('./tab-opening.js');
  const api = tabs => ({windows: {update: async () => {}}, tabs: {query: async () => tabs,
    update: async () => {}, create: async () => ({id: 2})}});
  const library = 'chrome-extension://raf/library.html';
  assert.equal((await ensureLibrary(api([{id: 1, url: library, pendingUrl: 'https://a.test/'}]), library)).id, 2);
  const leaving = [{id: 1, url: 'https://a.test/', pendingUrl: 'https://b.test/', windowId: 1}];
  assert.equal((await createLibraryTab(api(leaving), {url: 'https://a.test/'}, {}, undefined, {single: true})).id, 2);
});
