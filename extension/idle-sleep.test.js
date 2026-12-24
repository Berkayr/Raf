import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createIdleSleep, IDLE_SLEEP_ALARM, idleSleepSetting} from './idle-sleep.js';

const NOW = 1_800_000_000_000, hoursAgo = hours => NOW - hours * 3_600_000;
const tab = (id, patch = {}) => ({id, windowId: 1, url: `https://site${id}.test/`, status: 'complete', active: false,
  pinned: false, audible: false, discarded: false, lastAccessed: hoursAgo(5), ...patch});

function setup(tabs, {hours = 3, permitted = true, settings = {}, now = tab => tab} = {}) {
  const asleep = [], alarms = new Map(), data = hours ? {[idleSleepSetting]: hours} : {};
  const api = {
    storage: {local: {get: async key => ({[key]: data[key]}), set: async patch => void Object.assign(data, patch),
      remove: async key => void delete data[key]}},
    alarms: {get: async name => alarms.get(name), create: async (name, options) => void alarms.set(name, options), clear: async name => alarms.delete(name)},
    tabs: {get: async id => now(tabs.find(item => item.id === id)),
      discard: async id => { if (id === 99) throw Error('Cannot discard'); asleep.push(id); }}
  };
  const idle = createIdleSleep({api, listWindows: async () => [{id: 1, tabs}], permitted: async () => permitted,
    getSettings: async () => settings, ownUrl: 'chrome-extension://raf/library.html', now: () => NOW});
  return {idle, asleep, alarms, data};
}

test('only tabs past the chosen time sleep; protected and changing tabs stay awake', async () => {
  const {idle, asleep} = setup([tab(1), tab(2, {lastAccessed: hoursAgo(2.9)}), tab(3, {active: true}), tab(4, {pinned: true}),
    tab(5, {audible: true}), tab(6, {url: 'https://web.whatsapp.com/'}), tab(7, {status: 'loading'}), tab(8, {discarded: true}),
    tab(9, {autoDiscardable: false}), tab(10, {url: 'chrome-extension://raf/library.html'}), tab(11, {url: 'chrome://settings/'}),
    tab(12, {lastAccessed: undefined}), tab(13, {lastAccessed: hoursAgo(3)}), tab(99)]);
  assert.equal(await idle.run(), 2);
  assert.deepEqual(asleep, [1, 13]);
});

test('the never-close list, a tab used meanwhile, consent and the off state are honored', async () => {
  const listed = setup([tab(1), tab(2)], {settings: {never_close_sites: 'site1.test'}});
  await listed.idle.run();
  assert.deepEqual(listed.asleep, [2]);
  const used = setup([tab(1)], {now: item => ({...item, lastAccessed: NOW})});
  await used.idle.run();
  assert.deepEqual(used.asleep, []);
  for (const options of [{permitted: false}, {hours: 0}, {hours: 0.001}]) {
    const {idle, asleep} = setup([tab(1)], options);
    assert.equal(await idle.run(), 0);
    assert.deepEqual(asleep, []);
  }
});

test('the check is scheduled only while a time is chosen', async () => {
  const {idle, alarms, data} = setup([], {hours: 0});
  await idle.schedule();
  assert.equal(alarms.size, 0);
  await idle.set(12);
  assert.equal(data[idleSleepSetting], 12);
  const alarm = alarms.get(IDLE_SLEEP_ALARM);
  assert.ok(alarm);
  await idle.schedule();
  assert.equal(alarms.get(IDLE_SLEEP_ALARM), alarm);
  await idle.set(0);
  assert.deepEqual([alarms.size, data[idleSleepSetting]], [0, undefined]);
});
