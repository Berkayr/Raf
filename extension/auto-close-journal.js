import {savedUrl} from './saved-url.js';
import {SAFE_NEW_TAB_URL} from './auto-close.js';
import {isFirefox} from './platform.js';

export const autoCloseSetting = 'autoCloseJunk';
export const sessionsPermission = {permissions: ['sessions']};
const journalKey = 'rafAutoCloseJournal';
const retentionMs = 24 * 60 * 60 * 1000;

function unexpired(history) {
  const cutoff = Date.now() - retentionMs;
  return history.filter(batch => Number.isFinite(batch.createdAt) && batch.createdAt >= cutoff);
}

export function canReopenAutomaticallyClosed(url) {
  // Firefox rejects data: URLs passed to tabs.create.
  return Boolean(savedUrl(url) || url === 'about:blank' || SAFE_NEW_TAB_URL.test(url)
    || (!isFirefox && /^data:/i.test(url)));
}

export function createAutoCloseJournal({api, sessionToken, isLiveWindow, listWindows, reopened = () => {}}) {
  const local = api.storage.local;
  const read = async () => unexpired((await local.get(journalKey))[journalKey] ?? []);
  const write = journal => local.set({[journalKey]: unexpired(journal)});
  const getTab = id => api.tabs.get(id).catch(() => null);
  const recent = () => api.sessions?.getRecentlyClosed({maxResults: 25}).catch(() => []);
  const hasSessions = () => api.sessions && api.permissions.contains(sessionsPermission).catch(() => false);
  const warn = error => console.warn('Raf automatic tab closure:', error.message);

  async function close(candidates, recheck) {
    const removed = new Set();
    if (!candidates.length) return removed;
    const history = await read();
    const batch = {id: crypto.randomUUID(), epoch: await sessionToken(), createdAt: Date.now(), tabs: []};
    const sessions = await hasSessions();
    const persist = () => write(batch.tabs.length ? [...history.slice(-19), batch] : history);

    for (const {id, windowId, index, url} of candidates) {
      const before = sessions ? await recent() : [];
      const entry = {id, windowId, index, url, pending: true};
      batch.tabs.push(entry);
      try {
        await persist();
      } catch (error) {
        warn(error);
        break;
      }
      let attempted = false;
      try {
        if (await recheck(entry)) {
          attempted = true;
          await api.tabs.remove(id);
        }
      } catch (error) {
        warn(error);
      }
      if (!attempted || await getTab(id)) {
        batch.tabs.pop();
      } else {
        removed.add(id);
        delete entry.pending;
        if (sessions) {
          const previous = new Set(before.map(item => item.tab?.sessionId));
          const matches = (await recent()).filter(({tab}) =>
            tab?.sessionId && tab.url === url && !previous.has(tab.sessionId));
          if (matches.length === 1) entry.sessionId = matches[0].tab.sessionId;
        }
      }
      try {
        await persist();
      } catch (error) {
        warn(error);
        break;
      }
    }
    return removed;
  }

  async function undoable(batch, epoch) {
    if (batch.epoch !== epoch) return batch.tabs;
    const present = await Promise.all(batch.tabs.map(tab => tab.pending ? getTab(tab.id) : null));
    return batch.tabs.filter((_, index) => !present[index]);
  }

  async function status() {
    const history = await read();
    if (!history.length) return null;
    const epoch = await sessionToken();
    for (const batch of history.reverse()) {
      const tabs = await undoable(batch, epoch);
      if (tabs.length) return {id: batch.id, count: tabs.length,
        unverified: batch.epoch !== epoch && tabs.some(tab => tab.pending)};
    }
    return null;
  }

  async function normalWindow(id) {
    if (!Number.isInteger(id) || isLiveWindow(id)) return null;
    const window = await api.windows.get(id).catch(() => null);
    return window && !window.incognito && (!window.type || window.type === 'normal') ? window : null;
  }

  async function reopen(tab, window, sessionId) {
    const address = SAFE_NEW_TAB_URL.test(tab.url) ? {} : {url: tab.url};
    if (!window) {
      const created = await api.windows.create({...address, focused: false});
      for (const opened of created.tabs ?? []) reopened(opened.id);
      return created.id;
    }
    const restored = sessionId && await api.sessions.restore(sessionId).catch(() => null);
    if (restored?.tab) {
      reopened(restored.tab.id);
      await api.tabs.move(restored.tab.id, {windowId: window.id, index: tab.index}).catch(warn);
    } else {
      const created = await api.tabs.create({...address, windowId: window.id, index: tab.index, active: false});
      if (created?.id != null) reopened(created.id);
    }
    return window.id;
  }

  async function restorableSession(tab, original, sessions) {
    if (!sessions || !original || !tab.sessionId) return null;
    const focused = await api.windows.getLastFocused?.().catch(() => null);
    if (!focused || focused.incognito || (focused.type && focused.type !== 'normal') ||
      isLiveWindow(focused.id)) return null;
    return tab.sessionId;
  }

  async function undo(id) {
    const history = await read();
    const batch = history.find(batch => batch.id === id);
    if (!batch) return {restored: 0, alreadyOpen: 0, failed: 0, journal: await status()};

    const epoch = await sessionToken();
    const targets = batch.reopenedIn?.epoch === epoch ? batch.reopenedIn.windows : {};
    const tabs = await undoable(batch, epoch);
    const sessions = batch.epoch === epoch && await hasSessions();
    batch.tabs = tabs.slice();
    let restored = 0;
    let alreadyOpen = 0;
    let failed = 0;
    for (const tab of tabs.sort((a, b) => a.windowId - b.windowId || a.index - b.index)) {
      try {
        const addressIsOpen = (await listWindows()).some(window =>
          window.tabs.some(open => (open.pendingUrl || open.url) === tab.url));
        if (addressIsOpen) {
          alreadyOpen++;
        } else {
          const original = batch.epoch === epoch && await normalWindow(tab.windowId);
          const window = original || await normalWindow(targets[tab.windowId]);
          const windowId = await reopen(tab, window, await restorableSession(tab, original, sessions));
          if (!original) targets[tab.windowId] = windowId;
          restored++;
        }
      } catch (error) {
        warn(error);
        failed++;
        continue;
      }
      batch.tabs = batch.tabs.filter(item => item !== tab);
      batch.reopenedIn = {epoch, windows: targets};
      await write(history.filter(item => item.tabs.length));
    }
    return {restored, alreadyOpen, failed, journal: await status()};
  }

  async function dismiss(id) {
    await write((await read()).filter(batch => batch.id !== id));
    return status();
  }

  // Withdrawn consent or deleted data turns the feature off as well, so it never comes back on
  // silently: the journal, the setting and the optional sessions permission all go.
  async function turnOff() {
    await local.remove([journalKey, autoCloseSetting]);
    await api.permissions.remove?.(sessionsPermission).catch(warn);
  }

  return {close, hasSessions, status, undo, dismiss, clear: () => local.remove(journalKey), turnOff};
}
