import test from 'node:test';
import assert from 'node:assert/strict';
import {createUndoLayout, undoLayout} from './undo-layout.js';

const tab = (id, url, options = {}) => ({id, url, windowId: 7, index: id, groupId: -1, ...options});

function browser({windows = [7], refuseUnfocused = false} = {}) {
  const calls = [];
  let next = 100;
  return {calls, api: {
    windows: {
      get: async id => { if (!windows.includes(id)) throw Error('gone'); return {id, incognito: false}; },
      create: async options => {
        if (refuseUnfocused && 'focused' in options) throw Error('focused:false is unsupported');
        calls.push(['window', options.url]);
        return {id: 50, tabs: [{id: ++next}]};
      }
    },
    tabs: {create: async options => { calls.push(['tab', options]); return {id: ++next}; }}
  }};
}

test('a layout from another save is ignored', async () => {
  const {api, calls} = browser();
  const saved = [{url: 'https://a.test/'}];
  const layout = createUndoLayout(api, undoLayout([tab(1, 'https://other.test/')], new Map()), saved);
  await layout.reopen(saved[0], saved[0].url);
  assert.deepEqual(calls, [['tab', {url: 'https://a.test/', active: false}]]);
});

test('a closed window is opened once, also in a browser that needs it focused; no tab group API is needed', async () => {
  const {api, calls} = browser({windows: [], refuseUnfocused: true});
  const saved = [{url: 'https://a.test/'}, {url: 'https://b.test/'}];
  const closed = [tab(0, saved[0].url), tab(1, saved[1].url, {groupId: 3})];
  const layout = createUndoLayout(api, undoLayout(closed, new Map([[1, {name: 'Work', color: 'blue'}]])), saved);
  for (const entry of saved) await layout.reopen(entry, entry.url);
  await layout.regroup();
  assert.deepEqual(calls, [['window', 'https://a.test/'],
    ['tab', {url: 'https://b.test/', active: false, windowId: 50, index: 1}]]);
});
