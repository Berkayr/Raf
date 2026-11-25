import assert from 'node:assert/strict';
import {test} from 'node:test';
import {MANIFEST, sha256, syncMirror} from './folder-mirror.js';

const notFound = () => Object.assign(new Error('missing'), {name: 'NotFoundError'});

// Fake directory handle backed by a flat path -> text map.
function fakeDir(store = new Map(), hooks = {}) {
  const make = prefix => ({
    async getFileHandle(name, {create} = {}) {
      const key = prefix + name;
      if (!store.has(key)) {
        if (!create) throw notFound();
        store.set(key, '');
      }
      return {
        async getFile() { return {text: async () => store.get(key)}; },
        async createWritable() {
          let buffer = '';
          return {
            async write(text) { await hooks.beforeWrite?.(key); buffer = text; },
            async close() { store.set(key, buffer); },
            async abort() {}
          };
        }
      };
    },
    async getDirectoryHandle(name, {create} = {}) {
      const dir = prefix + name + '/';
      if (!create && ![...store.keys()].some(key => key.startsWith(dir))) throw notFound();
      return make(dir);
    },
    async removeEntry(name) {
      if (!store.delete(prefix + name)) throw notFound();
    }
  });
  return {store, dir: make('')};
}

const sync = (dir, files) => syncMirror({dir, files, hash: sha256});
const library = {'groups/a.md': 'alpha', 'folders/f.json': '{}', 'settings.json': '{"x":1}'};
const manifestOf = store => JSON.parse(store.get(MANIFEST));

test('writes new files and the manifest', async () => {
  const {store, dir} = fakeDir();
  const result = await sync(dir, library);
  assert.deepEqual(result, {written: 3, deleted: 0, unchanged: 0, conflicts: []});
  assert.equal(store.get('groups/a.md'), 'alpha');
  assert.deepEqual(manifestOf(store).files['groups/a.md'], await sha256('alpha'));
  assert.equal(manifestOf(store).version, 1);
});

test('overwrites an unchanged mirrored file and skips identical ones', async () => {
  const {store, dir} = fakeDir();
  await sync(dir, library);
  const again = await sync(dir, {...library, 'groups/a.md': 'alpha 2'});
  assert.deepEqual(again, {written: 1, deleted: 0, unchanged: 2, conflicts: []});
  assert.equal(store.get('groups/a.md'), 'alpha 2');
});

test('an external edit becomes a conflict and is never overwritten', async () => {
  const {store, dir} = fakeDir();
  await sync(dir, library);
  store.set('groups/a.md', 'edited outside');
  const result = await sync(dir, {...library, 'groups/a.md': 'alpha 2'});
  assert.deepEqual(result.conflicts, ['groups/a.md']);
  assert.equal(store.get('groups/a.md'), 'edited outside');
  assert.equal(manifestOf(store).files['groups/a.md'], await sha256('alpha'));
});

test('a foreign file is untouched; an identical one is adopted', async () => {
  const {store, dir} = fakeDir(new Map([['groups/a.md', 'mine'], ['settings.json', '{"x":1}']]));
  const result = await sync(dir, library);
  assert.deepEqual(result.conflicts, ['groups/a.md']);
  assert.equal(store.get('groups/a.md'), 'mine');
  assert.equal(result.unchanged, 1);
  assert.equal(manifestOf(store).files['settings.json'], await sha256('{"x":1}'));
  assert.equal(manifestOf(store).files['groups/a.md'], undefined);
});

test('deletes only unchanged files that left the export', async () => {
  const {store, dir} = fakeDir();
  await sync(dir, {...library, 'groups/b.md': 'beta', 'groups/c.md': 'gamma'});
  store.set('groups/c.md', 'edited outside');
  const result = await sync(dir, library);
  assert.equal(result.deleted, 1);
  assert.equal(store.has('groups/b.md'), false);
  assert.deepEqual(result.conflicts, ['groups/c.md']);
  assert.equal(store.get('groups/c.md'), 'edited outside');
  store.set('stray.txt', 'foreign');
  await sync(dir, library);
  assert.equal(store.get('stray.txt'), 'foreign');
});

test('a corrupt manifest throws and changes nothing', async () => {
  for (const bad of ['{not json', '{"version":2,"files":{}}', '{"version":1,"files":{"../x":"' + 'a'.repeat(64) + '"}}',
    '{"version":1,"files":{"groups/a.md":"zz"}}']) {
    const {store, dir} = fakeDir(new Map([[MANIFEST, bad], ['groups/a.md', 'old']]));
    await assert.rejects(sync(dir, {...library, 'groups/a.md': 'new'}), {code: 'manifestCorrupt'});
    assert.equal(store.get('groups/a.md'), 'old');
    assert.equal(store.get(MANIFEST), bad);
  }
});

test('an export without groups never deletes a populated mirror', async () => {
  const {store, dir} = fakeDir();
  await sync(dir, library);
  await assert.rejects(sync(dir, {'settings.json': '{}'}), {code: 'emptyGuard'});
  await assert.rejects(sync(dir, {}), {code: 'emptyGuard'});
  assert.equal(store.get('groups/a.md'), 'alpha');
  const fresh = fakeDir();
  assert.equal((await sync(fresh.dir, {'settings.json': '{}'})).written, 1);
});

test('rejects unsafe paths before touching the folder', async () => {
  for (const path of ['../x', 'groups/../x', 'groups/..', 'groups/', 'groups/a/b', '/groups/a.md', 'groups\\a.md',
    'other/a.md', 'settings.md', '', 'groups/.', '.raf-mirror.json']) {
    const {store, dir} = fakeDir();
    await assert.rejects(sync(dir, {'groups/ok.md': 'x', [path]: 'y'}), {code: 'invalidPath'}, path);
    assert.equal(store.size, 0, path);
  }
});

test('an interrupted run is safe to repeat', async () => {
  let fail = true;
  const {store, dir} = fakeDir(new Map(), {
    beforeWrite: key => { if (fail && key === 'groups/b.md') throw new Error('disk full'); }
  });
  const files = {'groups/a.md': 'alpha', 'groups/b.md': 'beta'};
  await assert.rejects(sync(dir, files), /disk full/);
  assert.equal(store.has(MANIFEST), false);
  assert.equal(store.has('groups/b.md'), false);
  fail = false;
  const result = await sync(dir, files);
  assert.deepEqual(result, {written: 1, deleted: 0, unchanged: 1, conflicts: []});
  assert.equal(store.get('groups/b.md'), 'beta');
});

test('overlapping syncs run one at a time', async () => {
  let active = 0, peak = 0;
  const {store, dir} = fakeDir(new Map(), {
    beforeWrite: async () => {
      peak = Math.max(peak, ++active);
      await new Promise(resolve => setTimeout(resolve, 5));
      active--;
    }
  });
  const [first, second] = await Promise.all([sync(dir, library), sync(dir, library)]);
  assert.equal(peak, 1);
  assert.equal(first.written, 3);
  assert.equal(second.written, 0);
  assert.equal(second.unchanged, 3);
  assert.equal(store.get('settings.json'), '{"x":1}');
});

test('the export runs inside the queue so an older copy never lands last', async () => {
  const order = [];
  const slow = syncMirror({dir: null, files: async () => {
    order.push('a'); await new Promise(done => setTimeout(done, 20)); order.push('a-end'); throw Error('stop');
  }}).catch(() => {});
  const next = syncMirror({dir: null, files: async () => { order.push('b'); throw Error('stop'); }}).catch(() => {});
  await Promise.all([slow, next]);
  assert.deepEqual(order, ['a', 'a-end', 'b']);
});

test('another or reset library never writes into or deletes from an existing mirror', async () => {
  const {store, dir} = fakeDir();
  await syncMirror({dir, files: library, library: 'A'});
  const before = new Map(store);
  await assert.rejects(syncMirror({dir, files: {'groups/new.md': 'n', 'settings.json': '{}'}, library: 'B'}),
    error => error.code === 'otherLibrary');
  assert.deepEqual(store, before);
});

test('stopping mid-run writes nothing more and records what was written', async () => {
  const {store, dir} = fakeDir();
  let calls = 0;
  await assert.rejects(syncMirror({dir, files: library, library: 'A', active: () => ++calls <= 2}),
    error => error.code === 'stopped');
  assert.deepEqual([...store.keys()], ['groups/a.md', MANIFEST]);
  assert.deepEqual(Object.keys(manifestOf(store).files), ['groups/a.md']);
  assert.equal((await syncMirror({dir, files: library, library: 'A'})).conflicts.length, 0);
});
