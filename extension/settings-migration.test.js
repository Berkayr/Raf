import test from 'node:test';
import assert from 'node:assert/strict';
import {migrateSettings,migrateStoredSettings,migrateUiPrefs,visibleFolderIds,hasAiHistory} from './settings-migration.js';

test('v1 settings migrate keys and enums without changing defaults or user text',()=>{
  const old={kopya:'reddet',kopya_baslik:'koru',anlik_dakika:9,arka_planda_ac:false,
    ai_modu:'onayli',uiPrefs:{layout:'klasor',compact:true},
    kurallar:[{alan:'example.test',klasor:'FOLDER'}],custom:'koru'};
  assert.deepEqual(migrateSettings(old),{duplicates:'refuse',duplicate_title:'keep',autosave_minutes:9,
    open_in_background:false,ai_mode:'approval',uiPrefs:{layout:'folder',compact:true},
    rules:[{domain:'example.test',folder:'FOLDER'}],custom:'koru'});
  assert.deepEqual(migrateSettings({kopya:'reddet',duplicates:'allow'}).duplicates,'allow');
  assert.deepEqual(migrateSettings({duplicates:'allow',kopya:'reddet'}).duplicates,'allow');
  assert.deepEqual(migrateSettings({}),{});
});

test('storage settings upgrade once and commit before removing old keys',async()=>{
  let stored={kopya:'izin_ver',uiPrefs:{layout:'zaman'},theme:'koyu'};
  let writes=0,removals=0;
  const api={storage:{local:{get:async()=>({...stored}),set:async value=>{writes++;Object.assign(stored,value);},
    remove:async keys=>{removals++;for(const key of keys)delete stored[key];}}}};
  await Promise.all([migrateStoredSettings(api),migrateStoredSettings(api)]);
  assert.equal(writes,1);assert.equal(removals,1);
  assert.equal(stored.duplicates,'allow');assert.equal(stored.uiPrefs.layout,'time');
  assert.equal(stored.theme,'dark');assert.equal(stored.settingsSchema,'raf/v2');
  assert.ok(!('kopya' in stored));
  await migrateStoredSettings({storage:api.storage});
  assert.equal(writes,1);
});

test('failed settings write retains original keys and can be retried',async()=>{
  let stored={kopya:'reddet'},fail=true;
  const api={storage:{local:{get:async()=>({...stored}),set:async value=>{
    if(fail)throw Error('injected');Object.assign(stored,value);},remove:async keys=>{for(const key of keys)delete stored[key];}}}};
  await assert.rejects(migrateStoredSettings(api),/injected/);
  assert.deepEqual(stored,{kopya:'reddet'});
  fail=false;await migrateStoredSettings(api);
  assert.equal(stored.duplicates,'refuse');assert.equal(stored.settingsSchema,'raf/v2');
});

test('the removed private target migrates to New window in both settings schemas',async()=>{
  assert.deepEqual(migrateSettings({open_target:'incognito',open_library_after_save:false}),
    {open_target:'new',open_library_after_save:false});
  const stored={settingsSchema:'raf/v2',open_target:'incognito',open_library_after_save:false};
  const api={storage:{local:{get:async()=>({...stored}),set:async patch=>Object.assign(stored,patch)}}};
  await migrateStoredSettings(api);
  assert.deepEqual(stored,{settingsSchema:'raf/v2',open_target:'new',open_library_after_save:false});
});

test('UI preferences migrate compact density and preserve explicit density',()=>{
  assert.equal(migrateUiPrefs({compact:true}).density,'compact');
  assert.equal(migrateUiPrefs({compact:false}).density,'comfortable');
  assert.equal(migrateUiPrefs({compact:true,density:'comfortable'}).density,'comfortable');
});

test('folder search includes matches and ancestors, and AI tools infer existing data',()=>{
  const folders=[{id:'root',name:'Projects'},{id:'child',name:'Raf',parent:'root'},{id:'other',name:'Archive'}];
  assert.deepEqual([...visibleFolderIds(folders,'raf')].sort(),['child','root']);
  assert.equal(visibleFolderIds(folders,''),null);
  assert.equal(hasAiHistory([{ai_locked:true}]),true);
  assert.equal(hasAiHistory([], [{file:'suggestion.json'}]),true);
  assert.equal(hasAiHistory([], [], [{file:'organize.json'}]),true);
  assert.equal(hasAiHistory([]),false);
});
