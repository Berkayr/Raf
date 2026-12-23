import assert from 'node:assert/strict';
import {test} from 'node:test';
import {MANIFEST, SYNC_DIR, sha256, syncMirror} from './folder-mirror.js';
import {createLocalStore} from './local-store.js';
import {t} from './i18n.js';

const notFound = () => Object.assign(new Error('missing'), {name: 'NotFoundError'});

// Fake directory handle backed by a flat path -> text map.
function fakeDir(store = new Map(), hooks = {}) {
  const make = prefix => ({
    kind: 'directory',
    async *entries() {
      const names = new Set([...store.keys()].filter(key => key.startsWith(prefix))
        .map(key => key.slice(prefix.length).split('/')[0]));
      for (const name of names) {
        const entry = store.has(prefix + name) ? await this.getFileHandle(name) : make(prefix + name + '/');
        yield [name, entry];
      }
    },
    async getFileHandle(name, {create} = {}) {
      const key = prefix + name;
      if (!store.has(key)) {
        if (!create) throw notFound();
        store.set(key, '');
      }
      return {
        kind: 'file',
        async getFile() {
          const content = store.get(key);
          return {size: Buffer.byteLength(content), text: async () => content};
        },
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

const id = number => String(number).padStart(26, '0');
const group = number => `groups/${id(number)}--group.md`;
const folder = number => `folders/${id(number)}.json`;
const groupKey = number => 'group:' + id(number);
const folderKey = number => 'folder:' + id(number);
const markdown = (number, name = 'Original') => [
  '---', 'schema: "raf/v2"', `id: "${id(number)}"`, 'revision: 1', `name: "${name}"`,
  '---', '', `# ${name}`, '', '- [Example](https://example.test)', ''
].join('\n');
const folderJson = (number, name = 'Folder', parent = null) =>
  JSON.stringify({schema: 'raf/v2', id: id(number), name, parent});
const basePath = library => `${SYNC_DIR}/${library}.json`;
const baseOf = (disk, library = 'A') => JSON.parse(disk.get(basePath(library)));

function libraryAt(dir, library = 'A') {
  let records = {};
  const adapter = {
    async load() { return structuredClone(records); },
    async commit({puts, deletes}) {
      records = structuredClone({...records, ...puts});
      for (const key of deletes) delete records[key];
    }
  };
  let local = createLocalStore({adapter, t});
  const run = (op, options) => local.run({op, ...options});
  const files = async () => (await run('export_library')).files;
  return {
    run, files,
    reload: () => { local = createLocalStore({adapter, t}); },
    upsert: upserts => run('apply_folder_changes', {upserts}),
    sync: options => syncMirror({dir, library, files, apply: changes => run('apply_folder_changes', changes), ...options})
  };
}

test('writes new files and an identity-keyed base, then leaves identical files alone', async () => {
  const {store, dir} = fakeDir();
  const a = libraryAt(dir);
  await a.upsert({[group(1)]: markdown(1), [folder(2)]: folderJson(2)});
  assert.deepEqual(await a.sync(), {
    written: 3, deleted: 0, unchanged: 0, imported: 0, updated: 0,
    trashed: 0, conflicts: [], skipped: []
  });
  assert.equal(store.get(group(1)), markdown(1));
  assert.deepEqual(baseOf(store), {
    version: 3, library: 'A', files: {
      [groupKey(1)]: {path: group(1), hash: await sha256(markdown(1))},
      [folderKey(2)]: {path: folder(2), hash: await sha256(JSON.stringify({
        id: id(2), name: 'Folder', parent: null, schema: 'raf/v2'
      }))},
      'settings.json': {path: 'settings.json', hash: await sha256(store.get('settings.json'))}
    }
  });
  assert.equal((await a.sync()).unchanged, 3);
  assert.equal(store.has(MANIFEST), false);
});

test('imports helper folders and writes local edits to the same Markdown paths', async () => {
  const helperPath = folder(2).replace('.json', '.md');
  const {store, dir} = fakeDir(new Map([[helperPath, folderJson(2)]]));
  const a = libraryAt(dir);
  assert.equal((await a.sync()).imported, 1);
  assert.equal((await a.files())[folder(2)], folderJson(2));
  await a.run('edit_folder', {id: id(2), name: 'Local edit'});
  assert.equal((await a.sync()).written, 1);
  assert.equal(JSON.parse(store.get(helperPath)).name, 'Local edit');
  assert.equal(store.has(folder(2)), false);
  assert.equal(baseOf(store).files[folderKey(2)].path, helperPath);
});

test('uses the existing disk slug for equal groups, incoming edits and local renames', async () => {
  const diskPath = group(1).replace('--group', '--baska-slug');
  const {store, dir} = fakeDir(new Map([[diskPath, markdown(1)]]));
  const a = libraryAt(dir);
  await a.upsert({[group(1)]: markdown(1)});
  const equal = await a.sync();
  assert.equal(equal.unchanged, 1);
  assert.deepEqual(equal.conflicts, []);

  store.set(diskPath, markdown(1, 'Disk edit').replace('- [Example](https://example.test)\n', ''));
  const update = await a.sync();
  assert.equal(update.updated, 1);
  assert.equal(update.imported, 0);
  assert.deepEqual(update.conflicts, []);
  assert.equal((await a.files())[group(1)], store.get(diskPath));

  const current = await a.run('read', {id: id(1)});
  await a.run('edit', {id: id(1), fields: {name: 'Local rename'},
    expected_revision: current.fields.revision, expected_summary: current.summary});
  assert.equal((await a.sync()).written, 1);
  assert.match(store.get(diskPath), /name: "Local rename"/);
  assert.deepEqual([...store.keys()].filter(path => path.startsWith('groups/')), [diskPath]);
  assert.equal(baseOf(store).files[groupKey(1)].path, diskPath);
});

test('skips all disk paths for duplicate identities, including invalid duplicate content', async () => {
  const writes = [];
  const {store, dir} = fakeDir(new Map(), {beforeWrite: path => writes.push(path)});
  const a = libraryAt(dir);
  await a.upsert({[group(1)]: markdown(1), [folder(2)]: folderJson(2)});
  await a.sync();
  const groupAlias = group(1).replace('--group', '--other');
  const folderAlias = folder(2).replace('.json', '.md');
  store.set(groupAlias, 'invalid Markdown');
  store.set(folderAlias, folderJson(2, 'Disk folder'));
  await a.upsert({[group(1)]: markdown(1, 'Local group'), [folder(2)]: folderJson(2, 'Local folder')});
  const before = new Map(store), local = await a.files();
  writes.length = 0;
  const result = await a.sync();
  assert.deepEqual(result.skipped, [group(1), groupAlias, folder(2), folderAlias].sort());
  assert.equal(result.imported + result.updated + result.written + result.deleted, 0);
  assert.deepEqual(writes, []);
  assert.deepEqual(store, before);
  assert.deepEqual(await a.files(), local);
});

test('leaves CRLF groups and equivalent folder JSON byte-for-byte on disk', async () => {
  const {store, dir} = fakeDir();
  const a = libraryAt(dir);
  const fields = {...JSON.parse(folderJson(2)), metadata: {a: 1, z: [{a: false, b: true}]}};
  await a.upsert({[group(1)]: markdown(1), [folder(2)]: JSON.stringify(fields)});
  await a.sync();
  const helperPath = folder(2).replace('.json', '.md');
  store.delete(folder(2));
  store.set(helperPath, JSON.stringify({
    metadata: {z: [{b: true, a: false}], a: 1}, parent: null, name: fields.name, id: fields.id, schema: fields.schema
  }, null, 2) + '\n');
  store.set(group(1), markdown(1).replaceAll('\n', '\r\n'));
  const before = new Map(store);
  const result = await a.sync();
  assert.equal(result.unchanged, 3);
  assert.equal(result.imported + result.updated + result.written + result.deleted, 0);
  assert.deepEqual(result.conflicts, []);
  for (const path of [helperPath, group(1)]) assert.equal(store.get(path), before.get(path));
  assert.equal(store.has(folder(2)), false);
});

test('applies disk and local edits in the same run, including new and changed folders', async () => {
  const {store, dir} = fakeDir();
  const a = libraryAt(dir);
  await a.upsert({[group(1)]: markdown(1), [group(2)]: markdown(2), [folder(3)]: folderJson(3)});
  await a.sync();
  await a.upsert({[group(1)]: markdown(1, 'Local edit')});
  store.set(group(2), markdown(2, 'Disk edit'));
  store.set(folder(3), folderJson(3, 'Parent edit'));
  store.set(folder(4), folderJson(4, 'Child', id(3)));
  const result = await a.sync();
  assert.equal(result.written, 1);
  assert.equal(result.updated, 2);
  assert.equal(result.imported, 1);
  assert.equal(store.get(group(1)), markdown(1, 'Local edit'));
  assert.equal((await a.files())[group(2)], markdown(2, 'Disk edit'));
  assert.equal((await a.files())[folder(3)], folderJson(3, 'Parent edit'));
  assert.equal((await a.files())[folder(4)], folderJson(4, 'Child', id(3)));
});

test('two libraries share a folder, each tracking its own base and propagating trash', async () => {
  const {store, dir} = fakeDir();
  const a = libraryAt(dir, 'A'), b = libraryAt(dir, 'B');
  await a.upsert({[group(1)]: markdown(1), [group(2)]: markdown(2)});
  await a.sync();
  const baseA = store.get(basePath('A'));
  assert.equal((await b.sync()).imported, 2);
  assert.equal((await b.files())[group(1)], markdown(1));
  assert.equal(baseOf(store, 'B').library, 'B');
  assert.equal(store.get(basePath('A')), baseA);
  await b.run('move_to_trash', {id: id(1)});
  assert.equal((await b.sync()).deleted, 1);
  assert.equal(store.has(group(1)), false);
  assert.equal((await a.sync()).trashed, 1);
  assert.equal((await a.run('list_trash')).total, 1);
  assert.equal(Object.hasOwn(await a.files(), group(1)), false);
});

test('first connection adopts equal content and merges disjoint content and collisions', async () => {
  const {store, dir} = fakeDir(new Map([
    [group(1), markdown(1)], [group(2), markdown(2)], [group(3), markdown(3, 'Disk')]
  ]));
  const a = libraryAt(dir);
  await a.upsert({[group(1)]: markdown(1), [group(3)]: markdown(3, 'Local'), [group(4)]: markdown(4)});
  const result = await a.sync();
  assert.equal(result.unchanged, 2); // Group 1 and the newly imported group 2.
  assert.equal(result.imported, 1);
  assert.deepEqual(result.conflicts, [group(3)]);
  assert.equal(store.get(group(3)), markdown(3, 'Local'));
  assert.ok(Object.values(await a.files()).some(text => text.includes('Disk (conflict copy)')));
});

test('preserves both versions of conflicting groups and folders and does not copy them twice', async () => {
  const {store, dir} = fakeDir();
  const a = libraryAt(dir);
  await a.upsert({[group(1)]: markdown(1), [folder(2)]: folderJson(2)});
  await a.sync();
  await a.upsert({[group(1)]: markdown(1, 'Local'), [folder(2)]: folderJson(2, 'Local folder')});
  store.set(group(1), markdown(1, 'Disk'));
  store.set(folder(2), folderJson(2, 'Disk folder'));
  assert.deepEqual((await a.sync()).conflicts, [folder(2), group(1)]);
  const files = await a.files();
  const copies = Object.entries(files).filter(([, text]) => text.includes('(conflict copy)'));
  assert.equal(copies.length, 2);
  for (const [path, text] of copies) assert.equal(store.get(path), text);
  assert.equal(store.get(group(1)), markdown(1, 'Local'));
  assert.equal(store.get(folder(2)), folderJson(2, 'Local folder'));
  assert.deepEqual((await a.sync()).conflicts, []);
  assert.deepEqual(await a.files(), files);
});

test('an edited disk file is recovered under a new id after the local group is trashed', async () => {
  const {store, dir} = fakeDir();
  const a = libraryAt(dir);
  await a.upsert({[group(1)]: markdown(1), [group(2)]: markdown(2)});
  await a.sync();
  await a.run('move_to_trash', {id: id(1)});
  store.set(group(1), markdown(1, 'Recovered'));
  assert.equal((await a.sync()).imported, 1);
  const files = await a.files();
  const [path, text] = Object.entries(files).find(([, text]) => text.includes('Recovered'));
  assert.notEqual(path, group(1));
  assert.equal(store.get(path), text);
  assert.equal(store.has(group(1)), false);
  assert.equal((await a.run('list_trash')).total, 1);
});

test('mass deletion is atomic, counts groups, and applies only on explicit retry', async () => {
  const {store, dir} = fakeDir();
  const a = libraryAt(dir);
  const files = Object.fromEntries(Array.from({length: 8}, (_, i) => [group(i + 1), markdown(i + 1)]));
  await a.upsert(files);
  await a.sync();
  for (let i = 1; i <= 6; i++) store.delete(group(i));
  store.set(group(7), markdown(7, 'Pending incoming edit'));
  await a.upsert({[group(8)]: markdown(8, 'Pending outgoing edit')});
  const before = new Map(store), local = await a.files();
  await assert.rejects(a.sync(), {code: 'massDelete', count: 6});
  assert.deepEqual(store, before);
  assert.deepEqual(await a.files(), local);
  assert.equal((await a.run('list_trash')).total, 0);
  const result = await a.sync({allowDeletes: true});
  assert.equal(result.trashed, 6);
  assert.equal(result.updated, 1);
  assert.equal(result.written, 1);
  assert.equal((await a.run('list_trash')).total, 6);
});

test('mass deletion confirmation cannot approve a different set of missing groups', async () => {
  const {store, dir} = fakeDir();
  const a = libraryAt(dir);
  const files = Object.fromEntries(Array.from({length: 8}, (_, i) => [group(i + 1), markdown(i + 1)]));
  await a.upsert(files);
  await a.sync();
  for (let i = 1; i <= 6; i++) store.delete(group(i));
  let approvedDeletes;
  await assert.rejects(a.sync(), error => {
    approvedDeletes = error.deletePaths;
    return error.code === 'massDelete' && error.count === 6;
  });
  store.set(group(1), files[group(1)]);
  store.delete(group(7));
  const before = new Map(store);
  await assert.rejects(a.sync({allowDeletes: true, approvedDeletes}), {code: 'massDelete', count: 6});
  assert.deepEqual(store, before);
  assert.equal((await a.run('list_trash')).total, 0);
});

test('does not trash a group that reappears under a different slug before applying', async () => {
  const {store, dir} = fakeDir();
  const a = libraryAt(dir);
  await a.upsert({[group(1)]: markdown(1), [group(2)]: markdown(2)});
  await a.sync();
  store.delete(group(1));
  const diskPath = group(1).replace('--group', '--helper');
  let checks = 0;
  await assert.rejects(a.sync({active: () => {
    if (++checks === 2) store.set(diskPath, markdown(1));
    return true;
  }}), {code: 'mirrorChanged'});
  assert.equal((await a.run('list_trash')).total, 0);
  assert.equal((await a.sync()).trashed, 0);
  assert.equal(baseOf(store).files[groupKey(1)].path, diskPath);
});

test('empty groups directory stops sync even with deletion confirmation', async () => {
  const {store, dir} = fakeDir();
  const a = libraryAt(dir);
  await a.upsert({[group(1)]: markdown(1)});
  await a.sync();
  store.delete(group(1));
  const before = new Map(store);
  await assert.rejects(a.sync({allowDeletes: true}), {code: 'emptyGuard'});
  const getDir = dir.getDirectoryHandle.bind(dir);
  dir.getDirectoryHandle = (name, options) => name === 'groups' ?
    {async *entries() {}} : getDir(name, options);
  await assert.rejects(a.sync({allowDeletes: true}), {code: 'emptyGuard'});
  assert.deepEqual(store, before);
  assert.equal((await a.files())[group(1)], markdown(1));
});

test('a library without groups cannot delete a populated folder', async () => {
  const {store, dir} = fakeDir();
  const a = libraryAt(dir);
  await a.upsert({[group(1)]: markdown(1)});
  await a.sync();
  await a.run('move_to_trash', {id: id(1)});
  const before = new Map(store);
  await assert.rejects(a.sync(), {code: 'emptyGuard'});
  assert.deepEqual(store, before);
});

test('skips invalid paths and content without overwriting them or touching host data', async () => {
  const {store, dir} = fakeDir();
  const a = libraryAt(dir);
  await a.upsert({[group(1)]: markdown(1)});
  await a.sync();
  const ignored = [
    [group(1), 'invalid Markdown'], ['groups/bad.md', 'invalid name'],
    [group(2).replace('.md', '.sync-conflict-20261128.md'), markdown(2)],
    [folder(4), '{broken'], [folder(5), folderJson(5, 'Orphan', id(99))],
    [folder(6), folderJson(6, 'Cycle A', id(7))], [folder(7), folderJson(7, 'Cycle B', id(6))]
  ];
  for (const [path, text] of [...ignored, ['trash/file.md', 'keep'], ['backups/file.zip', 'keep'],
    ['autosave/file.md', 'keep'], [group(3), markdown(3)]]) store.set(path, text);
  const result = await a.sync();
  assert.deepEqual(result.skipped, ignored.map(([path]) => path).sort());
  assert.equal(result.imported, 1);
  assert.equal((await a.files())[group(1)], markdown(1));
  assert.equal((await a.files())[group(3)], markdown(3));
  for (const [path, text] of ignored) assert.equal(store.get(path), text);
  for (const path of ['trash/file.md', 'backups/file.zip', 'autosave/file.md']) assert.equal(store.get(path), 'keep');
});

test('settings only flow outward and identical foreign settings never become owned', async () => {
  const {store, dir} = fakeDir();
  const a = libraryAt(dir), b = libraryAt(dir, 'B');
  await a.sync();
  const original = store.get('settings.json');
  await b.sync();
  assert.equal(baseOf(store, 'B').files['settings.json'], undefined);
  await b.run('write_settings', {settings: {clean_tracking: true}});
  await b.sync();
  assert.equal(store.get('settings.json'), original);
  await a.run('write_settings', {settings: {clean_tracking: true}});
  await a.sync();
  assert.equal(JSON.parse(store.get('settings.json')).clean_tracking, true);
  store.set('settings.json', '{"clean_tracking":false,"open_limit":1}');
  await a.sync();
  assert.equal(JSON.parse((await a.files())['settings.json']).open_limit, 100);
  assert.equal(JSON.parse(store.get('settings.json')).open_limit, 1);
});

test('migrates only the same library’s legacy base and preserves its file', async () => {
  const old = JSON.stringify({
    version: 1, library: 'A', files: {[group(1)]: await sha256(markdown(1))}
  });
  const {store, dir} = fakeDir(new Map([[MANIFEST, old], [group(1), markdown(1, ' disk edit ')] ]));
  const b = libraryAt(dir, 'B'), a = libraryAt(dir);
  assert.equal((await b.sync()).imported, 1);
  assert.equal(store.has(basePath('A')), false);
  await a.upsert({[group(1)]: markdown(1)});
  assert.equal((await a.sync()).updated, 1);
  assert.deepEqual(baseOf(store).files[groupKey(1)], {path: group(1), hash: await sha256(store.get(group(1)))});
  assert.equal(store.get(MANIFEST), old);
});

test('migrates a version 2 path-keyed base with raw hashes and disk aliases', async () => {
  const diskPath = group(1).replace('--group', '--helper');
  const helperPath = folder(2).replace('.json', '.md');
  const oldFolder = folderJson(2);
  const {store, dir} = fakeDir(new Map([
    [basePath('A'), JSON.stringify({version: 2, library: 'A', files: {
      [group(1)]: await sha256(markdown(1)), [folder(2)]: await sha256(oldFolder)
    }})],
    [diskPath, markdown(1, 'Disk edit')], [helperPath, folderJson(2, 'Disk folder')]
  ]));
  const a = libraryAt(dir);
  await a.upsert({[group(1)]: markdown(1), [folder(2)]: oldFolder});
  const result = await a.sync();
  assert.equal(result.updated, 2);
  assert.deepEqual(result.conflicts, []);
  assert.equal((await a.files())[folder(2)], folderJson(2, 'Disk folder'));
  const base = baseOf(store);
  assert.equal(base.version, 3);
  assert.equal(base.files[groupKey(1)].path, diskPath);
  assert.equal(base.files[folderKey(2)].path, helperPath);
  assert.equal(base.files[group(1)], undefined);
  assert.equal((await a.sync()).unchanged, 3);
});

test('a corrupt manifest throws and changes nothing', async () => {
  for (const [path, bad] of [[MANIFEST, '{not json'], [basePath('A'), '{"version":1,"files":{}}'],
    [basePath('A'), '{"version":2,"library":"B","files":{}}'],
    [basePath('A'), '{"version":2,"library":"A","files":{"../x":"' + 'a'.repeat(64) + '"}}'],
    [basePath('A'), JSON.stringify({version: 2, library: 'A', files: {[group(1)]: 'zz'}})]]) {
    const {store, dir} = fakeDir(new Map([[path, bad], [group(1), markdown(1)]]));
    await assert.rejects(libraryAt(dir).sync(), {code: 'manifestCorrupt'});
    assert.deepEqual([...store], [[path, bad], [group(1), markdown(1)]]);
  }
});

test('rejects unsafe paths before touching the folder', async () => {
  for (const path of ['../x', 'groups/../x', 'groups/..', 'groups/', 'groups/a/b', '/groups/a.md', 'groups\\a.md',
    'other/a.md', 'settings.md', '', 'groups/.', MANIFEST]) {
    const {store, dir} = fakeDir();
    await assert.rejects(syncMirror({dir, files: {[group(1)]: markdown(1), [path]: 'y'}}), {code: 'invalidPath'}, path);
    assert.equal(store.size, 0, path);
  }
});

test('resume after a failed conflict overwrite or base write without cloning again', async () => {
  for (const failingPath of [group(1), basePath('A')]) {
    let fail = false;
    const {store, dir} = fakeDir(new Map(), {
      beforeWrite: path => { if (fail && path === failingPath) throw Error('disk full'); }
    });
    const a = libraryAt(dir);
    await a.upsert({[group(1)]: markdown(1)});
    await a.sync();
    const before = store.get(basePath('A'));
    await a.upsert({[group(1)]: markdown(1, 'Local')});
    store.set(group(1), markdown(1, 'Disk'));
    fail = true;
    await assert.rejects(a.sync(), /disk full/);
    const after = await a.files();
    assert.equal(Object.keys(after).filter(path => path.startsWith('groups/')).length, 2);
    assert.equal(store.get(basePath('A')), before);
    a.reload();
    fail = false;
    await a.sync();
    assert.deepEqual(await a.files(), after);
    assert.equal(store.get(group(1)), markdown(1, 'Local'));
  }
});

test('a remapped import keeps its original on disk until the replacement is safely written', async () => {
  let fail = false;
  const {store, dir} = fakeDir(new Map(), {
    beforeWrite: path => { if (fail && path.startsWith('groups/') && path !== group(1)) throw Error('disk full'); }
  });
  const a = libraryAt(dir);
  await a.upsert({[group(1)]: markdown(1)});
  await a.run('move_to_trash', {id: id(1)});
  const input = markdown(1, 'Disk');
  store.set(group(1), input);
  fail = true;
  await assert.rejects(a.sync(), /disk full/);
  assert.equal(store.get(group(1)), input);
  assert.equal(store.has(basePath('A')), false);
  const after = await a.files();
  a.reload();
  fail = false;
  assert.equal((await a.sync()).imported, 0);
  assert.deepEqual(await a.files(), after);
  assert.equal(store.has(group(1)), false);
});

test('normalizing an incoming file can be retried without creating a conflict copy', async () => {
  let fail = false;
  const {store, dir} = fakeDir(new Map(), {
    beforeWrite: path => { if (fail && path === group(1)) throw Error('disk full'); }
  });
  const a = libraryAt(dir);
  await a.upsert({[group(1)]: markdown(1)});
  await a.sync();
  store.set(group(1), markdown(1, 'Needs repair').replace('https://example.test', '<javascript:void(0)>'));
  fail = true;
  await assert.rejects(a.sync(), /disk full/);
  const after = await a.files();
  a.reload();
  fail = false;
  await a.sync();
  assert.deepEqual(await a.files(), after);
  assert.match(store.get(group(1)), /\[Example\]\(<about:invalid>\)/);
});

test('a disk edit made during reconciliation is preserved and picked up on retry', async () => {
  const {store, dir} = fakeDir();
  const a = libraryAt(dir);
  await a.upsert({[group(1)]: markdown(1), [group(2)]: markdown(2)});
  await a.sync();
  await a.upsert({[group(1)]: markdown(1, 'Local'), [group(2)]: markdown(2, 'Local')});
  let edited = false;
  await assert.rejects(a.sync({active: () => {
    if (!edited && store.get(group(1)) === markdown(1, 'Local')) {
      store.set(group(2), markdown(2, 'Concurrent disk edit'));
      edited = true;
    }
    return true;
  }}), {code: 'mirrorChanged'});
  assert.equal(store.get(group(2)), markdown(2, 'Concurrent disk edit'));
  assert.deepEqual((await a.sync()).conflicts, [group(2)]);
});

test('overlapping syncs run one at a time and export inside the queue', async () => {
  let active = 0, peak = 0;
  const {store, dir} = fakeDir(new Map(), {
    beforeWrite: async () => {
      peak = Math.max(peak, ++active);
      await new Promise(resolve => setTimeout(resolve, 5));
      active--;
    }
  });
  const a = libraryAt(dir);
  await a.upsert({[group(1)]: markdown(1)});
  const [first, second] = await Promise.all([a.sync(), a.sync()]);
  assert.equal(peak, 1);
  assert.equal(first.written, 2);
  assert.equal(second.written, 0);
  assert.equal(second.unchanged, 2);
  assert.equal(store.get(group(1)), markdown(1));

  const order = [];
  const slow = syncMirror({dir, files: async () => {
    order.push('a'); await new Promise(done => setTimeout(done, 20)); order.push('a-end'); throw Error('stop');
  }}).catch(() => {});
  const next = syncMirror({dir, files: async () => { order.push('b'); throw Error('stop'); }}).catch(() => {});
  await Promise.all([slow, next]);
  assert.deepEqual(order, ['a', 'a-end', 'b']);
});

test('stopping mid-run commits only the base entries already written', async () => {
  const {store, dir} = fakeDir();
  const a = libraryAt(dir);
  await a.upsert({[group(1)]: markdown(1), [group(2)]: markdown(2)});
  let calls = 0;
  await assert.rejects(a.sync({active: () => ++calls <= 2}), {code: 'stopped'});
  assert.deepEqual([...store.keys()], [group(1), basePath('A')]);
  assert.deepEqual(Object.keys(baseOf(store).files), [groupKey(1)]);
  assert.equal((await a.sync()).conflicts.length, 0);
});

test('turning sync off while files are checked applies nothing', async () => {
  let active = true;
  const host = fakeDir(new Map([[group(1), markdown(1)]]));
  let applied = false, reads = 0;
  const original = host.dir.getDirectoryHandle;
  host.dir.getDirectoryHandle = async (name, options) => {
    const dir = await original(name, options);
    if (name !== 'groups') return dir;
    const open = dir.getFileHandle;
    return {...dir, async getFileHandle(file, settings) {
      if (++reads > 1) active = false;
      return open.call(dir, file, settings);
    }};
  };
  await assert.rejects(syncMirror({dir: host.dir, files: {}, library: 'A', active: () => active,
    apply: async () => { applied = true; return {imported: 1, updated: 0, trashed: 0}; }}), {code: 'stopped'});
  assert.equal(applied, false);
});

test('files written before a failure are remembered and do not become conflicts', async () => {
  let fail = true;
  const host = fakeDir(new Map(), {beforeWrite: key => { if (fail && key === group(2)) throw Error('disk full'); }});
  const run = files => syncMirror({dir: host.dir, files, library: 'A',
    apply: async () => assert.fail('nothing to import')});
  const files = {[group(1)]: markdown(1), [group(2)]: markdown(2)};
  await assert.rejects(run(files), /disk full/);
  fail = false;
  const result = await run({...files, [group(1)]: markdown(1, 'Edited')});
  assert.deepEqual(result.conflicts, []);
});
