// Real browser check: a live window link survives a browser restart, and never returns to a different window.
// PLAYWRIGHT_MODULE=/path/to/playwright node tests/e2e-live-relink.mjs
import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const require = createRequire(import.meta.url);
const {chromium} = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const extension = fileURLToPath(new URL('../extension', import.meta.url));
const root = await mkdtemp(join(tmpdir(), 'raf-live-relink-'));
const server = createServer((request, response) => {
  response.writeHead(200, {'Content-Type': 'text/html'});
  response.end(`<!doctype html><title>Page ${request.url.replace(/[<>&"']/g, '')}</title><p>Fixture</p>`);
});
let context;
const start = async (...args) => {
  context = await chromium.launchPersistentContext(join(root, 'profile'), {
    channel: 'chromium', executablePath: process.env.CHROMIUM_EXECUTABLE || undefined, headless: true, locale: 'en-US',
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`, ...args]
  });
  const own = item => item.url().startsWith('chrome-extension://');
  const worker = context.serviceWorkers().find(own) ?? await context.waitForEvent('serviceworker', {predicate: own});
  const page = await context.newPage();
  await page.goto(new URL('library.html', worker.url()).href);
  await page.locator('#libraryShell, #onboarding').first().waitFor({state: 'attached'});
  return page;
};
const send = async (page, type, fields = {}) => {
  const response = await page.evaluate(message => chrome.runtime.sendMessage(message), {type, ...fields});
  assert.equal(response?.ok, true, response?.error);
  return response.result;
};
const native = (page, op, fields) => send(page, 'native', {payload: {op, _locale: 'en', ...fields}});
const read = (page, id) => native(page, 'read', {id});
const until = async (label, check, ms = 15_000) => {
  const end = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    assert.ok(Date.now() < end, `timed out: ${label}`);
    await new Promise(resolve => setTimeout(resolve, 250));
  }
};
const session = page => page.evaluate(async () => (await chrome.storage.session.get('rafLiveSession')).rafLiveSession);
const openWindow = (page, urls) => page.evaluate(async urls => (await chrome.windows.create({url: urls})).id, urls);
const addresses = doc => doc.tabs.map(tab => tab.url);

try {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = path => `http://127.0.0.1:${server.address().port}/${path}`;
  let page = await start();
  await send(page, 'set-consent', {snapshots: false});
  const urls = [url('a'), url('b')];
  const first = await openWindow(page, urls);
  const other = await openWindow(page, [url('x')]);
  const {id} = await native(page, 'create', {name: 'Project', tabs: urls.map(url => ({url, title: url}))});
  await send(page, 'bind-live', {groupId: id, windowId: first});

  const shown = await send(page, 'switch-window', {groupId: id, windowId: other});
  assert.equal(shown.shown, true);
  assert.equal(await page.evaluate(async id => (await chrome.tabs.query({windowId: id})).length, other), 1);
  assert.equal(await page.evaluate(async id => (await chrome.windows.get(id)).focused, first), true);
  console.log('ok: a group open in another window is shown there, this window is untouched');

  await context.close();
  page = await start('--restore-last-session');
  const back = await until('link returns after restart', async () => {
    const doc = await read(page, id);
    return doc.fields.live_window != null && doc.fields.live_session === await session(page) && doc;
  });
  assert.deepEqual(addresses(back), urls);
  const windowId = back.fields.live_window;
  assert.deepEqual(await page.evaluate(async id => (await chrome.tabs.query({windowId: id})).map(tab => tab.url), windowId), urls);
  await page.evaluate(({windowId, url}) => chrome.tabs.create({windowId, url}), {windowId, url: url('c')});
  await until('new tab reaches the group', async () => addresses(await read(page, id)).includes(url('c')));
  console.log('ok: after a restart the link is back and follows the window');

  await context.close();
  page = await start();
  await openWindow(page, [url('a'), url('b')]);
  await new Promise(resolve => setTimeout(resolve, 5000));
  const doc = await read(page, id);
  assert.notEqual(doc.fields.live_session, await session(page));
  assert.deepEqual(addresses(doc), [...urls, url('c')]);
  console.log('ok: a window with different tabs is not linked and the group is unchanged');
} finally {
  await context?.close().catch(() => {});
  server.close();
  await rm(root, {recursive: true, force: true});
}
