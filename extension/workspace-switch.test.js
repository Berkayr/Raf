import test from 'node:test';
import assert from 'node:assert/strict';
import {switchWindow, switchableTabs} from './workspace-switch.js';

function setup({tabs, source = null, target, incognito = false, windowId = 1, shown = false} = {}) {
  const log = [];
  const live = new Map(tabs.map(tab => [tab.id, {...tab}]));
  let nextId = 100;
  const api = {
    windows: {get: async id => id === windowId ? {id, incognito} : null},
    tabs: {
      create: async input => { const tab = {id: nextId++, url: input.url, pinned: input.pinned === true, active: false};
        live.set(tab.id, tab); log.push(['create', input.url, input.pinned, input.windowId]); return tab; },
      get: async id => { if (!live.has(id)) throw Error('gone'); return live.get(id); },
      discard: async id => { live.get(id).discarded = true; log.push(['discard', id]); },
      remove: async ids => { log.push(['remove', [].concat(ids)]); for (const id of [].concat(ids)) live.delete(id); },
      onUpdated: {addListener() {}, removeListener() {}}
    }
  };
  const deps = {
    api,
    call: async request => { assert.equal(request.op, 'read'); return target; },
    permitted: async () => true,
    normalWindow: async id => id === windowId && !incognito ? {id} : null,
    normalTabs: async () => [...live.values()].filter(tab => !tab.created),
    liveSource: async () => source,
    showLinked: async () => shown,
    syncLive: async (id, win) => log.push(['sync', id, win]),
    saveNewGroup: async (windows, close) => {
      log.push(['save-new', windows[0].tabs.map(tab => tab.id)]);
      log.push(['closed', await close(windows[0].tabs.map(tab => tab.id))]);
    },
    linkOpeners: async pairs => { if (pairs.length) log.push(['openers', pairs]); },
    recordLiveUndo: async tabs => log.push(['undo-record', tabs.map(({url}) => url)]),
    unlink: async id => log.push(['unlink', id]),
    link: async (id, win) => log.push(['link', id, win]),
    remember: async value => log.push(['remember', value])
  };
  return {api, deps, log, live};
}

const page = (id, url, extra = {}) => ({id, url, windowId: 1, pinned: false, ...extra});
const group = (id, urls, fields = {}) => ({fields: {name: id, locked: false, ...fields}, tabs: urls.map(url => ({url, title: url}))});
const baseTabs = () => [page(1, 'https://a.test'), page(2, 'https://b.test'), page(3, 'https://pin.test', {pinned: true}),
  page(4, 'chrome://settings')];

test('linked window: writes back to its group, opens the target asleep, closes old tabs, relinks', async () => {
  const s = setup({tabs: baseTabs(), source: {id: 'SRC', doc: group('SRC', [], {live_window: 1})},
    target: group('TGT', ['https://t1.test', 'https://t2.test'])});
  const result = await switchWindow({windowId: 1, targetId: 'TGT'}, s.deps);
  const names = s.log.map(entry => entry[0]);
  assert.deepEqual(s.log[0], ['sync', 'SRC', 1]);
  assert.deepEqual(s.log[1], ['undo-record', ['https://a.test', 'https://b.test']]);
  assert.ok(names.indexOf('undo-record') < names.indexOf('remove'));
  assert.ok(names.lastIndexOf('create') < names.indexOf('remove'), 'target opens before old tabs close');
  assert.equal(names.filter(name => name === 'discard').length, 2);
  assert.deepEqual(s.log.find(entry => entry[0] === 'remove'), ['remove', [1, 2]]);
  assert.deepEqual(s.log.filter(entry => ['unlink', 'link'].includes(entry[0])), [['unlink', 'SRC'], ['link', 'TGT', 1]]);
  assert.equal(result.opened, 2);
  assert.ok(s.log.filter(entry => entry[0] === 'create').every(entry => entry[3] === 1));
  assert.deepEqual(s.log.at(-1)[1].openedIds, [100, 101]);
});

test('workspace Undo records the replacement returned by discarding its own tab', async () => {
  const s = setup({tabs: baseTabs(), target: group('TGT', ['https://t1.test'])});
  s.api.tabs.discard = async id => {
    const replacement = {...s.live.get(id), id: 200, discarded: true};
    s.live.delete(id);
    s.live.set(replacement.id, replacement);
    return replacement;
  };
  await switchWindow({windowId: 1, targetId: 'TGT'}, s.deps);
  assert.deepEqual(s.log.at(-1), ['remember', {targetId: 'TGT', windowId: 1, openedIds: [200]}]);
});

test('unlinked window: saves its tabs to a new group first, then opens and closes', async () => {
  const s = setup({tabs: baseTabs(), target: group('TGT', ['https://t1.test'])});
  await switchWindow({windowId: 1, targetId: 'TGT'}, s.deps);
  const names = s.log.map(entry => entry[0]);
  assert.deepEqual(s.log[0], ['save-new', [1, 2]]);
  assert.equal(names.includes('sync'), false);
  assert.equal(names.includes('unlink'), false);
  assert.ok(names.indexOf('create') < names.indexOf('remove'));
  assert.deepEqual(s.log.at(-2), ['link', 'TGT', 1]);
});

for (const linked of [true, false]) {
  test(`${linked ? 'linked' : 'unlinked'} switch leaves an old tab moved to another window open`, async () => {
    const source = linked ? {id: 'SRC', doc: group('SRC', [])} : null;
    const s = setup({tabs: baseTabs(), source, target: group('TGT', ['https://t1.test'])});
    const create = s.api.tabs.create;
    s.api.tabs.create = async input => {
      s.live.get(2).windowId = 2;
      return create(input);
    };
    const result = await switchWindow({windowId: 1, targetId: 'TGT'}, s.deps);
    assert.deepEqual(s.log.find(entry => entry[0] === 'remove'), ['remove', [1]]);
    assert.equal(s.live.get(2).windowId, 2);
    assert.equal(result.opened, 1);
    assert.deepEqual(s.log.at(-2), ['link', 'TGT', 1]);
    if (!linked) assert.deepEqual(s.log.find(entry => entry[0] === 'closed'), ['closed', [1]]);
  });
}

test('pinned tabs and browser pages are neither saved nor closed, even with pinned saving on', async () => {
  const tabs = baseTabs();
  assert.deepEqual(switchableTabs(tabs).map(tab => tab.id), [1, 2]);
  const s = setup({tabs, target: group('TGT', ['https://t1.test'])});
  await switchWindow({windowId: 1, targetId: 'TGT'}, s.deps);
  assert.ok(s.live.has(3) && s.live.has(4));
  assert.equal(s.live.has(1) || s.live.has(2), false);
});

test('saved pinned flags of the target are opened as normal tabs', async () => {
  const target = group('TGT', ['https://t1.test']);
  target.tabs[0].pinned = true;
  const s = setup({tabs: baseTabs(), target});
  await switchWindow({windowId: 1, targetId: 'TGT'}, s.deps);
  assert.equal(s.log.find(entry => entry[0] === 'create')[2], false);
});

test('locked source group is not written; the window goes to a new group and the link moves', async () => {
  const s = setup({tabs: baseTabs(), source: {id: 'SRC', doc: group('SRC', [], {locked: true, live_window: 1})},
    target: group('TGT', ['https://t1.test'])});
  await switchWindow({windowId: 1, targetId: 'TGT'}, s.deps);
  const names = s.log.map(entry => entry[0]);
  assert.equal(names.includes('sync'), false);
  assert.equal(names[0], 'save-new');
  assert.deepEqual(s.log.filter(entry => ['unlink', 'link'].includes(entry[0])), [['unlink', 'SRC'], ['link', 'TGT', 1]]);
});

test('a group that is live in another window is shown there and nothing changes here', async () => {
  const s = setup({tabs: baseTabs(), source: {id: 'SRC', doc: group('SRC', [], {live_window: 1})},
    target: group('TGT', ['https://t1.test']), shown: true});
  const before = [...s.live.values()];
  assert.deepEqual(await switchWindow({windowId: 1, targetId: 'TGT'}, s.deps), {name: 'TGT', opened: 0, shown: true});
  assert.deepEqual(s.log, []);
  assert.deepEqual([...s.live.values()], before);
});

test('a locked target group opens normally (read only)', async () => {
  const s = setup({tabs: baseTabs(), target: group('TGT', ['https://t1.test'], {locked: true})});
  await switchWindow({windowId: 1, targetId: 'TGT'}, s.deps);
  assert.ok(s.log.some(entry => entry[0] === 'link'));
});

test('private window is refused before anything changes', async () => {
  const s = setup({tabs: baseTabs(), incognito: true, target: group('TGT', ['https://t1.test'])});
  await assert.rejects(switchWindow({windowId: 1, targetId: 'TGT'}, s.deps), /rivate/);
  assert.deepEqual(s.log, []);
});

test('switching to the group the window is already linked to is refused', async () => {
  const s = setup({tabs: baseTabs(), source: {id: 'TGT', doc: group('TGT', [], {live_window: 1})},
    target: group('TGT', ['https://t1.test'])});
  await assert.rejects(switchWindow({windowId: 1, targetId: 'TGT'}, s.deps), /already linked/);
  assert.deepEqual(s.log, []);
});

test('a target with nothing openable is refused and nothing is closed', async () => {
  const s = setup({tabs: baseTabs(), target: group('TGT', ['javascript:alert(1)'])});
  await assert.rejects(switchWindow({windowId: 1, targetId: 'TGT'}, s.deps));
  assert.deepEqual(s.log, []);
});

test('a window with nothing savable still opens the target and links it', async () => {
  const s = setup({tabs: [page(3, 'https://pin.test', {pinned: true})], target: group('TGT', ['https://t1.test'])});
  await switchWindow({windowId: 1, targetId: 'TGT'}, s.deps);
  assert.ok(s.log.some(entry => entry[0] === 'create'));
  assert.equal(s.log.some(entry => entry[0] === 'remove'), false);
  assert.ok(s.live.has(3));
});

test('target tabs saved in a browser tab group are regrouped with their saved name and color', async () => {
  const s = setup({tabs: baseTabs(), target: {fields: {name: 'TGT', locked: false}, tabs: [
    {url: 'https://t1.test', title: 't1', tab_group: {name: 'Docs', color: 'blue', collapsed: false}},
    {url: 'https://t2.test', title: 't2'},
    {url: 'https://t3.test', title: 't3', tab_group: {name: 'Docs', color: 'blue', collapsed: true}}]}});
  const groups = [];
  s.api.tabs.group = async ({tabIds}) => { groups.push({tabIds}); return 7; };
  s.api.tabGroups = {update: async (id, options) => groups.push({id, ...options})};
  const result = await switchWindow({windowId: 1, targetId: 'TGT'}, s.deps);
  assert.equal(result.opened, 3);
  assert.deepEqual(groups, [{tabIds: [100, 102]}, {id: 7, title: 'Docs', color: 'blue', collapsed: false}]);
});

test('a refused tab grouping does not undo the switch', async () => {
  const s = setup({tabs: baseTabs(), target: {fields: {name: 'TGT', locked: false}, tabs: [
    {url: 'https://t1.test', title: 't1', tab_group: {name: 'Docs', color: 'blue'}}]}});
  s.api.tabs.group = async () => { throw Error('no groups here'); };
  s.api.tabGroups = {update: async () => {}};
  const result = await switchWindow({windowId: 1, targetId: 'TGT'}, s.deps);
  assert.equal(result.opened, 1);
  assert.ok(s.live.has(100));
});

test('tabs opened by a switch name their opener again', async () => {
  const s = setup({tabs: baseTabs(), target: {fields: {name: 'TGT', locked: false}, tabs: [
    {id: 'a', url: 'https://t1.test', title: 't1'}, {url: 'https://t2.test', title: 't2'},
    {id: 'c', url: 'https://t3.test', title: 't3', opener: 'a'}]}});
  await switchWindow({windowId: 1, targetId: 'TGT'}, s.deps);
  assert.deepEqual(s.log.filter(([name]) => name === 'openers'), [['openers', [[102, 100]]]]);
});
