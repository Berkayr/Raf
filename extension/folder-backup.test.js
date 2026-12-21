import test from 'node:test';
import assert from 'node:assert/strict';
import {webcrypto} from 'node:crypto';
import {BACKUP_KEEP, backupDue, backupName, backupStale, configureFolderBackup, disableFolderBackup,
  exportDocument, runFolderBackup, surplusNames, writeDownloadBackup, writeFolderBackup} from './folder-backup.js';
import {prepareImport} from './import-export.js';

// Node 20/22 CI does not implement Web Locks; model FIFO only in this test file.
if (!globalThis.navigator?.locks) {
  const tails = new Map();
  Object.defineProperty(globalThis.navigator ??= {}, 'locks', {value: {
    request(name, callback) {
      const run = (tails.get(name) ?? Promise.resolve()).then(callback);
      tails.set(name, run.catch(() => {}));
      return run;
    },
  }});
}
globalThis.crypto ??= webcrypto;

const files = {'groups/A--a.md': '---\nid: A\n---\n- [x](<https://a.test/>)\n', 'settings.json': '{}'};

function directory(initial = {}, {short = false} = {}) {
  const store = new Map(Object.entries(initial));
  const handle = name => ({
    async createWritable() {
      let buffer = '';
      return {async write(text) { buffer += text; }, async close() { store.set(name, short ? buffer.slice(1) : buffer); }};
    },
    async getFile() { return {async text() { return store.get(name); }}; }
  });
  return {
    store,
    async getFileHandle(name, {create} = {}) {
      if (!store.has(name) && !create) throw Object.assign(Error('missing'), {name: 'NotFoundError'});
      if (!store.has(name)) store.set(name, '');
      return handle(name);
    },
    async *entries() { for (const name of [...store.keys()]) yield [name, {kind: 'file'}]; },
    async removeEntry(name) { store.delete(name); },
    async queryPermission() { return 'granted'; }
  };
}

function memory(initial = {}) {
  const data = {...initial};
  return {data, get: async key => ({[key]: data[key]}), set: async values => { Object.assign(data, values); },
    remove: async key => { delete data[key]; }};
}

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return {promise, resolve};
}

test('names carry the local date and only matching files count as surplus', () => {
  assert.equal(backupName(new Date(2026, 11, 8, 23, 59)), 'raf-backup-2026-12-08.json');
  const names = Array.from({length: 16}, (_, i) => `raf-backup-2026-12-${String(i + 1).padStart(2, '0')}.json`);
  const surplus = surplusNames([...names, 'notes.txt', 'raf-backup-2026-12-99.json.bak'], BACKUP_KEEP);
  assert.deepEqual(surplus, ['raf-backup-2026-12-02.json', 'raf-backup-2026-12-01.json']);
  assert.deepEqual(surplusNames(names, 0).length, names.length - 1);
});

test('the backup is the Export format, so Import can restore it', async () => {
  const dir = directory();
  const {name} = await writeFolderBackup({dir, files, now: new Date(2026, 11, 8)});
  const parsed = prepareImport(dir.store.get(name));
  assert.equal(parsed.op, 'import_library');
  assert.deepEqual(parsed.files, files);
  assert.equal(dir.store.get(name), exportDocument(files));
});

test('writing keeps the newest 14 backups and leaves other files alone', async () => {
  const initial = {'readme.txt': 'mine'};
  for (let day = 1; day <= 16; day++) initial[`raf-backup-2026-11-${String(day).padStart(2, '0')}.json`] = '{}';
  const dir = directory(initial);
  const {removed} = await writeFolderBackup({dir, files, now: new Date(2026, 11, 8), keep: 14});
  const backups = [...dir.store.keys()].filter(name => name.startsWith('raf-backup-'));
  assert.equal(backups.length, 14);
  assert.ok(dir.store.has('raf-backup-2026-12-08.json'));
  assert.ok(dir.store.has('readme.txt'));
  assert.equal(removed.length, 3);
  assert.ok(!dir.store.has('raf-backup-2026-11-01.json'));
});

test('a same-day run replaces the file and a short write is reported', async () => {
  const dir = directory({'raf-backup-2026-12-08.json': 'old'});
  await writeFolderBackup({dir, files, now: new Date(2026, 11, 8)});
  assert.equal(dir.store.get('raf-backup-2026-12-08.json'), exportDocument(files));
  await assert.rejects(writeFolderBackup({dir: directory({}, {short: true}), files}), {code: 'backupVerify'});
});

test('due once per local day; stale after more than 7 days', () => {
  const now = new Date(2026, 11, 8, 12);
  const on = {enabled: true, enabledAt: new Date(2026, 11, 1).toISOString()};
  assert.equal(backupDue(undefined, now), false);
  assert.equal(backupDue(on, now), true);
  assert.equal(backupDue({...on, last: new Date(2026, 11, 8, 0, 5).toISOString()}, now), false);
  assert.equal(backupDue({...on, last: new Date(2026, 11, 7, 23, 59).toISOString()}, now), true);
  assert.equal(backupStale({...on, last: new Date(2026, 11, 1, 12).toISOString()}, now), false);
  assert.equal(backupStale({...on, last: new Date(2026, 11, 1, 11).toISOString()}, now), true);
  assert.equal(backupStale({...on, enabledAt: new Date(2026, 10, 20).toISOString()}, now), true);
  assert.equal(backupStale({enabled: false}, now), false);
});

test('runFolderBackup records success, skips when done, and records failures', async () => {
  const dir = directory();
  const storage = memory({folderBackup: {enabled: true, kind: 'folder', enabledAt: '2026-12-01T00:00:00.000Z'}});
  const deps = {storage, getDir: async () => dir, exportFiles: async () => files};
  const now = new Date(2026, 11, 8, 9);
  assert.equal((await runFolderBackup({...deps, now})).written, 'raf-backup-2026-12-08.json');
  assert.equal(storage.data.folderBackup.last, now.toISOString());
  assert.equal(storage.data.folderBackup.error, null);
  assert.deepEqual(await runFolderBackup({...deps, now}), {skipped: 'done'});
  assert.equal((await runFolderBackup({...deps, now, force: true})).written, 'raf-backup-2026-12-08.json');

  const denied = {...dir, queryPermission: async () => 'prompt'};
  await assert.rejects(runFolderBackup({...deps, getDir: async () => denied, now: new Date(2026, 11, 9)}), {code: 'backupPermission'});
  assert.equal(storage.data.folderBackup.error, 'backupPermission');
  assert.equal(storage.data.folderBackup.last, now.toISOString());
  await assert.rejects(runFolderBackup({...deps, getDir: async () => null, now: new Date(2026, 11, 9)}), {code: 'backupNoFolder'});

  assert.deepEqual(await runFolderBackup({storage: memory(), exportFiles: async () => files}), {skipped: 'off'});
});

for (const fails of [false, true]) {
  test(`stopping a backup is preserved after late ${fails ? 'failure' : 'success'}`, async () => {
    const storage = memory({folderBackup: {enabled: true, kind: 'folder', enabledAt: '2026-12-08T00:00:00.000Z'}});
    const dir = directory();
    const started = deferred();
    const proceed = deferred();
    const backup = runFolderBackup({storage, getDir: async () => dir, exportFiles: async () => {
      started.resolve();
      await proceed.promise;
      if (fails) throw Error('export failed');
      return files;
    }});
    await started.promise;
    await disableFolderBackup({storage});
    proceed.resolve();
    if (fails) await assert.rejects(backup, /export failed/);
    else assert.ok((await backup).written);
    assert.equal(storage.data.folderBackup, undefined);
    assert.deepEqual(await runFolderBackup({storage}), {skipped: 'off'});
  });
}

test('a slow earlier backup cannot replace a newer copy', async () => {
  const storage = memory(), dir = directory();
  await configureFolderBackup({storage, kind: 'folder'});
  const started = deferred(), proceed = deferred();
  let library = {'a.md': 'old'};
  const run = (options = {}) => runFolderBackup({storage, getDir: () => dir, exportFiles: async () => library, ...options});
  const slow = run({exportFiles: async () => {
    const copy = library;
    started.resolve();
    await proceed.promise;
    return copy;
  }});
  await started.promise;
  library = {'a.md': 'new'};
  const forced = run({force: true}), daily = run();
  await new Promise(resolve => setImmediate(resolve));
  proceed.resolve();
  assert.ok((await slow).written);
  assert.ok((await forced).written);
  assert.deepEqual(await daily, {skipped: 'done'});
  assert.equal([...dir.store.values()][0], exportDocument(library));
});

test('a late outcome cannot overwrite a new folder configuration or its success', async () => {
  const storage = memory(), oldDir = directory(), newDir = directory();
  let selected;
  await configureFolderBackup({storage, kind: 'folder', setDir: () => { selected = oldDir; }});
  const old = storage.data.folderBackup;
  const started = deferred(), proceed = deferred();
  const now = new Date(2026, 11, 8, 9);
  const backup = runFolderBackup({storage, getDir: () => selected, now, exportFiles: async () => {
    started.resolve();
    await proceed.promise;
    return files;
  }});
  await started.promise;
  await disableFolderBackup({storage, clearDir: async () => { selected = undefined; }});
  await configureFolderBackup({storage, kind: 'folder', setDir: () => { selected = newDir; }});
  assert.notEqual(storage.data.folderBackup.generation, old.generation);
  storage.data.folderBackup.enabledAt = old.enabledAt;
  const newTime = new Date(2026, 11, 8, 10);
  await runFolderBackup({storage, getDir: () => selected, now: newTime, exportFiles: () => files});
  const current = {...storage.data.folderBackup};
  proceed.resolve();
  assert.ok((await backup).written);
  assert.deepEqual(storage.data.folderBackup, current);
  assert.equal(current.last, newTime.toISOString());
  assert.equal(oldDir.store.size, 1);
  assert.equal(newDir.store.size, 1);
});

test('stop takes effect after a status write that is already in progress', async () => {
  const storage = memory({folderBackup: {enabled: true, kind: 'folder'}});
  const writing = deferred(), proceed = deferred();
  const save = storage.set;
  storage.set = async values => {
    writing.resolve();
    await proceed.promise;
    return save(values);
  };
  const backup = runFolderBackup({storage, getDir: () => directory(), exportFiles: () => files});
  await writing.promise;
  const stop = disableFolderBackup({storage});
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(storage.data.folderBackup.enabled, true);
  proceed.resolve();
  await Promise.all([backup, stop]);
  assert.equal(storage.data.folderBackup, undefined);
});

test('Firefox path downloads into Raf/ with overwrite and prunes older files', async () => {
  const calls = [];
  const listeners = new Set();
  const items = Array.from({length: 15}, (_, i) => ({id: i + 1,
    filename: `/home/u/Downloads/Raf/raf-backup-2026-11-${String(i + 1).padStart(2, '0')}.json`}));
  items.push({id: 99, filename: '/home/u/Downloads/Raf/other.json'});
  const downloads = {
    onChanged: {addListener: fn => listeners.add(fn), removeListener: fn => listeners.delete(fn)},
    async download(options) {
      calls.push(['download', {...options, url: options.url.slice(0, 30)}]);
      queueMicrotask(() => listeners.forEach(fn => fn({id: 7, state: {current: 'complete'}})));
      return 7;
    },
    async search() { return items; },
    async removeFile(id) { calls.push(['removeFile', id]); },
    async erase({id}) { calls.push(['erase', id]); }
  };
  const result = await writeDownloadBackup({downloads, files, now: new Date(2026, 11, 8), keep: 14});
  assert.equal(result.name, 'raf-backup-2026-12-08.json');
  assert.deepEqual(calls[0][1], {url: calls[0][1].url, filename: 'Raf/raf-backup-2026-12-08.json',
    conflictAction: 'overwrite', saveAs: false});
  assert.deepEqual(calls.slice(1), [['removeFile', 1], ['erase', 1]]);
  assert.equal(listeners.size, 0);

  const storage = memory({folderBackup: {enabled: true, kind: 'downloads'}});
  assert.equal((await runFolderBackup({storage, getDownloads: () => downloads, exportFiles: () => files})).written,
    storage.data.folderBackup.name);
  assert.ok(storage.data.folderBackup.last);

  const failing = {...downloads, async download() {
    queueMicrotask(() => listeners.forEach(fn => fn({id: 3, state: {current: 'interrupted'}, error: {current: 'USER_CANCELED'}})));
    return 3;
  }};
  await assert.rejects(writeDownloadBackup({downloads: failing, files}), {code: 'backupDownload'});
});
