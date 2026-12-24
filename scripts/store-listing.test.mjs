import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { main, pastePage, plainText, readStore } from './store-listing.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function copy(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'raf-store-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const part of ['docs/store', 'extension/_locales', 'extension/icons'])
    fs.cpSync(path.join(ROOT, part), path.join(root, part), { recursive: true });
  return root;
}

test('the current listing passes, and a check writes nothing', (t) => {
  const root = copy(t), lines = [];
  assert.equal(main([], (line) => lines.push(line), root), 0, lines.join('\n'));
  assert.match(lines.join('\n'), /18 languages, 5 screenshots/);
  assert.equal(fs.existsSync(path.join(root, 'dist')), false);
});

test('a missing language, long text and wrong images are all reported, and nothing is built', (t) => {
  const root = copy(t), store = path.join(root, 'docs', 'store'), lines = [];
  fs.rmSync(path.join(store, 'listing', 'pl'), { recursive: true });
  fs.mkdirSync(path.join(store, 'listing', 'xx'));
  fs.writeFileSync(path.join(store, 'listing', 'de', 'summary.txt'), 'x'.repeat(133));
  fs.writeFileSync(path.join(store, 'listing', 'fr', 'description.md'), 'x'.repeat(10001));
  fs.copyFileSync(path.join(store, 'images', 'tile-440x280.png'), path.join(store, 'images', '2-open-tabs.png'));
  fs.copyFileSync(path.join(root, 'extension', 'icons', 'icon-128.png'), path.join(store, 'images', 'tile-440x280.png'));
  assert.equal(main(['--write'], (line) => lines.push(line), root), 1);
  for (const expected of ['pl/description.md: missing', 'xx: the extension has no such language', 'de/summary.txt: 133 characters, limit 132',
    'fr/description.md: 10001 characters', '2-open-tabs.png: 440x280, must be 1280x800', 'tile-440x280.png: 128x128, must be 440x280'])
    assert.ok(lines.join('\n').includes(expected), expected);
  assert.equal(fs.existsSync(path.join(root, 'dist')), false);
});

test('the page holds every language as plain text', (t) => {
  const root = copy(t);
  assert.equal(main(['--write'], () => {}, root), 0);
  const out = path.join(root, 'dist', 'store-listing');
  const html = fs.readFileSync(path.join(out, 'index.html'), 'utf8');
  assert.equal(html.match(/<textarea/g).length, 18);
  assert.doesNotMatch(html, /\*\*/);
  assert.ok(fs.existsSync(path.join(out, 'images', '1-library.png')));
  assert.equal(plainText('**WHY `raf`**\n- **One:** [site](https://a.test) 2 * 3\n'), 'WHY raf\n- One: site (https://a.test) 2 * 3');
  const { screenshots } = readStore(root);
  assert.match(pastePage({ texts: { en: { summary: 's', description: '</textarea><b>' } }, screenshots }), /&lt;\/textarea&gt;&lt;b&gt;/);
});
