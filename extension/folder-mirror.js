// Two-way Markdown folder sync over a File System Access directory handle.
import {FILE_LIMIT, FOLDER_JSON_FILE, GROUP_FILE, importFiles, sha256} from './local-store.js';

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

function parseManifest(source, expectedVersion, label) {
  try {
    const data = JSON.parse(source);
    const files = data?.files;
    if (data?.version !== expectedVersion || !files || typeof files !== 'object' || Array.isArray(files))
      throw Error('shape');
    for (const [path, digest] of Object.entries(files)) {
      checkPath(path);
      if (typeof digest !== 'string' || !SHA256.test(digest)) throw Error('hash');
    }
    return {library: data.library ?? null, files: Object.assign(Object.create(null), files)};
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
  if (source) {
    const state = parseManifest(source, 2, label);
    if (state.library !== library) throw failure('manifestCorrupt');
    return {...state, save: false};
  }

  try {
    source = await (await (await dir.getFileHandle(MANIFEST)).getFile()).text();
  } catch (error) {
    if (!notFound(error)) throw failure('manifestCorrupt', `Cannot read ${MANIFEST}: ${error?.message || error}`);
  }
  if (source) {
    const legacy = parseManifest(source, 1, MANIFEST);
    if (legacy.library === library) return {...legacy, save: true};
  }
  return {files: Object.create(null), save: true};
}

async function writeBase(dir, library, base, fresh) {
  const syncDir = await dir.getDirectoryHandle(SYNC_DIR, {create: true});
  const files = Object.fromEntries(JSON.parse(snapshot(base)));
  await put(syncDir, libraryFile(library),
    JSON.stringify({version: 2, library, files}, null, 1) + '\n', fresh);
}

const snapshot = manifest => JSON.stringify(Object.entries(manifest).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
const syncPath = path => GROUP_FILE.test(path) || FOLDER_JSON_FILE.test(path);

async function scanDisk(dir, hash) {
  const files = new Map();
  const skipped = new Set();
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
      if (entry.kind !== 'file' || name.includes('.sync-conflict-') || !syncPath(path)) {
        skipped.add(path);
        continue;
      }
      const file = await entry.getFile();
      if (file.size > FILE_LIMIT) {
        skipped.add(path);
        continue;
      }
      const text = await file.text();
      let parsed;
      try { parsed = importFiles({[path]: text}); }
      catch {
        skipped.add(path);
        continue;
      }
      files.set(path, {text, hash: await hash(text), folder: parsed.folders.values().next().value});
    }
  }
  return {files, skipped, groupsPresent};
}

async function planChanges(local, disk, base, hash) {
  const upserts = Object.create(null), copies = Object.create(null);
  const removes = [], deletes = new Set();
  const paths = new Set([...Object.keys(local).filter(syncPath), ...disk.files.keys(), ...Object.keys(base).filter(syncPath)]);
  for (const path of [...paths].sort()) {
    if (disk.skipped.has(path)) continue;
    const L = Object.hasOwn(local, path) ? await hash(local[path]) : null;
    const D = disk.files.get(path)?.hash ?? null;
    const B = base[path] ?? null;
    if (L === D || D === B && L !== null) continue;
    if (D === null) {
      const group = GROUP_FILE.exec(path);
      if (group && L === B) removes.push([path, group[1]]);
    } else if (L === null && D === B) deletes.add(path);
    else if (L === null || L === B) upserts[path] = disk.files.get(path).text;
    else copies[path] = disk.files.get(path).text;
  }
  skipInvalidFolders(local, disk, upserts, copies);
  return {upserts, copies, removes, deletes};
}

function skipInvalidFolders(local, disk, upserts, copies) {
  const folders = new Map();
  for (const [path, text] of Object.entries(local)) {
    if (!FOLDER_JSON_FILE.test(path)) continue;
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
  const incoming = Object.keys(upserts).filter(path => FOLDER_JSON_FILE.test(path));
  for (const path of incoming) {
    const {folder} = disk.files.get(path);
    folders.set(folder.id, folder);
  }
  // Replacing an invalid update with the local folder can make its children valid again.
  let rejected;
  do {
    rejected = incoming.filter(path => {
      if (!Object.hasOwn(upserts, path)) return false;
      const {folder} = disk.files.get(path);
      return invalid(folder) && (!folder.parent || !folders.has(folder.parent) || Object.hasOwn(local, path));
    });
    for (const path of rejected) {
      const {folder} = disk.files.get(path);
      if (Object.hasOwn(local, path)) folders.set(folder.id, JSON.parse(local[path]));
      else folders.delete(folder.id);
      delete upserts[path];
      disk.skipped.add(path);
    }
  } while (rejected.length);
  for (const inputs of [upserts, copies]) {
    for (const path of Object.keys(inputs)) {
      const {folder} = disk.files.get(path);
      if (folder && invalid(folder)) {
        delete inputs[path];
        disk.skipped.add(path);
      }
    }
  }
}

async function applyChanges(plan, local, apply, verifyDisk, running) {
  const {upserts, copies, removes} = plan;
  const inputs = [...Object.keys(upserts), ...Object.keys(copies), ...removes.map(([path]) => path)];
  if (!inputs.length) return null;
  for (const path of inputs) await verifyDisk(path);
  await running();
  if (typeof apply !== 'function') throw failure('missingApply', 'Two-way sync requires an apply handler');
  return apply({upserts, copies, removes: removes.map(([, id]) => id), expected: await sha256(JSON.stringify(local))});
}

async function reconcile({dir, disk, base, local, plan, applied, hash, verifyDisk, running, result}) {
  const incoming = applied?.paths ?? {};
  for (const path of Object.keys(base)) {
    if (syncPath(path) && !Object.hasOwn(local, path) && !disk.files.has(path) && !disk.skipped.has(path)) delete base[path];
  }
  for (const [path, text] of Object.entries(local)) {
    if (!syncPath(path) || disk.skipped.has(path)) continue;
    const onDisk = disk.files.get(path)?.hash ?? null;
    const wanted = await hash(text);
    if (wanted === onDisk) result.unchanged++;
    else {
      await running();
      await verifyDisk(path);
      await writeText(dir, path, text, onDisk === null);
      result.written++;
    }
    base[path] = wanted;
  }

  const deletes = new Set(plan.deletes);
  for (const [path, target] of Object.entries(incoming)) {
    if (path !== target && Object.hasOwn(local, target) && !disk.skipped.has(target)) deletes.add(path);
  }
  for (const path of deletes) {
    if (Object.hasOwn(local, path)) continue;
    await running();
    await verifyDisk(path);
    await removeFile(dir, path);
    delete base[path];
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
      base[path] = wanted;
      result.unchanged++;
    }
  } else if (onDisk === null || onDisk === base[path]) {
    if (wanted === null) {
      await removeFile(dir, path);
      delete base[path];
      result.deleted++;
    } else {
      await writeText(dir, path, text, onDisk === null);
      base[path] = wanted;
      result.written++;
    }
  }
}

async function run({dir, exportFiles, apply, hash, library = null, allowDeletes, approvedDeletes, active}) {
  const local = await exportFiles();
  for (const [path, text] of Object.entries(local)) {
    checkPath(path);
    if (typeof text !== 'string' || path !== 'settings.json' && !syncPath(path)) throw failure('invalidPath');
  }
  const {files: base, save} = await readBase(dir, library);
  const before = snapshot(base);
  const disk = await scanDisk(dir, hash);
  const groupCount = Object.keys(local).filter(path => GROUP_FILE.test(path)).length;
  const baseHasGroups = Object.keys(base).some(path => GROUP_FILE.test(path));
  if (!disk.groupsPresent && baseHasGroups) throw failure('emptyGuard');
  const plan = await planChanges(local, disk, base, hash);
  if (!groupCount && plan.deletes.size && Object.keys(base).length) throw failure('emptyGuard');
  const count = plan.removes.length;
  const deletePaths = plan.removes.map(([path]) => path);
  const approval = approvedDeletes && new Set(approvedDeletes);
  const approved = allowDeletes && (!approval || deletePaths.every(path => approval.has(path)));
  if (!approved && count > Math.max(5, groupCount * 0.25)) {
    throw Object.assign(failure('massDelete'), {count, deletePaths});
  }

  const running = async () => { if (!await active()) throw failure('stopped'); };
  const verifyDisk = async path => {
    const text = await readText(dir, path);
    const current = text === null ? null : await hash(text);
    if (current !== (disk.files.get(path)?.hash ?? null)) throw failure('mirrorChanged');
  };
  const result = {written: 0, deleted: 0, unchanged: 0, imported: 0, updated: 0, trashed: 0,
    conflicts: Object.keys(plan.copies), skipped: [...disk.skipped].sort()};

  let applied;
  try {
    applied = await applyChanges(plan, local, apply, verifyDisk, running);
    if (applied) {
      for (const key of ['imported', 'updated', 'trashed']) result[key] = applied[key];
    }
    const after = applied ? await exportFiles() : local;
    await reconcile({dir, disk, base, local: after, plan, applied, hash, verifyDisk, running, result});
    await syncSettings(dir, after['settings.json'], base, hash, running, result);
  } catch (error) {
    if (error.code === 'stopped' && snapshot(base) !== before) await writeBase(dir, library, base, save);
    throw error;
  }
  if (save || snapshot(base) !== before) await writeBase(dir, library, base, save);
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
