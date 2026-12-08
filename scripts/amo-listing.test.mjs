import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import test from 'node:test';
import { AMO_LOCALES, LIMITS, buildPayload, endpoint, main, makeJwt, parseArgs, readListing } from './amo-listing.mjs';

test('JWT is HS256 with iss, jti, iat and exp = iat + 60', () => {
  const token = makeJwt('user:1:2', 'secret', 1000);
  const [h, b, s] = token.split('.');
  assert.deepEqual(JSON.parse(Buffer.from(h, 'base64url')), { alg: 'HS256', typ: 'JWT' });
  const body = JSON.parse(Buffer.from(b, 'base64url'));
  assert.equal(body.iss, 'user:1:2'); assert.equal(body.iat, 1000); assert.equal(body.exp, 1060); assert.ok(body.jti);
  assert.equal(s, crypto.createHmac('sha256', 'secret').update(`${h}.${b}`).digest('base64url'));
  assert.notEqual(makeJwt('a', 'b'), makeJwt('a', 'b'));
});

test('payload maps locales to AMO codes and skips the ones AMO lacks', () => {
  const { payload, skipped } = buildPayload(readListing());
  assert.deepEqual(skipped.sort(), ['ar', 'hi', 'id']);
  assert.ok(payload.name['en-US'] && payload.description['es-ES'] && payload.summary['zh-CN'] && payload.name['pt-BR']);
  assert.equal(Object.keys(payload.name).length, Object.keys(AMO_LOCALES).length - 3);
  const all = buildPayload(readListing(), { includeUnsupported: true });
  assert.deepEqual(all.skipped, []);
  assert.equal(Object.keys(all.payload.name).length, 18);
});

test('listing text respects the limits', () => {
  for (const [locale, t] of Object.entries(readListing())) {
    assert.ok(t.name && t.name.length <= LIMITS.name, locale);
    assert.ok(t.summary && t.summary.length <= LIMITS.summary, locale);
    assert.ok(t.description && t.description.length <= LIMITS.description, locale);
  }
});

test('endpoint refuses plain http except on localhost', () => {
  assert.equal(endpoint('https://addons.mozilla.org', 'raf-tab-shelf'), 'https://addons.mozilla.org/api/v5/addons/addon/raf-tab-shelf/');
  assert.equal(endpoint('http://127.0.0.1:9', 'x'), 'http://127.0.0.1:9/api/v5/addons/addon/x/');
  assert.throws(() => endpoint('http://addons.mozilla.org', 'x'));
});

test('parseArgs rejects unknown flags and defaults to a dry run', () => {
  assert.equal(parseArgs([], {}).apply, false);
  assert.equal(parseArgs([], {}).slug, 'raf-tab-shelf');
  assert.throws(() => parseArgs(['--nope'], {}));
});

test('dry run sends nothing; apply without keys is skipped', async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = () => { throw new Error('network used'); };
  try {
    const out = [];
    assert.equal(await main([], {}, (m) => out.push(m)), 0);
    assert.match(out[0], /^DRY RUN/);
    assert.equal(await main(['--apply'], {}, (m) => out.push(m)), 0);
    assert.match(out.at(-1), /skipping/);
  } finally { globalThis.fetch = realFetch; }
});

test('apply PATCHes the payload with a JWT header (local server only)', async () => {
  let seen;
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => { seen = { method: req.method, url: req.url, auth: req.headers.authorization, body }; res.end('{}'); });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    const out = [];
    const code = await main(['--apply', '--base-url', `http://127.0.0.1:${server.address().port}`], { AMO_JWT_ISSUER: 'iss', AMO_JWT_SECRET: 'sec' }, (m) => out.push(m));
    assert.equal(code, 0);
    assert.equal(seen.method, 'PATCH');
    assert.equal(seen.url, '/api/v5/addons/addon/raf-tab-shelf/');
    assert.match(seen.auth, /^JWT [\w-]+\.[\w-]+\.[\w-]+$/);
    assert.equal(JSON.parse(seen.body).name['en-US'], 'Raf');
    assert.ok(!out.join('\n').includes('sec'));
  } finally { server.close(); }
});
