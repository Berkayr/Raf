import test from 'node:test';
import assert from 'node:assert/strict';
import {createWindow, rememberPlace, savedPlace, windowPlace, windowPlaces} from './window-place.js';
import {createUndoLayout, undoLayout} from './undo-layout.js';
import {openTargetWindow} from './tab-opening.js';
import {saveWindows} from './core.js';

const place = {left: 1700, top: 80, width: 900, height: 600};

function storage() {
  const data = {};
  let writes = 0;
  return {data, writes: () => writes, get: async key => structuredClone({[key]: data[key]}),
    set: async values => { writes++; Object.assign(data, structuredClone(values)); }};
}

// accepts(options) says whether the browser opens a window with these options.
function browser(accepts = () => true) {
  const tried = [], updated = [];
  return {tried, updated, api: {windows: {
    create: async options => { tried.push(options); if (!accepts(options)) throw Error('Invalid value for bounds'); return {id: 5, tabs: [{id: 9}]}; },
    update: async (id, change) => { updated.push([id, change]); },
    getLastFocused: async () => ({id: 1})
  }}};
}

test('a window is remembered by its place, size and whether it fills the screen', async () => {
  assert.deepEqual(windowPlace({id: 1, state: 'normal', focused: true, ...place}), place);
  assert.deepEqual(windowPlace({state: 'maximized', ...place}), {...place, maximized: true});
  assert.deepEqual(windowPlace({state: 'fullscreen', ...place}), {...place, maximized: true});
  // Safari on iPhone and test doubles report no bounds.
  for (const window of [undefined, null, {id: 1}, {...place, width: 0}]) assert.equal(windowPlace(window), undefined);
  const places = await windowPlaces({windows: {getAll: async () => [{id: 1, ...place}, {id: 2}]}});
  assert.deepEqual([places.get(1), places.get(2)], [place, undefined]);
  assert.equal((await windowPlaces({windows: {getAll: async () => { throw Error('no'); }}})).size, 0);
});

test('places are kept per group, written only when they change, and the oldest go first', async () => {
  const store = storage();
  assert.equal(await savedPlace(store, 'G1'), undefined);
  await rememberPlace(store, 'G1', undefined);
  assert.equal(store.writes(), 0);
  await rememberPlace(store, 'G1', place);
  await rememberPlace(store, 'G1', {...place});
  assert.equal(store.writes(), 1);
  await rememberPlace(store, 'G1', {...place, left: 0});
  assert.deepEqual(await savedPlace(store, 'G1'), {...place, left: 0});
  for (let index = 2; index <= 501; index++) await rememberPlace(store, 'G' + index, place);
  assert.equal(await savedPlace(store, 'G1'), undefined);
  assert.deepEqual(await savedPlace(store, 'G501'), place);
  assert.equal(Object.keys(store.data.windowPlaces).length, 500);
});

test('a window opens at its place, else in its size, else as the browser likes', async () => {
  const exact = browser();
  await createWindow(exact.api, {focused: false}, place);
  assert.deepEqual(exact.tried, [{focused: false, ...place}]);
  assert.deepEqual(exact.updated, []);
  const gone = browser(options => !('left' in options));
  assert.equal((await createWindow(gone.api, {}, place)).id, 5);
  assert.deepEqual(gone.tried, [place, {width: 900, height: 600}]);
  const plain = browser(options => !('width' in options));
  await createWindow(plain.api, {}, place);
  assert.deepEqual(plain.tried.at(-1), {});
  await assert.rejects(createWindow(browser(() => false).api, {}, place), /Invalid value/);
  const none = browser();
  await createWindow(none.api, {url: 'https://a.test/'}, undefined);
  assert.deepEqual(none.tried, [{url: 'https://a.test/'}]);
});

test('a maximized window is maximized on its screen without taking the focus of a background open', async () => {
  const quiet = browser();
  await openTargetWindow(quiet.api, true, {...place, maximized: true});
  assert.deepEqual(quiet.tried, [{focused: false, ...place}]);
  assert.deepEqual(quiet.updated, [[5, {state: 'maximized'}], [1, {focused: true}]]);
  const front = browser();
  await openTargetWindow(front.api, false, {...place, maximized: true});
  assert.deepEqual(front.updated, [[5, {state: 'maximized'}]]);
});

test('Undo puts a closed window back where it stood', async () => {
  const saved = [{url: 'https://a.test/'}, {url: 'https://b.test/'}];
  const closed = saved.map(({url}, index) => ({id: index, url, windowId: 7, index, groupId: -1}));
  const {api, tried} = browser();
  api.windows.get = async () => { throw Error('gone'); };
  api.tabs = {create: async () => ({id: 10})};
  const layout = createUndoLayout(api, undoLayout(closed, new Map(), new Map(), new Map([[7, place]])), saved);
  for (const entry of saved) await layout.reopen(entry, entry.url);
  assert.deepEqual(tried, [{url: 'https://a.test/', focused: false, ...place}]);
});

test('a save names the window behind each group', async () => {
  const pairs = [];
  let next = 0;
  await saveWindows([{id: 3, tabs: [{id: 1, url: 'https://a.test/', title: 'A'}]}, {id: 4, tabs: []}, {id: 5, tabs: [{id: 2, url: 'https://b.test/', title: 'B'}]}],
    async () => ({id: 'G' + ++next, summary: 's'}), async () => {}, {onGroup: async (group, window) => { pairs.push([group.id, window.id]); }});
  assert.deepEqual(pairs, [['G1', 3], ['G2', 5]]);
});
