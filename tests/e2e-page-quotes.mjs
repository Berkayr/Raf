// Real browser check: selected text is saved as the note of its page.
// PLAYWRIGHT_MODULE=/path/to/playwright node tests/e2e-page-quotes.mjs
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
const root = await mkdtemp(join(tmpdir(), 'raf-page-quotes-'));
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
  const until = async (label, check) => {
    for (const end = Date.now() + 10_000; Date.now() < end; await new Promise(resolve => setTimeout(resolve, 150))) {
      const value = await check();
      if (value) return value;
    }
    assert.fail('timed out: ' + label);
  };
  await send('set-consent', {snapshots: false});
  await until('the menu item', () => worker.evaluate(() =>
    chrome.contextMenus.update('quote', {contexts: ['selection']}).then(() => true, () => false)));
  const source = await context.newPage();
  await source.goto(url('article'));
  // Headless Chromium has no native menu to click, so the click event is dispatched in the worker.
  const quote = selectionText => worker.evaluate(async ([address, selectionText]) => {
    const tab = (await chrome.tabs.query({})).find(item => item.url === address);
    chrome.contextMenus.onClicked.dispatch({menuItemId: 'quote', pageUrl: address, selectionText}, tab);
  }, [url('article'), selectionText]);
  const notes = async () => {
    const [group] = (await native('list')).groups;
    return group ? (await native('read', {id: group.id})).tabs.map(tab => tab.note) : [];
  };
  await quote('The first quoted sentence.');
  await until('the first quote', async () => (await notes()).length);
  await quote('Another one from the same page.');
  await until('both quotes', async () => (await notes())[0].includes('Another'));
  assert.deepEqual(await notes(), ['The first quoted sentence. · Another one from the same page.']);
  assert.equal(source.isClosed(), false);
  await page.bringToFront();
  await page.locator('#groups').getByText('Page quotes').first().waitFor();
  if (process.env.RAF_SCREENSHOTS) {
    await page.waitForTimeout(500);
    await page.screenshot({path: join(process.env.RAF_SCREENSHOTS, 'page-quotes.png')});
  }
  console.log('Selected text is saved as a page note and the page stays open');
} finally {
  await context?.close();
  server.close();
  await rm(root, {recursive: true, force: true});
}
