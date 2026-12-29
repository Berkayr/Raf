import test from 'node:test';
import assert from 'node:assert/strict';
import {linkRows, moveRow, openerPairs, tabTree, visibleRows, withoutRows} from './tab-tree.js';
import {putBack} from './saved-tab-restore.js';

const tab = (id, opener) => ({id, title: id.toUpperCase(), ...(opener ? {opener} : {})});
const shape = tabs => tabTree(tabs).map(({tab, depth}) => '-'.repeat(depth) + tab.id).join(' ');
const links = tabs => tabs.map(({id, opener}) => opener ? `${id}<${opener}` : id).join(' ');

test('rows without an opener keep their order and stay on one level', () => {
  const tabs = [tab('b'), tab('a'), {id: null, title: 'no id'}, {id: null, title: 'no id either'}];
  assert.deepEqual(tabTree(tabs), tabs.map(tab => ({tab, depth: 0, size: 0})));
  assert.deepEqual(moveRow(tabs, 'b', 'a'), [tabs[1], tabs[0], ...tabs.slice(2)]);
  assert.deepEqual(moveRow(tabs, 'a', 'b'), [tabs[1], tabs[0], ...tabs.slice(2)]);
  assert.deepEqual(withoutRows(tabs, [tabs[0]]), tabs.slice(1));
});

test('a tab stands below its opener, also when the file lists it earlier', () => {
  const tabs = [tab('grandchild', 'child'), tab('root'), tab('other'), tab('child', 'root'), tab('second', 'root')];
  assert.equal(shape(tabs), 'root -child --grandchild -second other');
  assert.deepEqual(tabTree(tabs).map(row => row.size), [3, 1, 0, 0, 0]);
  assert.deepEqual(visibleRows(tabTree(tabs), ({id}) => id === 'child').map(({tab}) => tab.id), ['root', 'child', 'second', 'other']);
  assert.deepEqual(visibleRows(tabTree(tabs), ({id}) => id === 'root').map(({tab}) => tab.id), ['root', 'other']);
});

test('a missing opener, a loop or a repeated id never hides a row', () => {
  assert.equal(shape([tab('a', 'gone'), tab('b', 'b')]), 'a b');
  assert.equal(shape([tab('a', 'c'), tab('b', 'a'), tab('c', 'b'), tab('d', 'c')]), 'c -a --b -d');
  assert.equal(shape([tab('a'), tab('a'), tab('b', 'a')]), 'a -b a');
  const chain = Array.from({length: 3000}, (_, index) => tab('t' + index, index && 't' + (index - 1)));
  assert.equal(tabTree(chain).at(-1).depth, 2999);
});

test('a dragged row takes its branch along and never lands inside it', () => {
  const tabs = [tab('a'), tab('b', 'a'), tab('c', 'b'), tab('d'), tab('e', 'd')];
  assert.equal(moveRow(tabs, 'a', 'c'), null);
  assert.equal(shape(moveRow(tabs, 'a', 'd')), 'd -e a -b --c');
  assert.equal(shape(moveRow(tabs, 'd', 'a')), 'd -e a -b --c');
  // Beside a child, the row becomes a child of the same opener; beside a root it stops being one.
  assert.equal(links(moveRow(tabs, 'd', 'b')), 'a d<a e<d b<a c<b');
  assert.equal(links(moveRow(tabs, 'b', 'd')), 'a d e<d b c<b');
  assert.equal(moveRow(tabs, 'a', 'missing'), null);
  // An opener that waits in another group stays on record while the row only changes its place.
  assert.equal(links(moveRow([tab('x', 'elsewhere'), tab('y')], 'x', 'y')), 'y x<elsewhere');
});

test('children of a removed row move up, and undo gives them back', () => {
  const before = [tab('a'), tab('b', 'a'), tab('c', 'b'), tab('d', 'c')];
  const removed = [before[1], before[2]];
  const left = withoutRows(before, removed);
  assert.equal(links(left), 'a d<a');
  assert.deepEqual(putBack(before, removed, left), before);
  assert.equal(links(withoutRows(before, [before[0]])), 'b c<b d<c');
  assert.deepEqual(putBack(before, [before[0]], withoutRows(before, [before[0]])), before);
  // Moved under another tab since then: that choice stays.
  assert.equal(links(putBack(before, removed, [...left.slice(0, 1), tab('e'), tab('d', 'e')])), 'a b<a c<b e d<e');
  const loop = [tab('x', 'y'), tab('y', 'x'), tab('z', 'x')];
  assert.equal(links(withoutRows(loop, [loop[0]])), 'y z<y');
});

test('only relations inside the saved list are written, without a loop', () => {
  let next = 0;
  const link = (openers, rows) => linkRows(openers.map((opener, index) => ({id: index + 1, opener})), rows,
    ({opener}) => opener, () => 'new' + ++next);
  const rows = ['one', 'two', 'three', 'four'].map(title => ({title}));
  assert.equal(link([undefined, 99, undefined, undefined], rows), rows);
  assert.deepEqual(link([undefined, 1, 2, 77], rows), [{title: 'one', id: 'new1'}, {title: 'two', id: 'new2', opener: 'new1'},
    {title: 'three', id: 'new3', opener: 'new2'}, {title: 'four'}]);
  assert.equal(shape(link([2, 1, undefined, undefined], rows.map((row, index) => ({...row, id: 'r' + index})))), 'r1 -r0 r2 r3');
  // A linked group keeps what it knew when the browser has forgotten it.
  assert.deepEqual(link([undefined, undefined, 1], [{id: 'a'}, {id: 'b', opener: 'a'}, {title: 'new'}]),
    [{id: 'a'}, {id: 'b', opener: 'a'}, {title: 'new', id: 'new4', opener: 'a'}]);
});

test('opened tabs name the nearest opener that was opened with them', () => {
  const saved = [tab('a'), tab('b', 'a'), tab('c', 'b'), tab('d', 'c')];
  const opened = (ids, reused = []) => saved.filter(({id}) => ids.includes(id))
    .map(tab => ({tab, result: {id: tab.id + '-tab'}, reused: reused.includes(tab.id)}));
  assert.deepEqual(openerPairs(saved, opened(['a', 'b', 'd'])), [['b-tab', 'a-tab'], ['d-tab', 'b-tab']]);
  assert.deepEqual(openerPairs(saved, opened(['b'])), []);
  assert.deepEqual(openerPairs(saved, opened(['a', 'b', 'c'], ['a', 'b'])), [['c-tab', 'b-tab']]);
});
