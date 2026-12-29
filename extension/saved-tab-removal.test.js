import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {withoutRows} from './tab-tree.js';

const source = readFileSync(new URL('./library.js', import.meta.url), 'utf8');
const readSource = source.slice(source.indexOf('async function readSavedGroup('), source.indexOf('async function editSavedFields('));
const timeRowSource = source.slice(source.indexOf('async function removeSavedTab('), source.indexOf('async function renderTime('));

function removalFromTimeRow(tabs, fields = {}, refreshError) {
  const group = {id: 'group', name: 'Examples'};
  const current = {tabs, summary: 'current-summary', fields};
  const calls = [];
  const buttons = new Map();
  const node = () => ({dataset: {}, append() {}});
  const dependencies = {
    state: {groups: [group], selectedTabs: new Map([['group', new Set(['selected', 'other'])]])}, text: node, document: {createElement: node},
    setFavicon() {}, savedLink: node, handleSavedLink() {}, fullDate() {}, withoutRows,
    supports: {notifications: true}, t: key => key, button: node, folderName() {}, tabSelector() {},
    iconButton: (icon, label, action) => buttons.set(label, action),
    shown: removals => calls.push({undo: removals}),
    ask: async request => {
      calls.push(request);
      if (request.op === 'read_many') return {documents: {[group.id]: current}};
      if (request.op === 'move_to_trash') return {file: 'trash/group.md'};
    },
    refresh: async () => {calls.push('refresh'); if (refreshError) throw refreshError;}, report() {},
    writeGroup: async (target, fields, remaining, allowedRemoval, snapshot) => {
      calls.push({target, fields, remaining, allowedRemoval, snapshot});
    }
  };
  const render = new Function(...Object.keys(dependencies),
    `${readSource}\n${timeRowSource}\nshowRemoved = shown;\nreturn timeRow;`)(...Object.values(dependencies));
  render({group: group.id, id: 'selected', url: 'https://selected.test/', added: '2026-01-01'});
  return {remove: buttons.get('removeFromList'), calls, group, current, selected: dependencies.state.selectedTabs,
    read: {op: 'read_many', ids: [group.id]}};
}

test('removing a stale time row keeps the other saved tab and refreshes the list', async () => {
  const {remove, calls, read} = removalFromTimeRow([{id: 'other'}]);
  await assert.rejects(remove(), /errTabMissing/);
  assert.deepEqual(calls, [read, 'refresh']);
});

test('removing a current time row trashes only a group whose last tab was selected', async () => {
  const single = removalFromTimeRow([{id: 'selected'}]);
  await single.remove();
  assert.deepEqual(single.calls, [single.read,
    {op: 'move_to_trash', id: single.group.id, expected_summary: single.current.summary}, 'refresh',
    {undo: [{group: single.group, removed: single.current.tabs, file: 'trash/group.md'}]}
  ]);
  assert.equal(single.selected.size, 0);

  const other = {id: 'other'};
  const multiple = removalFromTimeRow([{id: 'selected'}, other]);
  await multiple.remove();
  assert.deepEqual(multiple.calls, [multiple.read, {target: multiple.group, fields: {}, remaining: [other],
    allowedRemoval: 1, snapshot: multiple.current}, 'refresh',
  {undo: [{group: multiple.group, removed: [multiple.current.tabs[0]], before: multiple.current.tabs}]}]);
  // The removed row no longer counts as selected.
  assert.deepEqual(multiple.selected, new Map([['group', new Set(['other'])]]));
});

test('removing a time row respects a group locked after the row was drawn', async () => {
  const {remove, calls, read} = removalFromTimeRow([{id: 'selected'}], {locked: true});
  await assert.rejects(remove(), /errLockedDelete/);
  assert.deepEqual(calls, [read]);
});

test('a removed tab can be put back even when the list cannot refresh', async () => {
  const {remove, calls} = removalFromTimeRow([{id: 'selected'}, {id: 'other'}], {}, Error('offline'));
  await remove().catch(() => {});
  assert.equal(calls.at(-1).undo?.[0].removed.length, 1);
});
