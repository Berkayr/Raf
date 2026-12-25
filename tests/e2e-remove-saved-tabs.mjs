// Real browser check: saved tabs selected with Shift+click move to the trash together and Undo puts them back.
// PLAYWRIGHT_MODULE=/path/to/playwright node tests/e2e-remove-saved-tabs.mjs
import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const require = createRequire(import.meta.url);
const {chromium} = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const extension = fileURLToPath(new URL('../extension', import.meta.url));
const root = await mkdtemp(join(tmpdir(), 'raf-remove-tabs-'));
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
  await make('Recipes', 'soup', 'bread', 'cake', 'salad');
  await make('News', 'one', 'two', 'three');
  await page.reload();
  // "Newest" lists the later group first only when the clock ticked between the two; "Oldest" is the same every time.
  await page.locator('#sort').selectOption('old');
  const contents = async () => Object.fromEntries(await Promise.all((await native('list')).groups.map(async group =>
    [group.name, (await native('read', {id: group.id})).tabs.map(tab => `${tab.title}: ${tab.note}`)])));
  const before = await contents();
  const until = async check => {
    for (const end = Date.now() + 10_000; Date.now() < end && !check(await contents());) await page.waitForTimeout(100);
    return contents();
  };
  const box = title => page.locator('#groups').getByRole('checkbox', {name: `Select ${title}`, exact: true});
  const checked = () => page.locator('#groups .tabselect:checked').evaluateAll(boxes =>
    boxes.map(item => item.getAttribute('aria-label').slice('Select '.length)));
  const shot = async name => {
    if (!process.env.RAF_SCREENSHOTS) return;
    for (const [mode, width] of [['light', 1280], ['dark', 1280], ['light', 380]]) {
      await page.emulateMedia({colorScheme: mode});
      await page.setViewportSize({width, height: 800});
      await page.screenshot({path: join(resolve(process.env.RAF_SCREENSHOTS), `${name}-${mode}-${width}.png`)});
    }
    await page.emulateMedia({colorScheme: 'light'});
    await page.setViewportSize({width: 1280, height: 800});
  };

  // Shift+click takes everything listed between two boxes, across groups, and clears it the same way.
  await box('salad').click();
  await box('two').click({modifiers: ['Shift']});
  assert.deepEqual(await checked(), ['salad', 'one', 'two']);
  assert.equal(await page.evaluate(() => String(getSelection())), '');
  await box('one').click({modifiers: ['Shift']});
  assert.deepEqual(await checked(), ['salad']);
  await box('two').click({modifiers: ['Shift']});
  await shot('selected');

  const questions = [];
  page.on('dialog', dialog => { questions.push(dialog.message()); dialog.accept(); });
  const notice = page.locator('#removedNotice');
  await page.locator('#bulkTrash').click();
  await notice.getByText('Moved to Trash: 3 tabs').waitFor();
  assert.deepEqual(questions, ['Move 3 tabs to the trash?']);
  assert.deepEqual(await contents(), {News: before.News.slice(2), Recipes: before.Recipes.slice(0, 3)});
  assert.equal(await page.locator('#selectionBar').isHidden(), true);
  await shot('removed');
  await notice.getByRole('button', {name: 'Undo'}).click();
  await notice.waitFor({state: 'hidden'});
  assert.deepEqual(await contents(), before);
  await page.locator('#groups .group', {hasText: 'Recipes'}).getByText('salad', {exact: true}).waitFor();

  // The ✕ of one row, and then of the last row of a group.
  const remove = async title => {
    const row = page.locator('#groups .tabs li', {hasText: title});
    await row.hover();
    await row.getByRole('button', {name: 'Remove from list'}).click();
  };
  // In the side panel the row tools take no line of their own and leave the title free.
  await page.setViewportSize({width: 380, height: 800});
  const cake = page.locator('#groups .tabs li', {hasText: 'cake'});
  await cake.hover();
  assert.ok((await cake.boundingBox()).height < 60, 'one title and one address line');
  assert.equal(await cake.locator('a').evaluate(link => {
    const {right, top, height} = link.getBoundingClientRect();
    return document.elementFromPoint(right - 4, top + height / 2) === link;
  }), true);
  if (process.env.RAF_SCREENSHOTS)
    await page.screenshot({path: join(resolve(process.env.RAF_SCREENSHOTS), 'side-panel-row-hover.png')});
  await remove('cake');
  await page.setViewportSize({width: 1280, height: 800});
  await notice.getByText('Moved to Trash: 1 tab').waitFor();
  await notice.getByRole('button', {name: 'Undo'}).click();
  await notice.waitFor({state: 'hidden'});
  assert.deepEqual(await contents(), before);
  // A whole group and tabs of another one, in one step.
  await box('News').click();
  await box('soup').click();
  await page.locator('#bulkTrash').click();
  await notice.getByText('Moved to Trash: 1 group, 1 tab').waitFor();
  assert.deepEqual(await contents(), {Recipes: before.Recipes.slice(1)});
  await notice.getByRole('button', {name: 'Undo'}).click();
  await notice.waitFor({state: 'hidden'});
  assert.deepEqual(await until(saved => saved.News), before);
  // A whole group by its own button.
  await page.locator('#groups .group', {hasText: 'News'}).getByRole('button', {name: 'Move to trash', exact: true}).click();
  await notice.getByText('Moved to Trash: 1 group').waitFor();
  assert.deepEqual(await contents(), {Recipes: before.Recipes});
  await shot('group-removed');
  await notice.getByRole('button', {name: 'Undo'}).click();
  await notice.waitFor({state: 'hidden'});
  assert.deepEqual(await until(saved => saved.News), before);
  // Another window trashes one of the groups before Undo; the other group still gets its tab back.
  await box('soup').click();
  await box('one').click();
  await page.locator('#bulkTrash').click();
  await notice.getByText('Moved to Trash: 2 tabs').waitFor();
  const first = (await native('list')).groups.find(group => group.name === 'Recipes');
  await native('move_to_trash', {id: first.id});
  await notice.getByRole('button', {name: 'Undo'}).click();
  assert.deepEqual(await until(saved => saved.News?.length === before.News.length), {News: before.News});
  await page.locator('#alert', {hasText: /\S/}).waitFor();
  assert.equal(await notice.isVisible(), true);
  console.log('Selected saved tabs move to the trash together and come back with Undo');
} finally {
  try { await context?.close(); }
  finally { await rm(root, {recursive: true, force: true}); }
}
