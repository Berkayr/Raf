import { protectedReason } from './cleanup.js';
import { isHiddenTab } from './plan.js';
import { savedUrl } from './saved-url.js';

export const SAFE_NEW_TAB_URL = /^(?:chrome|brave):\/\/newtab\/?$/i;
const isBlankAddress = url => url === 'about:blank' || SAFE_NEW_TAB_URL.test(url);
const SENSITIVE_CLOSE_URL = /login|signin|checkout|pay|auth|account|password|billing|bank|verify|otp|2fa|giris|odeme|sepet|kart|sifre|dogrula|cart|signup|register|sso|mfa|3ds/i;
const TEN_MINUTES_MS = 10 * 60 * 1000;
// Loaded duplicates must be idle for a full day before automatic closure.
const DUPLICATE_IDLE_MS = 24 * 60 * 60 * 1000;

function inactiveFor(tab, now, duration) {
  return Number.isFinite(tab.lastAccessed) && tab.lastAccessed > 0
    && now - tab.lastAccessed >= duration;
}

function isPlaywrightTab(tab, groups) {
  return Number.isInteger(tab.groupId) && tab.groupId >= 0
    && groups.get(tab.groupId)?.title?.startsWith('Playwright ·');
}

export function safeCloseReason(tab, tabs, groups, now, settings = {}, context = {}, {
  pristineBlank = false, sessions = false,
} = {}) {
  if (!tab || tab.active || tab.pinned || tab.audible || tab.incognito || tab.pendingUrl
    || tab.status === 'loading' || isHiddenTab(tab, settings)
    || protectedReason(tab, settings, context)) return null;
  if (!tabs.some((other) => other.id !== tab.id && other.windowId === tab.windowId)) return null;

  const url = tab.url ?? '';
  let decodedUrl = url;
  try {
    decodedUrl = decodeURIComponent(url);
  } catch {
    return null;
  }
  // Chrome has no general unsaved-form API. Honor the flag if supplied.
  if (/^chrome-extension:/i.test(url) || tab.unsaved || SENSITIVE_CLOSE_URL.test(decodedUrl)) return null;
  if (url === 'about:blank') {
    const title = tab.title ?? '';
    return pristineBlank && tab.openerTabId == null && (title === '' || title === url) ? 'safe: blank' : null;
  }
  if (SAFE_NEW_TAB_URL.test(url)) return pristineBlank ? 'safe: blank' : null;
  const isData = /^data:/i.test(url);
  if (!isData && !savedUrl(url)) return null;
  const isPlaywrightGroup = isPlaywrightTab(tab, groups);
  if (isPlaywrightGroup && !isData) return null;
  if (isData && (!isPlaywrightGroup || !inactiveFor(tab, now, TEN_MINUTES_MS)
    || !tabs.some((other) => other.id !== tab.id && other.id === tab.openerTabId
      && other.windowId === tab.windowId && other.groupId === tab.groupId))) return null;

  const copies = tabs.filter((other) => other.id !== tab.id && !other.incognito
    && other.url === url && !isPlaywrightTab(other, groups) && !isHiddenTab(other, settings));
  if (!copies.length) return isData ? 'safe: agent' : null;
  if (tab.discarded === true) {
    if (!sessions || !inactiveFor(tab, now, TEN_MINUTES_MS)) return null;
  } else if (isPlaywrightGroup || !inactiveFor(tab, now, DUPLICATE_IDLE_MS)) return null;

  // A tie or missing timestamp cannot identify a unique survivor.
  const newerCopy = Number.isFinite(tab.lastAccessed) && tab.lastAccessed > 0
    && copies.some((other) => !other.pendingUrl && other.status !== 'loading'
      && Number.isFinite(other.lastAccessed) && other.lastAccessed <= now && other.lastAccessed > tab.lastAccessed);
  return newerCopy ? 'safe: duplicate' : null;
}

function visitedOtherUrl({ url, pendingUrl }) {
  return [url, pendingUrl].some((address) => address && !isBlankAddress(address));
}

export function createPristineBlankTracker(ids = []) {
  const pristine = new Set(ids);
  // Tabs Raf itself brought back with Undo; they are never "untouched" junk again.
  const excluded = new Set();

  return {
    created(tab) {
      if (excluded.has(tab.id) || tab.openerTabId != null || visitedOtherUrl(tab) || tab.active)
        return pristine.delete(tab.id);
      if (pristine.has(tab.id)) return false;
      pristine.add(tab.id);
      return true;
    },
    updated(id, change, tab) {
      return (visitedOtherUrl(change) || visitedOtherUrl(tab)) && pristine.delete(id);
    },
    removed(id) {
      return pristine.delete(id);
    },
    exclude(id) {
      excluded.add(id);
      return pristine.delete(id);
    },
    isPristine(id) {
      return pristine.has(id);
    },
    ids() {
      return [...pristine];
    },
  };
}
