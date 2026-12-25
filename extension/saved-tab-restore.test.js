import assert from 'node:assert/strict';
import {test} from 'node:test';
import {putBack} from './saved-tab-restore.js';

const tabs = (...ids) => ids.map(id => ({id, title: id}));
const ids = list => list.map(tab => tab.id).join('');

test('removed tabs return to their places', () => {
  const before = tabs('a', 'b', 'c', 'd', 'e');
  for (const gone of ['a', 'e', 'bc', 'ace', 'abcde']) {
    const removed = before.filter(tab => gone.includes(tab.id));
    assert.equal(ids(putBack(before, removed, before.filter(tab => !removed.includes(tab)))), 'abcde', gone);
  }
});

test('changes made after the removal are kept', () => {
  const before = tabs('a', 'b', 'c');
  const edited = {id: 'c', title: 'edited'};
  assert.deepEqual(putBack(before, [before[1]], [edited, {id: 'new'}, before[0]]),
    [edited, {id: 'new'}, before[0], before[1]]);
  // Another page may have restored it already.
  assert.deepEqual(putBack(before, [before[1]], before), before);
});

test('a tab without an id returns after its neighbour', () => {
  const before = [{id: 'a'}, {id: null, title: 'old'}, {id: 'b'}];
  assert.deepEqual(putBack(before, [before[1]], [before[0], before[2]]), before);
});

test('one of two rows with the same id returns', () => {
  const before = [{id: 'a', note: 'first'}, {id: 'b'}, {id: 'a', note: 'second'}];
  assert.deepEqual(putBack(before, [before[2]], before.slice(0, 2)), before);
});

test('a tab returns after a neighbour that only got its id when the removal was written', () => {
  const before = [{id: null, title: 'old', url: 'https://old.test/'}, {id: 'b'}];
  const now = [{...before[0], id: 'new'}];
  assert.deepEqual(putBack(before, [before[1]], now), [now[0], before[1]]);
});

test('repeating an undo that was already written does not add a tab without an id twice', () => {
  const twin = {id: null, title: 'old', url: 'https://old.test/', note: 'mine'};
  const before = [{id: 'a'}, twin, {...twin}];
  // Writing gave the rows ids; the first answer was lost.
  const written = [before[0], {...twin, id: 'x'}, {...twin, id: 'y'}];
  assert.deepEqual(putBack(before, before.slice(1), written), written);
  assert.deepEqual(putBack(before, [before[2]], written.slice(0, 2)), [...written.slice(0, 2), before[2]]);
  // The same address added by hand is another tab.
  assert.equal(putBack(before.slice(0, 2), [twin], [before[0], {...twin, id: 'z', note: ''}]).length, 3);
});
