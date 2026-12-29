// Real browser check: a saved window opens again where it stood, on the same one of two screens.
// PLAYWRIGHT_MODULE=/path/to/playwright node tests/e2e-window-place.mjs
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
const root = await mkdtemp(join(tmpdir(), 'raf-window-place-'));
const server = createServer((request, response) => {
  response.writeHead(200, {'Content-Type': 'text/html'});
  response.end(`<!doctype html><title>${request.url.replace(/[<>&"']/g, '')}</title>`);
});
let context;
try {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}/`;
  context = await chromium.launchPersistentContext(join(root, 'profile'), {
    channel: 'chromium', executablePath: process.env.CHROMIUM_EXECUTABLE || undefined, headless: true, locale: 'en-US', viewport: null,
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`, '--screen-info={1600x1000}{1600,0 1600x1000}']
  });
  const own = item => item.url().startsWith('chrome-extension://');
  const worker = context.serviceWorkers().find(own) ?? await context.waitForEvent('serviceworker', {predicate: own});
  const page = context.pages()[0];
  await page.goto(new URL('library.html', worker.url()).href);
  await page.locator('#libraryShell, #onboarding').first().waitFor({state: 'attached'});
  const send = async (type, fields = {}) => {
    const response = await page.evaluate(message => chrome.runtime.sendMessage(message), {type, ...fields});
    assert.equal(response?.ok, true, response?.error);
    return response.result;
  };
  const native = (op, fields) => send('native', {payload: {op, _locale: 'en', ...fields}});
  const until = async (label, check) => {
    for (const end = Date.now() + 15_000; ;) {
      const value = await check();
      if (value) return value;
      assert.ok(Date.now() < end, 'timed out: ' + label);
      await new Promise(resolve => setTimeout(resolve, 100));
    }
  };
  // Where the window that shows a page stands; null while the page is not open.
  const stands = path => worker.evaluate(async url => {
    const tab = (await chrome.tabs.query({})).find(tab => (tab.pendingUrl || tab.url) === url);
    if (!tab) return null;
    const {id, left, top, width, height, state} = await chrome.windows.get(tab.windowId);
    return {id, left, top, width, height, state};
  }, base + path);
  const spot = window => window && [window.left, window.top, window.width, window.height, window.state];
  const openWindow = async (path, bounds, state) => {
    const id = await worker.evaluate(async ([url, bounds, state]) => {
      const {id} = await chrome.windows.create({url, focused: false, ...bounds});
      if (state) await chrome.windows.update(id, {state});
      for (const end = Date.now() + 10_000; Date.now() < end; await new Promise(ok => setTimeout(ok, 100)))
        if ((await chrome.tabs.query({windowId: id})).every(tab => tab.status === 'complete')) return id;
      throw Error('page did not load');
    }, [base + path, bounds, state]);
    if (state) await until(path + ' is ' + state, async () => (await stands(path)).state === state);
    return id;
  };
  const save = async path => {
    await worker.evaluate(async url => {
      const [tab] = (await chrome.tabs.query({})).filter(tab => tab.url === url);
      chrome.contextMenus.onClicked.dispatch({menuItemId: 'window'}, tab);
    }, base + path);
    await until(path + ' is saved and closed', async () => !await stands(path));
  };
  // The library card's own menu, as a person uses it.
  const openInNewWindow = async path => {
    await page.reload();
    const card = page.locator('#groups .group', {has: page.locator(`a[href="${base + path}"]`)});
    await card.locator('.actions .menuwrap > button').click();
    await card.getByRole('menuitem', {name: 'Open in new window'}).click();
    return until(path + ' is open', () => stands(path));
  };
  await send('set-consent', {snapshots: false});
  const bounds = {left: 1750, top: 120, width: 900, height: 640};

  await openWindow('trip', bounds);
  const before = await stands('trip');
  assert.deepEqual(spot(before), [1750, 120, 900, 640, 'normal'], 'the window stands on the second screen');
  await save('trip');
  assert.deepEqual(spot(await openInNewWindow('trip')), spot(before));
  console.log('ok: a saved group opens in its old place and size on the second screen');

  await save('trip');
  await send('undo-save');
  assert.deepEqual(spot(await until('trip returns', () => stands('trip'))), spot(before));
  console.log('ok: Undo puts the closed window back in its place');

  await openWindow('report', {...bounds, top: 60}, 'maximized');
  const large = await stands('report');
  assert.ok(large.left >= 1600, 'maximized on the second screen');
  await save('report');
  await openInNewWindow('report');
  await until('report is maximized', async () => (await stands('report')).state === 'maximized');
  assert.deepEqual(spot(await stands('report')), spot(large));
  console.log('ok: a maximized window is maximized again on the same screen');

  // The second screen was unplugged.
  await openWindow('mail', bounds);
  await save('mail');
  await worker.evaluate(async () => {
    const {windowPlaces} = await chrome.storage.local.get('windowPlaces');
    const [id, place] = Object.entries(windowPlaces).at(-1);
    await chrome.storage.local.set({windowPlaces: {...windowPlaces, [id]: {...place, left: 9000}}});
  });
  const moved = await openInNewWindow('mail');
  assert.deepEqual([moved.width, moved.height], [900, 640]);
  assert.ok(moved.left + moved.width / 2 < 3200, 'the window is on a screen');
  console.log('ok: without the old screen the window keeps its size and stays visible');

  const linked = await openWindow('project', {left: 40, top: 40, width: 800, height: 600});
  const {id} = await native('create', {name: 'Project', tabs: [{url: base + 'project', title: 'project'}]});
  await send('bind-live', {groupId: id, windowId: linked});
  await worker.evaluate(([id, bounds]) => chrome.windows.update(id, bounds), [linked, bounds]);
  await until('the linked group follows its window', () => worker.evaluate(async id =>
    (await chrome.storage.local.get('windowPlaces')).windowPlaces?.[id]?.left === 1750, id));
  console.log('ok: a linked group remembers where its window was moved');

  // Screens belong to this computer: nothing about them reaches the library.
  assert.doesNotMatch(JSON.stringify(await native('read', {id})), /1750|windowPlaces/);
  console.log('A saved window opens again where it stood');
} finally {
  await context?.close();
  server.close();
  await rm(root, {recursive: true, force: true});
}
