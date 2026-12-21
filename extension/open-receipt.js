// Receipt for bulk opening from the library.
// Each saved row ends in one state: a new tab, an already open tab that was reused,
// skipped (address cannot be reopened), unconfirmed (the browser did not return a tab)
// or untried (a later group that was not reached after a failure).
// A fully successful open has no receipt, so the current view stays as it is.

import {t} from './i18n.js';

const STATES = ['created', 'existing', 'skipped', 'unconfirmed', 'untried'];
const KEYS = {created:'openReceiptNew', existing:'openReceiptExisting', skipped:'openReceiptSkipped',
  unconfirmed:'openReceiptUnconfirmed', untried:'openReceiptUntried'};

export function createReceipt() {
  const rows = [];
  let writeFailed = false, kept;
  return {
    add(groupId, tab, state) {
      if (!STATES.includes(state)) throw Error('unknown receipt state');
      rows.push({groupId, tabId: tab?.id || '', state});
    },
    writeFailed(error) { writeFailed = true; kept = error?.keptGroup; },
    result() { return {...summarize(rows, writeFailed), kept}; },
  };
}

export function summarize(rows, writeFailed = false) {
  const counts = Object.fromEntries(STATES.map(state => [state, 0]));
  for (const row of rows) counts[row.state]++;
  // Rows still waiting in the library: only these are offered under "Show in Raf".
  // Rows from a group whose write failed are excluded: their tabs are already open.
  const left = new Map();
  for (const row of rows) {
    if (!['skipped', 'unconfirmed', 'untried'].includes(row.state) || !row.tabId) continue;
    if (!left.has(row.groupId)) left.set(row.groupId, new Set());
    left.get(row.groupId).add(row.tabId);
  }
  const exception = writeFailed || counts.skipped + counts.unconfirmed + counts.untried > 0;
  return {counts, writeFailed, exception, left};
}

export function receiptText(receipt) {
  const parts = STATES.filter(state => receipt.counts[state]).map(state => t(KEYS[state], receipt.counts[state]));
  const line = parts.join(' · ');
  return receipt.writeFailed ? [t(receipt.kept ? 'openReceiptKept' : 'openReceiptWriteFailed'), line].filter(Boolean).join(' ') : line;
}

// Record what the browser did with each row of a group: a started call without a tab is unconfirmed,
// a row that was never started is untried.
function addAttempts(receipt, item, attempts) {
  item.tabs.forEach((tab, index) => {
    const attempt = attempts[index];
    const state = !attempt ? 'untried' : attempt.result?.id == null ? 'unconfirmed' :
      attempt.reused ? 'existing' : 'created';
    receipt.add(item.group.id, tab, state);
  });
}

// Open groups in order. `openGroup(item, attempts)` fills attempts[index] = {result, reused} as each row
// starts; `record(item, opened)` writes the library. Single opens keep throwing as before; bulk opens stop
// at the first browser refusal or write failure, keep what already finished and mark later groups untried.
// Nothing is retried and no group moves to trash after a failed write.
export async function runGroups(prepared, {openGroup, record, single = false}, receipt) {
  const all = [];
  let stopped = false;
  for (const item of prepared) {
    if (stopped) {
      for (const tab of item.tabs) receipt.add(item.group.id, tab, 'untried');
      continue;
    }
    const attempts = new Array(item.tabs.length);
    let opened;
    try {
      opened = await openGroup(item, attempts);
    } catch (error) {
      if (single) throw error;
      addAttempts(receipt, item, attempts);
      stopped = true;
      continue;
    }
    addAttempts(receipt, item, attempts);
    all.push(...opened);
    try {
      await record(item, opened);
    } catch (error) {
      if (single) throw error;
      receipt.writeFailed(error);
      stopped = true;
    }
  }
  return all;
}

// Second write of a full open: the group already has its new history and now goes to the trash. The reply can be lost
// after the move, so only the same version of the group in the trash counts as moved. A group that is still in the
// library is reported as error.keptGroup, so that the move alone can be repeated without opening the tabs again.
export async function trashOpened(id, summary, ask) {
  try {
    await ask({op: 'move_to_trash', id, expected_summary: summary});
  } catch (error) {
    const trash = await ask({op: 'list_trash'}).catch(() => null);
    if (trash?.groups.some(entry => entry.id === id && entry.summary === summary)) return;
    const saved = await ask({op: 'read_many', ids: [id]}).catch(() => null);
    if (saved?.documents?.[id]) error.keptGroup = {id, summary};
    throw error;
  }
}

// Keep only rows that are still in the current library, matched by group and tab id (never by address).
export function stillSaved(left, docs) {
  const found = new Map();
  for (const [groupId, tabIds] of left) {
    const tabs = docs.get(groupId)?.tabs || [];
    const ids = new Set(tabs.filter(tab => tab.id && tabIds.has(tab.id)).map(tab => tab.id));
    if (ids.size) found.set(groupId, ids);
  }
  return found;
}
