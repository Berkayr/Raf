// Real browser check: tabs opened from a tab stay below it in the library, open as a branch and know their opener again.
// PLAYWRIGHT_MODULE=/path/to/playwright [RAF_SCREENSHOTS=dir] node tests/e2e-tab-tree.mjs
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
const root = await mkdtemp(join(tmpdir(), 'raf-tab-tree-'));
const pages = {trip: 'Weekend trip plan', trains: 'Train times', hotels: 'Hotels near the station', harbour: 'Harbour Hotel, rooms and prices',
  garden: 'Garden Hotel', breakfast: 'Garden Hotel breakfast menu', news: 'Morning news', pinned: 'Mail', letter: 'A letter from the pinned mail tab'};
const server = createServer((request, response) => {
  const name = request.url.slice(1);
  response.writeHead(200, {'Content-Type': 'text/html'});
  response.end(`<!doctype html><title>${pages[name] ?? 'Page'}</title>` + Object.keys(pages).map(id =>
    `<p><a id="${id}" href="/${id}">${id}</a> <a id="${id}-front" target="_blank" href="/${id}">${id} in front</a></p>`).join(''));
});
let context;
try {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}/`;
  context = await chromium.launchPersistentContext(join(root, 'profile'), {
    channel: 'chromium', executablePath: process.env.CHROMIUM_EXECUTABLE || undefined, headless: true, locale: 'en-US',
    viewport: {width: 1280, height: 800}, args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`]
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
  await page.reload();
  const until = async (label, check) => {
    for (const end = Date.now() + 10_000; Date.now() < end; await new Promise(ok => setTimeout(ok, 100))) {
      const value = await check();
      if (value) return value;
    }
    assert.fail('timed out: ' + label);
  };
  // The browser's own answer: page name -> name of the page it was opened from.
  const browserTabs = () => worker.evaluate(async base => {
    const tabs = (await chrome.tabs.query({})).filter(tab => (tab.pendingUrl || tab.url).startsWith(base));
    const name = tab => tab ? (tab.pendingUrl || tab.url).slice(base.length) : null;
    return Object.fromEntries(tabs.map(tab => [name(tab), name(tabs.find(({id}) => id === tab.openerTabId))]));
  }, base);
  const native = (op, fields) => send('native', {payload: {op, _locale: 'en', ...fields}});
  const savedTabs = async () => (await native('read', {id: (await native('list')).groups[0].id})).tabs;
  const relations = tabs => Object.fromEntries(tabs.map(tab => [tab.url.slice(base.length),
    tabs.find(({id}) => id && id === tab.opener)?.url.slice(base.length) ?? null]));
  const rows = page.locator('#groups .tabs li');
  // The list as the user reads it: "- " for every step to the right.
  const list = () => rows.evaluateAll(found => found.map(row => '- '.repeat(row.ariaLevel ? row.ariaLevel - 1 : 0) +
    row.querySelector('a').getAttribute('href').split('/').at(-1)));
  const row = name => page.locator(`#groups .tabs li:has(a[href$="/${name}"])`);
  const picture = async name => {
    if (!process.env.RAF_SCREENSHOTS) return;
    for (const colorScheme of ['light', 'dark']) {
      await page.emulateMedia({colorScheme});
      await page.waitForTimeout(400);
      await page.screenshot({path: join(resolve(process.env.RAF_SCREENSHOTS), `${name}-${colorScheme}.png`)});
    }
  };

  // Links opened as a user opens them. A link that opens in front makes the browser forget the openers before it.
  const trip = await context.newPage();
  await trip.goto(base + 'trip');
  const follow = async (from, name, front) => {
    await from.bringToFront();
    const opened = context.waitForEvent('page');
    await from.locator('#' + name + (front ? '-front' : '')).click(front ? {} : {modifiers: ['ControlOrMeta']});
    const child = await opened;
    await child.waitForURL(base + name);
    return child;
  };
  await follow(trip, 'trains');
  const hotels = await follow(trip, 'hotels', true);
  await follow(hotels, 'harbour');
  await follow(await follow(hotels, 'garden'), 'breakfast');
  const pinned = await context.newPage();
  await pinned.goto(base + 'pinned');
  await worker.evaluate(async url => {
    const [tab] = (await chrome.tabs.query({})).filter(tab => tab.url === url);
    await chrome.tabs.update(tab.id, {pinned: true});
  }, base + 'pinned');
  await follow(pinned, 'letter');
  await (await context.newPage()).goto(base + 'news');
  // The pinned tab stays open, so the tabs opened while it was in front stand on their own in the library.
  const tree = {trip: null, trains: 'trip', hotels: 'trip', harbour: 'hotels', garden: 'hotels', breakfast: 'garden', letter: null, news: null};
  const saveAll = async () => {
    await worker.evaluate(() => chrome.action.onClicked.dispatch({incognito: false}));
    await until('tabs saved', async () => Object.keys(await browserTabs()).join() === 'pinned');
  };
  await saveAll();
  assert.deepEqual(relations(await savedTabs()), tree);

  await send('undo-save');
  assert.deepEqual(await browserTabs(), {...tree, pinned: null, letter: 'pinned', news: 'pinned'}, 'Undo gives every tab its opener back');
  await saveAll();
  assert.deepEqual(relations(await savedTabs()), tree, 'the relation survives save, Undo and save');

  await page.bringToFront();
  await page.reload();
  await rows.first().waitFor();
  const indented = ['letter', 'trip', '- hotels', '- - harbour', '- - garden', '- - - breakfast', '- trains', 'news'];
  assert.deepEqual(await list(), indented);
  const levels = ['trip', 'hotels', 'garden', 'breakfast'].map(name => row(name).locator('.favicon'));
  const offsets = await Promise.all(levels.map(async icon => (await icon.boundingBox()).x));
  assert.ok(offsets.every((x, index) => !index || x >= offsets[index - 1] + 12), 'each level stands further right: ' + offsets);
  assert.equal((await row('news').locator('.favicon').boundingBox()).x, offsets[0]);
  const boxes = await rows.locator('input[type=checkbox]').evaluateAll(found => found.map(element => element.getBoundingClientRect().x));
  assert.equal(new Set(boxes).size, 1, 'checkboxes stay in one column');
  // Firefox draws no box for a favicon it does not have; the titles still show the levels.
  const titles = await rows.evaluateAll(found => found.map(li => {
    const icon = li.querySelector('.favicon');
    icon.hidden = true;
    const {x} = li.querySelector('.tabinfo').getBoundingClientRect();
    icon.hidden = false;
    return x;
  }));
  assert.deepEqual(titles.map(x => x - titles[0]), [0, 0, 16, 32, 32, 48, 16, 0]);
  await picture('tree');
  await page.setViewportSize({width: 400, height: 800});
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'a side panel needs no sideways scrolling');
  const narrow = await rows.locator('.tabinfo').evaluateAll(found => found.map(element => element.getBoundingClientRect().width));
  assert.ok(Math.min(...narrow) > 150, 'titles stay readable in a side panel: ' + narrow);
  await picture('tree-400');
  await page.setViewportSize({width: 1280, height: 800});

  // Folding hides the branch, says how much is hidden and keeps the keyboard on the button.
  const toggle = row('hotels').locator('.branch-toggle');
  assert.equal(await toggle.getAttribute('aria-label'), 'Opened from this tab: 3 tabs');
  await toggle.focus();
  await page.keyboard.press('Enter');
  assert.deepEqual(await list(), ['letter', 'trip', '- hotels', '- trains', 'news']);
  await row('hotels').getByText('+3').waitFor();
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
  assert.equal(await toggle.evaluate(element => element === document.activeElement), true);
  await picture('tree-folded');
  // A search looks inside the folded branch.
  await page.locator('#search').fill('breakfast');
  await until('search result', async () => (await list()).join() === 'breakfast');
  await page.locator('#search').fill('');
  await until('search cleared', async () => await rows.count() === 5);

  const drag = async (from, to) => {
    const middle = async name => { const {x, y, width, height} = await row(name).boundingBox(); return [x + width / 2, y + height / 2]; };
    await page.mouse.move(...await middle(from));
    await page.mouse.down();
    const [x, y] = await middle(to);
    await page.mouse.move(x, y - 4, {steps: 5});
    await page.mouse.move(x, y);
    await page.waitForTimeout(100);
    const marks = await page.locator('.drop-before, .drop-after').evaluateAll(found => found.map(element =>
      [element.className.match(/drop-\w+/)[0], element.querySelector('a').getAttribute('href').split('/').at(-1)]));
    await page.mouse.up();
    return marks;
  };
  const listed = (label, rows) => until(label, async () => (await list()).join() === rows.join());
  await toggle.click();
  assert.deepEqual(await drag('hotels', 'breakfast'), [], 'a branch cannot move into itself');
  assert.deepEqual(await drag('trains', 'hotels'), [['drop-before', 'hotels']]);
  await listed('tab above the branch', ['letter', 'trip', '- trains', '- hotels', '- - harbour', '- - garden', '- - - breakfast', 'news']);
  assert.deepEqual(await drag('trains', 'hotels'), [['drop-after', 'breakfast']]);
  await listed('tab below the branch', indented);
  assert.deepEqual(relations(await savedTabs()), tree);
  // Beside a tab of the first level, the branch goes along and no longer belongs to its former opener.
  assert.deepEqual(await drag('hotels', 'letter'), [['drop-before', 'letter']]);
  await listed('branch on the first level', ['hotels', '- harbour', '- garden', '- - breakfast', 'letter', 'trip', '- trains', 'news']);
  assert.deepEqual(await drag('hotels', 'trains'), [['drop-after', 'trains']]);
  await listed('branch back below its opener', ['letter', 'trip', '- trains', '- hotels', '- - harbour', '- - garden', '- - - breakfast', 'news']);
  assert.deepEqual(relations(await savedTabs()), tree);

  // Removing a tab in the middle moves its children up; Undo puts everything back.
  await row('hotels').hover();
  await row('hotels').getByRole('button', {name: 'Remove from list'}).click();
  await listed('children moved up', ['letter', 'trip', '- trains', '- harbour', '- garden', '- - breakfast', 'news']);
  await page.locator('#removedNotice').getByRole('button', {name: 'Undo'}).click();
  await listed('branch returned', ['letter', 'trip', '- trains', '- hotels', '- - harbour', '- - garden', '- - - breakfast', 'news']);
  assert.deepEqual(relations(await savedTabs()), tree);

  // Opening one branch leaves the other tabs alone and tells the browser who opened whom.
  await row('hotels').hover();
  await row('hotels').getByRole('button', {name: 'Open this tab and the tabs opened from it (4 tabs)'}).click();
  await until('branch opened', async () => (await browserTabs()).breakfast);
  assert.deepEqual(await browserTabs(), {pinned: null, hotels: null, harbour: 'hotels', garden: 'hotels', breakfast: 'garden'});
  await listed('opened tabs left the list', ['letter', 'trip', '- trains', 'news']);
  console.log('Tabs keep the tab they were opened from through saving, Undo, moving, removing and opening a branch');
} finally {
  await context?.close();
  server.close();
  await rm(root, {recursive: true, force: true});
}
