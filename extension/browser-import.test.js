import test from 'node:test';
import assert from 'node:assert/strict';
import {readBrowserImport, withBrowserImport} from './browser-import.js';

function browser({preexisting = false, granted = true, failure} = {}) {
  const calls = [];
  const api = {
    permissions: {
      contains: async () => { calls.push('contains'); return preexisting; },
      request: async () => { calls.push('request'); return granted; },
      remove: async () => { calls.push('remove'); return true; }
    },
    bookmarks: {getTree: async () => {
      calls.push('read');
      if (failure) throw failure;
      return [{children: [{url: 'https://example.test/', title: 'Fixture'}]}];
    }}
  };
  return {api, calls};
}

// Promise.withResolvers needs Node 22; the test matrix also runs Node 20.
function deferred() {
  let reject;
  const promise = new Promise((_, fail) => { reject = fail; });
  return {promise, reject};
}

test('releases a one-time browser permission as soon as the import source has been read', async () => {
  const {api, calls} = browser();
  assert.deepEqual(await readBrowserImport(api, 'bookmarks'), [{url: 'https://example.test/', title: 'Fixture'}]);
  assert.deepEqual(calls, ['contains', 'request', 'read', 'remove']);
});

test('preserves permissions present before the import and skips reading if denied', async () => {
  const existing = browser({preexisting: true});
  await readBrowserImport(existing.api, 'bookmarks');
  assert.deepEqual(existing.calls, ['contains', 'request', 'read']);

  const denied = browser({granted: false});
  assert.equal(await readBrowserImport(denied.api, 'bookmarks'), null);
  assert.deepEqual(denied.calls, ['contains', 'request']);
});

test('releases a one-time permission when the browser reader fails', async () => {
  const failure = new Error('fixture read failed');
  const {api, calls} = browser({failure});
  await assert.rejects(readBrowserImport(api, 'bookmarks'), failure);
  assert.deepEqual(calls, ['contains', 'request', 'read', 'remove']);
});

test('uses the reading list permission for a reading list import', async () => {
  const requested = [];
  const api = {
    permissions: {
      contains: async () => false,
      request: async permission => { requested.push(permission); return true; },
      remove: async permission => { requested.push(permission); return true; }
    },
    readingList: {query: async () => [{url: 'https://example.test/'}]}
  };
  assert.deepEqual(await readBrowserImport(api, 'readingList'), [
    {url: 'https://example.test/', title: 'https://example.test/'}
  ]);
  assert.deepEqual(requested, [{permissions: ['readingList']}, {permissions: ['readingList']}]);
});

test('allows one browser import at a time across library views and releases the guard on error', async () => {
  const views = [{}, {}];
  const api = {extension: {getViews: () => views}};
  const pending = deferred();
  const first = withBrowserImport(api, views[0], () => pending.promise);
  const second = await withBrowserImport(api, views[1], () => assert.fail('concurrent import'));
  assert.equal(second, undefined);
  pending.reject(new Error('fixture read failed'));
  await assert.rejects(first, /fixture read failed/);
  assert.equal(await withBrowserImport(api, views[1], () => 'ready'), 'ready');
});
