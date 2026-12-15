// Run with Node 22+ and Brave Origin, or set BROWSER_BIN to an equivalent Chromium binary.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {contrastRatio} from '../extension/appearance.js';

const profile = await mkdtemp(join(tmpdir(), 'raf-cleanup-e2e-'));
const server = createServer((req, res) => {
  res.setHeader('Content-Type', 'text/html');
  res.end('<title>Raf fixture</title>');
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');

const browser = spawn(process.env.BROWSER_BIN || '/opt/brave-origin-bin/brave', [
  '--headless=new', '--mute-audio', '--no-first-run', '--disable-background-networking',
  '--disable-features=DisableLoadExtensionCommandLineSwitch', '--no-proxy-server',
  '--host-resolver-rules=MAP *.test 127.0.0.1', '--remote-debugging-port=0',
  '--window-size=1280,900', '--user-data-dir=' + profile,
  '--load-extension=' + resolve(import.meta.dirname, '../extension'), 'about:blank'
], {env: {...process.env, XDG_CONFIG_HOME: join(profile, 'config')}, stdio: ['ignore', 'ignore', 'pipe']});
let browserError, stderr = '';
browser.on('error', error => { browserError = error; });
browser.stderr.on('data', data => { stderr = (stderr + data).slice(-4000); });
const sockets = [];

async function until(check, label) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (browserError) throw browserError;
    if (browser.exitCode !== null || browser.signalCode) throw Error('Brave exited while waiting for ' + label);
    const result = await check();
    if (result) return result;
    await delay(100);
  }
  throw Error('Timed out waiting for ' + label);
}

async function connect(url) {
  const ws = new WebSocket(url);
  sockets.push(ws);
  await once(ws, 'open', {signal: AbortSignal.timeout(5000)});
  let sequence = 0;
  const pending = new Map();
  ws.addEventListener('message', event => {
    const response = JSON.parse(event.data);
    pending.get(response.id)?.(response);
  });
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++sequence;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(Error(method + ' timed out'));
    }, 5000);
    pending.set(id, response => {
      pending.delete(id);
      clearTimeout(timer);
      if (response.error) reject(Error(response.error.message));
      else resolve(response.result);
    });
    ws.send(JSON.stringify({id, method, params}));
  });
  const evaluate = async (expression, userGesture = false) => {
    const result = await send('Runtime.evaluate', {expression, returnByValue: true, awaitPromise: true, userGesture});
    if (result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    return result.result.value;
  };
  async function key(key, modifiers = 0) {
    const codes = {Tab: 9, Enter: 13, Escape: 27, ArrowDown: 40, ' ': 32};
    const keyCode = codes[key];
    const text = {' ': ' ', Enter: '\r'}[key];
    const params = {key, code: key === ' ' ? 'Space' : key, modifiers, windowsVirtualKeyCode: keyCode};
    await send('Input.dispatchKeyEvent', text ? {...params, type: 'keyDown', text} : {...params, type: 'rawKeyDown'});
    await send('Input.dispatchKeyEvent', {...params, type: 'keyUp'});
  }
  return {send, evaluate, key};
}

try {
  const port = await until(async () => {
    const file = await readFile(join(profile, 'DevToolsActivePort'), 'utf8').catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
    return file?.split('\n')[0];
  }, 'isolated DevTools port');
  const json = async (path, method) => (await fetch('http://127.0.0.1:' + port + path,
    {method, signal: AbortSignal.timeout(5000)})).json();
  const targets = () => json('/json/list');
  const worker = await until(async () => (await targets()).find(target =>
    target.type === 'service_worker' && target.url.endsWith('/background.js')), 'Raf background');
  const url = new URL('library.html', worker.url).href;
  const target = await json('/json/new?' + url, 'PUT');
  const {send, evaluate, key} = await connect(target.webSocketDebuggerUrl);
  await send('Page.bringToFront');
  await send('Emulation.setEmulatedMedia', {features: [{name: 'prefers-reduced-motion', value: 'reduce'}]});
  const click = selector => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const focus = selector => evaluate(`document.querySelector(${JSON.stringify(selector)}).focus()`);
  const active = () => evaluate('document.activeElement.id');
  const wait = (expression, what) => until(() => evaluate(expression), what);
  async function checkContrast(selector, surface) {
    const colors = await evaluate(`(() => {
      const control = getComputedStyle(document.querySelector(${JSON.stringify(selector)}));
      const surface = getComputedStyle(document.querySelector(${JSON.stringify(surface)}));
      const context = document.createElement('canvas').getContext('2d', {willReadFrequently: true});
      const hex = () => '#' + [...context.getImageData(0, 0, 1, 1).data.slice(0, 3)]
        .map(channel => channel.toString(16).padStart(2, '0')).join('');
      for (const color of [surface.backgroundColor, control.backgroundColor]) {
        context.fillStyle = color;
        context.fillRect(0, 0, 1, 1);
      }
      const background = hex();
      context.fillStyle = control.color;
      context.fillRect(0, 0, 1, 1);
      return [hex(), background];
    })()`);
    const ratio = contrastRatio(...colors);
    assert.ok(ratio >= 4.5, selector + ' contrast: ' + ratio.toFixed(2));
    return ratio.toFixed(2);
  }
  await clickWhenReady('#onboarding .primary');
  await wait('!libraryShell.hidden', 'Raf library after consent');
  assert.equal(await evaluate('closePanel.hidden'), true);
  assert.equal(await evaluate("closePanel.getAttribute('aria-label')"), 'Close panel');

  await focus('#settingsButton');
  assert.equal(await active(), 'settingsButton');
  await key('Enter');
  await wait('settingsDialog.open', 'Settings dialog');
  assert.equal(await active(), 'settings-tab-appearance');
  await key('Tab', 8);
  assert.equal(await active(), 'cancelSettings');
  await key('Tab');
  assert.equal(await active(), 'settings-tab-appearance');
  for (let i = 0; i < 3; i++) await key('ArrowDown');
  assert.equal(await active(), 'settings-tab-storage');
  const selectedContrast = await checkContrast('#settings-tab-storage', '#settingsDialog');
  const mutedContrast = await checkContrast('#folderMirror p', '#settingsDialog');
  console.log('Settings contrast:', selectedContrast + ':1 selected,', mutedContrast + ':1 help text.');
  for (const width of [1280, 480]) {
    await send('Emulation.setDeviceMetricsOverride', {width, height: 900, deviceScaleFactor: 1, mobile: false});
    const layout = await evaluate(`(() => {
      const heading = document.querySelector('#folderMirror h3').getBoundingClientRect();
      const label = document.getElementById('modeSetting').getBoundingClientRect();
      const mirror = document.getElementById('folderMirror').getBoundingClientRect();
      const next = document.getElementById('browserDataSettings').getBoundingClientRect();
      return {inset: heading.left - label.left, gap: next.top - mirror.bottom};
    })()`);
    assert.equal(layout.inset, 0, 'Markdown heading alignment at width ' + width);
    assert.ok(layout.gap >= 0 && layout.gap <= 32, 'Markdown section gap: ' + layout.gap);
    console.log('Storage & sync at', width, 'px:', layout);
  }
  await send('Emulation.clearDeviceMetricsOverride');
  await key('Escape');
  await wait('!settingsDialog.open', 'Settings Escape');
  assert.equal(await active(), 'settingsButton');

  const address = (host, route) => `http://${host}.test:${server.address().port}/${route}`;
  const duplicate = address('duplicate', 'same');
  const domain = [address('same-domain', 'one'), address('same-domain', 'two')];
  const keep = [address('first', 'keep'), address('second', 'keep')];
  const fixture = [duplicate, duplicate, ...domain, ...keep];
  await evaluate(`(async () => {
    for (const url of ${JSON.stringify(fixture)}) await chrome.tabs.create({url, active: false});
  })()`);
  const browserTabs = () => evaluate(`chrome.tabs.query({status:'complete'}).then(tabs =>
    tabs.map(tab => tab.url).filter(url => url.includes('.test:${server.address().port}/')).sort())`);
  await until(async () => (await browserTabs()).length === 6, 'six fixture tabs');
  assert.deepEqual(await browserTabs(), [...fixture].sort());
  await click('[data-view="open-tabs"]');
  await wait('!openTabsTools.hidden', 'Open tabs tools');
  await focus('#openTabsCleanup');
  await key(' ');
  await wait("document.querySelectorAll('#openTabsCleanupList h3 input').length > 0", 'Clean up list');

  for (const title of [duplicate, 'same-domain.test']) {
    assert.equal(await evaluate(`(() => {
      const heading = [...document.querySelectorAll('#openTabsCleanupList h3')]
        .find(node => node.textContent.trim() === ${JSON.stringify(title)});
      heading?.querySelector('input').focus();
      return Boolean(heading);
    })()`), true, 'select ' + title);
    await key(' ');
  }
  await wait("openTabsCleanupReview.textContent === 'Review 3 tabs'", 'three selected tabs');
  const groups = async () => (await native({op: 'list'})).groups;
  const before = await groups();
  await focus('#openTabsCleanupReview');
  await key('Enter');
  await wait('openTabsReviewDialog.open', 'Clean up preview');
  assert.equal(await active(), 'openTabsReviewCancel');
  const confirmContrast = await checkContrast('#openTabsReviewApply', '#openTabsReviewDialog');
  const addressContrast = await checkContrast('#openTabsReviewBody .address', '#openTabsReviewDialog');
  console.log('Review contrast:', confirmContrast + ':1 confirm,', addressContrast + ':1 addresses.');
  assert.deepEqual(await evaluate(`[...openTabsReviewBody.querySelectorAll('.address')].map(node => node.textContent).sort()`),
    [duplicate, ...domain].sort());
  assert.deepEqual(await browserTabs(), [...fixture].sort());
  await key('Tab', 8);
  assert.equal(await active(), 'openTabsReviewApply');
  await key('Tab');
  assert.equal(await active(), 'openTabsReviewCancel');
  const focusStyle = await evaluate("getComputedStyle(document.activeElement).outlineStyle");
  assert.equal(focusStyle, 'solid');
  await key('Escape');
  await wait('!openTabsReviewDialog.open && document.activeElement === openTabsCleanupReview', 'Escape and focus return');
  assert.deepEqual(await browserTabs(), [...fixture].sort());
  assert.deepEqual(await groups(), before);

  await key('Enter');
  await wait('openTabsReviewDialog.open', 'second Clean up preview');
  await key('Tab');
  await key('Enter');
  await wait("!openTabsReviewDialog.open && openTabsResult.textContent.includes('3 closed')", 'save and close result');
  assert.equal(await active(), 'openTabsCleanupReload');
  assert.deepEqual(await browserTabs(), [duplicate, ...keep].sort());
  const after = await groups();
  const saved = after.filter(group => !before.some(previous => previous.id === group.id));
  assert.equal(saved.length, 1);
  const group = await native({op: 'read', id: saved[0].id});
  assert.deepEqual(group.tabs.map(tab => tab.url).sort(), [duplicate, ...domain].sort());
  console.log('Clean up preview and Escape verified. Confirmation closed 3 of 6 tabs and saved 1 Raf group.');

  await focus('#undo');
  await key('Enter');
  await until(async () => (await browserTabs()).length === 6, 'Undo restores fixture tabs');
  assert.deepEqual(await browserTabs(), [...fixture].sort());
  assert.deepEqual(await groups(), before);
  console.log('Undo restored all 3 closed tabs and removed the saved group from the active library.');

  const windowId = await evaluate('chrome.windows.getCurrent().then(window => window.id)');
  await evaluate(`chrome.sidePanel.open({windowId: ${windowId}})`, true);
  const panel = await until(async () => (await targets()).find(item => item.id !== target.id && item.url === url), 'Raf side panel');
  const side = await connect(panel.webSocketDebuggerUrl);
  await until(() => side.evaluate("document.getElementById('closePanel')?.hidden === false"), 'side panel close button');
  assert.equal(await side.evaluate("closePanel.getAttribute('aria-label')"), 'Close panel');
  await side.evaluate('closePanel.focus()');
  await side.key('Enter');
  await until(async () => !(await targets()).some(item => item.id === panel.id), 'keyboard closes the side panel');
  assert.equal(await evaluate('closePanel.hidden'), true);
  console.log('The named Close panel button closed the side panel by keyboard. The library tab stayed open.');

  async function clickWhenReady(selector) {
    await wait('document.querySelector(' + JSON.stringify(selector) + ') !== null', selector);
    await click(selector);
  }

  async function native(payload) {
    return evaluate(`chrome.runtime.sendMessage({type:'native', payload:${JSON.stringify(payload)}}).then(reply => {
      if (!reply.ok) throw Error(reply.error);
      return reply.result;
    })`);
  }
} catch (error) {
  if (stderr) console.error(stderr.trim());
  throw error;
} finally {
  for (const socket of sockets) socket.close();
  if (browser.pid && browser.exitCode === null && !browser.signalCode) {
    browser.kill();
    const stopped = Promise.race([once(browser, 'exit').then(() => true), delay(2500, false, {ref: false})]);
    if (!await stopped) {
      browser.kill('SIGKILL');
      await once(browser, 'exit');
    }
  }
  server.close();
  await rm(profile, {recursive: true, force: true, maxRetries: 5, retryDelay: 200});
}
