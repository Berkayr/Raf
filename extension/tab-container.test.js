import test from 'node:test';
import assert from 'node:assert/strict';

// platform.js decides once per process which browser it runs in.
globalThis.browser = {runtime: {getBrowserInfo() {}}};
const {addressInContainer, containerField, followContainer} = await import('./tab-container.js');
const {createLibraryTab} = await import('./tab-opening.js');
const {createUndoLayout, undoLayout} = await import('./undo-layout.js');
const {savedCheck} = await import('./saved-addresses.js');

const url = 'https://a.test/', work = 'firefox-container-2', gone = 'firefox-container-9';

function browser(open = [], permitted = true) {
  const created = [];
  const create = async options => {
    if (options.cookieStoreId === gone) throw Error('No cookie store exists with ID ' + gone);
    created.push(options);
    return {id: created.length, windowId: 1};
  };
  return {created, api: {
    permissions: {contains: async ({permissions}) => permitted && permissions[0] === 'cookies'},
    tabs: {create, query: async () => open, update: async () => {}},
    windows: {update: async () => {}, get: async () => { throw Error('gone'); },
      create: async options => ({id: 50, tabs: [await create(options)]})}
  }};
}

test('only a real container is saved', () => {
  assert.deepEqual(containerField({cookieStoreId: work}), {container: work});
  for (const cookieStoreId of ['firefox-default', 'firefox-private', undefined])
    assert.deepEqual(containerField({cookieStoreId}), {});
});

test('the row of a live tab follows its container', () => {
  const row = {url, container: work, note: 'x'};
  assert.equal(followContainer(row, {url}), row);
  assert.equal(followContainer(row, {url, cookieStoreId: work}), row);
  assert.deepEqual(followContainer(row, {url, cookieStoreId: 'firefox-default'}), {url, note: 'x'});
  assert.deepEqual(followContainer({url}, {url, cookieStoreId: work}), {url, container: work});
});

test('a saved tab opens in its container; without that container it opens normally and is reported', async () => {
  const {api, created} = browser();
  let missing = 0;
  const open = tab => createLibraryTab(api, tab, {}, null, {onContainerMissing: () => { missing++; }}, {});
  const plain = {url, active: false, pinned: false};
  await open({url, container: work});
  assert.deepEqual(created, [{...plain, cookieStoreId: work}]);
  assert.equal(missing, 0);
  await open({url, container: gone});
  await open({url, container: 'work'});
  await open({url});
  assert.deepEqual(created.slice(1), [plain, plain, plain]);
  assert.equal(missing, 1);
});

test('without the permission a saved tab opens as before and nothing is reported', async () => {
  const {api, created} = browser([], false);
  await createLibraryTab(api, {url, container: work}, {}, null, {onContainerMissing: assert.fail}, {});
  assert.deepEqual(created, [{url, active: false, pinned: false}]);
});

test('an open tab with the same address counts only in the same container', async () => {
  const opens = async (cookieStoreId, tab, permitted) => {
    const {api, created} = browser([{id: 7, windowId: 1, url, cookieStoreId}], permitted);
    await createLibraryTab(api, tab, {}, null, {single: true}, {});
    return created.length === 1;
  };
  assert.equal(await opens(work, {url, container: work}), false);
  assert.equal(await opens(work, {url}), true);
  assert.equal(await opens('firefox-default', {url, container: work}), true);
  assert.equal(await opens('firefox-default', {url}), false);
  assert.equal(await opens('firefox-default', {url, container: work}, false), false);
});

test('skipping saved tabs keeps the same address in two containers apart', () => {
  const saved = savedCheck([addressInContainer({container: work}, url)], false, addressInContainer);
  assert.deepEqual([{url, cookieStoreId: work}, {url, cookieStoreId: 'firefox-default'}, {url, cookieStoreId: gone},
    {url, cookieStoreId: gone}].map(saved), [true, false, false, true]);
});

test('undo puts tabs back into their containers, also in a new window', async () => {
  const {api, created} = browser();
  const saved = ['a', 'b', 'c'].map(name => ({url: `https://${name}.test/`}));
  const closed = saved.map(({url}, index) => ({id: index, url, windowId: 7, index, groupId: -1,
    cookieStoreId: [gone, work, 'firefox-default'][index]}));
  const layout = createUndoLayout(api, undoLayout(closed, new Map()), saved);
  for (const tab of saved) await layout.reopen(tab, tab.url);
  assert.deepEqual(created, [{url: saved[0].url, focused: false},
    {url: saved[1].url, cookieStoreId: work, active: false, windowId: 50, index: 1},
    {url: saved[2].url, active: false, windowId: 50, index: 2}]);
  assert.equal(layout.containersMissing(), 1);
});
