// Capture extension pages through the Chrome DevTools Protocol.
// Usage: node tools/screenshot.mjs <port> <url> <out.png> [width] [height] [dark|light] [js-to-run-before]
import {writeFileSync} from 'node:fs';
const [port, url, out, width = '1440', height = '900', scheme = 'light', script = ''] = process.argv.slice(2);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const target = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, {method: 'PUT'})).json();
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise(r => ws.addEventListener('open', r, {once: true}));
let id = 0;
const pending = new Map();
ws.addEventListener('message', e => {
  const msg = JSON.parse(e.data);
  if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
});
const send = (method, params = {}) => new Promise(r => { const n = ++id; pending.set(n, r); ws.send(JSON.stringify({id: n, method, params})); });
await send('Emulation.setDeviceMetricsOverride', {width: +width, height: +height, deviceScaleFactor: 1, mobile: false});
await send('Emulation.setEmulatedMedia', {features: [{name: 'prefers-color-scheme', value: scheme}]});
await send('Page.enable');
await send('Page.navigate', {url});
await sleep(2500);
if (script) {
  const r = await send('Runtime.evaluate', {expression: script, awaitPromise: true});
  if (r.result?.exceptionDetails) console.error(JSON.stringify(r.result.exceptionDetails).slice(0, 500));
  await sleep(1200);
}
const shot = await send('Page.captureScreenshot', {format: 'png'});
writeFileSync(out, Buffer.from(shot.result.data, 'base64'));
await fetch(`http://127.0.0.1:${port}/json/close/${target.id}`);
ws.close();
