import {spawn, spawnSync} from 'node:child_process';
import {once} from 'node:events';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import test from 'node:test';
import {createServer} from 'node:http';
import {mkdtemp, readFile, writeFile, rm} from 'node:fs/promises';
import {setTimeout as delay} from 'node:timers/promises';
import assert from 'node:assert/strict';

const chromium = process.env.RAF_CHROMIUM || 'chromium';
const extension = fileURLToPath(new URL('../extension', import.meta.url));
const skip = typeof WebSocket === 'undefined' || spawnSync(chromium, ['--version']).status !== 0;
test('a fresh Chromium profile saves its first tab with one confirmation', {skip, timeout: 30000}, async t => {
  const profile = await mkdtemp(join(tmpdir(), 'raf-first-run-'));
  const server = createServer((_, res) => res.end('Disposable Raf fixture'));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}/raf-first-save`;
  const browser = spawn(chromium, [
    '--headless', '--disable-gpu', '--disable-dev-shm-usage',
    ...(process.getuid?.() === 0 ? ['--no-sandbox'] : []),
    '--no-first-run', '--no-default-browser-check', '--lang=en-US',
    '--remote-debugging-port=0', '--window-size=1100,760',
    `--user-data-dir=${profile}`, `--disable-extensions-except=${extension}`,
    `--load-extension=${extension}`
  ], {stdio: ['ignore', 'ignore', 'ignore'], detached: true});
  const exited = once(browser, 'exit');
  let ws;
  async function until(get, label) {
    for (let attempt = 0; attempt < 80; attempt++) {
      const value = await get();
      if (value) return value;
      await delay(150);
    }
    throw Error(label);
  }
  try {
    const port = await until(async () => (await readFile(profile + '/DevToolsActivePort', 'utf8').catch(error => {
      if (error.code !== 'ENOENT') throw error;
      return '';
    })).split('\n')[0], 'CDP port');
    const pages = () => fetch(`http://127.0.0.1:${port}/json/list`).then(res => res.json());
    const page = await until(async () => (await pages()).find(target => target.url.endsWith('/library.html')), 'Raf library tab');
    const connect = async target => {
      const ws = new WebSocket(target.webSocketDebuggerUrl);
      await new Promise((resolve, reject) => {
        ws.addEventListener('open', resolve, {once:true});
        ws.addEventListener('error', reject, {once:true});
      });
      let id = 0;
      const calls = new Map();
      ws.addEventListener('message', event => {
        const data = JSON.parse(event.data);
        if (data.id && calls.has(data.id)) {
          const {resolve, reject} = calls.get(data.id);
          calls.delete(data.id);
          data.error ? reject(Error(data.error.message)) : resolve(data.result);
        }
      });
      const call = (method, params = {}) => new Promise((resolve, reject) => {
        calls.set(++id, {resolve, reject});
        ws.send(JSON.stringify({id, method, params}));
      });
      const evaluate = async expression => {
        const {result, exceptionDetails} = await call('Runtime.evaluate', {expression, awaitPromise:true, returnByValue:true});
        if (exceptionDetails) throw Error(exceptionDetails.exception?.description || exceptionDetails.text);
        return result.value;
      };
      return {ws, call, evaluate};
    };
    const connected = await connect(page);
    ws = connected.ws;
    const {call, evaluate} = connected;
    await until(() => evaluate('!!document.querySelector("#onboarding:not([hidden]) .primary")'), 'visible first-run screen');
    assert.equal(await evaluate('getComputedStyle(document.body).animationName'), 'raf-surface-open');
    await call('Emulation.setEmulatedMedia', {features:[{name:'prefers-reduced-motion',value:'reduce'}]});
    assert.equal(await evaluate('getComputedStyle(document.body).animationName'), 'none');
    if (process.env.RAF_FIRST_RUN_SCREENSHOT) {
      const shot = await call('Page.captureScreenshot', {format:'png'});
      await writeFile(process.env.RAF_FIRST_RUN_SCREENSHOT, Buffer.from(shot.data, 'base64'));
    }
    // Brave Origin shows its own startup page instead of a command-line URL, so open the fixture here.
    await evaluate(`chrome.tabs.create({url:${JSON.stringify(url)}, active:false}).then(() => true)`);
    // Saving skips a tab whose address is still pending, so wait until the fixture has loaded.
    await until(() => evaluate(`chrome.tabs.query({}).then(tabs =>
      tabs.some(tab => tab.url === ${JSON.stringify(url)} && tab.status === 'complete'))`), 'fixture loaded before the click');
    const before = await evaluate(`(async () => {
      const cta = document.querySelector('#onboarding .primary');
      const status = (await chrome.runtime.sendMessage({type:'storage-state'})).result;
      return {text:cta.textContent, choices:document.querySelectorAll('#onboarding input, #onboarding select').length,
        consent:status.permitted, snapshots:status.snapshots, optional:(await chrome.permissions.getAll()).permissions
          .filter(permission => chrome.runtime.getManifest().optional_permissions.includes(permission))};
    })()`);
    assert.deepEqual(before, {text:'Save open tabs', choices:0, consent:false, snapshots:false, optional:[]});
    const {x,y} = await evaluate(`(() => {
      const {x,y,width,height} = document.querySelector('#onboarding .primary').getBoundingClientRect();
      return {x:x+width/2,y:y+height/2};
    })()`);
    await call('Input.dispatchMouseEvent', {type:'mousePressed',x,y,button:'left',clickCount:1});
    await call('Input.dispatchMouseEvent', {type:'mouseReleased',x,y,button:'left',clickCount:1});
    const saved = await until(() => evaluate(`(async () => {
      const status = (await chrome.runtime.sendMessage({type:'storage-state'})).result;
      if (!status.permitted || status.snapshots || document.querySelector('#libraryShell').hidden) return false;
      const saved = await chrome.runtime.sendMessage({type:'native',payload:{op:'read_last_save'}});
      return saved.result?.tabs?.some(tab => tab.url === ${JSON.stringify(url)});
    })()`), 'fixture saved and undo journal written after one click');
    assert.equal(saved, true);
    assert.ok(await until(async () => !(await pages()).some(target => target.url === url), 'fixture closed after saving'));
    assert.ok((await pages()).some(target => target.url === page.url), 'library remains available');
    assert.deepEqual(await evaluate(`(async () => (await chrome.permissions.getAll()).permissions
      .filter(permission => chrome.runtime.getManifest().optional_permissions.includes(permission)))()`), []);
    assert.equal(await evaluate("(async () => (await chrome.runtime.sendMessage({type:'undo-save'})).ok)()"), true);
    assert.ok(await until(async () => (await pages()).some(target => target.url === url), 'undo reopened the fixture'));
    await t.test('the side-panel close control animates and closes its browser surface', async () => {
      const sidePanel = await call('Runtime.evaluate', {
        expression: "(async () => { const {id} = await chrome.windows.getCurrent(); await chrome.sidePanel.open({windowId:id}); return chrome.runtime.getContexts({contextTypes:['SIDE_PANEL']}); })()",
        userGesture:true, awaitPromise:true, returnByValue:true
      });
      assert.equal(sidePanel.exceptionDetails, undefined);
      const target = await until(async () => (await pages()).find(item => item.id !== page.id && item.url === page.url), 'side panel target');
      const panel = await connect(target);
      try {
        await until(() => panel.evaluate('!!document.querySelector("#closePanel:not([hidden])")'), 'visible side panel close button');
        assert.equal(await panel.evaluate(`(() => {
          document.querySelector('#closePanel').click();
          return document.body.getAnimations().some(animation => animation.animationName === 'raf-surface-close');
        })()`), true);
        assert.ok(await until(async () => !(await pages()).some(item => item.id === target.id), 'side panel closed'));
      } finally {
        panel.ws.close();
      }
    });
  } finally {
    ws?.close();
    // Child processes keep writing the profile after the main one exits, so stop the whole group.
    if (process.platform === 'win32') browser.kill();
    else try { process.kill(-browser.pid, 'SIGKILL'); } catch (error) { if (error.code !== 'ESRCH') throw error; }
    server.close();
    await exited;
    await rm(profile, {recursive:true, force:true});
  }
});
