// Real browser check: dragging shows where a saved tab lands, and a link dropped from a page joins the group.
// PLAYWRIGHT_MODULE=/path/to/playwright node tests/e2e-drag-and-drop.mjs
import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const require = createRequire(import.meta.url);
const {chromium} = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const extension = fileURLToPath(new URL('../extension', import.meta.url));
const root = await mkdtemp(join(tmpdir(), 'raf-drag-'));
let context;
try {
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
  const make = (name, ...titles) => native('create', {name,
    tabs: titles.map(title => ({url: `https://example.com/${title}`, title, note: `about ${title}`}))});
  await make('Recipes', 'soup', 'bread', 'cake');
  await make('News', 'one', 'two');
  await page.reload();
  const contents = async () => Object.fromEntries(await Promise.all((await native('list')).groups.map(async group =>
    [group.name, (await native('read', {id: group.id})).tabs.map(tab => tab.title)])));
  const until = async check => {
    for (const end = Date.now() + 10_000; Date.now() < end && !check(await contents());) await page.waitForTimeout(100);
    return contents();
  };
  const row = title => page.locator('#groups .tabs li', {hasText: title});
  const card = name => page.locator('#groups .group', {hasText: name});
  const marks = () => page.locator('.drop-target, .drop-before, .drop-after').evaluateAll(found => found.map(element =>
    [element.className.match(/drop-\w+/)[0], element.querySelector('h2, a').textContent.split(' ')[0]]));
  const middle = async locator => {
    const {x, y, width, height} = await locator.boundingBox();
    return [x + width / 2, y + height / 2];
  };
  // Holds the pointer over the target, returns the marks there and then drops.
  const drag = async (from, to, picture) => {
    await page.mouse.move(...await middle(from));
    await page.mouse.down();
    const [x, y] = await middle(to);
    await page.mouse.move(x, y - 4, {steps: 5});
    await page.mouse.move(x, y);
    await page.waitForTimeout(100);
    const shown = await marks();
    if (picture && process.env.RAF_SCREENSHOTS) for (const colorScheme of ['light', 'dark']) {
      await page.emulateMedia({colorScheme});
      await page.screenshot({path: join(resolve(process.env.RAF_SCREENSHOTS), `${picture}-${colorScheme}.png`)});
    }
    await page.mouse.up();
    return shown;
  };

  // A release right after the pointer reached another element follows dragenter alone; refused there, the drop is lost.
  assert.equal(await row('bread').locator('.address').evaluate(element => element.dispatchEvent(
    new DragEvent('dragenter', {bubbles: true, cancelable: true, dataTransfer: new DataTransfer()}))), false);

  // Same group: the line shows on which side of the row the tab lands.
  assert.deepEqual(await drag(row('soup'), row('bread'), 'drag-reorder'), [['drop-after', 'bread']]);
  assert.deepEqual((await until(saved => saved.Recipes[0] === 'bread')).Recipes, ['bread', 'soup', 'cake']);
  assert.deepEqual(await marks(), []);
  assert.deepEqual(await drag(row('cake'), row('bread')), [['drop-before', 'bread']]);
  assert.deepEqual((await until(saved => saved.Recipes[0] === 'cake')).Recipes, ['cake', 'bread', 'soup']);

  // Another group: the whole group is marked, wherever the pointer is in it.
  assert.deepEqual(await drag(row('cake'), row('one'), 'drag-to-group'), [['drop-target', 'News']]);
  assert.deepEqual(await until(saved => saved.News.length === 3 && saved.Recipes.length === 2),
    {News: ['one', 'two', 'cake'], Recipes: ['bread', 'soup']});
  await page.waitForTimeout(300);
  assert.deepEqual(await marks(), []);

  // A link of a page, dragged by the browser itself.
  const link = async (href, title) => page.evaluate(([href, title]) => {
    document.querySelector('#testLink')?.remove();
    const element = Object.assign(document.createElement('a'), {id: 'testLink', href, textContent: title});
    element.style = 'position: fixed; right: 20px; bottom: 20px';
    document.body.append(element);
  }, [href, title]);
  await link('https://example.org/pie?x=1', 'Apple pie');
  assert.deepEqual(await drag(page.locator('#testLink'), row('soup')), [['drop-target', 'Recipes']]);
  assert.deepEqual((await until(saved => saved.Recipes.length === 3)).Recipes, ['bread', 'soup', 'Apple pie']);
  await card('Recipes').locator('a[href="https://example.org/pie?x=1"]').waitFor();
  await link('javascript:void 0', 'Script');
  await drag(page.locator('#testLink'), row('soup'));
  await page.locator('#alert').getByText('cannot open this address').waitFor();
  assert.equal((await contents()).Recipes.length, 3);
  console.log('Dragging marks where a tab lands and a dropped link joins its group');
} finally {
  try { await context?.close(); }
  finally { await rm(root, {recursive: true, force: true}); }
}
