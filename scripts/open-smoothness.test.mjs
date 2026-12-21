import {spawn, spawnSync} from 'node:child_process';
import {once} from 'node:events';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import test from 'node:test';
import {createServer} from 'node:http';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {setTimeout as delay} from 'node:timers/promises';
import assert from 'node:assert/strict';

const chromium = process.env.RAF_CHROMIUM || 'chromium';
const extension = fileURLToPath(new URL('../extension', import.meta.url));
const skip = typeof WebSocket === 'undefined' || spawnSync(chromium, ['--version']).status !== 0;

// Opening saved tabs removes them from the library. The list must slide, not jump, and a group
// emptied by "Open all" must not surface an error for the card that was still on screen.
test('opening saved tabs keeps the library list steady', {skip, timeout: 90000}, async () => {
  const profile = await mkdtemp(join(tmpdir(), 'raf-smooth-'));
  const server = createServer((req, res) => { res.setHeader('content-type', 'text/html'); res.end('<title>' + req.url + '</title>'); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const browser = spawn(chromium, ['--headless', '--disable-gpu', '--disable-dev-shm-usage',
    ...(process.getuid?.() === 0 ? ['--no-sandbox'] : []),
    '--no-first-run', '--no-default-browser-check', '--lang=en-US', '--remote-debugging-port=0',
    '--window-size=1280,900', `--user-data-dir=${profile}`, `--disable-extensions-except=${extension}`,
    `--load-extension=${extension}`, base + '/first'], {stdio: 'ignore'});
  const exited = once(browser, 'exit');
  const until = async (get, label, tries = 150) => {
    for (let attempt = 0; attempt < tries; attempt++) {
      const value = await get().catch(() => null);
      if (value) return value;
      await delay(100);
    }
    throw Error(label);
  };
  let ws;
  try {
    const port = await until(async () => (await readFile(profile + '/DevToolsActivePort', 'utf8')).split('\n')[0], 'CDP port');
    const pages = () => fetch(`http://127.0.0.1:${port}/json/list`).then(res => res.json());
    const target = await until(async () => (await pages()).find(item => item.url.endsWith('/library.html')), 'library');
    ws = new WebSocket(target.webSocketDebuggerUrl);
    await once(ws, 'open');
    let id = 0;
    const calls = new Map();
    ws.addEventListener('message', event => {
      const data = JSON.parse(event.data);
      if (!data.id || !calls.has(data.id)) return;
      const {resolve, reject} = calls.get(data.id);
      calls.delete(data.id);
      data.error ? reject(Error(data.error.message)) : resolve(data.result);
    });
    const call = (method, params = {}) => new Promise((resolve, reject) => {
      calls.set(++id, {resolve, reject});
      ws.send(JSON.stringify({id, method, params}));
    });
    const evaluate = async expression => {
      const {result, exceptionDetails} = await call('Runtime.evaluate', {expression, awaitPromise: true, returnByValue: true, userGesture: true});
      if (exceptionDetails) throw Error(exceptionDetails.exception?.description || exceptionDetails.text);
      return result.value;
    };
    const opened = async () => (await pages()).filter(item => item.type === 'page' && item.url.startsWith(base + '/g')).length;
    await until(() => evaluate('!!document.querySelector("#onboarding:not([hidden]) .primary")'), 'first-run screen');
    await evaluate('document.querySelector("#onboarding .primary").click()');
    await until(() => evaluate('(async () => (await chrome.runtime.sendMessage({type:"storage-state"})).result.permitted)()'), 'consent');
    await evaluate(`(async () => {
      for (let g = 0; g < 40; g++) {
        const tabs = Array.from({length: 9}, (_, i) => ({url: '${base}/g' + g + '/t' + i, title: 'Group ' + g + ' tab ' + i}));
        const r = await chrome.runtime.sendMessage({type: 'native', payload: {op: 'create', name: 'G' + g, tabs, skip_duplicates: true}});
        if (!r.ok) throw Error(r.error);
      }
    })()`);
    await call('Page.reload');
    await until(() => evaluate('document.querySelectorAll(".group .saved-tab-title[href]").length >= 90'), 'library drawn');
    await delay(1000);
    const watch = `(() => {
      window.__shifts = []; window.__errors = [];
      new PerformanceObserver(list => { for (const entry of list.getEntries()) window.__shifts.push(entry.value); }).observe({type: 'layout-shift'});
      new MutationObserver(() => { const text = document.querySelector('#alert').textContent; if (text && !/Opening/.test(text)) window.__errors.push(text); })
        .observe(document.querySelector('#alert'), {childList: true, characterData: true, subtree: true});
    })()`;
    const result = '({maxShift: Math.max(0, ...window.__shifts), errors: window.__errors})';

    // Five quick clicks on consecutive rows of one group.
    await evaluate(watch);
    const titles = await evaluate(`(() => { const card = document.querySelectorAll('.group')[2];
      card.querySelector('.saved-tab-title[href]').scrollIntoView({block: 'center'});
      return [...card.querySelectorAll('.saved-tab-title[href]')].slice(0, 5).map(link => link.textContent); })()`);
    for (const title of titles) {
      const point = await evaluate(`(() => { const link = [...document.querySelectorAll('.saved-tab-title[href]')].find(item => item.textContent === ${JSON.stringify(title)});
        const box = link.getBoundingClientRect(); return {x: box.x + 8, y: box.y + box.height / 2}; })()`);
      await call('Input.dispatchMouseEvent', {type: 'mousePressed', ...point, button: 'left', clickCount: 1});
      await call('Input.dispatchMouseEvent', {type: 'mouseReleased', ...point, button: 'left', clickCount: 1});
      await delay(150);
    }
    await until(async () => (await opened()) >= 5, 'five tabs opened');
    await delay(1000);
    const rapid = await evaluate(result);
    assert.deepEqual(rapid.errors, []);
    assert.ok(rapid.maxShift < 0.1, `single opens jumped the list: ${rapid.maxShift}`);

    // Open all empties a group and moves it to trash.
    await evaluate(watch);
    await evaluate(`(() => { const card = document.querySelectorAll('.group')[5]; card.scrollIntoView({block: 'center'}); card.querySelector('.group-open').click(); })()`);
    await delay(300);
    await evaluate(`document.querySelector('#openDialog[open] #confirmOpen')?.click()`);
    await until(async () => (await opened()) >= 14, 'group opened');
    await delay(1000);
    const all = await evaluate(result);
    assert.deepEqual(all.errors, []);
    assert.ok(all.maxShift < 0.1, `removing the opened group jumped the list: ${all.maxShift}`);

    // Open all further down the page: the next heading stays in place, and scrolling meanwhile is not undone.
    for (const userScroll of [0, 120]) {
      const spot = await evaluate(`(() => { const cards = [...document.querySelectorAll('.group')];
        const index = cards.findIndex((card, i) => i >= 8 && card.querySelectorAll('.saved-tab-title[href]').length >= 9);
        const card = cards[index], next = cards[index + 1];
        window.scrollTo(0, scrollY + next.getBoundingClientRect().top - innerHeight + 200);
        return {card: card.id, next: next.id}; })()`);
      await delay(500);
      const start = await evaluate(`document.getElementById('${spot.next}').getBoundingClientRect().top`);
      const openedBefore = await opened();
      await evaluate(`document.getElementById('${spot.card}').querySelector('.group-open').click()`);
      await delay(300);
      await evaluate(`document.querySelector('#openDialog[open] #confirmOpen')?.click()`);
      if (userScroll) await evaluate(`window.scrollBy(0, ${userScroll})`);
      await until(async () => (await opened()) >= openedBefore + 9, 'group opened further down');
      await until(() => evaluate(`!document.getElementById('${spot.card}')`), 'card removed');
      await delay(1000);
      const end = await evaluate(`document.getElementById('${spot.next}').getBoundingClientRect().top`);
      assert.ok(Math.abs(end - (start - userScroll)) <= 2, `the next heading moved from ${start} to ${end} (user scrolled ${userScroll})`);
    }

    // A row clicked further down a card whose heading is scrolled out of view: the page must not scroll.
    const cardId = await until(() => evaluate(`[...document.querySelectorAll('.group')].slice(12)
      .find(card => card.querySelectorAll('.saved-tab-title[href]').length >= 9)?.id`), 'full card');
    const before = await evaluate(`(() => { window.scrollTo(0, scrollY + document.getElementById('${cardId}').getBoundingClientRect().top + 150);
      return scrollY; })()`);
    await delay(500);
    const row = await until(() => evaluate(`(() => { const link = [...document.getElementById('${cardId}').querySelectorAll('.saved-tab-title[href]')]
      .find(item => item.getBoundingClientRect().top > 40); if (!link) return null; const box = link.getBoundingClientRect();
      return {x: box.x + 8, y: box.y + box.height / 2, before: scrollY}; })()`), 'visible row');
    const count = await opened();
    await call('Input.dispatchMouseEvent', {type: 'mousePressed', x: row.x, y: row.y, button: 'left', clickCount: 1});
    await call('Input.dispatchMouseEvent', {type: 'mouseReleased', x: row.x, y: row.y, button: 'left', clickCount: 1});
    await until(async () => (await opened()) > count, 'row opened');
    await delay(1000);
    const after = await evaluate('scrollY');
    assert.equal(await evaluate(`document.activeElement.closest('.group')?.id`), cardId, 'focus left the card of the opened row');
    assert.ok(Math.abs(after - row.before) <= 2, `opening a row scrolled the library from ${row.before} (set ${before}) to ${after}`);
  } finally {
    ws?.close();
    browser.kill();
    server.close();
    await exited;
    await rm(profile, {recursive: true, force: true});
  }
});
