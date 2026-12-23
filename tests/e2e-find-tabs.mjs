import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const require = createRequire(import.meta.url);
const {chromium} = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const extension = fileURLToPath(new URL('../extension', import.meta.url));
const root = await mkdtemp(join(tmpdir(), 'raf-find-tabs-'));
const server = createServer((request, response) => {
  response.writeHead(200, {'Content-Type': 'text/html'});
  response.end(`<!doctype html><title>${request.url.slice(1).replace(/[<>&"']/g, '')} recipe page</title><p>Fixture</p>`);
});
let context;
try {
  await new Promise(ok => server.listen(0, '127.0.0.1', ok));
  const base = `http://127.0.0.1:${server.address().port}`;
  context = await chromium.launchPersistentContext(join(root, 'profile'), {
    channel: 'chromium', executablePath: process.env.CHROMIUM_EXECUTABLE || undefined, headless: true,
    locale: 'en-US', viewport: {width: 1280, height: 800},
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`]
  });
  const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker', {timeout: 15_000});
  await worker.evaluate(async () => {
    while (!('storageMode' in await chrome.storage.local.get('storageMode'))) await new Promise(ok => setTimeout(ok, 50));
    await chrome.storage.local.set({storageMode: 'browser', uiLanguage: 'en',
      consent: {version: 1, at: '2026-12-01', snapshots: false}});
  });
  const page = context.pages()[0] ?? await context.newPage();
  page.setDefaultTimeout(15_000);
  await page.goto(new URL('library.html', worker.url()).href);
  await page.locator('#libraryShell').waitFor();
  const native = async (op, fields) => {
    const response = await page.evaluate(payload => chrome.runtime.sendMessage({type: 'native', modeAtRequest: 'browser',
      payload}), {op, _locale: 'en', ...fields});
    assert.equal(response?.ok, true, response?.error);
    return response.result;
  };
  await native('create', {name: 'Cooking', tabs: [{url: base + '/soup', title: 'Soup recipe'},
    {url: base + '/bread', title: 'Bread recipe'}, {url: base + '/other', title: 'Unrelated'}]});
  const open = await page.evaluate(async url => (await chrome.tabs.create({url, active: false})).id, base + '/bread');
  await page.waitForFunction(async id => (await chrome.tabs.get(id)).status === 'complete', open);
  await page.reload();
  await page.locator('#libraryShell').waitFor();

  const palette = page.locator('#palette');
  await page.keyboard.press('Control+K');
  await page.locator('#paletteQuery').fill('recipe');
  const results = page.locator('#paletteResults button');
  await page.waitForFunction(() => document.querySelectorAll('#paletteResults button').length >= 2);
  const labels = await results.allInnerTexts();
  assert.deepEqual(labels.filter(label => /tab:/.test(label)),
    ['Open tab: bread recipe page · 127.0.0.1', 'Saved tab: Soup recipe · Cooking']);
  if (process.env.RAF_SCREENSHOTS) {
    await page.screenshot({path: join(resolve(process.env.RAF_SCREENSHOTS), 'find-tabs.png')});
  }
  // Arrow down from the search box reaches the open tab; Enter switches to it.
  await page.keyboard.press('ArrowDown');
  assert.equal(await page.evaluate(() => document.activeElement.textContent), labels[0]);
  await page.keyboard.press('Enter');
  await page.waitForFunction(async id => (await chrome.tabs.get(id)).active, open);
  await palette.waitFor({state: 'hidden'});

  await page.bringToFront();
  await page.keyboard.press('Control+K');
  await page.locator('#paletteQuery').fill('soup');
  await results.filter({hasText: 'Saved tab: Soup recipe'}).click();
  await page.waitForFunction(async url => (await chrome.tabs.query({})).some(tab => (tab.pendingUrl || tab.url) === url),
    base + '/soup');
  await page.keyboard.press('Control+K');
  await page.locator('#paletteQuery').fill('zzzz');
  await page.locator('#paletteEmpty').waitFor();
  console.log('Commands finds open and saved tabs, switches with the keyboard and opens a saved tab');
} finally {
  try { await context?.close(); }
  finally { server.close(); await rm(root, {recursive: true, force: true}); }
}
