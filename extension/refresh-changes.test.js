import test from 'node:test';
import assert from 'node:assert/strict';
import {createChangeTracker} from './refresh-changes.js';

const group = (id, updated, summary = id + updated) => ({id, updated, summary});
const list = groups => new Map(groups.map(item => [item.id, item]));

test('a change seen by a superseded refresh is still redrawn by the next one', () => {
  const tracker = createChangeTracker();
  const before = [group('target', 1), group('source', 1)];
  // Refresh 1 runs after the target was written, stores the list, then is superseded.
  const afterTarget = [group('target', 2), group('source', 1)];
  assert.deepEqual([...tracker.changed(list(before), afterTarget)], ['target']);
  // Refresh 2 compares against the list refresh 1 already stored.
  const afterSource = [group('target', 2), group('source', 2)];
  assert.deepEqual([...tracker.changed(list(afterTarget), afterSource)].sort(), ['source', 'target']);
  tracker.rendered();
  assert.deepEqual([...tracker.changed(list(afterSource), afterSource)], []);
});

test('a carried change for a group that no longer exists is dropped', () => {
  const tracker = createChangeTracker();
  tracker.changed(list([group('gone', 1)]), [group('gone', 2)]);
  assert.deepEqual([...tracker.changed(list([group('gone', 2)]), [group('kept', 1)])], ['kept']);
});
