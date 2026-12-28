// Real browser check: Undo returns tabs to their windows, positions and tab groups.
// PLAYWRIGHT_MODULE=/path/to/playwright node tests/e2e-undo-layout.mjs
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
const root = await mkdtemp(join(tmpdir(), 'raf-undo-layout-'));
const server = createServer((request, response) => {
  response.writeHead(200, {'Content-Type': 'text/html'});
  response.end(`<!doctype html><title>${request.url.replace(/[<>&"']/g, '')}</title>`);
});
let context;
try {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}/`;
  context = await chromium.launchPersistentContext(join(root, 'profile'), {
    channel: 'chromium', executablePath: process.env.CHROMIUM_EXECUTABLE || undefined, headless: true, locale: 'en-US',
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`]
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
  await send('set-consent', {snapshots: false});
  // Each window as its page paths, with the tab group a page belongs to: "a1 [Work blue]".
  const layout = () => worker.evaluate(async base => {
    const windows = [];
    for (const {id} of await chrome.windows.getAll()) {
      const rows = [];
      for (const tab of await chrome.tabs.query({windowId: id})) {
        const url = tab.pendingUrl || tab.url;
        if (!url.startsWith(base)) continue;
        const group = tab.groupId >= 0 ? await chrome.tabGroups.get(tab.groupId) : null;
        rows.push(url.slice(base.length) + (group ? ` [${group.title} ${group.color}]` : ''));
      }
      if (rows.length) windows.push(rows);
    }
    return windows.sort((a, b) => a[0].localeCompare(b[0]));
  }, base);
  await worker.evaluate(async base => {
    const group = async (tabs, windowId, title, color) => {
      const id = await chrome.tabs.group({tabIds: tabs.map(tab => tab.id), createProperties: {windowId}});
      await chrome.tabGroups.update(id, {title, color});
    };
    const open = async (windowId, names) => {
      const tabs = [];
      for (const name of names) tabs.push(await chrome.tabs.create({windowId, url: base + name, active: false}));
      return tabs;
    };
    const {id: first} = await chrome.windows.getCurrent();
    const a = await open(first, ['a1', 'a2', 'a3', 'a4']);
    await group(a.slice(1, 3), first, 'Work', 'blue');
    const second = await chrome.windows.create({url: base + 'b1', focused: false});
    const b = await open(second.id, ['b2', 'b3']);
    await group(b, second.id, 'Trip', 'red');
    for (const end = Date.now() + 10_000; Date.now() < end; await new Promise(ok => setTimeout(ok, 100)))
      if ((await chrome.tabs.query({})).every(tab => tab.status === 'complete')) return;
    throw Error('pages did not load');
  }, base);
  const before = await layout();
  assert.deepEqual(before, [['a1', 'a2 [Work blue]', 'a3 [Work blue]', 'a4'], ['b1', 'b2 [Trip red]', 'b3 [Trip red]']]);

  await worker.evaluate(() => chrome.action.onClicked.dispatch({incognito: false}));
  for (const end = Date.now() + 10_000; Date.now() < end && (await layout()).length;) await new Promise(ok => setTimeout(ok, 100));
  assert.deepEqual(await layout(), [], 'saving closes every tab');
  assert.equal(await worker.evaluate(async () => (await chrome.windows.getAll()).length), 1, 'the second window closed');
  await send('undo-save');
  assert.deepEqual(await layout(), before, 'both windows return');

  // One tab of a group: it goes back between its neighbours, into the group that is still open.
  await worker.evaluate(async base => {
    const [tab] = (await chrome.tabs.query({})).filter(tab => (tab.pendingUrl || tab.url) === base + 'a2');
    chrome.contextMenus.onClicked.dispatch({menuItemId: 'tab'}, tab);
  }, base);
  for (const end = Date.now() + 10_000; Date.now() < end && (await layout()).flat().length > 6;) await new Promise(ok => setTimeout(ok, 100));
  assert.equal((await layout()).flat().length, 6);
  await send('undo-save');
  assert.deepEqual(await layout(), before, 'the tab returns to its place');

  // Two highlighted tabs added to a saved group: Undo takes back only their rows and puts both between their neighbours.
  const native = (op, fields) => send('native', {payload: {op, _locale: 'en', ...fields}});
  const {id} = await native('create', {name: 'Kept', tabs: [{url: base + 'kept', title: 'Kept'}]});
  const saved = async () => (await native('read', {id})).tabs.map(tab => tab.url.slice(base.length));
  await worker.evaluate(async ([base, id]) => {
    const picked = (await chrome.tabs.query({})).filter(tab => [base + 'a2', base + 'a4'].includes(tab.pendingUrl || tab.url));
    await chrome.tabs.highlight({windowId: picked[0].windowId, tabs: picked.map(tab => tab.index)});
    chrome.contextMenus.onClicked.dispatch({menuItemId: 'add-to:' + id, pageUrl: base + 'a2'}, await chrome.tabs.get(picked[0].id));
  }, [base, id]);
  for (const end = Date.now() + 10_000; Date.now() < end && (await layout()).flat().length > 5;) await new Promise(ok => setTimeout(ok, 100));
  assert.deepEqual((await layout())[0], ['a1', 'a3 [Work blue]']);
  assert.deepEqual(await saved(), ['kept', 'a2', 'a4']);
  await send('undo-save');
  assert.deepEqual(await layout(), before, 'highlighted tabs return to their places');
  assert.deepEqual(await saved(), ['kept']);

  // The same two tabs through the keyboard commands, which have no key until the user picks one.
  assert.deepEqual(await worker.evaluate(async () => (await chrome.commands.getAll()).filter(({name}) => ['save-selected', 'undo-save'].includes(name))
    .map(({description, shortcut}) => [description, shortcut])), [['Save selected tabs', ''], ['Undo last save', '']]);
  await worker.evaluate(async base => {
    const picked = (await chrome.tabs.query({})).filter(tab => [base + 'a2', base + 'a4'].includes(tab.pendingUrl || tab.url));
    await chrome.tabs.highlight({windowId: picked[0].windowId, tabs: picked.map(tab => tab.index)});
    chrome.commands.onCommand.dispatch('save-selected', await chrome.tabs.get(picked[0].id));
  }, base);
  for (const end = Date.now() + 10_000; Date.now() < end && (await layout()).flat().length > 5;) await new Promise(ok => setTimeout(ok, 100));
  assert.deepEqual((await layout())[0], ['a1', 'a3 [Work blue]']);
  await worker.evaluate(() => chrome.commands.onCommand.dispatch('undo-save'));
  for (const end = Date.now() + 10_000; Date.now() < end && (await layout()).flat().length < before.flat().length;) await new Promise(ok => setTimeout(ok, 100));
  assert.deepEqual(await layout(), before, 'the undo command returns them');
  console.log('Undo returns tabs to their windows, positions and tab groups');
} finally {
  await context?.close();
  server.close();
  await rm(root, {recursive: true, force: true});
}
