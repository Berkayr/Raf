#!/usr/bin/env node
// Check the Chrome Web Store and Edge Add-ons listing, and build a page to paste it from.
// Neither store has an API for listing text, so this script never uses the network.
//
//   node scripts/store-listing.mjs                 check only, writes nothing
//   node scripts/store-listing.mjs --write         also build dist/store-listing/index.html
//   --out <folder>                                 write to another folder

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// Detailed description: Chrome allows 16000 characters, Edge 250 to 10000. Summary: 132 in both.
export const LIMITS = { name: 45, summary: 132, descriptionMin: 250, descriptionMax: 10000, screenshots: 5 };
const FILES = { name: 'name.txt', summary: 'summary.txt', description: 'description.md' };

// Both dashboards show the description as typed, so Markdown marks are removed.
export const plainText = (markdown) => markdown.trim().replace(/\r\n/g, '\n')
  .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, '$1 ($2)').replace(/\*\*([^*\n]+)\*\*/g, '$1').replace(/`([^`\n]+)`/g, '$1');

export function pngInfo(file) {
  const data = fs.readFileSync(file);
  if (data.length < 26 || data.toString('latin1', 1, 4) !== 'PNG') return null;
  return { width: data.readUInt32BE(16), height: data.readUInt32BE(20), alpha: data[25] === 4 || data[25] === 6 };
}

const folders = (dir) => fs.readdirSync(dir, { withFileTypes: true }).filter((item) => item.isDirectory())
  .map((item) => item.name).sort();

export function readStore(root = ROOT) {
  const listing = path.join(root, 'docs', 'store', 'listing');
  const images = path.join(root, 'docs', 'store', 'images');
  const locales = folders(path.join(root, 'extension', '_locales'));
  const problems = [], texts = {};
  for (const locale of folders(listing)) if (!locales.includes(locale)) problems.push(`${locale}: the extension has no such language`);
  for (const locale of locales) {
    const text = {};
    for (const [field, file] of Object.entries(FILES)) {
      const source = path.join(listing, locale, file);
      const value = fs.existsSync(source) ? fs.readFileSync(source, 'utf8').trim() : '';
      if (!value) problems.push(`${locale}/${file}: missing or empty`);
      text[field] = field === 'description' ? plainText(value) : value;
    }
    for (const field of ['name', 'summary'])
      if (text[field].length > LIMITS[field]) problems.push(`${locale}/${FILES[field]}: ${text[field].length} characters, limit ${LIMITS[field]}`);
    const { length } = text.description;
    if (length && (length < LIMITS.descriptionMin || length > LIMITS.descriptionMax))
      problems.push(`${locale}/${FILES.description}: ${length} characters, allowed ${LIMITS.descriptionMin} to ${LIMITS.descriptionMax}`);
    texts[locale] = text;
  }
  const expect = (file, width, height, opaque = true) => {
    const info = fs.existsSync(file) ? pngInfo(file) : null;
    const name = path.basename(file);
    if (!info) problems.push(`${name}: missing or not a PNG`);
    else if (info.width !== width || info.height !== height) problems.push(`${name}: ${info.width}x${info.height}, must be ${width}x${height}`);
    else if (opaque && info.alpha) problems.push(`${name}: has transparency, which the stores reject`);
  };
  const screenshots = fs.readdirSync(images).filter((name) => /^\d.*\.png$/.test(name)).sort();
  if (!screenshots.length || screenshots.length > LIMITS.screenshots)
    problems.push(`${screenshots.length} screenshots, allowed 1 to ${LIMITS.screenshots}`);
  for (const name of screenshots) expect(path.join(images, name), 1280, 800);
  expect(path.join(images, 'tile-440x280.png'), 440, 280);
  expect(path.join(root, 'extension', 'icons', 'icon-128.png'), 128, 128, false);
  return { texts, problems, screenshots, images };
}

const escape = (value) => value.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const languages = new Intl.DisplayNames('en', { type: 'language' });

export function pastePage({ texts, screenshots }) {
  const locales = Object.keys(texts).sort((a, b) => (b === 'en') - (a === 'en') || a.localeCompare(b));
  const name = (locale) => languages.of(locale.replace('_', '-'));
  const sections = locales.map((locale) => {
    const { summary, description } = texts[locale];
    const dir = locale === 'ar' ? ' dir="rtl"' : '';
    return `<section id="${locale}"><h2>${escape(name(locale))} <small>${locale}</small></h2>
<label>Description (${description.length} characters) <button type="button">Copy</button>
<textarea readonly rows="12" lang="${locale.replace('_', '-')}"${dir}>\n${escape(description)}</textarea></label>
<p>Summary, taken from the uploaded package: <span lang="${locale.replace('_', '-')}"${dir}>${escape(summary)}</span></p></section>`;
  });
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>Raf store listing</title><style>
body{font:16px/1.5 system-ui,sans-serif;max-width:56rem;margin:2rem auto;padding:0 1rem}
nav{display:flex;flex-wrap:wrap;gap:.25rem 1rem}textarea{display:block;width:100%;box-sizing:border-box;margin:.5rem 0;font:inherit}
small{color:#666;font-weight:normal}button{font:inherit;padding:.25rem 1rem}img{max-width:100%;height:auto;border:1px solid #ccc}
</style><h1>Raf store listing</h1>
<p>Chrome Web Store: Developer Dashboard, Store listing, choose the language, paste the description.
Edge Add-ons: Partner Center, Store listings, one language at a time. Both take the name and summary from the package.</p>
<nav>${locales.map((locale) => `<a href="#${locale}">${escape(name(locale))}</a>`).join(' ')}</nav>
${sections.join('\n')}
<section><h2>Images</h2>${[...screenshots, 'tile-440x280.png'].map((file) => `<p>${escape(file)}<br><img src="images/${escape(file)}" alt=""></p>`).join('\n')}</section>
<script>
document.addEventListener('click', async ({target}) => {
  if (target.tagName !== 'BUTTON') return;
  const field = target.closest('label').querySelector('textarea');
  field.select();
  try { await navigator.clipboard.writeText(field.value); } catch { document.execCommand('copy'); }
  for (const button of document.querySelectorAll('button')) button.textContent = button === target ? 'Copied' : 'Copy';
});
</script></html>
`;
}

export function main(argv, log = console.log, root = ROOT) {
  let out = null;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--write') out ??= path.join(root, 'dist', 'store-listing');
    else if (argv[i] === '--out' && argv[i + 1]) out = path.resolve(argv[++i]);
    else throw new Error(`Unknown or incomplete argument: ${argv[i]}`);
  }
  const store = readStore(root);
  if (store.problems.length) {
    log(`Store listing has ${store.problems.length} problem(s):\n${store.problems.map((line) => `- ${line}`).join('\n')}`);
    return 1;
  }
  log(`Store listing is ready: ${Object.keys(store.texts).length} languages, ${store.screenshots.length} screenshots, 1 tile.`);
  if (!out) {
    log('Nothing was written. Use --write to build the page to paste from.');
    return 0;
  }
  fs.mkdirSync(path.join(out, 'images'), { recursive: true });
  for (const file of [...store.screenshots, 'tile-440x280.png']) fs.copyFileSync(path.join(store.images, file), path.join(out, 'images', file));
  fs.writeFileSync(path.join(out, 'index.html'), pastePage(store));
  log(`Open ${path.join(out, 'index.html')}`);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { process.exitCode = main(process.argv.slice(2)); } catch (error) { console.error(error.message); process.exitCode = 1; }
}
