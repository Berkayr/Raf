// Runs Raf in Chromium with the browser APIs that Safari lacks taken away. It does not replace a run in Safari.
import assert from 'node:assert/strict';
import {cp, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const require = createRequire(import.meta.url);
const {chromium} = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const root = await mkdtemp(join(tmpdir(), 'raf-safari-limits-'));
const server = createServer((request, response) => {
  response.writeHead(200, {'Content-Type': 'text/html'});
  response.end(`<!doctype html><title>${request.url.slice(1).replace(/[<>&"']/g, '')}</title><p>Fixture</p>`);
});

// The first address platform.js asks for decides the browser; later calls need the real one.
const stub = mobile => `
const without = (target, changes) => new Proxy({}, {get: (_, key) => key in changes ? changes[key] :
  typeof target[key] === 'function' ? target[key].bind(target) : target[key]});
let asked = false;
Object.defineProperty(globalThis, 'browser', {configurable: true, value: without(chrome, {
  runtime: without(chrome.runtime, {getContexts: undefined, getURL: path => {
    if (path || asked) return chrome.runtime.getURL(path);
    asked = true;
    return 'safari-web-extension://raf/';
  }}),
  tabs: without(chrome.tabs, {group: undefined, ungroup: undefined, discard: undefined, move: undefined}),
  ${mobile ? `contextMenus: undefined,
  windows: without(chrome.windows, {create: undefined, update: undefined, onRemoved: undefined}),` : ''}
})});
delete globalThis.showDirectoryPicker;
`;

async function prepare(mobile) {
  const extension = join(root, mobile ? 'mobile' : 'mac');
  await cp(fileURLToPath(new URL('../extension', import.meta.url)), extension, {recursive: true});
  await writeFile(join(extension, 'safari-stub.js'), stub(mobile));
  const platform = join(extension, 'platform.js');
  await writeFile(platform, "import './safari-stub.js';\n" + await readFile(platform, 'utf8'));
  const path = join(extension, 'manifest.json');
  const manifest = JSON.parse(await readFile(path, 'utf8'));
  for (const key of ['side_panel', 'sidebar_action', 'omnibox']) delete manifest[key];
  manifest.permissions = manifest.permissions.filter(name =>
    !['sidePanel', 'favicon', 'tabGroups', 'notifications'].includes(name));
  await writeFile(path, JSON.stringify(manifest));
  return extension;
}

async function run(mobile, base) {
  const extension = await prepare(mobile);
  const context = await chromium.launchPersistentContext(join(root, mobile ? 'mobile-profile' : 'mac-profile'), {
    channel: 'chromium', executablePath: process.env.CHROMIUM_EXECUTABLE || undefined, headless: true,
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`]
  });
  try {
    const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
    const library = `chrome-extension://${new URL(worker.url()).host}/library.html`;
    const page = context.pages().find(item => item.url().startsWith(library)) || await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(library);
    const send = message => page.evaluate(request => chrome.runtime.sendMessage(request), message);

    const bread = await context.newPage();
    await bread.goto(base + '/bread');
    await page.bringToFront();
    await page.locator('#onboarding button.primary').click();
    const group = page.locator('#groups .group');
    await group.first().waitFor();
    assert.equal(await group.count(), 1);
    assert.ok(bread.isClosed());
    assert.match(await worker.evaluate(() => chrome.action.getTitle({})), /^Raf: /);

    // Without notifications a reminder would never show, so none can be set.
    assert.equal(await group.locator('[aria-label="Edit title / address"]').count(), 1);
    assert.equal(await group.locator('[aria-label="Snooze"]').count(), 0);
    await group.locator('[aria-label="More options"]').click();
    await page.getByText('Copy links', {exact: true}).first().waitFor();
    assert.equal(await page.getByText('Snooze…', {exact: true}).count(), 0);
    await page.keyboard.press('Escape');

    await page.evaluate(() => document.querySelector('#importDialog').showModal());
    assert.equal(await page.locator('#confirmImport').isVisible(), true);
    for (const id of ['importBookmarks', 'importReading']) assert.equal(await page.locator('#' + id).isVisible(), false, id);
    await page.evaluate(() => document.querySelector('#importDialog').close());

    await page.evaluate(() => document.querySelector('#openDialog').showModal());
    assert.equal(await page.locator('#openBatch').isVisible(), true);
    assert.equal(await page.locator('#discard').isVisible(), false);
    await page.evaluate(() => document.querySelector('#openDialog').close());
    const targets = await page.locator('#openTarget option').evaluateAll(options => options.map(option => option.value));
    assert.deepEqual(targets, mobile ? ['current', 'pinned'] : ['current', 'new', 'pinned']);
    await page.evaluate(() => {
      const dialog = document.querySelector('#settingsDialog');
      dialog.showModal();
      for (const panel of dialog.querySelectorAll('[role=tabpanel]')) panel.hidden = false;
    });
    for (const id of ['exportData', 'settingOpenTarget', 'settingBackground'])
      assert.equal(await page.locator('#' + id).isVisible(), true, id);
    for (const id of ['modeSetting', 'helperSettings', 'folderBackup', 'settingIdleSleep', 'settingDiscard', 'agentBridgeRow'])
      assert.equal(await page.locator('#' + id).isVisible(), false, id);
    await page.evaluate(() => document.querySelector('#settingsDialog').close());
    assert.equal((await send({type: 'set-storage-mode', mode: 'helper'})).ok, false);
    assert.equal(await page.locator('#closePanel').isVisible(), false);

    // Undo reopens the closed tab.
    const reopened = context.waitForEvent('page');
    assert.equal((await send({type: 'undo-save'})).ok, true);
    await (await reopened).waitForURL(base + '/bread');
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
}

try {
  await new Promise(ok => server.listen(0, '127.0.0.1', ok));
  for (const mobile of [false, true]) await run(mobile, `http://127.0.0.1:${server.address().port}`);
  console.log('Raf runs without the APIs that Safari on Mac and iPhone lacks');
} finally { server.close(); await rm(root, {recursive: true, force: true}); }
