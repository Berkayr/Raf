import test from 'node:test';
import assert from 'node:assert/strict';
import {devReloadCheck} from './dev-reload.js';

function fakeApi(stored) {
  const state = {stored: {...stored}, reloads: 0};
  return {state, api: {
    runtime: {getURL: name => `ext://${name}`, reload: () => { state.reloads += 1; }},
    storage: {local: {
      get: async key => (key in state.stored ? {[key]: state.stored[key]} : {}),
      set: async values => { Object.assign(state.stored, values); },
    }},
  }};
}
const file = token => async () => ({ok: true, json: async () => ({token})});

test('no file means nothing happens', async () => {
  const {api, state} = fakeApi({});
  assert.equal(await devReloadCheck(api, async () => ({ok: false})), 'absent');
  assert.equal(await devReloadCheck(api, async () => { throw new Error('missing'); }), 'absent');
  assert.equal(state.reloads, 0);
  assert.deepEqual(state.stored, {});
});

test('first token is remembered without a reload', async () => {
  const {api, state} = fakeApi({});
  assert.equal(await devReloadCheck(api, file('a')), 'recorded');
  assert.equal(state.reloads, 0);
  assert.equal(state.stored.devReloadToken, 'a');
});

test('same token does not reload', async () => {
  const {api, state} = fakeApi({devReloadToken: 'a'});
  assert.equal(await devReloadCheck(api, file('a')), 'same');
  assert.equal(state.reloads, 0);
});

test('changed token is stored first, then reloads once', async () => {
  const {api, state} = fakeApi({devReloadToken: 'a'});
  assert.equal(await devReloadCheck(api, file('b')), 'reloading');
  assert.equal(state.reloads, 1);
  assert.equal(state.stored.devReloadToken, 'b');
  assert.equal(await devReloadCheck(api, file('b')), 'same');
  assert.equal(state.reloads, 1);
});
