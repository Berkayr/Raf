// Real browser check: pinned tabs are saved when asked, and a daily folder backup restores a deleted library.
// PLAYWRIGHT_MODULE=/path/to/playwright node tests/e2e-pinned-folder-backup.mjs
import assert from 'node:assert/strict';
import {cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const require = createRequire(import.meta.url);
const {chromium} = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const root = await mkdtemp(join(tmpdir(), 'raf-pinned-backup-'));
const server = createServer((request, response) => {
  response.writeHead(200, {'Content-Type': 'text/html'});
  response.end(`<!doctype html><title>Page ${request.url.slice(1)}</title>`);
});
const until = async (check, label) => {
  for (const end = Date.now() + 15_000; Date.now() < end; await new Promise(ok => setTimeout(ok, 100))) {
    const value = await check();
    if (value) return value;
  }
  throw Error(label);
};

async function run(kind, base) {
  // A headless browser cannot answer the permission prompt, so this copy already has `downloads`.
  const extension = join(root, kind);
  await cp(fileURLToPath(new URL('../extension', import.meta.url)), extension, {recursive: true});
  if (kind === 'downloads') {
    const path = join(extension, 'manifest.json');
    const manifest = JSON.parse(await readFile(path, 'utf8'));
    manifest.optional_permissions = manifest.optional_permissions.filter(name => name !== 'downloads');
    manifest.permissions.push('downloads');
    await writeFile(path, JSON.stringify(manifest));
  }
  const downloads = join(root, 'files');
  // Playwright renames downloads, so the browser keeps its own behaviour and gets the folder from the profile.
  await mkdir(join(root, kind + '-profile', 'Default'), {recursive: true});
  await writeFile(join(root, kind + '-profile', 'Default', 'Preferences'),
    JSON.stringify({download: {default_directory: downloads, prompt_for_download: false}}));
  const context = await chromium.launchPersistentContext(join(root, kind + '-profile'), {
    channel: 'chromium', executablePath: process.env.CHROMIUM_EXECUTABLE || undefined, headless: true,
    locale: 'en-US', viewport: {width: 1280, height: 800},
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`]
  });
  try {
    const own = item => item.url().startsWith('chrome-extension://');
    const worker = context.serviceWorkers().find(own) ?? await context.waitForEvent('serviceworker', {predicate: own});
    const page = context.pages()[0];
    page.setDefaultTimeout(15_000);
    page.on('dialog', dialog => dialog.accept());
    // The folder picker is a native window; the browser's private file system gives the same kind of folder handle.
    await page.addInitScript(kind => {
      if (kind === 'downloads') delete window.showDirectoryPicker;
      else window.showDirectoryPicker = async () =>
        (await navigator.storage.getDirectory()).getDirectoryHandle('raf-backup', {create: true});
    }, kind);
    await page.goto(new URL('library.html', worker.url()).href);
    await page.locator('#libraryShell, #onboarding').first().waitFor({state: 'attached'});
    const send = async (type, fields = {}) => {
      const response = await page.evaluate(message => chrome.runtime.sendMessage(message), {type, ...fields});
      assert.equal(response?.ok, true, response?.error);
      return response.result;
    };
    const native = (op, fields) => send('native', {modeAtRequest: 'browser', payload: {op, _locale: 'en', ...fields}});
    const saved = async () => {
      const {groups} = await native('list');
      const tabs = await Promise.all(groups.map(async ({id}) => (await native('read', {id})).tabs));
      return tabs.flat().map(tab => [tab.url.slice(base.length), tab.pinned === true]).sort();
    };
    const open = () => worker.evaluate(async base => (await chrome.tabs.query({}))
      .map(tab => tab.pendingUrl || tab.url).filter(url => url.startsWith(base)).map(url => url.slice(base.length)).sort(), base);
    const save = () => worker.evaluate(() => chrome.action.onClicked.dispatch({incognito: false}));
    await send('set-consent', {snapshots: false});
    await page.reload();
    await page.locator('#libraryShell').waitFor();

    const add = (path, pinned) => worker.evaluate(async ([url, pinned]) => {
      const tab = await chrome.tabs.create({url, pinned, active: false});
      while ((await chrome.tabs.get(tab.id)).status !== 'complete') await new Promise(ok => setTimeout(ok, 50));
    }, [base + path, pinned]);
    await add('pin', true);
    await add('plain', false);
    await save();
    await until(async () => (await open()).join() === 'pin', 'the ordinary tab closes');
    assert.deepEqual(await saved(), [['plain', false]], 'a pinned tab is left alone by default');

    const settings = async category => {
      await page.locator('#settingsButton').click();
      await page.locator(`#settingsDialog [role=tab]`, {hasText: category}).click();
    };
    await settings('General');
    await page.locator('#settingIncludePinned').check();
    await page.locator('#settingsDialog').getByRole('button', {name: 'Save', exact: true}).click();
    await page.locator('#settingsDialog').waitFor({state: 'hidden'});
    await add('second', false);
    await save();
    await until(async () => (await saved()).length === 3, 'the pinned tab is saved');
    assert.deepEqual(await saved(), [['pin', true], ['plain', false], ['second', false]]);
    assert.deepEqual(await open(), ['pin'], 'the pinned tab stays open');

    if (kind === 'downloads') {
      const cdp = await context.newCDPSession(page);
      await cdp.send('Browser.setDownloadBehavior', {behavior: 'default'});
    }
    await settings('Backups');
    await page.locator(kind === 'folder' ? '#folderBackupChoose' : '#folderBackupAllow').click();
    await page.locator('#folderBackupStatus', {hasText: 'Last folder backup'}).waitFor();
    if (process.env.RAF_SCREENSHOTS) await page.screenshot({path: join(process.env.RAF_SCREENSHOTS, `backup-${kind}.png`)});
    const read = async () => {
      if (kind === 'folder') return page.evaluate(async () => {
        const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('raf-backup');
        const files = {};
        for await (const [name, handle] of dir.entries()) files[name] = await (await handle.getFile()).text();
        return files;
      });
      const files = {};
      for (const name of await readdir(join(downloads, 'Raf'))) files[name] = await readFile(join(downloads, 'Raf', name), 'utf8');
      return files;
    };
    const files = await read();
    assert.equal(Object.keys(files).length, 1);
    assert.match(Object.keys(files)[0], /^raf-backup-\d{4}-\d\d-\d\d\.json$/);
    // The same day again replaces the file instead of adding one.
    await add('third', false);
    await save();
    await until(async () => (await saved()).some(([path]) => path === 'third'), 'the third tab is saved');
    await page.locator('#folderBackupNow').click();
    const backup = await until(async () => Object.values(await read()).find(text => text.includes(base + 'third')), 'the second backup');
    assert.equal(Object.keys(await read()).length, 1);
    const before = await saved();

    // The background does the next day's backup without the library page asking for it.
    await page.evaluate(async () => {
      const {folderBackup} = await chrome.storage.local.get('folderBackup');
      await chrome.storage.local.set({folderBackup: {...folderBackup, last: new Date(Date.now() - 86_400_000).toISOString()}});
    });
    await worker.evaluate(() => chrome.alarms.onAlarm.dispatch({name: 'daily-cleanup'}));
    const state = await until(() => page.evaluate(async () => {
      const {folderBackup} = await chrome.storage.local.get('folderBackup');
      return (folderBackup.error || Date.now() - Date.parse(folderBackup.last) < 60_000) && folderBackup;
    }), 'the daily background backup');
    assert.equal(state.error, null);

    await native('delete_all_data', {confirmation: 'DELETE'});
    await page.reload();
    await send('set-consent', {snapshots: false});
    await page.reload();
    await page.locator('#libraryShell').waitFor();
    assert.deepEqual(await saved(), []);
    await page.locator('#moreButton').click();
    await page.locator('#import').click();
    await page.locator('#importFile').setInputFiles({name: 'raf-backup.json', mimeType: 'application/json', buffer: Buffer.from(backup)});
    await page.locator('#previewButton').click();
    await page.locator('#confirmImport:not([disabled])').click();
    await page.locator('#importDialog').waitFor({state: 'hidden'});
    assert.deepEqual(await saved(), before, 'the backup brings every tab back');
  } finally { await context.close(); }
}

try {
  await new Promise(ok => server.listen(0, '127.0.0.1', ok));
  const base = `http://127.0.0.1:${server.address().port}/`;
  for (const kind of process.argv[2] ? [process.argv[2]] : ['folder', 'downloads']) await run(kind, base);
  console.log('Pinned tabs are saved when asked; folder and Downloads backups restore the library');
} finally {
  server.close();
  await rm(root, {recursive: true, force: true});
}
