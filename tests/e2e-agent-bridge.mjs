import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {chmod, cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';

// Runs a local agent against the real helper and a real browser. The plan arrives on the
// 30 second alarm, so this test needs about a minute.
const require = createRequire(import.meta.url);
const {chromium} = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const run = promisify(execFile);
const project = fileURLToPath(new URL('..', import.meta.url));
const root = await mkdtemp(join(tmpdir(), 'raf-agent-bridge-'));
const profile = join(root, 'profile'), extension = join(root, 'extension'), config = join(root, 'config.json');
const python = process.env.PYTHON || 'python3';
const server = createServer((request, response) => {
  response.writeHead(200, {'Content-Type':'text/html'});
  response.end(`<!doctype html><title>Page ${request.url.split('?')[0].replace(/[<>&"']/g, '')}</title><p>Fixture</p>`);
});
const agent = async (...args) => JSON.parse((await run(python,
  [join(project, 'host/raf.py'), '--config', config, ...args], {encoding:'utf8'})).stdout);
let context;
try {
  await new Promise(ok => server.listen(0, '127.0.0.1', ok));
  const base = `http://127.0.0.1:${server.address().port}`;
  await writeFile(config, JSON.stringify({data_root:join(root, 'library'), language:'en'}));
  const launcher = join(root, 'raf-host.sh');
  await writeFile(launcher, `#!/bin/sh\nexec ${python} -Es '${join(project, 'host/raf.py')}' --config '${config}' "$@"\n`);
  await chmod(launcher, 0o755);
  await mkdir(join(profile, 'NativeMessagingHosts'), {recursive:true});
  await cp(join(project, 'extension'), extension, {recursive:true});
  // Headless Chromium cannot answer the optional permission prompt.
  const manifest = JSON.parse(await readFile(join(extension, 'manifest.json'), 'utf8'));
  manifest.permissions.push('nativeMessaging');
  manifest.optional_permissions = manifest.optional_permissions.filter(name => name !== 'nativeMessaging');
  await writeFile(join(extension, 'manifest.json'), JSON.stringify(manifest));

  context = await chromium.launchPersistentContext(profile, {
    channel:'chromium', executablePath:process.env.CHROMIUM_EXECUTABLE || undefined, headless:true, locale:'en-US',
    viewport:{width:1280, height:800},
    args:[`--disable-extensions-except=${extension}`, `--load-extension=${extension}`]
  });
  const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker', {timeout:15_000});
  const id = new URL(worker.url()).host;
  await writeFile(join(profile, 'NativeMessagingHosts/raf_host.json'), JSON.stringify({name:'raf_host',
    description:'Raf test host', path:launcher, type:'stdio', allowed_origins:[`chrome-extension://${id}/`]}));
  await worker.evaluate(async () => {
    // The install handler chooses Browser storage first and would overwrite an earlier choice.
    while (!('storageMode' in await chrome.storage.local.get('storageMode'))) await new Promise(ok => setTimeout(ok, 50));
    await chrome.storage.local.set({storageMode:'helper', uiLanguage:'en', autoCloseJunk:true,
      consent:{version:1, at:'2026-12-01', snapshots:false}});
  });

  const page = context.pages()[0] ?? await context.newPage();
  page.setDefaultTimeout(15_000);
  await page.goto(`chrome-extension://${id}/library.html`);
  await page.locator('#libraryShell').waitFor();
  const [stay, extra, blank] = await page.evaluate(async base => {
    const ids = [];
    for (const url of [base + '/stay?token=secret', base + '/extra', 'about:blank'])
      ids.push((await chrome.tabs.create({url, active:false})).id);
    return ids;
  }, base);
  await page.waitForFunction(async ids => (await Promise.all(ids.map(id => chrome.tabs.get(id))))
    .every(tab => tab.status === 'complete'), [stay, extra, blank]);
  await assert.rejects(agent('agent-tabs'), /No browser shares its open tabs/);

  await page.locator('#settingsButton').click();
  await page.locator('#settings-tab-ai').click();
  const setting = page.locator('#settingAgentBridge');
  assert.equal(await setting.isChecked(), false);
  await setting.check();
  await page.waitForFunction(async () => (await chrome.storage.local.get('agentBridge')).agentBridge
    && !document.querySelector('#settingAgentBridge').disabled);
  const screenshot = async name => {
    if (!process.env.RAF_SCREENSHOTS) return;
    await mkdir(resolve(process.env.RAF_SCREENSHOTS), {recursive:true});
    await page.screenshot({path:join(resolve(process.env.RAF_SCREENSHOTS), `${name}.png`)});
  };
  await setting.scrollIntoViewIfNeeded();
  await screenshot('agent-settings');
  await page.locator('#cancelSettings').click();

  const [shared] = await agent('agent-tabs');
  const listed = tabId => shared.tabs.find(tab => tab.tabId === tabId);
  assert.ok(listed(stay) && listed(extra) && listed(blank));
  assert.doesNotMatch(JSON.stringify(shared), /secret/);
  const close = tabId => ({type:'close', tabId, url:listed(tabId).url});
  const suggest = async (name, actions) => {
    const file = join(root, name + '.json');
    await writeFile(file, JSON.stringify({schema:'sekme-plan/1', source:'Test agent', actions}));
    return agent('agent-propose', '--snapshot', shared.snapshotId, '--plan', file);
  };
  // Both arrive on the same alarm; the first one cannot be read and must not hide the second.
  const answers = [suggest('broken', [{type:'erase'}])];
  while (!(await readdir(join(root, 'agent'))).some(name => name.startsWith('plan-'))) await delay(50);
  answers.push(suggest('plan', [close(extra), close(blank)]));
  const [broken, sent] = await Promise.all(answers);
  assert.equal(broken.status, 'invalid');
  assert.match(broken.errors[0], /unknown type/);
  assert.equal(sent.status, 'waiting');
  await page.locator('#agentPlanNotice').waitFor();
  assert.match(await page.locator('#agentPlanText').innerText(), /Test agent/);
  await screenshot('agent-notice');
  await page.locator('#agentPlanReview').click();
  await page.locator('#openTabsReviewApply').waitFor();
  // "Close obvious junk automatically" is on, but an agent's plan still waits for the user.
  const open = () => page.evaluate(async () => (await chrome.tabs.query({})).map(tab => tab.id));
  assert.ok((await open()).includes(blank));
  assert.equal(await page.locator('#openTabsReviewBody .review-list > li').count(), 2);
  await screenshot('agent-review');
  await page.locator('#openTabsReviewApply').click();
  await page.locator('#agentPlanNotice').waitFor({state:'hidden'});
  const left = await open();
  assert.ok(left.includes(stay) && !left.includes(extra) && !left.includes(blank));
  const done = await agent('agent-status', sent.id);
  assert.deepEqual([done.status, done.counts.closed], ['applied', 2]);

  await page.evaluate(() => chrome.runtime.sendMessage({type:'set-agent-bridge', enabled:false}));
  await assert.rejects(agent('agent-tabs'), /No browser shares its open tabs/);
  const send = fields => page.evaluate(fields => chrome.runtime.sendMessage(fields), fields);
  assert.equal((await send({type:'set-agent-bridge', enabled:true})).ok, true);
  assert.equal((await agent('agent-tabs')).length, 1);
  assert.equal((await send({type:'set-consent', snapshots:null})).ok, true);
  await assert.rejects(agent('agent-tabs'), /No browser shares its open tabs/);
  console.log('Agent list, broken plan, review without auto close, apply, status and switching off verified');
} finally {
  try { await context?.close(); }
  finally {
    server.close();
    await rm(root, {recursive:true, force:true});
  }
}
