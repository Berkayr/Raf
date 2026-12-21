// Real browser check: every checkbox can be hit within 24 by 24 pixels, and nothing next to it is hit instead.
// PLAYWRIGHT_MODULE=/path/to/playwright node tests/e2e-checkbox-targets.mjs
import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const require = createRequire(import.meta.url);
const {chromium} = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const extension = fileURLToPath(new URL('../extension', import.meta.url));
const root = await mkdtemp(join(tmpdir(), 'raf-checkbox-'));
let context;
const start = async (...args) => {
  context = await chromium.launchPersistentContext(join(root, 'profile'), {
    channel: 'chromium', executablePath: process.env.CHROMIUM_EXECUTABLE || undefined, headless: true, locale: 'en-US',
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`, ...args]
  });
  const own = item => item.url().startsWith('chrome-extension://');
  const worker = context.serviceWorkers().find(own) ?? await context.waitForEvent('serviceworker', {predicate: own});
  const page = await context.newPage();
  await page.goto(new URL('library.html', worker.url()).href);
  await page.locator('#libraryShell, #onboarding').first().waitFor({state: 'attached'});
  return page;
};
const send = async (page, type, fields = {}) => {
  const response = await page.evaluate(message => chrome.runtime.sendMessage(message), {type, ...fields});
  assert.equal(response?.ok, true, response?.error);
  return response.result;
};
const native = (page, op, fields) => send(page, 'native', {payload: {op, _locale: 'en', ...fields}});
// The corners and edges of a 24 pixel square around the box, and what a click there would reach.
const missed = page => page.evaluate(async () => {
  const reach = 11.5, result = [];
  for (const box of document.querySelectorAll('input[type=checkbox]')) {
    if (!box.checkVisibility() || box.disabled) continue;
    box.scrollIntoView({block: 'center'});
    await new Promise(requestAnimationFrame);
    const area = box.getBoundingClientRect(), x = area.x + area.width / 2, y = area.y + area.height / 2;
    const wrong = [];
    for (const dx of [-reach, 0, reach]) for (const dy of [-reach, 0, reach]) {
      const found = document.elementFromPoint(x + dx, y + dy);
      if (found !== box && !box.labels?.[0]?.contains(found)) wrong.push(`${dx},${dy}: ${found?.tagName}`);
    }
    if (wrong.length) result.push(`${box.id || box.className || box.getAttribute('aria-label')} -> ${wrong.join('; ')}`);
  }
  return result;
});

try {
  const page = await start();
  page.setDefaultTimeout(8000);
  await send(page, 'set-consent', {snapshots: false});
  const tabs = name => ['a', 'b', 'c'].map(path => ({url: `https://example.org/${name}/${path}`, title: path}));
  for (const name of ['One', 'Two']) await native(page, 'create', {name, tabs: tabs(name)});
  await page.reload();
  await page.locator('.tabselect').nth(2).waitFor();
  await page.locator('details.advanced > summary').click();
  const boxes = await page.locator('input[type=checkbox]:visible').count();
  assert.ok(boxes >= 15, `only ${boxes} checkboxes on the page`);
  assert.deepEqual(await missed(page), []);

  // A click just beside the box selects the tab; it does not open it.
  const box = page.locator('.tabselect').first();
  await box.hover();
  const area = await box.boundingBox();
  const before = (await page.context().pages()).length;
  await page.mouse.click(area.x - 3, area.y + area.height + 3);
  assert.equal(await box.isChecked(), true);
  assert.equal(page.context().pages().length, before);
  // The link right after it is still its own target.
  const link = await page.locator('.tabs li .tabinfo a').first().boundingBox();
  assert.equal(await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest('a') !== null,
    [link.x + 2, link.y + link.height / 2]), true);

  await page.setViewportSize({width: 420, height: 800});
  assert.deepEqual(await missed(page), [], 'narrow window');
  console.log(`${boxes} checkboxes`);
} finally {
  await context?.close();
  await rm(root, {recursive: true, force: true});
}
