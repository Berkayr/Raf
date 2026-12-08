#!/usr/bin/env node
// Push the store listing text (name, summary, description) to Firefox Add-ons (AMO).
//
// Source of truth: docs/store/listing/<locale>/{name.txt,summary.txt,description.md}
// API: PATCH https://addons.mozilla.org/api/v5/addons/addon/<slug>/ (edit add-on metadata)
// Auth: JWT HS256, https://mozilla.github.io/addons-server/topics/api/auth.html
//
// Default is a dry run: it prints the JSON that would be sent and never touches the network.
// Only `--apply` sends it, and only when AMO_JWT_ISSUER and AMO_JWT_SECRET are set.
//
//   node scripts/amo-listing.mjs                  dry run, full JSON
//   node scripts/amo-listing.mjs --brief          dry run, descriptions shortened
//   node scripts/amo-listing.mjs --apply          send (needs AMO_JWT_ISSUER / AMO_JWT_SECRET)
//   --slug <slug>            add-on slug (default raf-tab-shelf, or AMO_SLUG)
//   --include-unsupported    also send ar, hi, id (AMO production rejects them today)
//   --base-url <url>         API origin; only https, or http on localhost (tests)

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const LISTING_DIR = path.join(ROOT, 'docs', 'store', 'listing');
export const DEFAULT_SLUG = 'raf-tab-shelf';
export const DEFAULT_BASE_URL = 'https://addons.mozilla.org';

// Limits from the AMO model: name 50, summary 250 (no URLs), description 15000 (Markdown).
// Raf keeps the summary at 132 so the same text also fits the Chrome Web Store short description.
export const LIMITS = { name: 50, summary: 132, description: 15000 };

// Raf locale folder -> AMO locale code. AMO accepts only the codes in its production language
// list (olympia/core/languages.py PROD_LANGUAGES); Spanish is es-ES there. A null code means AMO
// has no such locale, so the listing falls back to English for that language.
export const AMO_LOCALES = {
  en: 'en-US', tr: 'tr', zh_CN: 'zh-CN', hi: null, es: 'es-ES', fr: 'fr', ar: null, pl: 'pl',
  de: 'de', pt_BR: 'pt-BR', ja: 'ja', ru: 'ru', it: 'it', ko: 'ko', id: null, nl: 'nl', uk: 'uk', vi: 'vi',
};
// Codes used only with --include-unsupported.
export const UNSUPPORTED_CODES = { hi: 'hi', ar: 'ar', id: 'id' };

export function readListing(dir = LISTING_DIR) {
  const out = {};
  for (const locale of Object.keys(AMO_LOCALES)) {
    const read = (file) => fs.readFileSync(path.join(dir, locale, file), 'utf8').trim();
    out[locale] = { name: read('name.txt'), summary: read('summary.txt'), description: read('description.md') };
  }
  return out;
}

export function buildPayload(listing, { includeUnsupported = false } = {}) {
  const payload = { name: {}, summary: {}, description: {} };
  const skipped = [];
  for (const [locale, text] of Object.entries(listing)) {
    const code = AMO_LOCALES[locale] ?? (includeUnsupported ? UNSUPPORTED_CODES[locale] : null);
    if (!code) { skipped.push(locale); continue; }
    for (const field of ['name', 'summary', 'description']) payload[field][code] = text[field];
  }
  return { payload, skipped };
}

const b64url = (buf) => Buffer.from(buf).toString('base64url');

export function makeJwt(issuer, secret, now = Math.floor(Date.now() / 1000)) {
  const head = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = b64url(JSON.stringify({ iss: issuer, jti: crypto.randomUUID(), iat: now, exp: now + 60 }));
  const sig = b64url(crypto.createHmac('sha256', secret).update(`${head}.${body}`).digest());
  return `${head}.${body}.${sig}`;
}

export function endpoint(baseUrl, slug) {
  const url = new URL(baseUrl);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) {
    throw new Error(`Refusing non-https API origin: ${baseUrl}`);
  }
  return `${url.origin}/api/v5/addons/addon/${encodeURIComponent(slug)}/`;
}

export function parseArgs(argv, env = process.env) {
  const opts = { apply: false, brief: false, includeUnsupported: false, slug: env.AMO_SLUG || DEFAULT_SLUG, baseUrl: DEFAULT_BASE_URL };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--apply') opts.apply = true;
    else if (a === '--brief') opts.brief = true;
    else if (a === '--include-unsupported') opts.includeUnsupported = true;
    else if (a === '--slug') opts.slug = argv[++i];
    else if (a === '--base-url') opts.baseUrl = argv[++i];
    else throw new Error(`Unknown argument: ${a}`);
  }
  if (!opts.slug) throw new Error('--slug needs a value');
  return opts;
}

export async function main(argv, env = process.env, log = console.log) {
  const opts = parseArgs(argv, env);
  const { payload, skipped } = buildPayload(readListing(), opts);
  const url = endpoint(opts.baseUrl, opts.slug);
  const shown = opts.brief
    ? { ...payload, description: Object.fromEntries(Object.entries(payload.description).map(([k, v]) => [k, `${v.slice(0, 60).replace(/\n/g, ' ')}... (${v.length} chars)`])) }
    : payload;

  if (!opts.apply) {
    log(`DRY RUN (nothing is sent). PATCH ${url}`);
    log(`Locales: ${Object.keys(payload.name).join(', ')}`);
    if (skipped.length) log(`Skipped (no AMO locale, English is the fallback): ${skipped.join(', ')}`);
    log(JSON.stringify(shown, null, 2));
    return 0;
  }
  if (!env.AMO_JWT_ISSUER || !env.AMO_JWT_SECRET) {
    log('AMO_JWT_ISSUER / AMO_JWT_SECRET not set: skipping AMO listing update.');
    return 0;
  }
  const res = await fetch(url, {
    method: 'PATCH',
    headers: { Authorization: `JWT ${makeJwt(env.AMO_JWT_ISSUER, env.AMO_JWT_SECRET)}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(60000),
  });
  if (!res.ok) {
    log(`AMO listing update failed: HTTP ${res.status} ${(await res.text()).slice(0, 2000)}`);
    return 1;
  }
  log(`AMO listing updated for ${opts.slug}: ${Object.keys(payload.name).length} locales.`);
  if (skipped.length) log(`Skipped (no AMO locale): ${skipped.join(', ')}`);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (err) => { console.error(err.message); process.exitCode = 1; });
}
