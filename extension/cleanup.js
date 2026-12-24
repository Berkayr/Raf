export const DEFAULT_ALLOWLIST = Object.freeze([
  'web.telegram.org',
  'web.whatsapp.com',
]);

const BLANK_URLS = new Set([
  'about:blank',
  'about:newtab',
  'edge://newtab',
  'vivaldi://newtab',
  'chrome://newtab',
  'brave://newtab',
  'chrome://new-tab-page',
]);

export function normalizeUrl(url) {
  if (typeof url !== 'string' || !url) return url;
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return url;
  }

  for (const key of [...parsed.searchParams.keys()]) {
    const lower = key.toLowerCase();
    if (lower.startsWith('utm_') || lower === 'fbclid' || lower === 'gclid') {
      parsed.searchParams.delete(key);
    }
  }
  if ([...parsed.searchParams.keys()].length === 0) {
    parsed.search = '';
  }

  const keepSpaHash = parsed.hash.startsWith('#/') || parsed.hash.startsWith('#!');
  if (!keepSpaHash) {
    parsed.hash = '';
  } else if (parsed.hash.length > 2) {
    parsed.hash = parsed.hash.replace(/\/+$/, '');
  }

  if (parsed.pathname) {
    parsed.pathname = parsed.pathname.replace(/\/+$/, '');
  }

  let out = parsed.toString();
  if (
    (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
    parsed.pathname === '/' &&
    !parsed.search &&
    !parsed.hash &&
    out.endsWith('/')
  ) {
    out = out.slice(0, -1);
  }
  return out;
}

export function isBlank(tab) {
  if (!tab || typeof tab !== 'object') return false;
  const pending = typeof tab.pendingUrl === 'string' ? tab.pendingUrl.trim() : '';
  if (pending) return false;
  const raw = typeof tab.url === 'string' ? tab.url.trim() : '';
  if (!raw) return true;
  const normalized = raw.toLowerCase().replace(/\/+$/, '');
  return BLANK_URLS.has(normalized);
}

export function normalizeDomain(input) {
  if (typeof input !== 'string') return null;
  let candidate = input.trim().toLowerCase();
  if (!candidate) return null;

  if (candidate.includes('://')) {
    try {
      const parsed = new URL(candidate);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
      candidate = parsed.hostname.toLowerCase();
    } catch {
      return null;
    }
  }

  candidate = candidate.replace(/^\.+|\.+$/g, '');
  if (!candidate || candidate.includes('/') || candidate.includes(':') || candidate.includes(' ')) {
    return null;
  }
  if (candidate === 'localhost') return candidate;
  if (!candidate.includes('.') || candidate.includes('..')) return null;

  const labels = candidate.split('.');
  const valid = labels.every(
    (label) =>
      label.length > 0 &&
      label.length <= 63 &&
      /^[a-z0-9-]+$/.test(label) &&
      !label.startsWith('-') &&
      !label.endsWith('-'),
  );
  return valid ? candidate : null;
}

export function matchesAllowlist(url, entries) {
  if (typeof url !== 'string' || !url || !Array.isArray(entries) || entries.length === 0) {
    return false;
  }
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return false;
  }
  const host = parsed.hostname.toLowerCase().replace(/\.+$/, '');
  if (!host) return false;

  for (const rawEntry of entries) {
    if (typeof rawEntry !== 'string') continue;
    const entry = rawEntry.trim().toLowerCase().replace(/^\.+|\.+$/g, '');
    if (!entry || entry.includes('/') || entry.includes(':') || entry.includes(' ')) continue;
    if (host === entry || host.endsWith(`.${entry}`)) {
      return true;
    }
  }
  return false;
}

function isOwnTab(tab, { ownTabId, ownUrl }) {
  if (ownTabId != null && tab.id === ownTabId) return true;
  const extensionOrigin = /^(?:chrome|moz|safari-web)-extension:\/\/[^/?#]+/.exec(ownUrl)?.[0];
  return [tab.url, tab.pendingUrl].some((url) => {
    if (!url) return false;
    if (extensionOrigin) return url.startsWith(extensionOrigin + '/');
    return /^(?:chrome|moz|safari-web)-extension:\/\/[^/]+\/library\.html(?:[?#]|$)/.test(url);
  });
}

export function protectedReason(tab, settings = {}, context = {}) {
  if (!tab || typeof tab !== 'object') return null;
  if (isOwnTab(tab, context)) return 'own';
  if (tab.incognito) return 'incognito';
  if (tab.pinned) return 'pinned';
  if (tab.audible) return 'audible';
  if (tab.active) return 'active';

  const allowlist = Array.isArray(settings?.allowlist) ? settings.allowlist : DEFAULT_ALLOWLIST;
  if (matchesAllowlist(tab.url, allowlist) || matchesAllowlist(tab.pendingUrl, allowlist)) {
    return 'allowlist';
  }
  return null;
}

function extractDomainGroup(tab) {
  const rawUrl = tab?.url || tab?.pendingUrl || '';
  if (!rawUrl) return null;
  try {
    const parsed = new URL(rawUrl);
    if ((parsed.protocol === 'http:' || parsed.protocol === 'https:') && parsed.hostname) {
      return parsed.hostname.toLowerCase();
    }
  } catch {
    // Non-parseable internal URLs fall under browser group.
  }
  return null;
}

function compareKeepCandidate(a, b, settings, context) {
  const aProtected = protectedReason(a, settings, context) !== null ? 1 : 0;
  const bProtected = protectedReason(b, settings, context) !== null ? 1 : 0;
  if (aProtected !== bProtected) return bProtected - aProtected;

  const aLast = Number(a.lastAccessed) || 0;
  const bLast = Number(b.lastAccessed) || 0;
  if (aLast !== bLast) return bLast - aLast;

  const aId = a.id ?? Number.POSITIVE_INFINITY;
  const bId = b.id ?? Number.POSITIVE_INFINITY;
  return aId - bId;
}

export function groupTabs(tabs = [], settings = {}, context = {}) {
  const blank = [];
  const dupBuckets = new Map();
  const domainBuckets = new Map();

  for (const tab of tabs) {
    if (!tab) continue;
    if (isBlank(tab)) {
      blank.push(tab);
      continue;
    }

    const rawUrl = tab.url || tab.pendingUrl || '';
    const normKey = normalizeUrl(rawUrl);
    if (normKey) {
      if (!dupBuckets.has(normKey)) dupBuckets.set(normKey, []);
      dupBuckets.get(normKey).push(tab);
    }

    const domain = extractDomainGroup(tab);
    if (!domainBuckets.has(domain)) domainBuckets.set(domain, []);
    domainBuckets.get(domain).push(tab);
  }

  const duplicates = [];
  for (const [key, bucket] of dupBuckets.entries()) {
    if (bucket.length < 2) continue;
    const ranked = [...bucket].sort((a, b) => compareKeepCandidate(a, b, settings, context));
    const keep = ranked[0];
    const extras = bucket.filter((tab) => tab !== keep);
    duplicates.push({ key, keep, extras });
  }
  duplicates.sort((a, b) => b.extras.length - a.extras.length || a.key.localeCompare(b.key));

  const domains = [...domainBuckets.entries()].map(([domain, domainTabs]) => ({
    domain,
    tabs: domainTabs,
  }));
  domains.sort((a, b) => {
    if (b.tabs.length !== a.tabs.length) return b.tabs.length - a.tabs.length;
    if (a.domain === null) return 1;
    if (b.domain === null) return -1;
    return a.domain.localeCompare(b.domain);
  });

  return { blank, duplicates, domains };
}

export function planClose(selectedIds = [], tabs = [], settings = {}, context = {}) {
  const uniqueIds = [...new Set(selectedIds)];
  const byId = new Map();
  for (const tab of tabs) {
    if (tab && tab.id !== undefined) {
      byId.set(tab.id, tab);
    }
  }

  const close = [];
  const skipped = [];
  const missingIds = [];

  for (const id of uniqueIds) {
    const tab = byId.get(id);
    if (!tab) {
      missingIds.push(id);
      continue;
    }
    const reason = protectedReason(tab, settings, context);
    if (reason) {
      skipped.push({ tab: { ...tab }, reason });
    } else {
      close.push({ ...tab });
    }
  }

  return { close, skipped, missingIds };
}

export function sameTabAddress(previous, current) {
  return Boolean(previous && current && (previous.url || '') === (current.url || '')
    && (previous.pendingUrl || '') === (current.pendingUrl || ''));
}

export function recheck(plan, freshTabs = [], settings = {}, context = {}) {
  const plannedClose = Array.isArray(plan?.close) ? plan.close : [];
  const skipped = Array.isArray(plan?.skipped) ? [...plan.skipped] : [];
  const close = [];

  const freshById = new Map();
  for (const tab of freshTabs) {
    if (tab && tab.id !== undefined) {
      freshById.set(tab.id, tab);
    }
  }

  for (const plannedTab of plannedClose) {
    const freshTab = freshById.get(plannedTab.id);
    if (!freshTab) {
      skipped.push({ tab: plannedTab, reason: 'gone' });
      continue;
    }

    if (!sameTabAddress(plannedTab, freshTab)) {
      skipped.push({ tab: { ...freshTab }, reason: 'changed' });
      continue;
    }

    const reason = protectedReason(freshTab, settings, context);
    if (reason) {
      skipped.push({ tab: { ...freshTab }, reason });
      continue;
    }

    close.push({ ...freshTab });
  }

  return { close, skipped };
}
