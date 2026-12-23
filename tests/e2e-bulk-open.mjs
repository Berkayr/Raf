// Real browser check: opening a selection that is partly gone, and a full open whose group cannot go to the trash.
// PLAYWRIGHT_MODULE=/path/to/playwright node tests/e2e-bulk-open.mjs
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
const root = await mkdtemp(join(tmpdir(), 'raf-bulk-open-'));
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

try {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = path => `http://127.0.0.1:${server.address().port}/${path}`;
  const page = await start();
  page.setDefaultTimeout(8000);
  await send(page, 'set-consent', {snapshots: false});
  await native(page, 'write_settings', {settings: {discard_tabs: false}});
  const create = (name, paths) => native(page, 'create', {name, tabs: paths.map(path => ({url: url(path), title: path}))});
  const project = await create('Project', ['a', 'b', 'c']);
  const whole = await create('Whole', ['d', 'e']);
  await page.reload();
  const card = id => page.locator(`[id="${id}"]`);
  const opened = () => page.evaluate(async base => (await chrome.tabs.query({})).map(tab => tab.pendingUrl || tab.url)
    .filter(address => address.startsWith(base)).map(address => address.slice(base.length)).sort(), url(''));
  const alert = page.locator('#alert');

  await card(project.id).locator('.tabselect').nth(2).waitFor();
  for (const index of [0, 1]) await card(project.id).locator('.tabselect').nth(index).check();
  const current = await read(page, project.id);
  await native(page, 'edit', {id: project.id, expected_revision: current.fields.revision, expected_summary: current.summary,
    fields: {}, tabs: current.tabs.slice(1), allowed_decrease: 1});
  await page.locator('#openSelected').click();
  await page.locator('#openDialog[open]').waitFor();
  assert.equal(await page.locator('#openMissing').textContent(), 'Selected tabs no longer in the library: 1');
  assert.deepEqual(await opened(), []);
  await page.locator('#confirmOpen').click();
  await until('the tab that is left opens', async () => (await opened()).length);
  assert.deepEqual(await opened(), ['b']);
  console.log('ok: a missing selected tab is counted before opening and the rest opens');

  // Refuse only the move to the trash, as a storage error would.
  await page.evaluate(() => {
    const original = chrome.runtime.sendMessage.bind(chrome.runtime);
    window.refuseTrash = true;
    chrome.runtime.sendMessage = message => window.refuseTrash && message?.payload?.op === 'move_to_trash' ?
      Promise.resolve({ok: false, error: 'storage refused'}) : original(message);
  });
  await card(whole.id).getByRole('button', {name: 'Open all'}).click();
  await until('receipt', async () => /still in the library/.test(await alert.textContent()));
  assert.deepEqual(await opened(), ['b', 'd', 'e']);
  await page.evaluate(() => { window.refuseTrash = false; });
  await alert.getByRole('button', {name: 'Move to trash'}).click();
  await card(whole.id).waitFor({state: 'detached'});
  assert.deepEqual(await opened(), ['b', 'd', 'e']);
  const trashed = (await native(page, 'list_trash')).groups.filter(group => group.id === whole.id);
  assert.deepEqual(trashed.map(group => group.tab_count), [2]);
  console.log('ok: a group that stayed on the shelf is named and moved later without opening its tabs again');
} finally {
  await context?.close().catch(() => {});
  server.close();
  await rm(root, {recursive: true, force: true});
}
