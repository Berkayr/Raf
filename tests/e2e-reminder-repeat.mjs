// Real browser check: set, see, repeat and remove a reminder, and deliver a repeating one.
// PLAYWRIGHT_MODULE=/path/to/playwright node tests/e2e-reminder-repeat.mjs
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
const root = await mkdtemp(join(tmpdir(), 'raf-reminder-'));
const server = createServer((request, response) => {
  response.writeHead(200, {'Content-Type': 'text/html'});
  response.end(`<!doctype html><title>Page ${request.url.replace(/[<>&"']/g, '')}</title><p>Fixture</p>`);
});
let context;
try {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = path => `http://127.0.0.1:${server.address().port}/${path}`;
  context = await chromium.launchPersistentContext(join(root, 'profile'), {
    channel: 'chromium', executablePath: process.env.CHROMIUM_EXECUTABLE || undefined, headless: true, locale: 'en-US',
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`]
  });
  const own = item => item.url().startsWith('chrome-extension://');
  const worker = context.serviceWorkers().find(own) ?? await context.waitForEvent('serviceworker', {predicate: own});
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  await page.goto(new URL('library.html', worker.url()).href);
  await page.locator('#libraryShell, #onboarding').first().waitFor({state: 'attached'});
  const send = async (type, fields = {}) => {
    const response = await page.evaluate(message => chrome.runtime.sendMessage(message), {type, ...fields});
    assert.equal(response?.ok, true, response?.error);
    return response.result;
  };
  const native = (op, fields) => send('native', {payload: {op, _locale: 'en', ...fields}});
  const alarms = async () => Object.fromEntries((await page.evaluate(() => chrome.alarms.getAll()))
    .filter(({name}) => name.startsWith('reminder:')).map(({name, scheduledTime}) => [name, scheduledTime]));
  const until = async (label, check, ms = 10_000) => {
    for (const end = Date.now() + ms; Date.now() < end; await new Promise(resolve => setTimeout(resolve, 150))) {
      const value = await check();
      if (value) return value;
    }
    assert.fail('timed out: ' + label);
  };
  await send('set-consent', {snapshots: false});
  const {id} = await native('create', {name: 'Bills', tabs: [{url: url('bank'), title: 'Bank'}, {url: url('rent'), title: 'Rent'}]});
  const {id: other} = await native('create', {name: 'Other', tabs: [{url: url('x'), title: 'X'}]});
  await page.reload();
  const card = page.locator(`[id="${id}"]`), dialog = page.locator('#editDialog');
  const rows = card.locator('li[data-tab-id]');
  await rows.nth(1).waitFor();
  const tab = async () => (await native('read', {id})).tabs[0];
  const tabId = (await tab()).id;
  const open = async () => {
    await rows.first().hover();
    await rows.first().getByRole('button', {name: 'Snooze'}).first().click();
    await dialog.and(page.locator('[open]')).waitFor();
  };

  await open();
  assert.equal(await dialog.locator('option[value="none"]').count(), 0);
  // Only the date and the repeat are filled in; the first field still says "Tomorrow 09:00".
  await dialog.locator('input[type="datetime-local"]').fill('2027-01-31T08:15');
  await dialog.locator('select').nth(1).selectOption('monthly');
  if (process.env.SHOT) await page.screenshot({path: process.env.SHOT + '-dialog.png'});
  await dialog.locator('#confirmEdit').click();
  const badge = rows.first().locator('.reminder-badge');
  await badge.waitFor();
  assert.match(await badge.textContent(), /Every month/);
  const local = await page.evaluate(() => new Date('2027-01-31T08:15').getTime());
  assert.equal(Date.parse((await tab()).snooze_until), local);
  assert.equal((await tab()).snooze_repeat, 'monthly-31');
  assert.equal((await alarms())[`reminder:${id}:${tabId}`], local);
  if (process.env.SHOT) await page.screenshot({path: process.env.SHOT + '-card.png'});
  console.log('ok: a date and a repeat are set from the dialog, stored, scheduled and shown');

  await badge.click();
  assert.equal(await dialog.locator('input[type="datetime-local"]').inputValue(), '2027-01-31T08:15');
  assert.equal(await dialog.locator('select').nth(1).inputValue(), 'monthly');
  await dialog.locator('select').first().selectOption('none');
  await dialog.locator('#confirmEdit').click();
  await badge.waitFor({state: 'detached'});
  assert.equal((await tab()).snooze_until ?? null, null);
  assert.equal((await tab()).snooze_repeat ?? null, null);
  console.log('ok: the reminder opens with its values and can be removed');

  // Due now: delivered once, then waiting for the next day.
  const due = Date.now() - 1000;
  const doc = await native('read', {id});
  await native('edit', {id, expected_revision: doc.fields.revision, expected_summary: doc.summary,
    fields: {snooze_until: new Date(due).toISOString(), snooze_repeat: 'daily'}});
  await send('schedule-reminder', {groupId: id, when: due});
  const next = await until('the next round', async () => {
    const when = Date.parse((await native('read', {id})).fields.snooze_until);
    return when > Date.now() && when;
  }, 45_000);
  assert.equal((await alarms())[`reminder:${id}:all`], next);
  assert.ok(Math.abs(next - due - 86_400_000) <= 3_600_000);
  const shown = await page.evaluate(() => chrome.notifications.getAll());
  assert.ok(Object.keys(shown).some(name => name.startsWith('reminder:')), JSON.stringify(shown));
  await card.locator('.grouphead .reminder-badge').waitFor();
  console.log('ok: a due daily reminder notifies and moves to the next day');

  // Dragging a tab that has a reminder to another group must take the alarm along.
  const latest = await native('read', {id});
  const when = Date.now() + 7_200_000;
  await native('edit', {id, expected_revision: latest.fields.revision, expected_summary: latest.summary, fields: {},
    tabs: latest.tabs.map((item, index) => index ? item : {...item, snooze_until: new Date(when).toISOString()})});
  await page.reload();
  await rows.first().waitFor();
  await rows.first().dragTo(page.locator(`[id="${other}"] .grouphead`));
  await until('the moved tab', async () => (await native('read', {id: other})).tabs.length === 2);
  await until('its alarm', async () => (await alarms())[`reminder:${other}:${tabId}`] === when);
  console.log('ok: a moved tab keeps its reminder');
} finally {
  await context?.close();
  server.close();
  await rm(root, {recursive: true, force: true});
}
