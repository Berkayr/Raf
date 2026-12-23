// Two-way Markdown folder sync over a File System Access directory handle.
import {FILE_LIMIT, FOLDER_FILE, GROUP_FILE, importFiles, sha256} from './local-store.js';

export {sha256};
export const MANIFEST = '.raf-mirror.json';
export const SYNC_DIR = '.raf-sync';
const SHA256 = /^[0-9a-f]{64}$/;
const SAFE_LIBRARY = /^[A-Za-z0-9._-]+$/;

const failure = (code, message = code) => Object.assign(new Error(message), {code});
const notFound = error => error?.name === 'NotFoundError';

// Only settings.json, groups/<name> and folders/<name> may be written; names never traverse.
export function checkPath(path) {
  if (typeof path !== 'string' || /[\\\x00-\x1f]/u.test(path)) throw failure('invalidPath', `Invalid path: ${path}`);
  if (path === 'settings.json') return [path];
  const pieces = path.split('/');
  const [folder, name] = pieces;
  if (pieces.length !== 2 || !['groups', 'folders'].includes(folder) || !name || name === '.' || name === '..')
    throw failure('invalidPath', `Invalid path: ${path}`);
  return pieces;
}

function libraryFile(library) {
  const name = library ?? 'default';
  if (typeof name !== 'string' || !name || name === '.' || name === '..' || !SAFE_LIBRARY.test(name))
    throw failure('invalidPath', `Invalid library id: ${library}`);
  return `${name}.json`;
}

async function readText(dir, path) {
  const pieces = checkPath(path);
  try {
    let parent = dir;
    for (const piece of pieces.slice(0, -1)) parent = await parent.getDirectoryHandle(piece);
    const handle = await parent.getFileHandle(pieces.at(-1));
    return await (await handle.getFile()).text();
  } catch (error) {
    if (notFound(error)) return null;
    throw error;
  }
}

async function put(parent, name, text, fresh = false) {
  const handle = await parent.getFileHandle(name, {create: true});
  try {
    const writable = await handle.createWritable();
    try {
      await writable.write(text);
      await writable.close();
    } catch (error) {
      await writable.abort?.().catch(() => {});
      throw error;
    }
  } catch (error) {
    // A half-created empty file would later look like a corrupt or foreign file.
    if (fresh) {
      const file = await handle.getFile().catch(() => null);
      if (file?.size === 0) await parent.removeEntry(name).catch(() => {});
    }
    throw error;
  }
}

async function writeText(dir, path, text, fresh) {
  const pieces = checkPath(path);
  let parent = dir;
  for (const piece of pieces.slice(0, -1)) parent = await parent.getDirectoryHandle(piece, {create: true});
  await put(parent, pieces.at(-1), text, fresh);
}

async function removeFile(dir, path) {
  const pieces = checkPath(path);
  let parent = dir;
  for (const piece of pieces.slice(0, -1)) parent = await parent.getDirectoryHandle(piece);
  await parent.removeEntry(pieces.at(-1));
}

function recordKey(path) {
  const group = GROUP_FILE.exec(path);
  if (group) return 'group:' + group[1];
  const folder = FOLDER_FILE.exec(path);
  return folder ? 'folder:' + folder[1] : null;
}

function parseManifest(source, versions, label) {
  try {
    const data = JSON.parse(source);
    const files = Object.create(null);
    if (!versions.includes(data?.version) || !data.files || typeof data.files !== 'object' || Array.isArray(data.files))
      throw Error('shape');
    const legacy = data.version < 3;
    for (const [key, value] of Object.entries(data.files)) {
      const {path, hash} = legacy ? {path: key, hash: value} : value;
      checkPath(path);
      if (typeof hash !== 'string' || !SHA256.test(hash)) throw Error('hash');
      const identity = path === 'settings.json' ? path : recordKey(path);
      if (legacy && !identity) continue;
      if (!identity || (!legacy && identity !== key) || Object.hasOwn(files, identity)) throw Error('identity');
      files[identity] = {path, hash};
    }
    return {library: data.library ?? null, files, legacy};
  } catch {
    throw failure('manifestCorrupt', `${label} is corrupt`);
  }
}

async function readBase(dir, library) {
  const name = libraryFile(library);
  const label = `${SYNC_DIR}/${name}`;
  let source;
  try {
    const syncDir = await dir.getDirectoryHandle(SYNC_DIR);
    source = await (await (await syncDir.getFileHandle(name)).getFile()).text();
  } catch (error) {
    if (!notFound(error)) throw failure('manifestCorrupt', `Cannot read ${label}: ${error?.message || error}`);
  }
  if (source !== undefined) {
    const state = parseManifest(source, [2, 3], label);
    if (state.library !== library) throw failure('manifestCorrupt');
    return {...state, save: state.legacy, fresh: false};
  }

  try {
    source = await (await (await dir.getFileHandle(MANIFEST)).getFile()).text();
  } catch (error) {
    if (!notFound(error)) throw failure('manifestCorrupt', `Cannot read ${MANIFEST}: ${error?.message || error}`);
  }
  if (source !== undefined) {
    const legacy = parseManifest(source, [1], MANIFEST);
    if (legacy.library === library) return {...legacy, save: true, fresh: true};
  }
  return {files: Object.create(null), save: true, fresh: true};
}

async function writeBase(dir, library, base, fresh) {
  const syncDir = await dir.getDirectoryHandle(SYNC_DIR, {create: true});
  const files = Object.fromEntries(JSON.parse(snapshot(base)));
  await put(syncDir, libraryFile(library),
    JSON.stringify({version: 3, library, files}, null, 1) + '\n', fresh);
}

const snapshot = manifest => JSON.stringify(Object.entries(manifest).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));

function recordHash(key, text, hash) {
  if (key.startsWith('group:')) return hash(text.replaceAll('\r\n', '\n'));
  return hash(JSON.stringify(JSON.parse(text), (_, value) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]))
      : value));
}

async function indexLocal(files, hash) {
  const records = new Map();
  for (const [path, text] of Object.entries(files)) {
    checkPath(path);
    if (typeof text !== 'string') throw failure('invalidPath');
    if (path === 'settings.json') continue;
    const key = recordKey(path);
    if (!key || records.has(key)) throw failure('invalidPath');
    records.set(key, {path, text, hash: await recordHash(key, text, hash)});
  }
  return records;
}

async function scanDisk(dir, hash) {
  const files = new Map();
  const skipped = new Set();
  const blocked = new Set();
  const candidates = new Map();
  for await (const [name] of dir.entries()) {
    if (name.includes('.sync-conflict-')) skipped.add(name);
  }

  let groupsPresent = false;
  for (const directory of ['groups', 'folders']) {
    let subdir;
    try { subdir = await dir.getDirectoryHandle(directory); }
    catch (error) {
      if (notFound(error)) continue;
      throw error;
    }
    for await (const [name, entry] of subdir.entries()) {
      if (directory === 'groups') groupsPresent = true;
      const path = directory + '/' + name;
      const key = recordKey(path);
      if (!key || name.includes('.sync-conflict-')) {
        skipped.add(path);
        continue;
      }
      if (candidates.has(key)) {
        skipped.add(candidates.get(key).path);
        skipped.add(path);
        blocked.add(key);
        continue;
      }
      candidates.set(key, {path, entry});
    }
  }

  for (const [key, {path, entry}] of candidates) {
    if (blocked.has(key)) continue;
    if (entry.kind === 'file') {
      const file = await entry.getFile();
      if (file.size <= FILE_LIMIT) {
        const text = await file.text();
        let parsed;
        try { parsed = importFiles({[path]: text}); }
        catch { /* Invalid records are blocked below. */ }
        if (parsed) {
          files.set(key, {path, text, hash: await recordHash(key, text, hash),
            folder: parsed.folders.values().next().value});
          continue;
        }
      }
    }
    blocked.add(key);
    skipped.add(path);
  }
  return {files, skipped, blocked, groupsPresent};
}

async function matchesBase(record, base, hash) {
  if (!record || !base) return false;
  // Legacy bases hashed the file's original bytes.
  return record.hash === base.hash || await hash(record.text) === base.hash;
}

async function planChanges(local, disk, base, hash) {
  const upserts = new Map(), copies = new Map();
  const removes = [], deletes = new Set();
  const keys = new Set([...local.keys(), ...disk.files.keys(), ...Object.keys(base)]);
  keys.delete('settings.json');
  for (const key of [...keys].sort()) {
    if (disk.blocked.has(key)) continue;
    const current = local.get(key);
    const incoming = disk.files.get(key);
    const prior = base[key];
    if (current?.hash === incoming?.hash) continue;
    if (!incoming) {
      if (key.startsWith('group:') && await matchesBase(current, prior, hash)) removes.push(prior.path);
    } else if (await matchesBase(incoming, prior, hash)) {
      if (!current) deletes.add(key);
    } else if (!current || await matchesBase(current, prior, hash)) upserts.set(key, incoming);
    else copies.set(key, incoming);
  }
  skipInvalidFolders(local, disk, upserts, copies);
  return {upserts, copies, removes, deletes};
}

function skipInvalidFolders(local, disk, upserts, copies) {
  const folders = new Map();
  for (const [key, {text}] of local) {
    if (!key.startsWith('folder:')) continue;
    const item = JSON.parse(text);
    folders.set(item.id, item);
  }
  const invalid = folder => {
    const seen = new Set([folder.id]);
    for (let id = folder.parent; id;) {
      if (seen.has(id) || !folders.has(id)) return true;
      seen.add(id);
      id = folders.get(id).parent;
    }
    return false;
  };
  const incoming = [...upserts].filter(([, {folder}]) => folder);
  for (const [, {folder}] of incoming) {
    folders.set(folder.id, folder);
  }
  const skip = (inputs, key, path) => {
    inputs.delete(key);
    disk.blocked.add(key);
    disk.skipped.add(path);
  };
  // Replacing an invalid update with the local folder can make its children valid again.
  let rejected;
  do {
    rejected = incoming.filter(([key, {folder}]) => upserts.has(key) && invalid(folder) &&
      (!folder.parent || !folders.has(folder.parent) || local.has(key)));
    for (const [key, {folder, path}] of rejected) {
      if (local.has(key)) folders.set(folder.id, JSON.parse(local.get(key).text));
      else folders.delete(folder.id);
      skip(upserts, key, path);
    }
  } while (rejected.length);
  for (const inputs of [upserts, copies]) {
    for (const [key, {folder, path}] of inputs) {
      if (folder && invalid(folder)) skip(inputs, key, path);
    }
  }
}

async function verifyRemovedGroups(dir, ids) {
  const removed = new Set(ids);
  let groups;
  try { groups = await dir.getDirectoryHandle('groups'); }
  catch (error) {
    if (notFound(error)) throw failure('mirrorChanged');
    throw error;
  }
  for await (const [name] of groups.entries()) {
    if (removed.has(GROUP_FILE.exec('groups/' + name)?.[1])) throw failure('mirrorChanged');
  }
}

async function applyChanges({dir, plan, local, apply, verifyDisk, running}) {
  const {upserts, copies, removes} = plan;
  if (!upserts.size && !copies.size && !removes.length) return null;
  await running();
  for (const {path, text} of [...upserts.values(), ...copies.values()]) await verifyDisk(path, text);
  const removeIds = removes.map(path => GROUP_FILE.exec(path)[1]);
  if (removeIds.length) await verifyRemovedGroups(dir, removeIds);
  if (typeof apply !== 'function') throw failure('missingApply', 'Two-way sync requires an apply handler');
  // Sync can be turned off while the files are being checked.
  await running();
  const inputFiles = records => Object.fromEntries([...records.values()].map(({path, text}) => [path, text]));
  return apply({upserts: inputFiles(upserts), copies: inputFiles(copies),
    removes: removeIds, expected: await sha256(JSON.stringify(local))});
}

async function reconcile({dir, disk, base, local, plan, applied, verifyDisk, running, result}) {
  const incoming = applied?.paths ?? {};
  for (const key of Object.keys(base)) {
    if (key !== 'settings.json' && !local.has(key) && !disk.files.has(key) && !disk.blocked.has(key)) delete base[key];
  }
  for (const [key, record] of local) {
    if (disk.blocked.has(key)) continue;
    const onDisk = disk.files.get(key);
    const path = onDisk?.path ?? record.path;
    if (record.hash === onDisk?.hash) result.unchanged++;
    else {
      await running();
      await verifyDisk(path, onDisk?.text);
      await writeText(dir, path, record.text, !onDisk);
      result.written++;
    }
    base[key] = {path, hash: record.hash};
  }

  const deletes = new Set(plan.deletes);
  for (const [path, target] of Object.entries(incoming)) {
    const sourceKey = recordKey(path), targetKey = recordKey(target);
    if (sourceKey !== targetKey && local.has(targetKey) && !disk.blocked.has(targetKey)) deletes.add(sourceKey);
  }
  for (const key of deletes) {
    if (local.has(key) || disk.blocked.has(key)) continue;
    const {path, text} = disk.files.get(key);
    await running();
    await verifyDisk(path, text);
    await removeFile(dir, path);
    delete base[key];
    result.deleted++;
  }
}

async function syncSettings(dir, text, base, hash, running, result) {
  const path = 'settings.json';
  await running();
  const content = await readText(dir, path);
  const onDisk = content === null ? null : await hash(content);
  const wanted = text === undefined ? null : await hash(text);
  if (onDisk !== null && !Object.hasOwn(base, path)) return;
  if (wanted === onDisk) {
    if (wanted === null) delete base[path];
    else {
      base[path] = {path, hash: wanted};
      result.unchanged++;
    }
  } else if (onDisk === null || onDisk === base[path]?.hash) {
    if (wanted === null) {
      await removeFile(dir, path);
      delete base[path];
      result.deleted++;
    } else {
      await writeText(dir, path, text, onDisk === null);
      base[path] = {path, hash: wanted};
      result.written++;
    }
  }
}

async function run({dir, exportFiles, apply, hash, library = null, allowDeletes, approvedDeletes, active}) {
  const exported = await exportFiles();
  const local = await indexLocal(exported, hash);
  const {files: base, save, fresh} = await readBase(dir, library);
  const before = snapshot(base);
  const disk = await scanDisk(dir, hash);
  const groupCount = [...local.keys()].filter(key => key.startsWith('group:')).length;
  const baseHasGroups = Object.keys(base).some(key => key.startsWith('group:'));
  if (!disk.groupsPresent && baseHasGroups) throw failure('emptyGuard');
  const plan = await planChanges(local, disk, base, hash);
  if (!groupCount && plan.deletes.size && Object.keys(base).length) throw failure('emptyGuard');
  const count = plan.removes.length;
  const deletePaths = plan.removes;
  const approval = approvedDeletes && new Set(approvedDeletes);
  const approved = allowDeletes && (!approval || deletePaths.every(path => approval.has(path)));
  if (!approved && count > Math.max(5, groupCount * 0.25)) {
    throw Object.assign(failure('massDelete'), {count, deletePaths});
  }

  const running = async () => { if (!await active()) throw failure('stopped'); };
  const verifyDisk = async (path, expected = null) => {
    if (await readText(dir, path) !== expected) throw failure('mirrorChanged');
  };
  const result = {written: 0, deleted: 0, unchanged: 0, imported: 0, updated: 0, trashed: 0,
    conflicts: [...plan.copies.values()].map(({path}) => path), skipped: [...disk.skipped].sort()};

  let applied;
  try {
    applied = await applyChanges({dir, plan, local: exported, apply, verifyDisk, running});
    if (applied) {
      for (const key of ['imported', 'updated', 'trashed']) result[key] = applied[key];
    }
    const after = applied ? await exportFiles() : exported;
    const records = applied ? await indexLocal(after, hash) : local;
    await reconcile({dir, disk, base, local: records, plan, applied, verifyDisk, running, result});
    await syncSettings(dir, after['settings.json'], base, hash, running, result);
  } catch (error) {
    // Remember what was already written, or the retry reports those files as conflicts.
    if (snapshot(base) !== before) await writeBase(dir, library, base, fresh).catch(() => {});
    throw error;
  }
  if (save || snapshot(base) !== before) await writeBase(dir, library, base, fresh);
  return result;
}

let queue = Promise.resolve();

export function syncMirror({dir, files, apply, hash = sha256, library, allowDeletes = false, approvedDeletes, active = () => true}) {
  // Run export, store apply, and disk reconciliation inside the lock so tabs never interleave.
  const exportFiles = typeof files === 'function' ? files : async () => files;
  const task = async () => {
    if (!await active()) throw failure('stopped');
    return run({dir, exportFiles, apply, hash, library, allowDeletes: allowDeletes === true, approvedDeletes, active});
  };
  const locks = globalThis.navigator?.locks;
  if (locks?.request) return locks.request('raf-mirror-sync', task);
  const pending = queue.then(task);
  queue = pending.catch(() => {});
  return pending;
}

function handleStore(mode, action) {
  return new Promise((resolve, reject) => {
    const opening = indexedDB.open('raf-mirror', 1);
    opening.onupgradeneeded = () => opening.result.createObjectStore('handles');
    opening.onerror = () => reject(opening.error);
    opening.onsuccess = () => {
      const db = opening.result;
      const tx = db.transaction('handles', mode);
      const request = action(tx.objectStore('handles'));
      tx.oncomplete = () => { db.close(); resolve(request.result); };
      tx.onabort = () => { db.close(); reject(tx.error); };
    };
  });
}

// The independent backup folder is a second handle in the same store; it never takes part in sync.
export const backupHandle = {
  get: () => handleStore('readonly', store => store.get('backup-dir')),
  set: dir => handleStore('readwrite', store => store.put(dir, 'backup-dir')),
  clear: () => handleStore('readwrite', store => store.delete('backup-dir'))
};

// Directory handles are kept apart from the library so clearing one never touches the other.
export const mirrorHandle = {
  get: () => handleStore('readonly', store => store.get('dir')),
  set: dir => handleStore('readwrite', store => store.put(dir, 'dir')),
  clear: () => handleStore('readwrite', store => store.delete('dir')),
  // The id lives as long as this browser library; a reset gets a new one.
  async library() {
    const id = await handleStore('readonly', store => store.get('library'));
    if (id) return id;
    const created = crypto.randomUUID();
    await handleStore('readwrite', store => store.add(created, 'library')).catch(() => {});
    return handleStore('readonly', store => store.get('library'));
  },
  reset: () => handleStore('readwrite', store => store.clear())
};
