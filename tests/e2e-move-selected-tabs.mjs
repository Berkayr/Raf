// Real browser check: selected saved tabs move together into a new or existing group.
// PLAYWRIGHT_MODULE=/path/to/playwright node tests/e2e-move-selected-tabs.mjs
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
const root = await mkdtemp(join(tmpdir(), 'raf-move-selected-'));
const server = createServer((request, response) => {
  response.writeHead(200, {'Content-Type': 'text/html'});
  response.end(`<!doctype html><title>Page ${request.url.slice(1)}</title><p>Fixture</p>`);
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
  const make = (name, ...paths) => native('create', {name,
    tabs: paths.map(path => ({url: `${base}/${path}`, title: path, note: `about ${path}`}))});
  await make('News', 'one', 'two', 'three');
  await make('Recipes', 'soup', 'bread');
  await make('Locked', 'secret').then(async group => {
    const {fields, summary} = await native('read', {id: group.id});
    await native('edit', {id: group.id, expected_revision: fields.revision, expected_summary: summary,
      fields: {locked: true}});
  });
  await page.reload();

  const contents = async () => Object.fromEntries(await Promise.all((await native('list')).groups.map(async group =>
    [group.name, (await native('read', {id: group.id})).tabs.map(tab => `${tab.title}: ${tab.note}`)])));
  const select = title => page.locator('#groups').getByRole('checkbox', {name: `Select ${title}`, exact: true}).check();
  const dialog = page.locator('#editDialog');
  const move = page.locator('#moveSelectedTabs');

  // Tabs from two groups land in one new group, in the order they are listed, with their notes.
  await select('News');
  assert.equal(await move.isHidden(), true);
  await page.locator('#clearSelection').click();
  for (const title of ['one', 'three', 'soup']) await select(title);
  await move.click();
  await dialog.getByLabel('New group name').fill('Weekend');
  if (process.env.RAF_SCREENSHOTS)
    await page.screenshot({path: join(resolve(process.env.RAF_SCREENSHOTS), 'move-selected-tabs.png')});
  await page.locator('#confirmEdit').click();
  await page.locator('#selectionBar').waitFor({state: 'hidden'});
  let saved = await contents();
  assert.deepEqual(saved.Weekend.toSorted(), ['one: about one', 'soup: about soup', 'three: about three']);
  assert.deepEqual([saved.News, saved.Recipes], [['two: about two'], ['bread: about bread']]);

  // Into an existing group; a selected tab that is already there stays once.
  for (const title of ['two', 'bread']) await select(title);
  await move.click();
  await dialog.locator('select').selectOption({label: 'Recipes'});
  await page.locator('#confirmEdit').click();
  await page.locator('#selectionBar').waitFor({state: 'hidden'});
  saved = await contents();
  assert.deepEqual([saved.News, saved.Recipes], [[], ['bread: about bread', 'two: about two']]);

  // One locked source refuses the whole move and keeps the selection.
  for (const title of ['secret', 'bread']) await select(title);
  await move.click();
  await page.getByText('Tabs cannot be moved out of a locked group.').first().waitFor();
  assert.equal(await dialog.evaluate(element => element.open), false);
  assert.equal(await page.locator('#groups .tabselect:checked').count(), 2);
  assert.deepEqual(await contents(), saved);

  // A linked group mirrors its window: a tab moved out would come back and one moved in would be dropped.
  await page.locator('#clearSelection').click();
  const windowId = await page.evaluate(async urls => (await chrome.windows.create({url: urls, focused: false})).id,
    [`${base}/left`, `${base}/right`]);
  const linked = await make('Linked', 'left', 'right');
  const bound = await page.evaluate(message => chrome.runtime.sendMessage(message),
    {type: 'bind-live', groupId: linked.id, windowId});
  assert.equal(bound?.ok, true, bound?.error);
  // The first sync takes the page titles.
  for (const end = Date.now() + 10_000; Date.now() < end && !(await contents()).Linked[1].startsWith('Page');) await page.waitForTimeout(100);
  await page.reload();
  const refused = page.getByText('Stop its live link first.').first();
  await select('Page left');
  await move.click();
  await refused.waitFor();
  assert.equal(await dialog.evaluate(element => element.open), false);
  const drop = async (from, title, to, ctrlKey = false) => {
    await page.reload();
    await page.locator('#groups .group', {hasText: to}).waitFor();
    const source = (await native('list')).groups.find(group => group.name === from);
    const {id: tab} = (await native('read', {id: source.id})).tabs.find(tab => tab.title === title);
    await page.locator('#groups .group', {hasText: to}).evaluate((card, {moved, ctrlKey}) => {
      const dataTransfer = new DataTransfer();
      dataTransfer.setData('application/x-raf-tab', JSON.stringify(moved));
      card.dispatchEvent(new DragEvent('drop', {bubbles: true, cancelable: true, ctrlKey, dataTransfer}));
    }, {moved: {group: source.id, tab}, ctrlKey});
  };
  await drop('Linked', 'Page left', 'Recipes');
  await refused.waitFor();
  await drop('Recipes', 'bread', 'Linked');
  await refused.waitFor();
  // Outlast the one-second delay of the next sync.
  await page.evaluate(id => chrome.tabs.create({windowId: id, url: 'about:blank', active: false}), windowId);
  await page.waitForTimeout(2500);
  assert.deepEqual(await contents(), {...saved, Linked: ['Page left: about left', 'Page right: about right']});
  await drop('Linked', 'Page left', 'Recipes', true);
  for (const end = Date.now() + 10_000; Date.now() < end && (await contents()).Recipes.length < 3;) await page.waitForTimeout(100);
  assert.deepEqual((await contents()).Recipes, [...saved.Recipes, 'Page left: about left']);
  assert.equal((await contents()).Linked.length, 2);
  await page.reload();

  // A link typed by hand joins the group; a wrong address keeps the dialog open.
  const recipes = page.locator('#groups .group', {hasText: 'Recipes'});
  await recipes.locator('.group-menu summary, .group-menu > button, [aria-haspopup]').first().click();
  await page.getByText('Add link\u2026', {exact: true}).locator('visible=true').click();
  await dialog.getByLabel('Address').fill('javascript:alert(1)');
  await page.locator('#confirmEdit').click();
  await dialog.locator('.dialog-error').getByText('cannot open this address').waitFor();
  await dialog.getByLabel('Address').fill('example.com/cake');
  await page.locator('#confirmEdit').click();
  await dialog.waitFor({state: 'hidden'});
  await recipes.locator('a[href="https://example.com/cake"]').waitFor();
  console.log('Selected tabs move together and a typed link joins a group');
} finally {
  try { await context?.close(); }
  finally { server.close(); await rm(root, {recursive: true, force: true}); }
}
