import test from 'node:test';
import assert from 'node:assert/strict';
import {createLiveRelink, matchLinks} from './live-relink.js';

const tabs = (...urls) => urls.map(url => ({url}));

test('a link returns only to the one window that holds exactly the group tabs in order', () => {
  const group = {id: 'G', tabs: tabs('https://a.test/', 'https://b.test/')};
  const same = {id: 5, tabs: [{url: 'chrome://settings/'}, {url: 'https://pin.test/', pinned: true},
    ...tabs('https://a.test/', 'https://b.test/')]};
  assert.deepEqual(matchLinks([group], [same, {id: 6, tabs: tabs('https://a.test/')}]), [['G', 5]]);
  assert.deepEqual(matchLinks([group], [{id: 5, tabs: tabs('https://b.test/', 'https://a.test/')}]), []);
  assert.deepEqual(matchLinks([group], [{id: 5, tabs: tabs('https://a.test/', 'https://b.test/', 'https://c.test/')}]), []);
  assert.deepEqual(matchLinks([group], [same, {...same, id: 7}]), []);
  assert.deepEqual(matchLinks([group, {...group, id: 'H'}], [same]), []);
  assert.deepEqual(matchLinks([{id: 'G', tabs: []}], [{id: 5, tabs: tabs('chrome://newtab/')}]), []);
});

function setup({ids = ['G'], windows = [], groups = {G: tabs('https://a.test/')}} = {}) {
  const area = data => ({data, get: async key => structuredClone({[key]: data[key]}),
    set: async patch => { Object.assign(data, structuredClone(patch)); }});
  const local = area({rafLiveRelink: {browser: ids, helper: ['OTHER']}}), session = area({});
  const s = {windows, linked: [], time: 1000, bindings: new Map(), local, session};
  s.start = () => createLiveRelink({storage: {local, session}, mode: async () => 'browser', bindings: s.bindings,
    read: async id => { if (!groups[id]) throw Error('gone'); return {tabs: groups[id]}; },
    listWindows: async () => s.windows, exclusive: async run => run(), now: () => s.time,
    link: async (id, windowId) => { s.linked.push([id, windowId]); s.bindings.set(id, windowId); }});
  s.saved = () => local.data.rafLiveRelink;
  s.settle = async (t, ms = 2000) => { t.mock.timers.tick(ms); await new Promise(resolve => setImmediate(resolve)); };
  return s;
}

test('restored tabs are compared after they settle, and the search ends after the start-up period', async t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  const s = setup({windows: [{id: 9, tabs: []}]});
  const relink = s.start();
  await relink.begin();
  await s.settle(t);
  assert.deepEqual(s.linked, []);
  s.windows = [{id: 9, tabs: tabs('https://a.test/')}];
  relink.changed();
  await s.settle(t, 1999);
  assert.deepEqual(s.linked, []);
  await s.settle(t, 1);
  assert.deepEqual(s.linked, [['G', 9]]);
  relink.changed();
  await s.settle(t);
  assert.equal(s.session.data.rafLiveRelinkUntil, 0);
  assert.deepEqual(s.saved(), {browser: ['G'], helper: ['OTHER']});
});

test('a link that found no window is forgotten once the period is over, also by a later worker', async t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  const s = setup({ids: ['G', 'GONE'], windows: [{id: 9, tabs: tabs('https://x.test/')}]});
  await s.start().begin();
  await s.settle(t);
  assert.deepEqual(s.saved().browser, ['G', 'GONE']);
  s.time += 120_000;
  s.windows = [{id: 9, tabs: tabs('https://a.test/')}];
  await s.start().begin();
  await s.settle(t);
  assert.deepEqual(s.linked, []);
  assert.deepEqual(s.saved().browser, []);
});

test('closing one window forgets its link; quitting the browser keeps it', async t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  const s = setup();
  const relink = s.start();
  relink.closed(['G']);
  await s.settle(t, 10_000);
  assert.deepEqual(s.saved().browser, ['G']);
  s.windows = [{id: 1, tabs: []}];
  relink.closed(['G']);
  await s.settle(t, 9_999);
  assert.deepEqual(s.saved().browser, ['G']);
  await s.settle(t, 1);
  assert.deepEqual(s.saved(), {browser: [], helper: ['OTHER']});
});
