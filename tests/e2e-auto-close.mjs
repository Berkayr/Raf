import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const require = createRequire(import.meta.url);
const {chromium} = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const extension = fileURLToPath(new URL('../extension', import.meta.url));
const root = await mkdtemp(join(tmpdir(), 'raf-auto-close-'));
const profile = join(root, 'profile');
const server = createServer((request, response) => {
  response.writeHead(200, {'Content-Type':'text/html'});
  response.end('<!doctype html><title>Raf test page</title><p>Fixture</p>');
});
let context;
try {
  await new Promise((ok, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', ok);
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const start = () => chromium.launchPersistentContext(profile, {
    channel: 'chromium',
    executablePath: process.env.CHROMIUM_EXECUTABLE || undefined,
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
    headless: true,
    locale: 'en-US'
  });
  const openLibrary = async () => {
    const worker = context.serviceWorkers().find(item => item.url().startsWith('chrome-extension://'))
      ?? await context.waitForEvent('serviceworker', {
        predicate: item => item.url().startsWith('chrome-extension://'), timeout: 15_000
      });
    const libraryUrl = new URL('library.html', worker.url()).href;
    const page = context.pages().find(item => item.url() === libraryUrl)
      ?? context.pages().find(item => item.url() === 'about:blank') ?? await context.newPage();
    page.setDefaultTimeout(15_000);
    if (page.url() !== libraryUrl) await page.goto(libraryUrl);
    await page.locator('#libraryShell').waitFor();
    await page.locator('aside [data-view="open-tabs"]').click();
    await page.locator('#openTabsCopyAi').waitFor();
    return {page, worker};
  };
  const send = async (page, type, fields) => {
    const response = await page.evaluate(({type, fields}) =>
      chrome.runtime.sendMessage({type, ...fields}), {type, fields});
    assert.equal(response?.ok, true, response?.error);
    return response.result;
  };
  const native = (page, op, fields) => send(page, 'native',
    {modeAtRequest:'browser', payload:{op, _locale:'en', ...fields}});
  const tabIds = page => page.evaluate(async () =>
    (await chrome.tabs.query({})).map(tab => tab.id).sort((a,b) => a-b));
  const windowTabs = (page, windowId) => page.evaluate(async windowId =>
    (await chrome.tabs.query({windowId})).sort((a,b) => a.index-b.index), windowId);
  async function hashes(page, label) {
    const {files} = await native(page, 'export_library');
    const result = {};
    for (const [name, content] of Object.entries(files)) {
      const file = join(root, label, name);
      await mkdir(dirname(file), {recursive:true});
      await writeFile(file, content);
      result[name] = createHash('sha256').update(await readFile(file)).digest('hex');
    }
    assert.ok(Object.keys(result).some(name => name.endsWith('.md')), 'export includes a saved group');
    return result;
  }

  context = await start();
  const firstWorker = context.serviceWorkers().find(item => item.url().startsWith('chrome-extension://'))
    ?? await context.waitForEvent('serviceworker', {timeout:15_000,
      predicate: item => item.url().startsWith('chrome-extension://')});
  await firstWorker.evaluate(async () => chrome.storage.local.set({
    storageMode:'browser', uiLanguage:'en', consent:{version:1, at:'2026-12-01', snapshots:false}
  }));
  const {page, worker} = await openLibrary();
  await native(page, 'create', {name:'Stored fixture', tabs:[{url:base + '/saved', title:'Saved'}]});
  const baseline = await hashes(page, 'before');
  const fixture = await page.evaluate(async base => {
    const {windowId} = await chrome.tabs.getCurrent();
    const create = url => chrome.tabs.create({url, windowId, active:false});
    const blank = await create('about:blank');
    const keeper = await create(base + '/duplicate');
    const old = await create(base + '/duplicate');
    const manual = await create(base + '/unique');
    return {windowId, blank:blank.id, old:old.id, keeper:keeper.id, manual:manual.id};
  }, base);
  const {windowId, blank, old, keeper, manual} = fixture;
  await page.waitForFunction(async ids =>
    (await Promise.all(ids.map(id => chrome.tabs.get(id)))).every(tab => tab.status === 'complete'),
    [blank,old,keeper,manual]);
  await worker.evaluate(({old, keeper}) => {
    const query = chrome.tabs.query.bind(chrome.tabs);
    const fresh = Date.now();
    const accessed = new Map([[old, fresh - 25*60*60*1000], [keeper, fresh]]);
    chrome.tabs.query = async fields => (await query(fields)).map(tab =>
      accessed.has(tab.id) ? {...tab, lastAccessed:accessed.get(tab.id)} : tab);
  }, fixture);
  const originalTabs = await windowTabs(page, windowId);
  const expectedAfterUndo = originalTabs.filter(tab => tab.id !== old).map(tab => tab.url);
  const blankIndex = originalTabs.find(tab => tab.id === blank).index;
  const before = await tabIds(page);

  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', {value:{
      writeText: async text => { globalThis.testCopiedText = text; }
    }});
    // Exercise the real setting toggle with the optional native prompt declined.
    chrome.permissions.request = async permission => {
      globalThis.testPermissionRequest = permission;
      return false;
    };
  });
  async function snapshotTabs() {
    await page.evaluate(() => { delete globalThis.testCopiedText; });
    await page.locator('#openTabsCopyAi').click();
    await page.locator('#openTabsCopyConfirm').click();
    await page.waitForFunction(() => globalThis.testCopiedText);
    return page.evaluate(() => {
      const text = globalThis.testCopiedText;
      return JSON.parse(text.slice(text.indexOf('\n\n') + 2));
    });
  }
  async function copyPlan() {
    const snapshot = await snapshotTabs();
    const actions = [old,manual].map(tabId => {
      const entry = snapshot.tabs.find(tab => tab.tabId === tabId);
      assert.ok(entry);
      return {type:'close', tabId, url:entry.url};
    });
    const blankEntry = snapshot.tabs.find(tab => tab.tabId === blank);
    assert.equal(blankEntry?.url, 'about:blank');
    assert.equal(blankEntry.index, blankIndex);
    actions.unshift({type:'close', tabId:blank, url:blankEntry.url});
    return JSON.stringify({schema:'sekme-plan/1', source:'Raf test', actions});
  }
  async function preview(text) {
    await page.locator('#openTabsPasteAi').click();
    await page.locator('#openTabsAiText').fill(text);
    await page.locator('#openTabsInspectPlan').click();
    await page.locator('#openTabsReviewApply').waitFor();
  }
  const cancel = () => page.locator('#openTabsReviewCancel').click();
  async function screenshots(label) {
    if (!process.env.RAF_SCREENSHOTS) return;
    const dir = resolve(process.env.RAF_SCREENSHOTS);
    await mkdir(dir, {recursive:true});
    for (const theme of ['light','dark']) {
      await page.evaluate(async theme => {
        const {applyAppearance} = await import(chrome.runtime.getURL('appearance.js'));
        applyAppearance(document.documentElement, {theme});
      }, theme);
      await page.screenshot({path:join(dir, `${label}-${theme}.png`)});
    }
  }

  const text = await copyPlan();
  await preview(text);
  assert.deepEqual(await tabIds(page), before);
  assert.equal(await page.locator('#openTabsReviewBody .review-list > li').count(), 3);
  assert.equal(await send(page, 'auto-close-status'), null);
  await cancel();
  await page.locator('#settingsButton').click();
  await page.locator('#settings-tab-ai').click();
  const setting = page.locator('#settingAutoCloseJunk');
  await setting.waitFor();
  assert.equal(await setting.isChecked(), false);
  await setting.check();
  await page.waitForFunction(async () => (await chrome.storage.local.get('autoCloseJunk')).autoCloseJunk);
  assert.deepEqual(await page.evaluate(() => globalThis.testPermissionRequest), {permissions:['sessions']});
  await screenshots('settings');
  await page.locator('#cancelSettings').click();

  await preview(text);
  assert.deepEqual(await tabIds(page), before.filter(id => id !== blank && id !== old));
  assert.equal(await page.locator('#openTabsReviewBody .review-list > li').count(), 1);
  assert.match(await page.locator('#openTabsReviewBody').innerText(), /\/unique/);
  assert.match(await page.locator('#openTabsReviewHelp').innerText(), /Closed automatically \(2\)/);
  assert.deepEqual(await hashes(page, 'after-close'), baseline);
  await cancel();
  await page.locator('#openTabsUndoAutoClose').waitFor();
  assert.equal(await page.locator('#openTabsUndoAutoClose').getAttribute('aria-describedby'), 'openTabsAutoCloseStatus');
  await page.getByRole('button', {name:'Dismiss'}).waitFor();
  await screenshots('undo');
  await page.locator('#openTabsUndoAutoClose').click();
  await page.locator('#openTabsAutoClose').waitFor({state:'hidden'});
  assert.deepEqual((await windowTabs(page, windowId)).map(tab => tab.url || tab.pendingUrl), expectedAfterUndo);
  assert.deepEqual(await hashes(page, 'after-undo'), baseline);

  // Close the restored blank again and restart the entire browser with the same profile.
  const restored = (await windowTabs(page, windowId)).find(tab =>
    tab.index === blankIndex && tab.url === 'about:blank');
  const restartedSnapshot = await snapshotTabs();
  assert.ok(restartedSnapshot.tabs.some(tab => tab.tabId === restored.id));
  await preview(JSON.stringify({schema:'sekme-plan/1', source:'Raf test',
    actions:[{type:'close', tabId:restored.id, url:'about:blank'}]}));
  await cancel();
  const batch = await send(page, 'auto-close-status');
  assert.equal(batch?.count, 1);
  await context.close();
  context = await start();
  const restarted = (await openLibrary()).page;
  const windowsBefore = await restarted.evaluate(async () => (await chrome.windows.getAll()).map(win => win.id));
  await restarted.locator('#openTabsUndoAutoClose').click();
  await restarted.locator('#openTabsAutoClose').waitFor({state:'hidden'});
  const newWindows = await restarted.evaluate(async ids =>
    (await chrome.windows.getAll({populate:true})).filter(win => !ids.includes(win.id)), windowsBefore);
  assert.equal(newWindows.length, 1);
  assert.deepEqual(newWindows[0].tabs.map(tab => tab.url || tab.pendingUrl), ['about:blank']);
  assert.deepEqual(await hashes(restarted, 'after-restart-undo'), baseline);

  await restarted.locator('aside [data-view="all"]').click();
  await restarted.evaluate(async url => {
    const send = chrome.runtime.sendMessage.bind(chrome.runtime);
    chrome.runtime.sendMessage = request => request.type === 'auto-close-status'
      ? Promise.reject(new Error('Journal temporarily unavailable')) : send(request);
    await chrome.tabs.create({url, active:false});
  }, base + '/list-without-journal');
  await restarted.locator('aside [data-view="open-tabs"]').click();
  await restarted.locator('#openTabsList').getByText(base + '/list-without-journal', {exact:true}).waitFor();
  console.log('Auto close off/on, deduplicated and post-restart Undo, library SHA-256, and status failure verified');
} finally {
  try {
    await context?.close();
  } finally {
    server.close();
    await rm(root,{recursive:true,force:true});
  }
}
