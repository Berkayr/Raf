import assert from 'node:assert/strict';
import {test} from 'node:test';
import {savedTabDrop} from './saved-tab-drop.js';

async function dropOnTab(moved, ctrlKey = false, targetId = 'target-tab') {
  const actions = [];
  const pending = [];
  const card = new EventTarget();
  const row = new EventTarget();
  const listen = (target, tabId, action) => {
    target.addEventListener('drop', event => {
      pending.push(savedTabDrop(event, 'destination', tabId, (tab, copy) => {
        actions.push([action, tab, copy]);
      }));
    });
  };
  listen(row, targetId, 'reorder');
  listen(card, null, 'transfer');
  const event = Object.assign(new Event('drop', {bubbles: true, cancelable: true}), {
    ctrlKey,
    dataTransfer: {
      getData: type => type === 'application/x-raf-tab' && moved ? JSON.stringify(moved) : ''
    }
  });
  row.dispatchEvent(event);
  if (!event.cancelBubble) card.dispatchEvent(event);
  await Promise.all(pending);
  return actions;
}

test('dropping on a tab in another group moves or Ctrl-copies to that group', async () => {
  const moved = {group: 'source', tab: 'source-tab'};
  assert.deepEqual(await dropOnTab(moved), [['transfer', moved, false]]);
  assert.deepEqual(await dropOnTab(moved, true), [['transfer', moved, true]]);
  assert.deepEqual(await dropOnTab(moved, false, ''), [['transfer', moved, false]]);
});

test('dropping on a tab in the same group only reorders it', async () => {
  const moved = {group: 'destination', tab: 'source-tab'};
  assert.deepEqual(await dropOnTab(moved), [['reorder', moved, false]]);
  assert.deepEqual(await dropOnTab({group: 'destination', tab: 'target-tab'}), []);
  assert.deepEqual(await dropOnTab(null), []);
  assert.deepEqual(await dropOnTab({group: 'source'}), []);
});
