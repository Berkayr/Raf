import test from 'node:test';
import assert from 'node:assert/strict';
import {sortedTabIds, sortPlan} from './tab-sort.js';

const tabs = [
  {id: 'c', title: 'Zebra', url: 'https://www.b.example/x', added: '2026-03-01T00:00:00Z'},
  {id: 'a', title: 'apple 10', url: 'http://a.example/', added: '2026-01-01T00:00:00Z'},
  {id: 'b', title: 'Apple 2', url: 'https://a.example/z', added: null},
  {id: 'd', title: '', url: 'https://c.example/', added: '2026-02-01T00:00:00Z'}
];

test('sorts by title with natural numbers and falls back to the address', () => {
  assert.deepEqual(sortedTabIds(tabs, 'title', 'en'), ['b', 'a', 'd', 'c']);
});

test('sorts by address ignoring scheme and www, stable for equal keys', () => {
  assert.deepEqual(sortedTabIds(tabs, 'address', 'en'), ['a', 'b', 'c', 'd']);
  assert.deepEqual(sortedTabIds([{id: '2', url: 'https://x.test/'}, {id: '1', url: 'http://www.x.test/'}], 'address'),
    ['2', '1']);
});

test('sorts by date added oldest first and keeps undated tabs last', () => {
  assert.deepEqual(sortedTabIds(tabs, 'added', 'en'), ['a', 'd', 'c', 'b']);
});

test('does not mutate the input and rejects unknown keys', () => {
  const copy = structuredClone(tabs);
  sortedTabIds(tabs, 'title', 'en');
  assert.deepEqual(tabs, copy);
  assert.throws(() => sortedTabIds(tabs, 'size'), /Invalid sort key/);
});

test('plan carries the revision and is null when nothing would change', () => {
  const plan = sortPlan({id: 'G', revision: 4}, tabs, 'added', 'en');
  assert.deepEqual(plan, {ops: [{op: 'sort_tabs', group: 'G', expected_revision: 4, order: ['a', 'd', 'c', 'b']}]});
  const ordered = plan.ops[0].order.map(id => tabs.find(tab => tab.id === id));
  assert.equal(sortPlan({id: 'G', revision: 5}, ordered, 'added', 'en'), null);
});
