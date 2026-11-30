import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {undoGroups} from './core.js';

const clone=value=>JSON.parse(JSON.stringify(value));

test('partial undo attempts all tabs, persists progress and retries only remaining tabs after restart',async()=>{
  let record={groups:[{id:'g',summary:'hash'}],tabs:[1,2,3,4].map(n=>({url:`https://${n}.test`}))};
  const opened=[],trashed=[];
  const checkpoint=async progress=>{record=clone(progress);};
  const trash=async group=>{trashed.push(group.id);return {file:'trash/g.md'};};
  await assert.rejects(undoGroups(clone(record),trash,async tab=>{
    opened.push(tab.url);
    if(['https://2.test','https://4.test'].includes(tab.url))throw Error('injected');
  },checkpoint),/2 opened, 2 remaining/);
  assert.deepEqual(record.tabs.map(tab=>!!tab.opened),[true,false,true,false]);
  assert.equal(record.groups[0].trash_file,'trash/g.md');
  opened.length=0;
  await undoGroups(clone(record),trash,async tab=>opened.push(tab.url),checkpoint);
  assert.deepEqual(opened,['https://2.test','https://4.test']);
  assert.deepEqual(trashed,['g']);
  assert.ok(record.tabs.every(tab=>tab.opened));
});

test('partial trash failure resumes without looking up an already moved group',async()=>{
  let record={groups:[{id:'a'},{id:'b'}],tabs:[{url:'https://a.test'}]};
  const trashed=[],opened=[];
  const checkpoint=async progress=>{record=clone(progress);};
  await assert.rejects(undoGroups(clone(record),async group=>{
    if(group.id==='b')throw Error('conflict');
    trashed.push(group.id);return {file:'trash/a.md'};
  },async tab=>opened.push(tab.url),checkpoint),/conflict/);
  assert.deepEqual(opened,[]);
  await undoGroups(clone(record),async group=>{trashed.push(group.id);return {file:'trash/b.md'};},
    async tab=>opened.push(tab.url),checkpoint);
  assert.deepEqual(trashed,['a','b']);
  assert.equal(opened.length,1);
});

test('checkpoint failure stops further opening and an in-memory retry skips the opened tab',async()=>{
  const saved={groups:[],tabs:[{url:'https://a.test'},{url:'https://b.test'}]},opened=[];
  await assert.rejects(undoGroups(saved,async()=>{},async tab=>opened.push(tab.url),async progress=>{
    if(progress.tabs.some(tab=>tab.opened))throw Error('disk full');
  }),/disk full/);
  assert.deepEqual(opened,['https://a.test']);
  await undoGroups(saved,async()=>{},async tab=>opened.push(tab.url));
  assert.deepEqual(opened,['https://a.test','https://b.test']);
});

test('backup rows display the broken reason and disable only the damaged restore button',async()=>{
  const source=readFileSync(new URL('./library.js',import.meta.url),'utf8');
  const body=source.slice(source.indexOf('async function renderBackups(root)'),source.indexOf('async function renderJournals(root)'));
  const node=(tag,value)=>({tag,value,children:[],append(...nodes){this.children.push(...nodes);}});
  const backups=[{file:'ok.zip',date:'2026',reason:'manual',size:1,group_count:1,tab_count:1},
    {file:'bad.zip',date:'2026',reason:'manual',size:1,broken:true,error:'BadZipFile'}];
  const root=node('root');
  const render=new Function('ask','text','t','tp','has','fullDate','button','backupReasonLabel',`return (${body});`)(
    async()=>({backups,total_size:2}),node,(key,...args)=>[key,...args].join(' '),
    (key,n)=>`${key} ${n}`,()=>false,value=>value,(label,click)=>({...node('button',label),click}),reason=>reason);
  await render(root);
  const rows=root.children.filter(child=>child.tag==='article');
  assert.equal(rows.length,2);
  assert.equal(rows[0].children.at(-1).disabled,false);
  assert.equal(rows[1].children.at(-1).disabled,true);
  assert.ok(rows[1].children.some(child=>child.value==='backupBroken BadZipFile'));
});
