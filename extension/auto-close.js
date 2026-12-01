import { protectedReason } from './cleanup.js';
import { isHiddenTab } from './plan.js';

const SAFE_NEW_TAB_URL = /^(?:chrome|brave):\/\/newtab\/?$/i;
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
  pristineBlank = false,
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
  if (SAFE_NEW_TAB_URL.test(url)) return 'safe: blank';
  if (!url) return null;
  const isData = /^data:/i.test(url);
  const isPlaywrightGroup = isPlaywrightTab(tab, groups);
  if (isPlaywrightGroup && !isData) return null;
  if (isData && (!isPlaywrightGroup || !inactiveFor(tab, now, TEN_MINUTES_MS)
    || !tabs.some((other) => other.id !== tab.id && other.id === tab.openerTabId
      && other.windowId === tab.windowId && other.groupId === tab.groupId))) return null;

  const copies = tabs.filter((other) => other.id !== tab.id && !other.incognito
    && other.url === url && !isPlaywrightTab(other, groups) && !isHiddenTab(other, settings));
  if (!copies.length) return isData ? 'safe: agent' : null;
  if (tab.discarded !== true && (isPlaywrightGroup || !inactiveFor(tab, now, DUPLICATE_IDLE_MS))) return null;

  // A tie or missing timestamp cannot identify a unique survivor.
  const newerCopy = Number.isFinite(tab.lastAccessed) && tab.lastAccessed > 0
    && copies.some((other) => !other.pendingUrl && other.status !== 'loading'
      && Number.isFinite(other.lastAccessed) && other.lastAccessed > tab.lastAccessed);
  return newerCopy ? 'safe: duplicate' : null;
}

function visitedOtherUrl({ url, pendingUrl }) {
  return [url, pendingUrl].some((address) => address && address !== 'about:blank');
}

export function createPristineBlankTracker() {
  const createdTabs = new Map();

  return {
    created(tab) {
      createdTabs.set(tab.id, {
        openerTabId: tab.openerTabId,
        visitedOtherUrl: visitedOtherUrl(tab),
      });
    },
    updated(id, change, tab) {
      const creation = createdTabs.get(id);
      if (creation && (visitedOtherUrl(change) || visitedOtherUrl(tab))) creation.visitedOtherUrl = true;
    },
    removed(id) {
      createdTabs.delete(id);
    },
    isPristine(id) {
      const creation = createdTabs.get(id);
      return Boolean(creation && creation.openerTabId == null && !creation.visitedOtherUrl);
    },
  };
}
