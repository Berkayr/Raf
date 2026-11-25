// One-way Markdown mirror (Raf -> folder) over a File System Access directory handle.
export const MANIFEST = '.raf-mirror.json';
const SHA256 = /^[0-9a-f]{64}$/;
const encoder = new TextEncoder();

export async function sha256(text) {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(text));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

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
    // A half-created empty file would later look like a foreign file and block syncing.
    if (fresh) await parent.removeEntry(name).catch(() => {});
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

async function readManifest(dir) {
  let source;
  try {
    source = await (await (await dir.getFileHandle(MANIFEST)).getFile()).text();
  } catch (error) {
    if (notFound(error)) return {library: null, files: Object.create(null)};
    throw failure('manifestCorrupt', `Cannot read ${MANIFEST}: ${error?.message || error}`);
  }
  // An interrupted first write leaves an empty manifest; it owns nothing, so nothing can be deleted.
  if (!source) return {library: null, files: Object.create(null)};
  try {
    const data = JSON.parse(source);
    const files = data?.files;
    if (data?.version !== 1 || !files || typeof files !== 'object' || Array.isArray(files)) throw Error('shape');
    for (const [path, hash] of Object.entries(files)) {
      checkPath(path);
      if (typeof hash !== 'string' || !SHA256.test(hash)) throw Error('hash');
    }
    return {library: data.library ?? null, files: Object.assign(Object.create(null), files)};
  } catch {
    throw failure('manifestCorrupt', `${MANIFEST} is corrupt`);
  }
}

const snapshot = manifest => JSON.stringify(Object.entries(manifest).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));

async function run({dir, files, hash, library = null, active = () => true}) {
  const paths = Object.keys(files);
  for (const path of paths) {
    checkPath(path);
    if (typeof files[path] !== 'string') throw failure('invalidPath', `Invalid content: ${path}`);
  }
  const manifest = await readManifest(dir);
  // Another profile or a reset library must never delete the files of an earlier mirror.
  if (manifest.library !== library && Object.keys(manifest.files).length)
    throw failure('otherLibrary', 'Folder belongs to another library');
  const owner = manifest.library;
  return mirror({dir, files, hash, library, active, manifest: manifest.files, changedOwner: owner !== library});
}

async function mirror({dir, files, hash, library, active, manifest, changedOwner}) {
  const paths = Object.keys(files);
  const before = snapshot(manifest);
  // Data-loss guard: a library without groups must never wipe a populated mirror.
  if (!paths.some(path => path.startsWith('groups/')) && Object.keys(manifest).length)
    throw failure('emptyGuard', 'Library has no groups; nothing was deleted');
  const result = {written: 0, deleted: 0, unchanged: 0, conflicts: []};

  let stopped = false;
  const running = async () => !stopped && !(stopped = !await active());
  for (const path of paths) {
    if (!await running()) break;
    const wanted = await hash(files[path]);
    const disk = await readText(dir, path);
    const diskHash = disk === null ? null : await hash(disk);
    if (diskHash === wanted) {
      manifest[path] = wanted;
      result.unchanged++;
    } else if (diskHash === null || (path in manifest && diskHash === manifest[path])) {
      await writeText(dir, path, files[path], diskHash === null);
      manifest[path] = wanted;
      result.written++;
    } else result.conflicts.push(path);
  }

  for (const path of Object.keys(manifest)) {
    if (Object.hasOwn(files, path)) continue;
    if (!await running()) break;
    const disk = await readText(dir, path);
    if (disk === null) delete manifest[path];
    else if (await hash(disk) === manifest[path]) {
      await removeFile(dir, path);
      delete manifest[path];
      result.deleted++;
    } else result.conflicts.push(path);
  }

  // The manifest goes last so an interrupted run is simply repeated.
  if (changedOwner || snapshot(manifest) !== before) {
    const sorted = Object.fromEntries(JSON.parse(snapshot(manifest)));
    await put(dir, MANIFEST, JSON.stringify({version: 1, library, files: sorted}, null, 1) + '\n');
  }
  if (stopped) throw failure('stopped');
  return result;
}

let queue = Promise.resolve();

export function syncMirror({dir, files, hash = sha256, library, active = () => true}) {
  // Export inside the lock so a second library tab cannot write an older copy afterwards.
  const task = async () => {
    if (!await active()) throw failure('stopped');
    return run({dir, files: typeof files === 'function' ? await files() : files, hash, library, active});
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
