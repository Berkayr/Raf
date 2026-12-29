import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {t} from './i18n.js';
import {createLocalStore, FILE_LIMIT, importFiles} from './local-store.js';
import {prepareImport} from './import-export.js';
import {idbAdapter} from './local-store-idb.js';
import {putBack} from './saved-tab-restore.js';
import {withoutRows} from './tab-tree.js';
import {transferSavedTab} from './saved-tab-drop.js';

const kept = {};
const session = {
  get: async key => key === null ? {...kept} : {[key]: kept[key]},
  set: async values => { Object.assign(kept, values); },
  remove: async key => { delete kept[key]; }
};

const day = 86_400_000;
const instant = Date.parse('2026-11-25T12:00:00Z');
const alpha = {title: 'Alpha [draft]', url: 'https://example.test/a|b) c'};
const beta = {title: 'Beta', url: 'https://example.test/b'};

function fixture(initial = {}, settings = {}) {
  let records = initial;
  let commits = 0;
  let error;
  let time = instant;
  const adapter = {
    async load() { return structuredClone(records); },
    async commit({puts, deletes}) {
      if (error) {
        const failure = error;
        error = undefined;
        throw failure;
      }
      const updated = {...records, ...puts};
      for (const key of deletes) delete updated[key];
      records = structuredClone(updated);
      commits++;
    }
  };
  const options = {adapter, t, now: () => new Date(time), ...settings};
  let store = createLocalStore(options);
  return {
    run: (op, data) => store.run({op, ...data}),
    advance: days => { time += days * day; },
    failNextCommit: failure => { error = failure; },
    reload: () => { store = createLocalStore(options); },
    records: () => structuredClone(records),
    commits: () => commits
  };
}

const expected = doc => ({id: doc.id, expected_revision: doc.revision, expected_summary: doc.summary});
const groupPath = id => 'groups/' + id + '--fixture.md';

function savedEditor(run, group) {
  const node = () => ({
    dataset: {}, children: [], value: '', disabled: false,
    append(...children) { this.children.push(...children); },
    replaceChildren() { this.children = []; },
    focus() {}, reportValidity() { return true; }
  });
  const error = node();
  const dialog = {open: false, querySelector: () => error, close() { this.open = false; }};
  const body = node(), confirm = node(), cancel = node();
  const elements = {editDialog: dialog, editFields: body, editTitle: node(), confirmEdit: confirm, cancelEdit: cancel};
  const buttons = new Map();
  let showed;
  const deps = {
    $: id => elements[id], group, state: {groups: [group], selectedTabs: new Map()}, putBack, withoutRows, scheduleReminders() {}, text: node, document: {createElement: node},
    setFavicon() {}, savedLink: node, handleSavedLink() {}, fullDate() {}, button: node, folderName() {}, tabSelector() {},
    supports: {notifications: true}, t: key => key, statusOptions: [['', 'None'], ['to_read', 'To read'], ['in_progress', 'In progress']],
    iconButton: (icon, label, action) => buttons.set(label, action),
    ask: ({op, ...fields}) => run(op, fields), async refresh() {}, report() {},
    clearDialogError() { error.textContent = ''; },
    showDialog() { dialog.open = true; showed(); }
  };
  const source = readFileSync(new URL('./library.js', import.meta.url), 'utf8');
  const controls = source.slice(source.indexOf('function editFields('), source.indexOf('const folderName'));
  const editing = source.slice(source.indexOf('async function change('), source.indexOf('async function createTab('));
  const rows = source.slice(source.indexOf('function editSavedTabTitle('), source.indexOf('async function renderTime('));
  const note = source.slice(source.indexOf("[t('editNote'),"), source.indexOf("[t('color')+'…'"));
  const details = source.slice(source.indexOf("[t('details')+'…'"), source.indexOf("[t('noteForAi')+'…'"));
  const actions = new Function(...Object.keys(deps),
    [controls, editing, rows, 'const removals = []; showRemoved = shown => removals.push(...shown);',
      'return {undo: () => undoRemoval(removals.pop()), timeRow, note: [' + note + '][0][1], details: [' + details + '][0][1]};']
      .join('\n'))(...Object.values(deps));
  return {
    ...actions, dialog, error,
    row(row, label) { actions.timeRow({...row, group: group.id}); return buttons.get(label); },
    async open(action) {
      const shown = new Promise(resolve => { showed = resolve; });
      const closed = action();
      await Promise.race([shown, closed]);
      return {closed, inputs: body.children.map(label => label.children[0])};
    },
    save: () => confirm.onclick(), cancel: () => cancel.onclick()
  };
}

test('editing a saved tab from By time retries and preserves concurrent changes to other fields', async () => {
  const {run} = fixture();
  const group = await run('create', {name: 'Examples', tabs: [alpha, beta]});
  const read = () => run('read', {id: group.id});
  const [first, second] = (await read()).tabs;
  const editor = savedEditor(run, group);
  const {closed, inputs} = await editor.open(editor.row(first, 'editTitleAddress'));
  inputs[0].value = 'Updated title';
  const address = 'https://example.test/updated';
  await run('edit', {...expected(group), fields: {},
    tabs: [{...first, url: address}, {...second, note: 'Written in another library page'}]});

  await editor.save();
  assert.equal(editor.dialog.open, false);
  await closed;
  const saved = await read();
  assert.equal(saved.tabs[0].title, 'Updated title');
  assert.equal(saved.tabs[0].url, address);
  assert.equal(saved.tabs[1].note, 'Written in another library page');
});

test('a concurrent saved tab note keeps the editor open with its draft', async () => {
  const {run} = fixture();
  const group = await run('create', {name: 'Examples', tabs: [{...alpha, note: 'Current note'}]});
  const read = () => run('read', {id: group.id});
  const [tab] = (await read()).tabs;
  const editor = savedEditor(run, group);
  const action = editor.row({...tab, note: 'Outdated row note'}, 'note');
  const {closed, inputs: [note]} = await editor.open(action);
  assert.equal(note.value, 'Current note');
  note.value = 'My draft';
  await run('edit', {...expected(group), fields: {}, tabs: [{...tab, note: 'Newer note'}]});

  await editor.save();
  assert.equal(editor.dialog.open, true);
  assert.equal(editor.error.textContent, 'errSavedEditConflict');
  assert.equal(note.value, 'My draft');
  assert.equal(note.disabled, false);
  assert.equal((await read()).tabs[0].note, 'Newer note');

  await editor.cancel();
  await closed;
  const reopened = await editor.open(action);
  assert.equal(reopened.inputs[0].value, 'Newer note');
  reopened.inputs[0].value = note.value;
  await editor.save();
  await reopened.closed;
  assert.equal((await read()).tabs[0].note, 'My draft');
});

test('a concurrent group note keeps the editor open with its draft', async () => {
  const {run} = fixture();
  const group = await run('create', {name: 'Examples', tabs: [alpha], fields: {note: 'Original'}});
  const editor = savedEditor(run, group);
  const {closed, inputs: [note]} = await editor.open(editor.note);
  assert.equal(note.value, 'Original');
  note.value = 'My group draft';
  await run('edit', {...expected(group), fields: {note: 'Newer group note'}});

  await editor.save();
  assert.equal(editor.dialog.open, true);
  assert.equal(editor.error.textContent, 'errSavedEditConflict');
  assert.equal(note.value, 'My group draft');
  assert.equal((await run('read', {id: group.id})).fields.note, 'Newer group note');
  await editor.cancel();
  await closed;
});

test('editing the group summary preserves newer status and due date changes', async () => {
  const {run} = fixture();
  const group = await run('create', {name: 'Examples', tabs: [alpha],
    fields: {summary: 'Original', status: 'to_read', due_date: '2026-12-10'}});
  const editor = savedEditor(run, group);
  const {closed, inputs} = await editor.open(editor.details);
  assert.deepEqual(inputs.map(input => input.value), ['Original', 'to_read', '2026-12-10']);
  inputs[0].value = 'Edited summary';
  const newer = {status: 'in_progress', due_date: '2026-12-20'};
  await run('edit', {...expected(group), fields: newer});

  await editor.save();
  assert.equal(editor.dialog.open, false);
  await closed;
  const saved = await run('read', {id: group.id});
  assert.equal(saved.fields.summary, 'Edited summary');
  assert.equal(saved.fields.status, newer.status);
  assert.equal(saved.fields.due_date, newer.due_date);
});

test('editing and removing a legacy By time row affects only the selected copy', async () => {
  const {run} = fixture();
  const id = '01ARZ3NDEKTSV4RRFFQ69G5FAV';
  const group = await run('create', {name: 'Examples', tabs: [
    {...alpha, id, note: 'First'}, {...alpha, id, note: 'Second'}]});
  const read = () => run('read', {id: group.id});
  const editor = savedEditor(run, group);
  const row = async () => (await run('time_list', {sort: 'oldest'})).rows[0];
  const {closed, inputs: [note]} = await editor.open(editor.row(await row(), 'note'));
  assert.equal(note.value, 'Second');
  note.value = 'Edited second copy';
  await editor.save();
  assert.equal(editor.dialog.open, false);
  await closed;
  assert.deepEqual((await read()).tabs.map(tab => tab.note), ['First', 'Edited second copy']);

  await editor.row(await row(), 'removeFromList')();
  assert.deepEqual((await read()).tabs.map(tab => tab.note), ['First']);
  await editor.undo();
  assert.deepEqual((await read()).tabs.map(tab => [tab.id, tab.note]), [[id, 'First'], [id, 'Edited second copy']]);
});

test('undo returns a removed tab, or the group it was the last tab of', async () => {
  const {run} = fixture();
  const group = await run('create', {name: 'Examples', fields: {starred: true}, tabs: [{...alpha, note: 'keep'}, beta]});
  const editor = savedEditor(run, group);
  const [first, second] = (await run('read', {id: group.id})).tabs;
  await editor.row(first, 'removeFromList')();
  await editor.undo();
  assert.deepEqual((await run('read', {id: group.id})).tabs, [first, second]);

  await editor.row(first, 'removeFromList')();
  await editor.row(second, 'removeFromList')();
  assert.equal((await run('list')).groups.length, 0);
  await editor.undo();
  const [restored] = (await run('list')).groups;
  assert.deepEqual([restored.name, restored.starred, restored.tab_count], ['Examples', true, 1]);
});

test('a group trashed before opening the editor reports that it is no longer available', async () => {
  const {run} = fixture();
  const group = await run('create', {name: 'Examples', tabs: [alpha]});
  const [row] = (await run('time_list')).rows;
  const editor = savedEditor(run, group);
  await run('move_to_trash', expected(group));
  for (const action of [editor.note, editor.details, editor.row(row, 'note')]) {
    await assert.rejects(action(), /errSavedGroupMissing/);
  }
  assert.equal(editor.dialog.open, false);
});

test('drag copies get independent saved tab identities even when copied twice into one group', async () => {
  const {run, failNextCommit} = fixture();
  const source = await run('create', {name: 'Source', tabs: [{...alpha, note: 'Read later'}]});
  const target = await run('create', {name: 'Target', tabs: [beta]});
  const read = ({id}) => run('read', {id});
  const write = ({id}, fields, tabs, allowed_decrease, current) => run('edit', {
    id, expected_revision: current.fields.revision, expected_summary: current.summary, fields, tabs, allowed_decrease
  });
  const [original] = (await read(source)).tabs;
  await transferSavedTab(source, target, original.id, true, {read, write, session});
  await transferSavedTab(source, target, original.id, true, {read, write, session});
  const current = await read(target);
  const [existing, first, second] = current.tabs;
  assert.equal(new Set([original.id, first.id, second.id]).size, 3);
  assert.equal(existing.url, beta.url);
  assert.deepEqual([first, second].map(({url, note}) => [url, note]),
    [[original.url, 'Read later'], [original.url, 'Read later']]);
  await write(target, {}, current.tabs.map(
    tab => tab.id === first.id ? {...tab, note: 'Done'} : tab), 0, current);
  assert.deepEqual((await read(target)).tabs.slice(1).map(tab => tab.note), ['Done', 'Read later']);
  assert.deepEqual((await read(source)).tabs, [original]);
  failNextCommit(Error('target write failed'));
  await assert.rejects(transferSavedTab(source, target, original.id, false, {read, write, session}), /target write failed/);
  assert.deepEqual((await read(source)).tabs, [original]);
  await transferSavedTab(source, target, original.id, false, {read, write, session});
  assert.deepEqual((await read(target)).tabs.map(tab => tab.id), [existing.id, first.id, second.id, original.id]);
  assert.deepEqual((await read(source)).tabs, []);

  const legacy = await run('create', {name: 'Old copy', tabs: [{...original, note: 'Old note'}]});
  await transferSavedTab(target, legacy, original.id, false, {read, write, session});
  const [oldCopy, moved] = (await read(legacy)).tabs;
  assert.equal(oldCopy.id, original.id);
  assert.notEqual(moved.id, oldCopy.id);
  assert.deepEqual([oldCopy.note, moved.note], ['Old note', 'Read later']);
  assert.deepEqual((await read(target)).tabs.map(tab => tab.id), [existing.id, first.id, second.id]);
});

test('a saved tab move retries a stale source revision or warns that the source copy remains', async t => {
  const cases = [
    {name: 'retries and preserves edits to other source tabs'},
    {name: 'warns after a second source write rejection', failRetry: true},
    {name: 'warns and preserves edits to the moved tab', editedMovedTab: true}
  ];
  for (const {name, failRetry, editedMovedTab} of cases) {
    await t.test(name, async () => {
      const {run, failNextCommit} = fixture();
      const source = await run('create', {name: 'Source', tabs: [alpha, beta]});
      const target = await run('create', {name: 'Target', tabs: [beta]});
      const read = ({id}) => run('read', {id});
      const edit = ({id}, fields, tabs, allowed_decrease, current) => run('edit', {
        id, expected_revision: current.fields.revision, expected_summary: current.summary, fields, tabs, allowed_decrease
      });
      const initial = await read(source);
      const [moved, kept] = initial.tabs;
      const revisions = [];
      const move = transferSavedTab(source, target, moved.id, false, {
        read,
        session,
        async write(group, fields, tabs, allowed, current) {
          if (group.id === source.id) {
            revisions.push(current.fields.revision);
            if (revisions.length === 1) {
              const changedId = editedMovedTab ? moved.id : kept.id;
              const edited = current.tabs.map(tab => tab.id === changedId ? {...tab, note: 'Edited during the move'} : tab);
              await edit(source, {}, edited, 0, current);
            } else if (failRetry) {
              failNextCommit(Error('source write failed'));
            }
          }
          return edit(group, fields, tabs, allowed, current);
        }
      });
      if (failRetry || editedMovedTab) await assert.rejects(move, /Moved tab is still in the source group/);
      else await move;
      assert.deepEqual(revisions, editedMovedTab
        ? [initial.fields.revision] : [initial.fields.revision, initial.fields.revision + 1]);
      assert.deepEqual((await read(target)).tabs.map(({url}) => url), [beta.url, moved.url]);
      const remaining = (await read(source)).tabs;
      assert.deepEqual(remaining.map(({id}) => id), failRetry || editedMovedTab ? [moved.id, kept.id] : [kept.id]);
      assert.equal((editedMovedTab ? remaining[0] : remaining.at(-1)).note, 'Edited during the move');
    });
  }
});

test('Session Buddy v3 and v4 preserve names, dates and window order', () => {
  const v3 = prepareImport(JSON.stringify({sessions: [{name: 'Research', date: '2024-02-03 11:12:13',
    windows: [{tabs: [alpha, {}, null]}, {tabs: [beta]}]}]}));
  const v4 = prepareImport(JSON.stringify({collections: [{title: 'Reading', createdAt: 1706958733000,
    updatedAt: '2024-02-04T00:00:00Z', folders: [
      {links: [{...beta, createdAt: '2024-02-03T12:05:00+01:00'}]}, {items: [alpha]}
    ]}]}));
  for (const [prepared, name, ordered] of [[v3, 'Research', [alpha, beta]], [v4, 'Reading', [beta, alpha]]]) {
    assert.equal(prepared.op, 'import_external');
    assert.equal(prepared.group_count, 1);
    assert.equal(prepared.tab_count, 2);
    const [doc] = importFiles(prepared.files).groups.values();
    assert.equal(doc.fields.name, name);
    assert.equal(doc.fields.created, '2024-02-03T11:12:13.000Z');
    assert.deepEqual(doc.tabs.map(tab => [tab.url, tab.title, tab.source_order]),
      ordered.map((tab, index) => [tab.url, tab.title, index]));
    if (prepared === v4) {
      assert.equal(doc.fields.updated, '2024-02-04T00:00:00.000Z');
      assert.equal(doc.tabs[0].added, '2024-02-03T11:05:00.000Z');
    }
  }
});

test('Toby uses custom titles, drops missing URLs and neutralizes dangerous URLs', async () => {
  const blocked = ['jav\tascript:alert(1)', 'data:text/html,test', 'vbscript:alert(1)'];
  const request = prepareImport(JSON.stringify({lists: [
    {title: 'Work', cards: [{...alpha, customTitle: 'Custom [title]'}, {title: 'No URL'}]},
    {name: 'Blocked', cards: blocked.map(url => ({url}))}, {cards: []}
  ]}));
  const {run, commits, failNextCommit} = fixture();
  const {op, files} = request;
  failNextCommit(Error('write failed'));
  await assert.rejects(run(op, {files}), /write failed/);
  assert.equal(commits(), 0);
  assert.equal((await run('list')).total, 0);
  assert.equal((await run(op, {files})).tab_count, 4);
  assert.equal(commits(), 1);
  const {groups} = await run('list');
  const read = name => run('read', {id: groups.find(group => group.name === name).id});
  assert.equal((await read('Work')).tabs[0].title, 'Custom [title]');
  assert.deepEqual((await read('Blocked')).tabs.map(tab => [tab.url, tab.blocked_url]),
    blocked.map(url => ['about:invalid', url]));
});

test('external import rejects unknown, empty and oversized JSON', () => {
  for (const value of ['{broken', '[]', '{"tabs":[]}', '{"sessions":[]}', '{"collections":[{}]}',
    '{"lists":[{"cards":[]}]}', '{"lists":"wrong"}']) {
    assert.throws(() => prepareImport(value), {message: t('errNothingToImport')});
  }
  const oversized = JSON.stringify({lists: [{cards: [alpha]}], padding: 'ç'.repeat(FILE_LIMIT / 2)});
  assert.throws(() => prepareImport(oversized), {message: t('errImportFileLimit')});
  assert.deepEqual(prepareImport('https://example.test | One'), {op: 'import_onetab', text: 'https://example.test | One'});
  assert.deepEqual(prepareImport('{"format":"raf-export","version":1,"files":{}}'), {op: 'import_library', files: {}});
});

function markdown(id, body, fields = {}) {
  const header = {schema: 'raf/v2', id, revision: 1, name: 'Fixture', ...fields};
  return ['---', '# Keep this header comment',
    ...Object.entries(header).map(([key, value]) => key + ': ' + JSON.stringify(value)),
    '---', '', '# Fixture', '', ...body, ''].join('\n');
}

test('create, edit, and detect stale revisions and summaries across queued edits', async () => {
  const {run, reload} = fixture();
  const group = await run('create', {name: 'Original',
    tabs: [{...alpha, added: '2027-01-02T12:00:00'}, beta]});
  assert.equal(group.newest_tab, Date.parse('2027-01-02T12:00:00Z') / 1000);
  assert.match(group.id, /^[0-9A-HJKMNP-TV-Z]{26}$/);
  assert.match(group.summary, /^[a-f0-9]{64}$/);
  const original = await run('read', {id: group.id});
  assert.equal(original.tabs[0].title, alpha.title);
  assert.equal(original.tabs[0].url, alpha.url);

  const [first, second] = await Promise.allSettled([
    run('edit', {...expected(group), fields: {name: 'Revised', starred: true}}),
    run('edit', {...expected(group), fields: {name: 'Rejected'}})
  ]);
  assert.equal(first.status, 'fulfilled');
  assert.equal(first.value.revision, 2);
  assert.notEqual(first.value.summary, group.summary);
  assert.equal(second.status, 'rejected');
  assert.match(second.reason.message, /Revision conflict/);
  await assert.rejects(run('edit', {
    ...expected(first.value), expected_summary: group.summary, fields: {starred: false}
  }), /Revision conflict/);
  await assert.rejects(run('move_to_trash', {id: group.id, expected_summary: group.summary}), /Revision conflict/);

  reload();
  const read = await run('read', {id: group.id});
  assert.equal(read.fields.name, 'Revised');
  assert.equal(read.fields.starred, true);
  assert.equal(read.body, original.body);
  assert.deepEqual(await run('search', {query: 'alpha', starred: true, whole_word: true}), {
    ids: [group.id], limited: false
  });
});

test('nested folders, merge, trash recovery and retention', async () => {
  const {run, advance} = fixture();
  const parent = await run('create_folder', {name: 'Research'});
  const child = await run('create_folder', {name: 'Reading', parent: parent.id});
  await assert.rejects(run('edit_folder', {id: parent.id, parent: child.id}), /Folder cycle/);
  await assert.rejects(run('delete_folder', {id: parent.id}), /not empty/);
  const a = await run('create', {name: 'A', folder: child.id, tabs: [alpha]});
  const b = await run('create', {name: 'B', tabs: [beta]});
  await assert.rejects(run('delete_folder', {id: child.id}), /not empty/);
  const merged = await run('merge', {ids: [a.id, b.id], name: 'Both'});
  const mergedDoc = await run('read', {id: merged.id});
  assert.deepEqual(mergedDoc.fields.merged_from, [a.id, b.id]);
  assert.deepEqual(mergedDoc.tabs.map(tab => tab.url), [alpha.url, beta.url]);
  assert.equal((await run('list_trash')).total, 2);
  await run('delete_folder', {id: child.id});
  await run('delete_folder', {id: parent.id});
  const {file} = await run('move_to_trash', {id: merged.id, expected_summary: merged.summary});
  const {tabs} = await run('read_trash', {file});
  const single = await run('restore_trash_tab', {file, tab: tabs[0].id});
  assert.equal(single.tab_count, 1);
  assert.deepEqual((await run('read_trash', {file})).tabs, [tabs[1]]);
  const restored = await run('restore_trash', {file});
  assert.notEqual(restored.id, merged.id);
  assert.equal(restored.tab_count, 1);
  assert.equal((await run('list_trash', {query: 'example.test/a'})).total, 1);
  await run('write_settings', {settings: {trash_retention: 'never'}});
  advance(31);
  assert.deepEqual(await run('prune_trash'), {deleted: 0});
  await run('write_settings', {settings: {trash_retention: '30'}});
  assert.deepEqual(await run('prune_trash'), {deleted: 2});
  assert.equal((await run('list_trash')).total, 0);
});

test('trash restore keeps one edited title and preserves extra Markdown', async () => {
  const extra = '# Reading notes\n\nRead the introduction first.\n\n    Example code';
  for (const mode of ['group', 'remaining group', 'last tab']) {
    const {run} = fixture();
    const original = await run('create', {name: 'Reading', tabs: [alpha, beta], extra_body: extra});
    const {text} = await run('read', {id: original.id});
    await run('import_library', {files: {[original.file]: text.replace('# Reading\n', '# Edited reading title\n')}});
    const {groups} = await run('list');
    const group = groups.find(group => group.id !== original.id);
    const {file} = await run('move_to_trash', expected(group));
    const {tabs: [first, last]} = await run('read_trash', {file});
    if (mode !== 'group') {
      const partial = await run('restore_trash_tab', {file, tab: first.id});
      assert.doesNotMatch((await run('read', {id: partial.id})).body, /Reading notes/);
    }
    const restored = mode === 'last tab' ? await run('restore_trash_tab', {file, tab: last.id}) :
      await run('restore_trash', {file});
    const doc = await run('read', {id: restored.id});
    assert.deepEqual(doc.tabs.map(tab => tab.url), mode === 'group' ? [alpha.url, beta.url] : [beta.url]);
    assert.equal(doc.fields.name, 'Reading');
    assert.deepEqual(doc.body.match(/^# .+$/gm), ['# Edited reading title', '# Reading notes']);
    assert.ok(doc.body.includes(extra), mode + '\n' + doc.body);
    assert.equal((await run('list_trash')).total, 0);
  }
});

test('the reminder of a trashed group moves on with its last tab only', async () => {
  const group = '2099-01-01T10:00:00+01:00', own = '2099-02-02T10:00:00+01:00';
  for (const mode of ['remaining group', 'last tab']) {
    const {run} = fixture();
    const saved = await run('create', {name: 'Trip', tabs: [{...alpha, snooze_until: own}, beta],
      fields: {snooze_until: group}});
    const {file} = await run('move_to_trash', expected(saved));
    const {tabs: [first, last]} = await run('read_trash', {file});
    const one = await run('read', await run('restore_trash_tab', {file, tab: first.id}));
    assert.equal(one.fields.snooze_until, undefined, 'the rest of the group still has it');
    assert.equal(one.tabs[0].snooze_until, own);
    const rest = await run('read', mode === 'last tab' ? await run('restore_trash_tab', {file, tab: last.id}) :
      await run('restore_trash', {file}));
    assert.equal(rest.fields.snooze_until, group);
  }
});

test('merging a restored source group keeps both saved copies independently editable', async () => {
  const {run} = fixture();
  const first = await run('create', {name: 'First', tabs: [{...alpha, note: 'Original'}]});
  const second = await run('create', {name: 'Second', tabs: [beta]});
  const merged = await run('merge', {ids: [first.id, second.id]});
  const {groups} = await run('list_trash');
  const restored = await run('restore_trash', {file: groups.find(group => group.id === first.id).file});
  const restoredDoc = await run('read', {id: restored.id});
  await run('edit', {...expected(restored), fields: {},
    tabs: [{...restoredDoc.tabs[0], note: 'Restored copy'}]});

  const combined = await run('merge', {ids: [merged.id, restored.id]});
  const {tabs} = await run('read', {id: combined.id});
  const [original, other, copy] = tabs;
  assert.deepEqual(tabs.map(tab => tab.url), [alpha.url, beta.url, alpha.url]);
  assert.equal(original.id, restoredDoc.tabs[0].id);
  assert.equal(new Set(tabs.map(tab => tab.id)).size, 3);
  assert.deepEqual(tabs.map(tab => tab.note), ['Original', other.note, 'Restored copy']);
  await run('edit', {...expected(combined), fields: {},
    tabs: tabs.map(tab => tab.id === copy.id ? {...tab, note: 'Edited copy'} : tab)});
  assert.deepEqual((await run('read', {id: combined.id})).tabs.map(tab => tab.note),
    ['Original', other.note, 'Edited copy']);
});

test('folder names match browser group searches and timeline rows',async()=>{
  const {run}=fixture();
  const folder=await run('create_folder',{name:'C++ Research'});
  const group=await run('create',{name:'Project',folder:folder.id,tabs:[alpha,beta]});
  await run('create',{name:'Other',tabs:[alpha]});
  const filter={query:'c++ research',whole_word:true};
  assert.deepEqual(await run('search',filter),{ids:[group.id],limited:false,operators:true});
  assert.deepEqual((await run('time_list',{filter})).rows.map(row=>row.group),[group.id,group.id]);
  assert.deepEqual(await run('search',{...filter,case_sensitive:true}),{ids:[],limited:false,operators:true});
});

test('the duplicate address filter finds saved copies across groups before applying search', async () => {
  const {run, commits} = fixture();
  const url = 'https://example.test/article';
  const first = await run('create', {name: 'First', tabs: [
    {url, title: 'Reading copy'}, {url: url + '?edition=2', title: 'Different edition'}
  ]});
  const second = await run('create', {name: 'Second', tabs: [{url, title: 'Reference copy'}]});
  const before = commits();
  const filter = {duplicates_only: true};
  const copies = await run('time_list', {filter});
  assert.equal(copies.duplicates_only, true);
  assert.equal(copies.total, 2);
  assert.deepEqual(new Set(copies.rows.map(row => row.group)), new Set([first.id, second.id]));
  assert(copies.rows.every(row => row.url === url));
  const narrowed = await run('time_list', {filter: {...filter, groups: [first.id], query: 'Reading'}});
  assert.deepEqual(narrowed.rows.map(row => row.title), ['Reading copy']);
  assert.equal(commits(), before);
});

test('old browser opening settings resolve to New window and explicit preferences win',async()=>{
  const fresh={openLibraryAfterSaveDefault:true};
  assert.equal((await fixture().run('read_settings')).open_library_after_save,false);
  assert.equal((await fixture({},fresh).run('read_settings')).open_library_after_save,true);
  const {run,reload}=fixture({settings:{open_target:'incognito',open_library_after_save:false}},fresh);
  const {settings}=await run('startup');
  assert.equal(settings.open_target,'new');
  assert.equal(settings.open_library_after_save,false);
  await run('write_settings',{settings:{open_target:'pinned',open_library_after_save:true}});
  reload();
  const saved=await run('read_settings');
  assert.equal(saved.open_target,'pinned');
  assert.equal(saved.open_library_after_save,true);
});

test('OneTab preview and import populate startup, statistics and timeline', async () => {
  const {run} = fixture();
  const text = 'https://example.test/1 | One\r\ninvalid | Two\r\n\r\nhttps://example.test/3 | Three\r\n';
  assert.deepEqual(await run('preview_onetab', {text}), {
    group_count: 2, tab_count: 3, invalid: [{line: 2, text: 'invalid | Two'}]
  });
  assert.deepEqual(await run('import_onetab', {text}), {group_count: 2, tab_count: 3});
  const startup = await run('startup');
  assert.equal(startup.total, 2);
  assert.equal(startup.folders.length, 1);
  assert.equal(startup.counter.at(-1).tab, 3);
  assert(startup.last_backup);
  const stats = await run('statistics');
  assert.equal(stats.tabs, 3);
  assert.equal(stats.undated, 3);
  assert.deepEqual(stats.sites.find(([domain]) => domain === 'example.test'), ['example.test', 2]);
  const time = await run('time_list', {filter: {site: 'example.test'}});
  assert.equal(time.total, 2);
  assert.deepEqual(time.rows.map(row => row.source_order), [0, 2]);
  assert.deepEqual(time.rows.map(row => row.added), [null, null]);
});

test('backups precede risky operations and restore, with daily and retention limits', async () => {
  const {run, advance, reload} = fixture();
  const before = await run('create', {name: 'Before', tabs: [alpha]});
  await run('write_settings', {settings: {open_limit: 13}});
  assert.deepEqual((await run('list_backups')).backups.map(item => item.reason), ['daily']);
  advance(1);
  await run('write_settings', {settings: {open_limit: 14}});
  assert.equal((await run('list_backups')).backups.filter(item => item.reason === 'daily').length, 2);
  const manual = await run('backup', {reason: 'manual'});
  await run('create', {name: 'After', tabs: [beta]});
  await run('move_to_trash', {id: before.id, bulk: true});
  assert.equal((await run('list_backups')).backups[0].reason, 'move_to_trash');
  await run('restore_backup', {file: manual.file});
  reload();
  assert.deepEqual((await run('list')).groups.map(group => group.id), [before.id]);
  assert.equal((await run('read_settings')).open_limit, 14);
  assert.equal((await run('list_trash')).total, 0);
  const recent = (await run('list_backups')).backups[0];
  assert.equal(recent.reason, 'before-restore');
  await run('restore_backup', {file: recent.file});
  assert.deepEqual((await run('list')).groups.map(group => group.name), ['After']);
  assert.equal((await run('list_trash')).total, 1);
  for (let attempt = 0; attempt < 21; attempt++) await run('backup', {reason: 'retention'});
  assert.equal((await run('list_backups')).backups.length, 20);
});

test('failed commit leaves persisted records and the live cache intact, then the queue recovers', async () => {
  const {run, records, failNextCommit, reload} = fixture();
  const group = await run('create', {name: 'Keep', tabs: [alpha]});
  const before = records();
  const quota = new DOMException('Disk full', 'QuotaExceededError');
  failNextCommit(quota);
  const failed = run('move_to_trash', {id: group.id, bulk: true});
  const queuedRead = run('startup');
  await assert.rejects(failed, error => error === quota);
  assert.deepEqual(records(), before);
  const state = await queuedRead;
  assert.deepEqual(state.groups, [group]);
  assert.equal(state.trash_total, 0);
  reload();
  assert.deepEqual((await run('list')).groups, [group]);
  await run('move_to_trash', {id: group.id});
  assert.equal((await run('list')).total, 0);
});

test('50 simultaneous create calls commit once each and retain every tab', async () => {
  const {run, reload, commits} = fixture();
  const groups = await Promise.all(Array.from({length: 50}, (_, index) =>
    run('create', {name: 'Group ' + index, tabs: [{url: 'https://example.test/' + index}]})));
  assert.equal(commits(), 50);
  assert.equal(new Set(groups.map(group => group.id)).size, 50);
  reload();
  assert.deepEqual((await run('list', {size: 100})).groups, groups);
  assert.equal((await run('statistics')).tabs, 50);
  assert.deepEqual((await run('startup')).counter.map(item => item.tab),
    Array.from({length: 50}, (_, index) => index + 1));
});

test('unauthorized tab loss rolls back the edit; an allowed removal leaves the old group in trash', async () => {
  const {run, records} = fixture();
  const group = await run('create', {name: 'Keep', tabs: [alpha, beta]});
  const before = records();
  await assert.rejects(run('edit', {...expected(group), tabs: [alpha]}), /tab count dropped/i);
  assert.deepEqual(records(), before);
  assert.equal((await run('read', {id: group.id})).tabs.length, 2);
  const edited = await run('edit', {...expected(group), tabs: [alpha], allowed_decrease: 1});
  assert.equal(edited.tab_count, 1);
  assert.equal((await run('list_trash')).groups[0].tab_count, 2);
});

test('library import is all-or-nothing for malformed, unsafe-key and oversized files', async () => {
  const {run, commits} = fixture();
  const group = await run('create', {name: 'Keep', tabs: [alpha]});
  const valid = (await run('export_library')).files;
  const id = '1'.repeat(26);
  const file = groupPath(id);
  const before = commits();
  for (const [files, reason] of [
    [{...valid, [file]: 'malformed'}, /Markdown header/],
    [{...valid, [file]: markdown(id, ['- [missing target'])}, /tab link/],
    [{...valid, [file]: markdown(id, [], {created: []})}, /Invalid group metadata/],
    [{...valid, [file]: markdown(id, []).replace('Fixture"', 'Fixture\u2028"')}, /line break/],
    [{...valid, 'settings.json': '{"rules":false}'}, /Invalid folder rules/],
    [{...valid, 'settings.json': '{"rules":[{"__proto__":{"polluted":true}}]}'}, /Unsafe object key/],
    [{...valid, 'settings.json': '{"constructor":{}}'}, /Unsafe object key/],
    [{...valid, '../../settings.json': '{}'}, /library path/],
    [{...valid, [file]: 'é'.repeat(5 * 1024 * 1024 + 1)}, /10 MB/]
  ]) {
    await assert.rejects(run('import_library', {files}), reason);
  }
  const maxFile = 'x'.repeat(10 * 1024 * 1024);
  const tooMany = Object.fromEntries(Array.from({length: 11}, (_, index) => ['file-' + index, maxFile]));
  await assert.rejects(run('import_library', {files: tooMany}), /100 MB/);
  await assert.rejects(run('create', JSON.parse('{"fields":{"constructor":{}}}')), /Unsafe object key/);
  assert.equal(commits(), before);
  assert.deepEqual((await run('list')).groups, [group]);
});

test('import remaps existing identities, preserves manual text and makes dangerous URLs inert', async () => {
  const {run} = fixture();
  const folder = await run('create_folder', {name: 'Reading'});
  const existing = await run('create', {name: 'Existing', folder: folder.id, tabs: [alpha]});
  const bundle = (await run('export_library')).files;
  const input = groupPath(existing.id);
  bundle[input] = markdown(existing.id, [
    '- [Script](<  JaVA\tScRipt:alert(1)>)',
    '- [Data](<data:text/html,Hello>)',
    '- [Script](<vbscript:example>)',
    '- [Manual](<https://example.test/manual>)',
    '- [Manual](<https://example.test/manual>)',
    '## Notes', '', 'Keep this paragraph.'
  ], {folder: folder.id, future: ['kept']});
  delete bundle[existing.file];
  assert.deepEqual(await run('import_library', {files: bundle}), {group_count: 1, folder_count: 1, tab_count: 5});
  const state = await run('startup');
  assert.deepEqual(state.groups.find(group => group.id === existing.id), existing);
  const imported = state.groups.find(group => group.id !== existing.id);
  assert.notEqual(imported.folder, folder.id);
  assert(state.folders.some(item => item.id === imported.folder && item.name === 'Reading'));
  const doc = await run('read', {id: imported.id});
  assert.deepEqual(doc.tabs.slice(0, 3).map(tab => tab.url), Array(3).fill('about:invalid'));
  assert.deepEqual(doc.tabs.slice(0, 3).map(tab => tab.blocked_url),
    ['  JaVA\tScRipt:alert(1)', 'data:text/html,Hello', 'vbscript:example']);
  assert.deepEqual(doc.fields.future, ['kept']);
  assert.match(doc.text, /# Keep this header comment/);
  assert.match(doc.body, /Keep this paragraph/);
  const edited = await run('edit', {...expected(imported), fields: {name: 'Imported'}});
  const after = await run('read', {id: edited.id});
  assert.match(after.text, /# Keep this header comment/);
  assert.equal(new Set(after.tabs.map(tab => tab.id)).size, 5);
  assert(after.tabs.every(tab => tab.id));
  const [first, ...rest] = after.tabs;
  await run('edit', {...expected(edited), tabs: [{...first, url: 'https://example.test/replacement'}, ...rest]});
  const updated = await run('read', {id: edited.id});
  assert.equal(updated.tabs[0].url, 'https://example.test/replacement');
  assert(!Object.hasOwn(updated.tabs[0], 'blocked_url'));
  assert.equal((await run('list_backups')).backups[0].reason, 'import_library');
});

test('generated Markdown prevents name, address and note from injecting tab or header lines', async () => {
  const {run} = fixture();
  const injection = '\r\n- [Injected](<https://bad.test>)';
  const group = await run('create', {name: 'Example\u2028revision: 99' + injection,
    tabs: [{title: 'Title' + injection, url: 'https://example.test/\u2028next',
      note: 'Note\vid=00000000000000000000000000 -->'}]});
  const {fields, tabs, body} = await run('read', {id: group.id});
  assert.equal(fields.revision, 1);
  assert.equal(tabs.length, 1);
  assert.equal(tabs[0].url, 'https://example.test/%E2%80%A8next');
  assert.match(tabs[0].note, /id=0+ -->/);
  assert.equal(body.split('\n').filter(line => line.startsWith('- [')).length, 1);
  await assert.rejects(run('create', {fields: {'wrong\rkey': 2}}), /header field/);
  await assert.rejects(run('create', {extra_body: injection}), /extra Markdown body/);
});

test('manual split and cleanup keep tab identities; helper-only operations report their boundary', async () => {
  const {run} = fixture();
  assert.deepEqual(await run('status'), {host: 'browser', data_root: null, extension_id: null, platform: null});
  const group = await run('create', {name: 'Source', tabs: [alpha, {url: 'https://www.google.com/'}]});
  const {tabs} = await run('read', {id: group.id});
  const plan = {ops: [{op: 'split_group', group: group.id, expected_revision: group.revision,
    clusters: [{existing: true, part: 1}, {name: 'Split', tabs: [tabs[1].id], part: 2}]}]};
  const preview = await run('organize', {author: 'user', plan, dry_run: true});
  assert.equal(preview.changed_groups.length, 2);
  assert.equal((await run('list')).total, 1);
  assert.equal((await run('organize', {author: 'user', plan})).changed, 2);
  assert.equal((await run('preview_cleanup')).blank_page, 1);
  assert.equal((await run('cleanup_by_rules')).changed, 2);
  const clean = (await run('list')).groups.find(item => item.special === 'cleanup');
  assert.deepEqual(await run('keep_cleanup', {group: clean.id, tab: tabs[1].id}), {kept: tabs[1].id});
  assert.equal((await run('preview_cleanup')).candidates.length, 0);
  assert.equal((await run('statistics')).tabs, 2);

  for (const [op, result] of Object.entries({
    list_suggestions: {suggestions: []}, organize_journals: {journals: []},
    conflicts: {files: []}, read_conflict: {}
  })) assert.deepEqual(await run(op), result);
  for (const [op, request] of [
    ['accept_suggestion'], ['reject_suggestion'], ['resolve_conflict'], ['undo_organize'], ['ai_mode'],
    ['write_settings', {settings: {ai_mode: 'approval'}}], ['organize', {author: 'ai', plan}]
  ]) await assert.rejects(run(op, request), error => error.message === t('errHelperOnly'));
});

test('sort_tabs reorders a group in one plan step, previews it and refuses bad orders and locked groups', async () => {
  const {run} = fixture();
  const group = await run('create', {name: 'Sort', tabs: [alpha, beta, {title: 'Gamma', url: 'https://example.test/c'}]});
  const ids = (await run('read', {id: group.id})).tabs.map(tab => tab.id);
  const reversed = [...ids].reverse();
  const plan = order => ({ops: [{op: 'sort_tabs', group: group.id, expected_revision: group.revision, order}]});

  const preview = await run('organize', {author: 'user', plan: plan(reversed), dry_run: true});
  assert.equal(preview.ops[0].status, 'applied');
  assert.deepEqual((await run('read', {id: group.id})).tabs.map(tab => tab.id), ids);

  const bad = await run('organize', {author: 'user', plan: plan([ids[0], ids[0], ids[1]])});
  assert.equal(bad.ops[0].status, 'rejected');
  assert.equal((await run('organize', {author: 'user', plan: plan(ids.slice(1))})).ops[0].status, 'rejected');

  assert.equal((await run('organize', {author: 'user', plan: plan(reversed)})).changed, 1);
  const sorted = await run('read', {id: group.id});
  assert.deepEqual(sorted.tabs.map(tab => tab.id), reversed);
  assert.equal(sorted.fields.revision, group.revision + 1);

  // Undo is the same step with the previous order and the new revision.
  const undo = {ops: [{op: 'sort_tabs', group: group.id, expected_revision: sorted.fields.revision, order: ids}]};
  await run('organize', {author: 'user', plan: undo});
  assert.deepEqual((await run('read', {id: group.id})).tabs.map(tab => tab.id), ids);

  const current = await run('read', {id: group.id});
  await run('edit', {id: group.id, expected_revision: current.fields.revision, expected_summary: current.summary,
    fields: {locked: true}});
  const locked = await run('read', {id: group.id});
  const refused = await run('organize', {author: 'user', plan: {ops: [{op: 'sort_tabs', group: group.id,
    expected_revision: locked.fields.revision, order: reversed}]}});
  assert.equal(refused.ops[0].status, 'rejected');
  await assert.rejects(run('organize', {author: 'ai', plan: plan(reversed)}), error => error.message === t('errHelperOnly'));
});

test('pinned state is stored per tab and the include_pinned setting defaults off', async () => {
  const {run} = fixture();
  assert.equal((await run('read_settings')).include_pinned, false);
  assert.equal((await run('write_settings', {settings: {include_pinned: true}})).include_pinned, true);
  const group = await run('create', {name: 'Pins', tabs: [{...alpha, pinned: true}, {...beta, pinned: false}, {url: 'https://example.test/c'}]});
  assert.deepEqual((await run('read', {id: group.id})).tabs.map(tab => tab.pinned), [true, false, undefined]);
});

test('IndexedDB uses one strict write transaction, resolves on completion and forwards abort causes', async () => {
  const opens = [];
  const requests = [];
  const calls = [];
  const store = {
    put: (value, key) => calls.push(['put', key, value]),
    delete: key => calls.push(['delete', key]),
    openCursor: () => {
      const request = {};
      requests.push(request);
      return request;
    }
  };
  const transactions = [];
  let closes = 0;
  const db = {
    createObjectStore: name => calls.push(['createObjectStore', name]),
    close: () => { closes++; },
    transaction(...args) {
      const transaction = {args, objectStore: () => store, abort() { this.onabort(); }};
      transactions.push(transaction);
      return transaction;
    }
  };
  const factory = {
    open(name, version) {
      const request = {name, version, result: db};
      opens.push(request);
      return request;
    }
  };
  const flush = () => new Promise(resolve => setImmediate(resolve));
  const adapter = idbAdapter('test-raf', factory);
  const loaded = adapter.load();
  assert.equal(opens[0].name, 'test-raf');
  assert.equal(opens[0].version, 1);
  opens[0].onupgradeneeded();
  opens[0].onsuccess();
  await flush();
  assert.deepEqual(transactions[0].args, ['records', 'readonly']);
  requests[0].result = {key: 'settings', value: {open_limit: 5}, continue() {}};
  requests[0].onsuccess();
  requests[0].result = null;
  requests[0].onsuccess();
  transactions[0].oncomplete();
  assert.deepEqual({...await loaded}, {settings: {open_limit: 5}});

  let committed = false;
  const write = adapter.commit({puts: {counter: [2]}, deletes: ['last-save']})
    .then(() => { committed = true; });
  await flush();
  assert.equal(committed, false);
  assert.equal(transactions.length, 2);
  assert.deepEqual(transactions[1].args, ['records', 'readwrite', {durability: 'strict'}]);
  assert.deepEqual(calls, [
    ['createObjectStore', 'records'], ['put', 'counter', [2]], ['delete', 'last-save']
  ]);
  transactions[1].oncomplete();
  await write;
  assert.equal(committed, true);

  const failure = adapter.commit({puts: {}, deletes: []});
  const quota = new DOMException('Quota exceeded', 'QuotaExceededError');
  const rejected = assert.rejects(failure, error => error === quota);
  await flush();
  transactions[2].onerror({target: {error: quota}});
  transactions[2].onabort();
  await rejected;

  db.onversionchange();
  assert.equal(closes, 1);
  const reopened = adapter.commit({puts: {}, deletes: []});
  assert.equal(opens.length, 2);
  opens[1].onsuccess();
  await flush();
  transactions[3].oncomplete();
  await reopened;
});

test('folder sync backs up before its single commit and rolls back invalid or failed changes', async () => {
  const {run, records, commits, failNextCommit} = fixture();
  const first = await run('create', {name: 'First', tabs: [alpha]});
  const second = await run('create', {name: 'Second', tabs: [beta]});
  const path = first.file;
  const original = records(), previous = commits();
  const upserts = {[path]: markdown(first.id, [], {name: 'Updated'})};
  const changes = {upserts, removes: [second.id]};
  const bad = {...changes, copies: {[second.file]: 'broken'}};
  await assert.rejects(run('apply_folder_changes', bad), /Invalid Markdown/);
  await assert.rejects(run('apply_folder_changes', {...changes, expected: 'stale'}), /changed during sync/);
  await assert.rejects(run('apply_folder_changes', {upserts: {'settings.json': '{}'}}), /Invalid library path/);
  assert.deepEqual(records(), original);
  assert.equal(commits(), previous);

  failNextCommit(Error('disk full'));
  await assert.rejects(run('apply_folder_changes', changes), /disk full/);
  assert.deepEqual(records(), original);
  const result = await run('apply_folder_changes', changes);
  assert.equal(commits(), previous + 1);
  assert.equal(result.updated, 1);
  assert.equal(result.trashed, 1);
  assert.equal((await run('read', {id: first.id})).fields.name, 'Updated');
  const backup = Object.values(records()).find(record => record.reason === 'apply_folder_changes');
  assert.deepEqual(backup.records['group:' + first.id], original['group:' + first.id]);
  assert.deepEqual(backup.records['group:' + second.id], original['group:' + second.id]);
});

test('external import files make dangerous addresses inert before reaching the helper', async () => {
  const {externalImportFiles} = await import('./local-store.js');
  const files = externalImportFiles([{name: 'x', tabs: [{url: 'javascript:alert(1)', title: 'bad'}, {url: 'https://example.com', title: 'ok'}]}], 'toby', 'x', 'too big');
  const text = Object.values(files)[0];
  assert.doesNotMatch(text, /\]\(javascript:/i);
  assert.match(text, /https:\/\/example\.com/);
});

// Shape follows Tab Session Manager's saveCurrentSession() (src/background/save.js) and export.js.
const tsmSession = (extra = {}) => ({
  windows: {
    '101': {
      '7': {id: 7, index: 1, windowId: 101, groupId: 55, pinned: false, title: 'Second', url: 'https://example.test/two',
        favIconUrl: 'https://example.test/f.ico', incognito: false, sessionHistory: [{url: 'https://old.test'}]},
      '6': {id: 6, index: 0, windowId: 101, groupId: -1, pinned: true, title: 'Pinned', url: 'https://example.test/one'},
      '8': {id: 8, index: 2, windowId: 101, groupId: -1, title: '', url: 'javascript:alert(1)'},
      '9': {id: 9, index: 3, windowId: 101, groupId: -1, title: 'No URL'}
    },
    '202': {'12': {id: 12, index: 0, windowId: 202, groupId: 55, title: 'Other window', url: 'https://example.test/three'}}
  },
  windowsNumber: 2, windowsInfo: {'101': {id: 101, type: 'normal'}, '202': {id: 202, type: 'normal'}},
  tabsNumber: 5, name: 'Research', date: 1706958733000, lastEditedTime: 1707000000000, tag: ['work'],
  sessionStartTime: 1706950000000, id: 'b2f5', tabGroups: [{id: 55, windowId: 101, title: 'Papers', color: 'blue', collapsed: true}],
  ...extra
});

test('Tab Session Manager sessions keep window and tab order, pinned state, groups and dates', () => {
  const prepared = prepareImport(JSON.stringify([tsmSession(), tsmSession({name: '', date: '2024-02-03T11:12:13Z', tabGroups: undefined})]));
  assert.equal(prepared.op, 'import_external');
  assert.equal(prepared.group_count, 2);
  assert.equal(prepared.tab_count, 8);
  assert.equal(prepared.skipped, t('importSkippedTsm'));
  const docs = [...importFiles(prepared.files).groups.values()];
  const [first, second] = docs;
  assert.equal(first.fields.name, 'Research');
  assert.equal(first.fields.created, '2024-02-03T11:12:13.000Z');
  assert.equal(first.fields.updated, '2024-02-03T22:40:00.000Z');
  assert.deepEqual(first.tabs.map(tab => [tab.url, tab.title, tab.source_order, tab.source_window]), [
    ['https://example.test/one', 'Pinned', 0, 0], ['https://example.test/two', 'Second', 1, 0],
    ['about:invalid', 'javascript:alert(1)', 2, 0], ['https://example.test/three', 'Other window', 3, 1]]);
  assert.equal(first.tabs[0].pinned, true);
  assert.equal(first.tabs[0].tab_group, undefined);
  assert.deepEqual(first.tabs[1].tab_group, {name: 'Papers', color: 'blue', collapsed: true});
  assert.equal(first.tabs[3].tab_group, undefined); // group 55 belongs to window 101, not 202
  assert.equal(second.fields.name, 'Tab Session Manager 2024-02-03');
  assert.equal(second.tabs[1].tab_group, undefined);
});

test('Tab Session Manager detection needs its session keys and does not capture other JSON', () => {
  assert.throws(() => prepareImport('[]'), {message: t('errNothingToImport')});
  assert.throws(() => prepareImport(JSON.stringify([{windows: {}, name: 'x'}])), {message: t('errNothingToImport')});
  assert.throws(() => prepareImport(JSON.stringify([tsmSession({windows: {'1': {'2': {url: ''}}}})])),
    {message: t('errNothingToImport')});
  assert.equal(prepareImport(JSON.stringify({sessions: [{name: 'SB', windows: [{tabs: [alpha]}]}]})).op, 'import_external');
  assert.equal(prepareImport(JSON.stringify({sessions: [{name: 'SB', windows: [{tabs: [alpha]}]}]})).skipped, undefined);
});
