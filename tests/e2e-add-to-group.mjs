// Real browser check: the "Add to a saved group" menu, the added row, and Undo after the worker state is read back.
// PLAYWRIGHT_MODULE=/path/to/playwright node tests/e2e-add-to-group.mjs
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
const root = await mkdtemp(join(tmpdir(), 'raf-add-to-group-'));
const server = createServer((request, response) => {
  response.writeHead(200, {'Content-Type': 'text/html'});
  response.end(`<!doctype html><title>Page ${request.url.replace(/[<>&"']/g, '')}</title><p>Fixture</p>`);
});
let context;
try {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = path => `http://127.0.0.1:${server.address().port}/${path}`;
  context = await chromium.launchPersistentContext(join(root, 'profile'), {
    channel: 'chromium', executablePath: process.env.CHROMIUM_EXECUTABLE || undefined, headless: true, locale: 'en-US',
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`]
  });
  const own = item => item.url().startsWith('chrome-extension://');
  const worker = context.serviceWorkers().find(own) ?? await context.waitForEvent('serviceworker', {predicate: own});
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  await page.goto(new URL('library.html', worker.url()).href);
  await page.locator('#libraryShell, #onboarding').first().waitFor({state: 'attached'});
  const send = async (type, fields = {}) => {
    const response = await page.evaluate(message => chrome.runtime.sendMessage(message), {type, ...fields});
    assert.equal(response?.ok, true, response?.error);
    return response.result;
  };
  const native = (op, fields) => send('native', {payload: {op, _locale: 'en', ...fields}});
  const paths = async id => (await native('read', {id})).tabs.map(tab => new URL(tab.url).pathname.slice(1));
  const until = async (label, check) => {
    for (const end = Date.now() + 10_000; Date.now() < end; await new Promise(resolve => setTimeout(resolve, 150))) {
      const value = await check();
      if (value) return value;
    }
    assert.fail('timed out: ' + label);
  };
  // update rejects for an id that is not in the menu.
  const offered = id => worker.evaluate(item => chrome.contextMenus.update(item, {enabled: true}).then(() => true, () => false),
    'add-to:' + id);
  // Headless Chromium has no native menu to click, so the click event is dispatched in the worker.
  const click = (id, address, info = {}) => worker.evaluate(async ([menuItemId, address, info]) => {
    const tab = (await chrome.tabs.query({})).find(item => item.url === address);
    chrome.contextMenus.onClicked.dispatch({menuItemId, pageUrl: address, ...info}, tab);
  }, ['add-to:' + id, address, info]);

  await send('set-consent', {snapshots: false});
  const project = await native('create', {name: 'Q&A project', tabs: [{url: url('first'), title: 'first'}]});
  const archived = await native('create', {name: 'Archived', fields: {archived: true}, tabs: [{url: url('old'), title: 'old'}]});
  await until('the group is offered', () => offered(project.id));
  assert.equal(await offered(archived.id), false);
  console.log('ok: the menu offers the group and leaves the archived one out');

  const source = await context.newPage();
  await source.goto(url('new'));
  await click(project.id, url('new'), {linkUrl: url('link')});
  await until('the link is added', async () => (await paths(project.id)).length === 2);
  assert.equal(source.isClosed(), false);
  await click(project.id, url('new'));
  await until('the tab closes', () => source.isClosed());
  assert.deepEqual(await paths(project.id), ['first', 'link', 'new']);
  console.log('ok: a link is added with the page open; the tab is added and closed');

  await until('the undo record', async () => (await native('read_last_save')).tabs?.length);
  const reopened = context.waitForEvent('page', {predicate: item => item !== page});
  await send('undo-save');
  assert.match((await reopened).url() || url('new'), /\/new$|about:blank/);
  assert.deepEqual(await paths(project.id), ['first', 'link']);
  assert.equal((await native('list')).total, 2);
  console.log('ok: Undo reopens the tab and removes only its row');

  await send('set-consent', {snapshots: null});
  await until('the names leave the menu', async () => !await offered(project.id));
  console.log('ok: withdrawing access removes the group names from the menu');
} finally {
  await context?.close();
  server.close();
  await rm(root, {recursive: true, force: true});
}
