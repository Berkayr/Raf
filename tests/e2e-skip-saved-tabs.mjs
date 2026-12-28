// Real browser check: Duplicates > Skip closes tabs that are already saved without a second copy, and Undo reopens them.
// PLAYWRIGHT_MODULE=/path/to/playwright node tests/e2e-skip-saved-tabs.mjs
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
const root = await mkdtemp(join(tmpdir(), 'raf-skip-saved-'));
const server = createServer((request, response) => {
  response.writeHead(200, {'Content-Type': 'text/html'});
  response.end(`<!doctype html><title>${request.url.slice(1).replace(/[<>&"']/g, '')}</title>`);
});
let context;
try {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}/`;
  context = await chromium.launchPersistentContext(join(root, 'profile'), {
    channel: 'chromium', executablePath: process.env.CHROMIUM_EXECUTABLE || undefined, headless: true,
    locale: 'en-US', viewport: {width: 1280, height: 800},
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`]
  });
  const own = item => item.url().startsWith('chrome-extension://');
  const worker = context.serviceWorkers().find(own) ?? await context.waitForEvent('serviceworker', {predicate: own});
  const page = context.pages()[0] ?? await context.newPage();
  page.setDefaultTimeout(15_000);
  await page.goto(new URL('library.html', worker.url()).href);
  await page.locator('#libraryShell, #onboarding').first().waitFor({state: 'attached'});
  const send = async (type, fields = {}) => {
    const response = await page.evaluate(message => chrome.runtime.sendMessage(message), {type, ...fields});
    assert.equal(response?.ok, true, response?.error);
    return response.result;
  };
  const native = (op, fields) => send('native', {payload: {op, _locale: 'en', ...fields}});
  const saved = async () => (await Promise.all((await native('list', {size: 100})).groups.map(({id}) => native('read', {id}))))
    .map(group => group.tabs.map(tab => tab.url.slice(base.length))).sort();
  const open = () => worker.evaluate(async base => (await chrome.tabs.query({})).map(tab => tab.pendingUrl || tab.url)
    .filter(url => url.startsWith(base)).map(url => url.slice(base.length)), base);
  const until = async (label, check) => {
    for (const end = Date.now() + 10_000; Date.now() < end; await new Promise(ok => setTimeout(ok, 100))) if (await check()) return;
    assert.fail('timed out: ' + label);
  };
  const save = async (...names) => {
    await worker.evaluate(async urls => {
      for (const url of urls) await chrome.tabs.create({url, active: false});
      while ((await chrome.tabs.query({})).some(tab => tab.status !== 'complete')) await new Promise(ok => setTimeout(ok, 50));
      chrome.action.onClicked.dispatch({incognito: false});
    }, names.map(name => base + name));
    await until('the tabs close', async () => !(await open()).length);
  };
  const undoRecord = count => until('the undo record', async () => (await native('read_last_save')).tabs?.length === count);
  await send('set-consent', {snapshots: false});
  await page.reload();
  await page.locator('#libraryShell').waitFor();

  await save('soup');
  await undoRecord(1);
  await save('soup');
  assert.deepEqual(await saved(), [['soup'], ['soup']], 'the default still saves another copy');

  await page.locator('#settingsButton').click();
  await page.locator('#settings-tab-general').click();
  const choice = page.locator('#settingDuplicate');
  await choice.scrollIntoViewIfNeeded();
  assert.equal(await choice.inputValue(), 'allow');
  await choice.selectOption('skip');
  if (process.env.RAF_SCREENSHOTS) await page.screenshot({path: join(process.env.RAF_SCREENSHOTS, 'duplicates-skip.png')});
  await page.locator('#saveSettings').click();
  await page.locator('#settingsDialog').waitFor({state: 'hidden'});
  assert.equal((await native('read_settings')).duplicates, 'allow', 'the shared settings file keeps a value every helper knows');

  await save('soup', 'bread', 'bread');
  assert.deepEqual(await saved(), [['bread'], ['soup'], ['soup']]);
  await undoRecord(3);
  await send('undo-save');
  assert.deepEqual((await open()).sort(), ['bread', 'bread', 'soup']);
  assert.deepEqual(await saved(), [['soup'], ['soup']]);
  await worker.evaluate(async base => chrome.tabs.remove((await chrome.tabs.query({}))
    .filter(tab => (tab.pendingUrl || tab.url).startsWith(base)).map(tab => tab.id)), base);

  await worker.evaluate(async url => {
    const {id} = await chrome.tabs.create({url, active: false});
    await chrome.tabGroups.update(await chrome.tabs.group({tabIds: id}), {title: 'Dinner'});
  }, base + 'soup');
  await save();
  assert.deepEqual(await saved(), [['soup'], ['soup']], 'no empty group is made');
  await undoRecord(1);
  await send('undo-save');
  assert.deepEqual(await open(), ['soup']);
  await until('its browser tab group', () => worker.evaluate(async url => {
    const [tab] = await chrome.tabs.query({url: url + '*'});
    return tab.groupId >= 0 && (await chrome.tabGroups.get(tab.groupId)).title === 'Dinner';
  }, base + 'soup'));

  await page.reload();
  await page.locator('#settingsButton').click();
  await page.waitForFunction(() => document.querySelector('#settingDuplicate').value === 'skip');
  console.log('Skip closes saved tabs without a second copy, and Undo reopens them');
} finally {
  await context?.close();
  server.close();
  await rm(root, {recursive: true, force: true});
}
