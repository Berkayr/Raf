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
const root = await mkdtemp(join(tmpdir(), 'raf-saved-open-tabs-'));
const server = createServer((request, response) => {
  response.writeHead(200, {'Content-Type': 'text/html'});
  response.end(`<!doctype html><title>${request.url.slice(1).replace(/[<>&"']/g, '')}</title><p>Fixture</p>`);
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
  const openTab = path => page.evaluate(async url => (await chrome.tabs.create({url, active: false})).id, base + path);
  const [bread, cake] = [await openTab('/bread'), await openTab('/cake')];
  await page.waitForFunction(async ids => (await Promise.all(ids.map(id => chrome.tabs.get(id))))
    .every(tab => tab.status === 'complete'), [bread, cake]);
  await page.reload();
  await page.locator('aside [data-view="open-tabs"]').click();

  const badge = id => page.locator(`#saved-open-tab-${id}`);
  await badge(bread).waitFor();
  assert.equal(await badge(bread).textContent(), 'Saved in \u201cCooking\u201d');
  assert.equal(await badge(cake).count(), 0);
  if (process.env.RAF_SCREENSHOTS)
    await page.screenshot({path: join(resolve(process.env.RAF_SCREENSHOTS), 'saved-open-tabs.png')});

  const rows = page.locator('#openTabsList .open-tab-link .address');
  await page.locator('#openTabsUnsavedOnly').check();
  assert.deepEqual(await rows.allTextContents(), [base + '/cake']);

  // Copying takes the listed tabs only and leaves them open.
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.locator('[id^="copy-open-window-"]').click();
  await page.locator('#editDialog select').selectOption('text');
  await page.locator('#confirmEdit').click();
  await page.locator('#editDialog').waitFor({state: 'hidden'});
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  assert.ok(copied.includes(base + '/cake') && !copied.includes('/bread'), copied);
  assert.equal(await page.evaluate(async id => (await chrome.tabs.get(id)).id, cake), cake);

  // A tab saved while the list is open leaves the filter without a reload.
  await native('create', {name: 'Desserts', tabs: [{url: base + '/cake', title: 'Cake'}]});
  await page.waitForFunction(() => !document.querySelector('#openTabsList .open-tab-link'));
  await page.locator('#openTabsUnsavedOnly').uncheck();
  assert.equal(await badge(cake).textContent(), 'Saved in \u201cDesserts\u201d');

  // Closing a tab in a live window removes it from the group, so a live group is no lasting copy.
  const group = await page.evaluate(() => chrome.runtime.sendMessage({type: 'native', modeAtRequest: 'browser',
    payload: {op: 'list', _locale: 'en'}}));
  const desserts = group.result.groups.find(item => item.name === 'Desserts');
  const windowId = await page.evaluate(async () => (await chrome.windows.getCurrent()).id);
  const live = await page.evaluate(message => chrome.runtime.sendMessage(message),
    {type: 'bind-live', groupId: desserts.id, windowId});
  assert.equal(live?.ok, true, live?.error);
  await badge(cake).waitFor({state: 'detached'});

  await badge(bread).click();
  await page.locator('#groups .group', {hasText: 'Cooking'}).waitFor();
  assert.equal(await page.locator('#openTabs').isHidden(), true);
  console.log('Open tabs shows which tabs are already saved');
} finally {
  try { await context?.close(); }
  finally { server.close(); await rm(root, {recursive: true, force: true}); }
}
