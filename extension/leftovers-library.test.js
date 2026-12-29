import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {withoutRows} from './tab-tree.js';

const source = readFileSync(new URL('./library.js', import.meta.url), 'utf8');
const section = (from, to) => {
  const start = source.indexOf(from), end = source.indexOf(to, start + from.length);
  assert.ok(start >= 0 && end > start, from);
  return source.slice(start, end);
};
const run = (code, dependencies) => new Function(...Object.keys(dependencies), code)(...Object.values(dependencies));
const tick = () => new Promise(resolve => setImmediate(resolve));

function page(extra = {}) {
  const nodes = new Map(), handlers = new Map();
  const $ = id => {
    if (!nodes.has(id)) nodes.set(id, {id, value: '', textContent: '', disabled: false, closed: 0,
      close() { this.closed++; }, listeners: new Map(),
      addEventListener(type, fn) { this.listeners.set(type, fn); handlers.set(id + ':' + type, fn); },
      dispatchEvent(event) { this.listeners.get(event.type)?.(event); }});
    return nodes.get(id);
  };
  return {$, handlers, guarded: fn => fn, ...extra};
}

function documents(ask, state = {docs: new Map()}) {
  const code = section('const pendingDocuments=new Map();', 'const openingError') +
    'return {loadDocument,forget:typeof forgetDocument==="function"?forgetDocument:id=>state.docs.delete(id)};';
  return {state, ...run(code, {state, ask})};
}

test('a document read that started before a change is not cached again', async () => {
  let answer;
  const {state, loadDocument, forget} = documents(() => new Promise(resolve => { answer = resolve; }));
  const reading = loadDocument({id: 'a'});
  await tick();
  forget('a');
  answer({documents: {a: 'old'}});
  assert.equal(await reading, 'old');
  assert.equal(state.docs.has('a'), false);
});

test('one unreadable group does not blank the rest of its batch', async () => {
  const {loadDocument} = documents(async ({ids}) => {
    if (ids.includes('gone')) throw Error('missing');
    return {documents: Object.fromEntries(ids.map(id => [id, id]))};
  });
  const [kept, gone] = await Promise.allSettled([loadDocument({id: 'a'}), loadDocument({id: 'gone'})]);
  assert.equal(kept.value, 'a');
  assert.equal(gone.status, 'rejected');
});

test('confirming a tag, color or importance dialog unchanged writes nothing', async () => {
  const writes = [];
  const edit = run(section('async function editTags(', 'async function splitGroup(') +
    'return {editTags,editColor,editImportance};', {
    state: {groups: []}, t: key => key, tagText: tags => (tags || []).join(', '), parseTags: value => [value],
    colorOptions: [], change: async () => writes.push(1), editFields: async (title, fields) => [fields[0].value]
  });
  const group = {tags: ['a'], color: 'red', priority: 2};
  await edit.editTags([group]);
  await edit.editColor([group]);
  await edit.editImportance(group);
  assert.equal(writes.length, 0);
});

test('bulk trash uses the versions that were confirmed before the backup', async () => {
  const state = {selected: new Set(['a']), selectedTabs: new Map(), groups: [{id: 'a', summary: 'confirmed'}]};
  const sent = [];
  const ui = page({state, confirm: () => true, tp: key => key, showRemoved() {}, report() {}, refresh: async () => {},
    ask: async request => {
      sent.push(request);
      if (request.op === 'backup') state.groups = [{id: 'a', summary: 'newer'}];
      return {file: 'trash/a.md'};
    }});
  run(section("$('bulkTrash').addEventListener", "$('bulkFolder').addEventListener"), ui);
  await ui.handlers.get('bulkTrash:click')();
  assert.equal(sent.at(-1).expected_summary, 'confirmed');
});

test('bulk trash removes selected tabs, keeps what failed selected and offers the rest for undo', async () => {
  const documents = {a: {fields: {}, tabs: [{id: '1'}, {id: '2'}, {id: '3'}]}, b: {fields: {locked: true}, tabs: [{id: '4'}]}};
  const state = {selected: new Set(), selectedTabs: new Map([['a', new Set(['1', '3'])], ['b', new Set(['4'])]]),
    groups: [{id: 'a'}, {id: 'b'}]};
  let undo;
  const written = [], asked = [];
  const ui = page({state, withoutRows, confirm: question => asked.push(question), t: key => key, tp: (key, n) => `${key} ${n}`,
    refresh: async () => { throw Error('offline'); }, report() {}, ask: async () => ({}), readSavedGroup: async group => documents[group.id],
    writeGroup: async (group, fields, tabs, allowed) => written.push([group.id, tabs, allowed]),
    showRemoved: removals => { undo = removals; }});
  run(section('async function removeTabs(', 'async function undoRemoval(') +
    section("$('bulkTrash').addEventListener", "$('bulkFolder').addEventListener"), ui);
  // Group b was locked after the list was drawn.
  await assert.rejects(ui.handlers.get('bulkTrash:click')(), /errLockedDelete/);
  assert.deepEqual(asked, ['confirmTrashTabs 3']);
  assert.deepEqual(written, [['a', [{id: '2'}], 2]]);
  assert.deepEqual([...state.selectedTabs.keys()], ['b']);
  assert.deepEqual(undo.map(({group, removed}) => [group.id, removed.length]), [['a', 2]]);
});

// showRemoved and undoRemoval with the notice, groups and answers of a test.
function removals(extra = {}) {
  const pressed = [];
  const ui = page({t: key => key, tp: (key, n) => `${key} ${n}`, text: (tag, value) => value, refresh: async () => {},
    button: (label, action) => { const node = {label, action}; pressed.push(node); return node; }, iconButton() {},
    putBack: (before, removed, now) => [...now, ...removed], scheduleReminders: async () => {},
    setTimeout: () => 0, clearTimeout() {}, ...extra});
  ui.$('removedNotice').replaceChildren = () => {};
  const api = run(section('async function undoRemoval(', 'function timeRow(') + 'return {showRemoved};', ui);
  return {...api, pressed, notice: ui.$('removedNotice')};
}

test('undo puts back every group it can when one of them is gone', async () => {
  const written = [];
  let gone = true;
  const {showRemoved, pressed, notice} = removals({
    readSavedGroup: async group => { if (gone && group.id === 'a') throw Error('errSavedGroupMissing'); return {tabs: []}; },
    writeGroup: async group => { written.push(group.id); }});
  showRemoved(['a', 'b', 'c'].map(id => ({group: {id}, removed: [{id: '1'}], before: [{id: '1'}]})));
  await assert.rejects(pressed[0].action(), /errSavedGroupMissing/);
  assert.deepEqual(written, ['b', 'c']);
  assert.equal(notice.hidden, false);
  // Only what is still missing is tried again.
  gone = false;
  await pressed[0].action();
  assert.deepEqual(written, ['b', 'c', 'a']);
  assert.equal(notice.hidden, true);
});

test('a group that came back is not restored again when its reminders fail', async () => {
  const restored = [];
  let fail = true;
  const {showRemoved, pressed, notice} = removals({ask: async ({file}) => { restored.push(file); return {}; },
    scheduleReminders: async () => { if (fail) throw Error('alarms'); }});
  showRemoved([{file: 'a.json', removed: []}]);
  await assert.rejects(pressed[0].action(), /alarms/);
  fail = false;
  await pressed[0].action();
  assert.deepEqual(restored, ['a.json']);
  assert.equal(notice.hidden, true);
});

test('an undo that ends after another removal leaves the newer notice open', async () => {
  let finish;
  const {showRemoved, pressed, notice} = removals({readSavedGroup: async () => ({tabs: []}),
    writeGroup: () => new Promise(resolve => { finish = resolve; })});
  const one = () => [{group: {id: 'a'}, removed: [{id: '1'}], before: [{id: '1'}]}];
  showRemoved(one());
  const undoing = pressed[0].action();
  await tick();
  showRemoved(one());
  finish();
  await undoing;
  assert.equal(notice.hidden, false);
});

test('a whole group moved to the trash offers undo, also when the list cannot refresh', async () => {
  const sent = [];
  let undo;
  const trashGroup = run(section('async function trashGroup(', '// Removes tabs from a saved group') + 'return trashGroup;', {
    ask: async request => { sent.push(request); return {file: 'trash/a.md'}; }, report() {},
    refresh: async () => { throw Error('offline'); }, showRemoved: (...shown) => { undo = shown; }});
  await trashGroup({id: 'a', summary: 'drawn'}, {bulk: true});
  assert.deepEqual(sent, [{op: 'move_to_trash', id: 'a', expected_summary: 'drawn', bulk: true}]);
  assert.deepEqual(undo, [[{removed: [], file: 'trash/a.md'}], 1]);
});

test('the undo notice stays open while undo runs and after it fails', async () => {
  const timers = new Map();
  let fail;
  const {showRemoved, pressed, notice} = removals({setTimeout: fn => { timers.set(timers.size + 1, fn); return timers.size; },
    clearTimeout: id => timers.delete(id), readSavedGroup: () => new Promise((resolve, reject) => { fail = reject; })});
  notice.matches = () => false;
  showRemoved([{group: {id: 'a'}, removed: [{id: '1'}], before: [{id: '1'}]}]);
  const undoing = pressed[0].action();
  await tick();
  assert.equal(timers.size, 0);
  fail(Error('offline'));
  await assert.rejects(undoing, /offline/);
  assert.equal(notice.hidden, false);
  // The time to try again starts over.
  assert.equal(timers.size, 1);
  timers.values().next().value();
  assert.equal(notice.hidden, true);
});

test('a refresh keeps a message that was shown while it was loading, and the next one clears it', async () => {
  let answer;
  const alert = {firstChild: null, set textContent(value) { this.firstChild = value ? {value} : null; }, append() {}};
  const groups = [{id: 'a'}], settings = {}, folders = [];
  const state = {groups, settings, folders, selected: new Set(), selectedTabs: new Map()};
  const {refresh} = run(section('let refreshSequence=0;', 'function searchPayload(') + 'return {refresh};', {
    ...page(), state, storageState: {permitted: true}, uiPrefs: {showAiTools: false}, chrome: {storage: {}}, refreshFailed: false,
    startupWithGroups: () => new Promise(resolve => { answer = () => resolve({groups, settings, folders}); }),
    createChangeTracker: () => ({changed: () => new Set()}), takePendingNotice: () => '', ask: async () => ({}),
    t: key => key, tp: key => key, syncAiTools() {}, updateViewCounts() {}, searchNow: async () => {}, syncSearchLimit() {},
    syncExportReminder() {}, renderDashboard: async () => {}, report() {}, $: id => id === 'alert' ? alert : {}});
  alert.textContent = 'offline';
  for (const shown of ['offline', undefined]) {
    const loading = refresh();
    // The same error again is still a new message.
    if (shown) alert.textContent = shown;
    answer();
    await loading;
    assert.equal(alert.firstChild?.value, shown);
  }
});

test('a draft typed while an import is written stays in the dialog, and a new file drops the old preview', async () => {
  let finish;
  const ui = page({ask: () => new Promise(resolve => { finish = resolve; }), refresh: async () => {},
    prepareImport: value => ({op: 'import_library', value}), withoutBookmarkIcons: text => text, t: key => key, tp: () => '', report: () => {},
    window: {addEventListener() {}}, Event: class { constructor(type) { this.type = type; } }});
  run('let importChange=0;' + section("$('importFile').addEventListener", 'async function importBrowserLinks('), ui);
  const text = ui.$('importText');
  text.value = 'first';
  await ui.handlers.get('previewButton:click')();
  const writing = ui.handlers.get('confirmImport:click')();
  text.value = 'second';
  ui.handlers.get('importText:input')();
  finish();
  await writing;
  assert.equal(text.value, 'second');
  assert.equal(ui.$('importDialog').closed, 0);

  await ui.handlers.get('previewButton:click')();
  const loading = ui.handlers.get('importFile:change')({target: {files: [{size: 1, text: () => new Promise(() => {})}]}});
  assert.equal(ui.$('confirmImport').disabled, true);
  await ui.handlers.get('confirmImport:click')();
  assert.ok(loading);
});

test('a link to a group followed inside the open library reveals it', async () => {
  const listeners = new Map(), revealed = [];
  const id = '01M6ADGEHY81FVPC4GBM6X762Z';
  const ui = page({window: {addEventListener: (type, fn) => listeners.set(type, fn)}, location: {hash: '#' + id},
    refresh: async () => {}, revealSavedGroup: group => revealed.push(group.id), state: {groups: [{id}]},
    report: () => {}});
  const start = source.indexOf("window.addEventListener('hashchange'");
  assert.ok(start >= 0, 'no hashchange listener');
  run(section("window.addEventListener('hashchange'", "$('importText').addEventListener"), ui);
  listeners.get('hashchange')();
  await tick();
  assert.deepEqual(revealed, [id]);
});

test('moving a group between folders redraws the folder counts', () => {
  const code = section('const folderKey=JSON.stringify', 'if(syncOpenTabsView())return;');
  let drawn = 0;
  const state = {groups: [{folder: 'a'}]};
  const draw = incremental => run(code, {state, incremental, renderFolders: () => drawn++, syncSidebarState: () => {}});
  draw(false);
  draw(true);
  state.groups = [{folder: 'b'}];
  draw(true);
  assert.equal(drawn, 2);
});

test('one unreadable Trash record does not hide the others', () => {
  const trash = section('async function renderTrash(', 'function renderEmpty(');
  assert.match(trash, /Promise\.allSettled/);
  assert.match(trash, /report\(failed\.reason\)/);
});

test('splitting reports a rejected plan, and restored browser groups use the version being opened', () => {
  assert.match(section('async function splitGroup(', 'const SORT_LABELS'), /status==='rejected'/);
  assert.match(source, /restoreGroups\(created,chrome,current\.fields\.name/);
  assert.match(section('async function refresh(', 'function searchPayload('),
    /if\(sequence!==refreshSequence\)return;\s*refreshFailed = true;/);
});

test('select above and below follow the order on screen', () => {
  const state = {view: 'all', selected: new Set(['b']), groups: [{id: 'a', n: 3}, {id: 'b', n: 2}, {id: 'c', n: 1}]};
  const ui = page({state, visible: () => true, render: () => {}, LOCALE: 'en',
    sortGroups: list => [...list].sort((x, y) => x.n - y.n)});
  const order = source.includes('function displayedGroups(') ? section('function displayedGroups(', 'function render(') : '';
  run(order + section("for(const [id,above] of [['selectAbove'", "$('merge').addEventListener"), ui);
  ui.handlers.get('selectAbove:click')();
  assert.deepEqual([...state.selected].sort(), ['b', 'c']);
});

test('a failed bulk open refreshes the library, and a failed Trash page keeps its More button', () => {
  assert.match(section('async function openItems(', 'function showOpenReceipt('),
    /restoreCard\(\);[^}]*await refresh\(\)\.catch[\s\S]{0,20}throw error;/);
  const trash = section('async function renderTrash(', 'function renderEmpty(');
  assert.doesNotMatch(trash, /currentTarget\.remove\(\)/);
  assert.match(trash, /more\.disabled=false;report\(error\)/);
});
