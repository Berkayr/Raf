import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';

const source = readFileSync(new URL('./library.js', import.meta.url), 'utf8');
const readSource = source.slice(source.indexOf('async function readSavedGroup('), source.indexOf('async function editSavedFields('));
const timeRowSource = source.slice(source.indexOf('async function removeSavedTab('), source.indexOf('async function renderTime('));

function removalFromTimeRow(tabs, fields = {}) {
  const group = {id: 'group', name: 'Examples'};
  const current = {tabs, summary: 'current-summary', fields};
  const calls = [];
  const buttons = new Map();
  const node = () => ({dataset: {}, append() {}});
  const dependencies = {
    state: {groups: [group]}, text: node, document: {createElement: node},
    setFavicon() {}, savedLink: node, handleSavedLink() {}, fullDate() {},
    supports: {notifications: true}, t: key => key, button: node, folderName() {}, tabSelector() {},
    iconButton: (icon, label, action) => buttons.set(label, action),
    ask: async request => {
      calls.push(request);
      if (request.op === 'read_many') return {documents: {[group.id]: current}};
    },
    refresh: async () => {calls.push('refresh');},
    change: async (target, fields, remaining, allowedRemoval, snapshot) => {
      calls.push({target, fields, remaining, allowedRemoval, snapshot});
    }
  };
  const render = new Function(...Object.keys(dependencies),
    `${readSource}\n${timeRowSource}\nreturn timeRow;`)(...Object.values(dependencies));
  render({group: group.id, id: 'selected', url: 'https://selected.test/', added: '2026-01-01'});
  return {remove: buttons.get('removeFromList'), calls, group, current,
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
    {op: 'move_to_trash', id: single.group.id, expected_summary: single.current.summary}, 'refresh'
  ]);

  const other = {id: 'other'};
  const multiple = removalFromTimeRow([{id: 'selected'}, other]);
  await multiple.remove();
  assert.deepEqual(multiple.calls, [multiple.read, {target: multiple.group, fields: {}, remaining: [other],
    allowedRemoval: 1, snapshot: multiple.current}]);
});

test('removing a time row respects a group locked after the row was drawn', async () => {
  const {remove, calls, read} = removalFromTimeRow([{id: 'selected'}], {locked: true});
  await assert.rejects(remove(), /errLockedDelete/);
  assert.deepEqual(calls, [read]);
});
