import test from 'node:test';
import assert from 'node:assert/strict';
import {readdirSync, readFileSync} from 'node:fs';

// Pages load these files as ES modules: a name imported but not exported stops the whole page.
// Most tests read library.js as text, so check every relative named import against the target's exports.
const read = name => readFileSync(new URL(`./${name}`, import.meta.url), 'utf8');

function exportsOf(source) {
  const names = new Set();
  for (const [, name] of source.matchAll(/export\s+(?:async\s+)?(?:function\*?|const|let|var|class)\s+([A-Za-z_$][\w$]*)/g)) names.add(name);
  for (const [, list] of source.matchAll(/export\s*\{([^}]*)\}/g)) {
    for (const part of list.split(',')) {
      const name = part.trim().split(/\s+as\s+/).pop();
      if (name) names.add(name);
    }
  }
  return names;
}

test('every named import between extension modules is exported by its target', () => {
  const missing = [];
  for (const file of readdirSync(new URL('.', import.meta.url)).filter(name => name.endsWith('.js') && !name.endsWith('.test.js'))) {
    for (const [, list, target] of read(file).matchAll(/import\s*\{([^}]*)\}\s*from\s*'\.\/([\w.-]+\.js)'/g)) {
      const available = exportsOf(read(target));
      for (const part of list.split(',')) {
        const name = part.trim().split(/\s+as\s+/)[0];
        if (name && !available.has(name)) missing.push(`${file}: ${name} from ${target}`);
      }
    }
  }
  assert.deepEqual(missing, []);
});
