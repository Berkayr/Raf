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
const root = await mkdtemp(join(tmpdir(), 'raf-link-files-'));
const server = createServer((request, response) => {
  response.writeHead(200, {'Content-Type': 'text/html'});
  response.end(`<!doctype html><title>${request.url.slice(1).replace(/[<>&"']/g, '')} recipe page</title><p>Fixture</p>`);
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
  // A nearly empty library in a side panel: the search box follows the filters without a gap.
  await page.setViewportSize({width: 400, height: 800});
  const [filters, content] = await Promise.all(['main > aside', 'main > section'].map(part => page.locator(part).boundingBox()));
  assert.equal(Math.round(content.y - filters.y - filters.height), 0);
  assert.ok(filters.height < 150, `filters take ${filters.height}px`);
  await page.setViewportSize({width: 1280, height: 800});
  const native = async (op, fields) => {
    const response = await page.evaluate(payload => chrome.runtime.sendMessage({type: 'native', modeAtRequest: 'browser',
      payload}), {op, _locale: 'en', ...fields});
    assert.equal(response?.ok, true, response?.error);
    return response.result;
  };
  const choose = async (name, mimeType, content) => {
    await page.locator('#moreButton').click();
    await page.locator('#import').click();
    await page.locator('#importFile').setInputFiles({name, mimeType, buffer: Buffer.from(content)});
    await page.locator('#previewButton').click();
    await page.locator('#confirmImport:not([disabled])').waitFor();
  };
  const icon = 'A'.repeat(4_000_000);
  await choose('bookmarks.html', 'text/html', `<!DOCTYPE NETSCAPE-Bookmark-file-1><H1>Bookmarks</H1><DL><p>
    <DT><H3>Bookmarks bar</H3><DL><p><DT><A HREF="${base}/soup" ADD_DATE="1706958733" ICON="data:image/png;base64,${icon}">Soup &amp; bread</A>
    <DD>Try on Sunday
    <DT><A HREF="javascript:void(0)">Tool</A></DL><p></DL><p>`);
  assert.equal(await page.locator('#preview').innerText(), '1 group, 1 tab. 1 invalid address');
  assert.ok((await page.locator('#importText').inputValue()).length < 1000);
  if (process.env.RAF_SCREENSHOTS)
    await page.screenshot({path: join(resolve(process.env.RAF_SCREENSHOTS), 'link-files.png')});
  await page.locator('#confirmImport').click();
  await page.locator('#importDialog').waitFor({state: 'hidden'});
  await choose('raindrop.csv', 'text/csv', `title,url,folder\nNovel,${base}/novel,Reading\n`);
  await page.locator('#confirmImport').click();
  await page.locator('#importDialog').waitFor({state: 'hidden'});
  const arcTab = {id: 'T', title: 'Stew', childrenIds: [], createdAt: 700000000, data: {tab: {savedURL: base + '/stew'}}};
  await choose('StorableSidebar.json', 'application/json', JSON.stringify({sidebar: {containers: [{global: {}}, {
    spaces: ['S', {id: 'S', title: 'Cooking', newContainerIDs: [{pinned: {}}, 'P', {unpinned: {}}, 'U']}],
    items: ['P', {id: 'P', childrenIds: ['T'], data: {itemContainer: {}}}, 'T', arcTab]}]}}));
  assert.match(await page.locator('#preview').innerText(), /^1 group, 1 tab\. Not imported: archived tabs/);
  if (process.env.RAF_SCREENSHOTS)
    await page.screenshot({path: join(resolve(process.env.RAF_SCREENSHOTS), 'arc-import.png')});
  await page.locator('#confirmImport').click();
  await page.locator('#importDialog').waitFor({state: 'hidden'});

  const {groups} = await native('list', {});
  assert.deepEqual(groups.map(group => group.name).sort(), ['Bookmarks bar', 'Cooking', 'Reading']);
  const {tabs} = await native('read', {id: groups.find(group => group.name === 'Bookmarks bar').id});
  assert.deepEqual(tabs.map(({title, url, note}) => ({title, url, note})),
    [{title: 'Soup & bread', url: base + '/soup', note: 'Try on Sunday'}]);
  await page.locator('#groups').getByText('Soup & bread').waitFor();
  console.log('Bookmark HTML, CSV and Arc files import from the dialog');
} finally {
  try { await context?.close(); }
  finally { server.close(); await rm(root, {recursive: true, force: true}); }
}
