import assert from 'node:assert/strict';
import {test} from 'node:test';
import {t} from './i18n.js';
import {createLocalStore} from './local-store.js';
import {transferSavedTab} from './saved-tab-drop.js';

const url = 'https://move.test/';
let reloads = 0;

async function library({twin = false} = {}) {
  let records = {};
  const store = createLocalStore({t, adapter: {
    load: async () => structuredClone(records),
    commit: async ({puts, deletes}) => {
      records = {...records, ...structuredClone(puts)};
      for (const key of deletes) delete records[key];
    }}});
  const make = async (name, tabs) => ({id: (await store.run({op: 'create', name, tabs})).id});
  const source = await make('Source', [{title: 'Move', url}, {title: 'Stay', url: 'https://stay.test/'}]);
  const target = await make('Target', [{title: 'Old', url: 'https://old.test/'}]);
  const read = group => store.run({op: 'read', id: group.id});
  const save = (group, fields, tabs, allowed_decrease, current) => store.run({op: 'edit', id: group.id, fields, tabs,
    allowed_decrease, expected_revision: current.fields.revision, expected_summary: current.summary});
  const tab = (await read(source)).tabs[0];
  if (twin) {
    const current = await read(target);
    await save(target, {}, [...current.tabs, tab], 0, current);
  }
  const fault = {source: false, lostReply: false};
  const write = async (group, ...rest) => {
    if (fault.source && group === source) throw Error('source refused');
    const result = await save(group, ...rest);
    if (fault.lostReply && group === target) throw Error('reply lost');
    return result;
  };
  let kept = {}, transfer = transferSavedTab;
  const session = {
    get: async key => structuredClone(key === null ? kept : {[key]: kept[key]}),
    set: async values => { kept = {...kept, ...JSON.parse(JSON.stringify(values))}; },
    remove: async key => { delete kept[key]; }
  };
  const move = (copy = false) => transfer(source, target, tab.id, copy, {read, write, session});
  const reload = async () => { ({transferSavedTab: transfer} = await import(`./saved-tab-drop.js?reload=${++reloads}`)); };
  const count = async group => (await read(group)).tabs.filter(item => item.url === url).length;
  return {move, reload, count, fault, read, save, source, target, tab};
}

test('dragging again after the source refused the move does not add a second row', async () => {
  const s = await library();
  s.fault.source = true;
  await assert.rejects(s.move());
  await assert.rejects(s.move());
  assert.deepEqual([await s.count(s.source), await s.count(s.target)], [1, 1]);
  s.fault.source = false;
  await s.move();
  assert.deepEqual([await s.count(s.source), await s.count(s.target)], [0, 1]);
});

test('a target row whose reply was lost is recognised on the next drag', async () => {
  const s = await library();
  s.fault.lostReply = true;
  await assert.rejects(s.move(), /reply lost/);
  s.fault.lostReply = false;
  await s.move();
  assert.deepEqual([await s.count(s.source), await s.count(s.target)], [0, 1]);
});

test('an identical row that was there before and later copies stay', async () => {
  const s = await library({twin: true});
  s.fault.source = true;
  await assert.rejects(s.move());
  assert.equal(await s.count(s.target), 2);
  await s.move(true);
  assert.equal(await s.count(s.target), 3);
  s.fault.source = false;
  await s.move();
  assert.deepEqual([await s.count(s.source), await s.count(s.target)], [0, 3]);
});

test('a copy made after the moved row was removed is not mistaken for it', async () => {
  const s = await library();
  s.fault.source = true;
  await assert.rejects(s.move());
  const current = await s.read(s.target);
  await s.save(s.target, {}, current.tabs.filter(tab => tab.url !== url), 1, current);
  await s.move(true);
  s.fault.source = false;
  await s.move();
  assert.deepEqual([await s.count(s.source), await s.count(s.target)], [0, 2]);
});

test('a source tab edited after the failed move is moved with its edit', async () => {
  const s = await library();
  s.fault.source = true;
  await assert.rejects(s.move());
  s.fault.source = false;
  const current = await s.read(s.source);
  await s.save(s.source, {}, current.tabs.map(tab => tab.url === url ? {...tab, note: 'New note'} : tab), 0, current);
  await s.move();
  assert.equal(await s.count(s.source), 0);
  assert.deepEqual((await s.read(s.target)).tabs.filter(tab => tab.url === url).map(tab => tab.note), ['New note']);
});

test('a move repeated after the page was reloaded does not add a second row', async () => {
  for (const [fault, twin, rows] of [['source', false, 1], ['lostReply', true, 2]]) {
    const s = await library({twin});
    s.fault[fault] = true;
    await assert.rejects(s.move());
    s.fault[fault] = false;
    await s.reload();
    await s.move();
    assert.deepEqual([await s.count(s.source), await s.count(s.target)], [0, rows], fault);
  }
});

test('two separate drags of the same tab address stay two rows after a clean move', async () => {
  const s = await library();
  await s.move();
  const current = await s.read(s.source);
  await s.save(s.source, {}, [...current.tabs, s.tab], 0, current);
  await s.move();
  assert.deepEqual([await s.count(s.source), await s.count(s.target)], [0, 2]);
});
