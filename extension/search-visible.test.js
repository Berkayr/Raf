import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';

const source = readFileSync(new URL('./library.js', import.meta.url), 'utf8');
const visibleSource = source.slice(source.indexOf('function visible('), source.indexOf('function emptyViewMessage('));

test('filtering the group list applies the search to every group, not only the first', () => {
  const groups = [{id: 'a', name: 'Alpha'}, {id: 'b', name: 'Beta'}, {id: 'c', name: 'Gamma'}];
  const state = {view: 'all', query: 'decathlon', searchIds: new Set(['b']), folders: []};
  const visible = new Function('state', 'hasTabs', 'matchesColorAndTag', '$', 'LOCALE',
    `${visibleSource}\nreturn visible;`)(state, () => true, () => true, () => ({checked: false}), 'en');
  assert.deepEqual(groups.filter(visible).map(group => group.id), ['b']);
  assert.equal(visible(groups[0], true), true);
});
