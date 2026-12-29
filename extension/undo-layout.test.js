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

test('a second try after an interrupted undo uses the window and tab group of the first', async () => {
  const saved = ['https://a.test/', 'https://b.test/', 'https://c.test/'].map(url => ({url}));
  const closed = saved.map(({url}, index) => tab(index, url, {groupId: 3}));
  const windows = [], groups = new Map(), calls = [];
  let next = 100, refuse = saved[1].url, stored;
  const create = url => {
    if (url === refuse) throw Error('refused');
    return {id: ++next};
  };
  const api = {
    windows: {
      get: async id => { if (!windows.includes(id)) throw Error('gone'); return {id, incognito: false}; },
      create: async ({url}) => { windows.push(++next); calls.push('window'); return {id: windows.at(-1), tabs: [create(url)]}; }
    },
    tabs: {create: async ({url}) => create(url), group: async ({groupId, createProperties}) => {
      if (groupId) return groupId;
      groups.set(++next, {windowId: createProperties.windowId});
      calls.push('group');
      return next;
    }},
    tabGroups: {update: async () => {}, get: async id => { if (!groups.has(id)) throw Error('gone'); return groups.get(id); }}
  };
  const places = undoLayout(closed, new Map(closed.map(({id}) => [id, {name: 'Work', color: 'blue'}])));
  const remember = async value => { stored = JSON.stringify(value); };
  const first = createUndoLayout(api, places, saved, remember);
  await first.reopen(saved[0], saved[0].url);
  await assert.rejects(first.reopen(saved[1], saved[1].url));
  await first.reopen(saved[2], saved[2].url);
  await first.regroup();
  refuse = null;
  const second = createUndoLayout(api, stored ? JSON.parse(stored) : places, saved, remember);
  await second.reopen(saved[1], saved[1].url);
  await second.regroup();
  assert.deepEqual(calls, ['window', 'group']);
});

test('reopened tabs name the opener that came back or stayed open', async () => {
  const closed = [tab(1, 'https://parent.test/'), tab(2, 'https://child.test/'), tab(3, 'https://other.test/'), tab(4, 'https://plain.test/')];
  const places = undoLayout(closed, new Map(), new Map([[1, undefined], [2, 1], [3, 88], [4, undefined]]));
  assert.deepEqual(places.map(({id, opener}) => [id, opener]), [[1, undefined], [undefined, 1], [undefined, 88], [undefined, undefined]]);
  assert.deepEqual(undoLayout([closed[3]], new Map()), [{url: 'https://plain.test/', windowId: 7, index: 4}]);
  const {api} = browser();
  let stored;
  const remember = async value => { stored = JSON.parse(JSON.stringify(value)); };
  const first = createUndoLayout(api, places, closed, remember);
  await first.reopen(closed[0], closed[0].url);
  assert.deepEqual(first.openers(), []);
  // The parent came back before an interruption; the second try still knows its new id.
  const second = createUndoLayout(api, stored, closed, remember);
  for (const tab of closed.slice(1)) await second.reopen(tab, tab.url);
  assert.deepEqual(second.openers(), [[102, 101], [103, 88]]);
});
