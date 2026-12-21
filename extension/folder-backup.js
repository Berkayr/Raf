// Independent daily backup: a copy of the whole library outside the browser's own storage.
// Chromium writes into a folder the user picked (File System Access); Firefox writes into
// Downloads/Raf through the optional `downloads` permission. The file is the same JSON as
// "Export", so Import can restore it.

export const BACKUP_KEEP = 14;
export const STALE_DAYS = 7;
export const DOWNLOADS_DIR = 'Raf';
export const STATE_KEY = 'folderBackup';
const NAME = /^raf-backup-(\d{4}-\d{2}-\d{2})\.json$/;
const DAY = 86_400_000;

const failure = (code, message = code) => Object.assign(new Error(message), {code});
const pad = value => String(value).padStart(2, '0');
const localDay = date => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;

export const backupName = (date = new Date()) => `raf-backup-${localDay(date)}.json`;
export const exportDocument = files => JSON.stringify({format: 'raf-export', version: 1, files});

// A backup is due once per local calendar day.
export function backupDue(state, now = new Date()) {
  if (!state?.enabled) return false;
  const last = Date.parse(state.last);
  return !Number.isFinite(last) || localDay(new Date(last)) !== localDay(now);
}

// Warn when the latest successful backup (or, before the first one, the day it was switched on) is old.
export function backupStale(state, now = new Date(), days = STALE_DAYS) {
  if (!state?.enabled) return false;
  const since = Date.parse(state.last ?? state.enabledAt);
  return !Number.isFinite(since) || now.getTime() - since > days * DAY;
}

// Newest names first; a name carries its date, so sorting the names sorts the days.
export const surplusNames = (names, keep = BACKUP_KEEP) =>
  names.filter(name => NAME.test(name)).sort().reverse().slice(Math.max(1, keep));

export async function writeFolderBackup({dir, files, now = new Date(), keep = BACKUP_KEEP}) {
  const name = backupName(now);
  const text = exportDocument(files);
  const handle = await dir.getFileHandle(name, {create: true});
  const writable = await handle.createWritable();
  try {
    await writable.write(text);
    await writable.close();
  } catch (error) {
    await writable.abort?.().catch(() => {});
    throw error;
  }
  // Read the file back so a short write never counts as a backup.
  const written = await (await handle.getFile()).text();
  if (written !== text) throw failure('backupVerify', 'The backup file could not be verified');
  const names = [];
  for await (const [entry, item] of dir.entries()) if (item.kind === 'file') names.push(entry);
  const removed = surplusNames(names, keep);
  for (const old of removed) await dir.removeEntry(old).catch(() => {});
  return {name, removed};
}

// Starts the download and resolves when it completes. Change events that arrive before `download()`
// has returned its id are buffered, so a very fast download is not missed.
function downloadAndWait(downloads, options, timeout = 120_000) {
  return new Promise((resolve, reject) => {
    let id = null, timer;
    const seen = [];
    const finish = (error) => {
      clearTimeout(timer);
      downloads.onChanged.removeListener(listener);
      if (error) reject(error); else resolve();
    };
    const check = delta => {
      if (delta.id !== id || !delta.state) return;
      if (delta.state.current === 'complete') finish();
      else if (delta.state.current === 'interrupted') finish(failure('backupDownload', delta.error?.current || 'Download interrupted'));
    };
    const listener = delta => { if (id === null) seen.push(delta); else check(delta); };
    downloads.onChanged.addListener(listener);
    timer = setTimeout(() => finish(failure('backupDownload', 'Download timed out')), timeout);
    downloads.download(options).then(started => { id = started; seen.forEach(check); }, finish);
  });
}

// `url` may be a blob URL (pages) or a data URL (workers without URL.createObjectURL).
export async function writeDownloadBackup({downloads, files, now = new Date(), keep = BACKUP_KEEP}) {
  const name = backupName(now);
  const text = exportDocument(files);
  const canBlob = typeof URL.createObjectURL === 'function';
  const url = canBlob ? URL.createObjectURL(new Blob([text], {type: 'application/json'}))
    : 'data:application/json;charset=utf-8,' + encodeURIComponent(text);
  try {
    await downloadAndWait(downloads, {url, filename: `${DOWNLOADS_DIR}/${name}`,
      conflictAction: 'overwrite', saveAs: false});
  } finally {
    if (canBlob) URL.revokeObjectURL(url);
  }
  const items = await downloads.search({filenameRegex: `[\\\\/]${DOWNLOADS_DIR}[\\\\/]raf-backup-\\d{4}-\\d{2}-\\d{2}\\.json$`});
  const base = item => item.filename.split(/[\\/]/).at(-1);
  const keepNames = new Set([...new Set(items.map(base))].filter(n => NAME.test(n)).sort().reverse().slice(0, Math.max(1, keep)));
  const removed = [];
  for (const item of items) {
    if (!NAME.test(base(item)) || keepNames.has(base(item))) continue;
    await downloads.removeFile?.(item.id).catch(() => {});
    await downloads.erase?.({id: item.id}).catch(() => {});
    removed.push(base(item));
  }
  return {name, removed};
}

// The library page and background worker share this lock, not a JS module instance.
const withBackupState = callback => navigator.locks.request('raf:folderBackup', callback);
const readState = async storage => (await storage.get(STATE_KEY))[STATE_KEY];

export function configureFolderBackup({storage, kind, setDir}) {
  return withBackupState(async () => {
    if (setDir) await setDir();
    await storage.set({[STATE_KEY]: {enabled: true, kind, generation: crypto.randomUUID(),
      enabledAt: new Date().toISOString(), last: null, error: null}});
  });
}

export function disableFolderBackup({storage, clearDir}) {
  return withBackupState(async () => {
    await storage.remove(STATE_KEY);
    await clearDir?.().catch(() => {});
  });
}

function recordOutcome(storage, started, fields) {
  return withBackupState(async () => {
    const current = await readState(storage);
    if (!current?.enabled || current.generation !== started.generation) return;
    // Older configurations do not have a generation until the next enable.
    if (current.kind !== started.kind || current.enabledAt !== started.enabledAt) return;
    await storage.set({[STATE_KEY]: {...current, ...fields}});
  });
}

// One writer per configuration: a slow earlier run must not replace a newer copy.
export async function runFolderBackup(options) {
  const state = await withBackupState(() => readState(options.storage));
  return navigator.locks.request(`raf:folderBackupRun:${state?.generation ?? ''}`, () => writeDueBackup(options));
}

// Runs one backup if due (or forced) without holding the state lock during file I/O.
async function writeDueBackup({storage, getDir, getDownloads, exportFiles, now = new Date(), force = false}) {
  let state;
  try {
    const target = await withBackupState(async () => {
      state = await readState(storage);
      if (!state?.enabled) return {skipped: 'off'};
      if (!force && !backupDue(state, now)) return {skipped: 'done'};
      return state.kind === 'downloads' ? {downloads: await getDownloads?.()} : {dir: await getDir()};
    });
    if (target.skipped) return target;
    let result;
    if (state.kind === 'downloads') {
      const {downloads} = target;
      if (!downloads) throw failure('backupPermission', 'The downloads permission is missing');
      result = await writeDownloadBackup({downloads, files: await exportFiles(), now});
    } else {
      const {dir} = target;
      if (!dir) throw failure('backupNoFolder', 'No backup folder is selected');
      if (await dir.queryPermission({mode: 'readwrite'}) !== 'granted')
        throw failure('backupPermission', 'The browser needs permission to write to the backup folder');
      result = await writeFolderBackup({dir, files: await exportFiles(), now});
    }
    await recordOutcome(storage, state, {last: now.toISOString(), name: result.name, error: null});
    return {written: result.name, removed: result.removed};
  } catch (error) {
    if (state?.enabled) await recordOutcome(storage, state,
      {error: error?.code || String(error?.message || error)}).catch(() => {});
    throw error;
  }
}
