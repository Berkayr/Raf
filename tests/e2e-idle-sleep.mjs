// Real browser check: the idle sleep setting, its alarm, and which tabs the browser unloads.
// PLAYWRIGHT_MODULE=/path/to/playwright node tests/e2e-idle-sleep.mjs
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
const root = await mkdtemp(join(tmpdir(), 'raf-idle-sleep-'));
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
  const until = async (label, check) => {
    for (const end = Date.now() + 10_000; Date.now() < end; await new Promise(resolve => setTimeout(resolve, 150))) {
      const value = await check();
      if (value) return value;
    }
    assert.fail('timed out: ' + label);
  };
  await send('set-consent', {snapshots: false});
  for (const path of ['old', 'recent']) await (await context.newPage()).goto(url(path));
  await page.bringToFront();
  await page.reload();
  const openSettings = async () => {
    await page.locator('#settingsButton').click();
    await page.locator('#settings-tab-general').click();
  };
  await openSettings();
  const choice = page.locator('#settingIdleSleep');
  await choice.scrollIntoViewIfNeeded();
  assert.equal(await choice.inputValue(), '0');
  const alarm = () => worker.evaluate(async () => Boolean(await chrome.alarms.get('idle-sleep')));
  assert.equal(await alarm(), false);
  await choice.selectOption({label: '3 hours'});
  await until('the alarm', alarm);
  if (process.env.RAF_SCREENSHOTS) await page.screenshot({path: join(process.env.RAF_SCREENSHOTS, 'idle-sleep.png')});

  // Waiting for hours is not practical, so only the reported access time of one tab is moved back.
  const states = await worker.evaluate(async old => {
    const {query, get} = chrome.tabs;
    const age = tab => tab.url === old ? {...tab, lastAccessed: Date.now() - 4 * 3_600_000} : tab;
    chrome.tabs.query = async options => (await query.call(chrome.tabs, options)).map(age);
    chrome.tabs.get = async id => age(await get.call(chrome.tabs, id));
    chrome.alarms.onAlarm.dispatch({name: 'idle-sleep', scheduledTime: Date.now()});
    for (let attempt = 0; attempt < 50; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 100));
      if ((await query.call(chrome.tabs, {})).some(tab => tab.discarded)) break;
    }
    return (await query.call(chrome.tabs, {})).filter(tab => tab.url.startsWith('http'))
      .map(tab => [new URL(tab.url).pathname, tab.discarded]);
  }, url('old'));
  assert.deepEqual(states.sort(), [['/old', true], ['/recent', false]]);

  await choice.selectOption('0');
  await until('no alarm', async () => !await alarm());
  console.log('Only the idle tab sleeps, and it stays open');
} finally {
  await context?.close();
  server.close();
  await rm(root, {recursive: true, force: true});
}
