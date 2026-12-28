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
const root = await mkdtemp(join(tmpdir(), 'raf-search-operators-'));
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
    {url: base + '/bread', title: 'Bread recipe', note: 'Oven'}, {url: 'https://other.test/', title: 'Unrelated'}]});
  await native('create', {name: 'Sklep', tabs: [{url: 'https://shop.test/1', title: 'Łóżko dziecięce'},
    {url: 'https://shop.test/2', title: 'KOŞU AYAKKABISI'}]});
  await native('create', {name: 'Reading', tabs: [{url: 'https://other.test/recipe', title: 'Novel'}]});
  await page.reload();
  await page.locator('#libraryShell').waitFor();

  const shown = async (query, titles) => {
    await page.locator('#search').fill(query);
    await page.waitForFunction(expected => JSON.stringify([...document.querySelectorAll('#groups .tabs li a, #groups .time-row a')]
      .map(link => link.textContent.trim()).filter(Boolean).sort()) === JSON.stringify(expected), titles)
      .catch(async () => assert.fail(`${query}: ${await page.locator('#groups').innerText()}`));
  };
  await page.locator('.advanced summary').click();
  assert.match(await page.locator('#searchOperators').innerText(), /title:.*group:/);
  await shown('recipe', ['Bread recipe', 'Novel', 'Soup recipe']);
  await shown('title:recipe -soup', ['Bread recipe']);
  if (process.env.RAF_SCREENSHOTS)
    await page.screenshot({path: join(resolve(process.env.RAF_SCREENSHOTS), 'search-operators.png')});
  await shown('group:cooking -recipe', ['Unrelated']);
  await shown('recipe cooking soup', ['Soup recipe']);
  await shown('dzieciece lozko', ['Łóżko dziecięce']);
  if (process.env.RAF_SCREENSHOTS)
    await page.screenshot({path: join(resolve(process.env.RAF_SCREENSHOTS), 'search-words.png')});
  await page.locator('#layout').selectOption('time');
  await shown('"soup recipe"', ['Soup recipe']);
  await shown('"recipe soup"', []);
  await shown('ayakkabisi kosu', ['KOŞU AYAKKABISI']);
  await shown('site:"other.test" recipe', ['Novel']);
  assert.equal(await page.locator('#siteBadge').innerText(), 'site:other.test \u2715');
  await shown('site:other.test site:127.0.0.1', []);
  await shown('"see site:other.test"', []);

  await page.keyboard.press('Control+K');
  await page.locator('#paletteQuery').fill('group:cooking note:oven');
  await page.locator('#paletteResults button', {hasText: 'Saved tab: Bread recipe'}).waitFor();
  // The first Escape clears the field, the second closes the dialog.
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');

  for (const path of ['/soup', '/bread']) await (await context.newPage()).goto(base + path);
  await page.bringToFront();
  await page.locator('[data-view="open-tabs"]').click();
  await page.locator('#openTabsSearch').fill('site:127.0.0.1 -url:soup');
  await page.waitForFunction(() => document.querySelector('#openTabsList').innerText.includes('/bread') &&
    !document.querySelector('#openTabsList').innerText.includes('/soup'));
  if (process.env.RAF_SCREENSHOTS)
    await page.screenshot({path: join(resolve(process.env.RAF_SCREENSHOTS), 'open-tabs-operators.png')});
  console.log('Search operators narrow both library layouts, Commands and Open tabs');
} finally {
  try { await context?.close(); }
  finally { server.close(); await rm(root, {recursive: true, force: true}); }
}
