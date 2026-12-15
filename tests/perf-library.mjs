// Measure warm browser-storage operations without opening a user's browser.
import assert from 'node:assert/strict';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {createLocalStore, externalImportFiles} from '../extension/local-store.js';

async function median(operation) {
  const samples = [];
  await operation();
  for (let i = 0; i < 5; i++) {
    const start = performance.now();
    await operation();
    samples.push(performance.now() - start);
  }
  return Number(samples.sort((a, b) => a - b)[2].toFixed(2));
}

async function benchmark(directory, count) {
  const files = {};
  const groupCount = count / 100;
  for (let group = 0; group < groupCount; group++) {
    const tabs = Array.from({length: 100}, (_, i) => ({
      title: group === 0 && i === 99 ? 'Needle' : 'Article ' + i,
      url: 'https://example.test/' + group + '/' + i
    }));
    Object.assign(files, externalImportFiles([{name: 'Group ' + group, tabs}], 'benchmark'));
  }
  const path = join(directory, count + '.json');
  await writeFile(path, JSON.stringify(files));
  const store = createLocalStore({adapter: {load: async () => ({}), commit: async () => {}}});
  await store.run({op: 'import_library', files: JSON.parse(await readFile(path, 'utf8'))});
  const search_ms = await median(async () => {
    const {ids} = await store.run({op: 'search', query: 'needle'});
    assert.equal(ids.length, 1);
  });
  const list_ms = await median(async () => {
    let total = 0, page = 0;
    do {
      const result = await store.run({op: 'list', page, size: 100});
      total += result.groups.reduce((n, group) => n + group.tab_count, 0);
      page = result.next_page;
    } while (page !== null);
    assert.equal(total, count);
  });
  const export_ms = await median(async () => {
    const {files} = await store.run({op: 'export_library'});
    assert.equal(Object.keys(files).length, groupCount + 1);
    JSON.stringify({format: 'raf-export', version: 1, files});
  });
  const timings = {search_ms, list_ms, export_ms};
  const slowest = Object.entries(timings).sort((a, b) => b[1] - a[1])[0][0];
  const paths = {search_ms: 'search', list_ms: 'groupList', export_ms: 'exportLibrary + JSON.stringify'};
  console.log(JSON.stringify({tabs: count, groups: groupCount, ...timings, slowest_path: paths[slowest]}));
}

const directory = await mkdtemp('/tmp/raf-perf-');
try {
  for (const count of [10000, 25000, 50000]) await benchmark(directory, count);
} finally {
  await rm(directory, {recursive: true, force: true});
}
