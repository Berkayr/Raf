import { groupTabs, isBlank, matchesAllowlist, protectedReason, sameTabAddress } from './cleanup.js';

export const PLAN_SCHEMA = 'sekme-plan/1';
export const SNAPSHOT_SCHEMA = 'sekme-snapshot/1';
export const MAX_PLAN_BYTES = 256 * 1024;
export const MAX_PLAN_ACTIONS = 500;
export const MAX_TEXT_LENGTH = 300;
export const MAX_URL_LENGTH = 8192;

export const TAB_GROUP_COLORS = Object.freeze([
  'grey',
  'blue',
  'red',
  'yellow',
  'green',
  'pink',
  'purple',
  'cyan',
  'orange',
]);

const COLOR_SET = new Set(TAB_GROUP_COLORS);
const SECRET_PARAM_RE =
  /token|code|key|sig|signature|session|sid|auth|password|pass|secret|state|jwt/i;

const PREVIEW_TEXT_KEYS = ['reason', 'note', 'why'];
const TOP_KEYS = new Set(['schema', 'source', 'summary', 'actions', ...PREVIEW_TEXT_KEYS]);
const SINGLE_TAB_ACTION_KEYS = new Set(['type', 'tabId', 'url', ...PREVIEW_TEXT_KEYS]);
const GROUP_ACTION_KEYS = new Set(['type', 'title', 'color', 'collapsed', 'tabs', ...PREVIEW_TEXT_KEYS]);
const ORDER_ACTION_KEYS = new Set(['type', 'tabs', ...PREVIEW_TEXT_KEYS]);
const GROUP_TAB_KEYS = new Set(['tabId', 'url']);

function isPlainObject(val) {
  return val !== null && typeof val === 'object' && !Array.isArray(val);
}

function hasUnknownKeys(obj, allowed) {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) return key;
  }
  return null;
}

function isValidTabId(val) {
  return typeof val === 'number' && Number.isInteger(val) && Number.isSafeInteger(val) && val >= 0;
}

function redactQuery(query) {
  const params = new URLSearchParams(`?${query}`);
  if (![...params.keys()].some((key) => SECRET_PARAM_RE.test(key))) return query;

  return [...params].map(([key, value]) => {
    const secret = SECRET_PARAM_RE.test(key);
    const pair = new URLSearchParams([[key, secret ? '' : value]]).toString();
    return secret ? `${pair}…` : pair;
  }).join('&');
}

const OPAQUE_RE = /[a-z0-9_+-]{24,}/i;

function redactPath(path) {
  return path.split('/').map((segment) => {
    let decoded = segment;
    try {
      decoded = decodeURIComponent(segment);
    } catch {
      // Check the original segment if its escapes are malformed.
    }
    return OPAQUE_RE.test(decoded) || decoded === '…' ? '…' : segment;
  }).join('/');
}

function redactTitle(title) {
  return title
    .replace(/[\p{L}\p{N}_.!#$%&'*+/=?^`{|}~-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)*/gu, '…')
    .replace(/[a-z0-9_+-]{24,}|\d{6,}/gi, '…');
}

function hiddenDomains(settings) {
  return settings.hiddenDomains ?? settings.hideFromAi ?? [];
}

function referencesHiddenDomain(text, domains) {
  if (typeof text !== 'string' || !domains.length) return false;
  let decoded = text;
  try {
    decoded = decodeURIComponent(text);
  } catch {
    // The original string may still contain a valid address.
  }
  return [text, decoded].some((value) =>
    [...value.matchAll(/https?:\/\/[^/?#\s'"<>&,;]+/gi)].some(([url]) =>
      matchesAllowlist(url, domains)));
}

export function isHiddenTab(tab, settings = {}) {
  const domains = hiddenDomains(settings);
  return [tab.url, tab.pendingUrl].some((url) =>
    matchesAllowlist(url, domains) || referencesHiddenDomain(url, domains));
}

export function redactUrl(url) {
  if (typeof url !== 'string' || !url) return '';
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return '';
  }

  if (parsed.protocol === 'blob:' && /^https?:\/\//i.test(parsed.pathname)) {
    return 'blob:' + redactUrl(url.trim().slice(5));
  }

  parsed.username = '';
  parsed.password = '';

  const serialized = parsed.toString();
  const hashIndex = serialized.indexOf('#');
  const base = hashIndex < 0 ? serialized : serialized.slice(0, hashIndex);
  let hash = parsed.hash;
  if (hash.startsWith('#/') || hash.startsWith('#!')) {
    const queryIndex = hash.indexOf('?');
    const path = queryIndex < 0 ? hash : hash.slice(0, queryIndex);
    hash = hash.slice(0, 2) + redactPath(path.slice(2));
    if (queryIndex >= 0) hash += '?' + redactQuery(parsed.hash.slice(queryIndex + 1));
  } else {
    hash = '';
  }

  const queryIndex = base.indexOf('?');
  const pathEnd = queryIndex < 0 ? base.length : queryIndex;
  const prefix = base.slice(0, pathEnd - parsed.pathname.length);
  const path = prefix + redactPath(parsed.pathname);
  return path + (queryIndex < 0 ? '' : '?' + redactQuery(base.slice(queryIndex + 1))) + hash;
}

function canonicalizePlanUrl(url) {
  if (typeof url !== 'string' || !url) return '';
  try {
    return new URL(url).toString().replace(/%e2%80%a6/gi, '…');
  } catch {
    return url;
  }
}

// Returns the group to rename in place, or -1 when the whole action no longer is exactly one group.
export function wholeGroupId(actionTabs, previewTabs, validTabIds, freshTabs) {
  const ids = new Set(validTabIds);
  const members = freshTabs.filter((tab) => ids.has(tab.id));
  const current = members[0]?.groupId ?? -1;
  const before = new Map(previewTabs.map((tab) => [tab.id, tab.groupId]));
  const unchanged = current >= 0
    && ids.size === actionTabs.length
    && members.length === ids.size
    && members.every((tab) => tab.groupId === current && before.get(tab.id) === current
      && tab.windowId === members[0].windowId)
    && freshTabs.filter((tab) => tab.groupId === current).length === ids.size;
  return unchanged ? current : -1;
}

function formatLastAccessed(raw) {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    return new Date(raw).toISOString();
  }
  if (typeof raw === 'string' && raw) {
    const ts = Date.parse(raw);
    if (!Number.isNaN(ts)) return new Date(ts).toISOString();
  }
  return null;
}

export function snapshot(tabs = [], groups = [], settings = {}, context = {}, now = new Date()) {
  const updatedAt = now.toISOString();
  const groupTitles = groups instanceof Map ? groups : new Map(groups.map(({ id, title }) => [id, title]));
  const domains = hiddenDomains(settings);
  const hiddenGroupIds = new Set();
  const visibleTabs = [];
  const hiddenWindows = new Set();
  let hiddenCount = 0;
  for (const tab of Array.isArray(tabs) ? tabs : []) {
    if (!tab || typeof tab !== 'object' || tab.incognito) continue;
    if (isHiddenTab(tab, settings)) {
      hiddenCount += 1;
      hiddenWindows.add(tab.windowId);
      if (tab.groupId >= 0) hiddenGroupIds.add(tab.groupId);
    } else {
      visibleTabs.push(tab);
    }
  }
  const visiblePositions = new Map();
  if (hiddenCount > 0) {
    const nextIndex = new Map();
    const affectedTabs = visibleTabs.filter((tab) => hiddenWindows.has(tab.windowId));
    affectedTabs.sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
    for (const tab of affectedTabs) {
      const index = nextIndex.get(tab.windowId) ?? 0;
      visiblePositions.set(tab.id, index);
      nextIndex.set(tab.windowId, index + 1);
    }
  }
  const visibleIds = new Set(visibleTabs.map((tab) => tab.id));

  const grouped = groupTabs(visibleTabs, settings, context);
  const duplicateMap = new Map();
  for (const dup of grouped.duplicates) {
    for (const extra of dup.extras) {
      if (extra.id !== undefined && dup.keep?.id !== undefined) {
        duplicateMap.set(extra.id, dup.keep.id);
      }
    }
  }

  const outTabs = visibleTabs.map((tab) => {
    const groupId = hiddenGroupIds.has(tab.groupId) ? -1 : tab.groupId ?? -1;
    const groupTitle = groupId >= 0 ? groupTitles.get(groupId) || tab.groupTitle || null : null;
    const opener = isValidTabId(tab.openerTabId) && visibleIds.has(tab.openerTabId)
      ? tab.openerTabId
      : null;

    return {
      tabId: tab.id,
      windowId: tab.windowId ?? 0,
      index: visiblePositions.get(tab.id) ?? tab.index ?? 0,
      title: typeof tab.title === 'string' && !referencesHiddenDomain(tab.title, domains)
        ? redactTitle(tab.title) : '',
      url: snapshotUrl(tab),
      groupId,
      groupTitle: typeof groupTitle === 'string' && !referencesHiddenDomain(groupTitle, domains)
        ? redactTitle(groupTitle) : null,
      pinned: Boolean(tab.pinned),
      audible: Boolean(tab.audible),
      active: Boolean(tab.active),
      blank: isBlank(tab),
      duplicateOf: duplicateMap.get(tab.id) ?? null,
      protected: protectedReason(tab, settings, context),
      openerTabId: opener,
      lastAccessed: formatLastAccessed(tab.lastAccessed),
    };
  });

  return {
    schema: SNAPSHOT_SCHEMA,
    updatedAt,
    hiddenCount,
    tabs: outTabs,
  };
}

export function extractPlanJson(rawText) {
  if (typeof rawText !== 'string') return '';
  const trimmed = rawText.trim();
  // Chat models often wrap the plan in prose.
  const fences = [...trimmed.matchAll(/^```(?:json)?[ \t]*\r?\n([\s\S]*?)^```[ \t]*$/gim)];
  if (fences.length === 1) return fences[0][1].trim();
  if (fences.length > 1 || trimmed.startsWith('[')) return trimmed;

  let start = -1;
  let end = -1;
  let depth = 0;
  let inString = false;
  for (let i = 0; i < trimmed.length; i += 1) {
    const character = trimmed[i];
    if (inString) {
      if (character === '\\') i += 1;
      else if (character === '"') inString = false;
    } else if (character === '{') {
      if (depth === 0) {
        if (start >= 0) return trimmed;
        start = i;
      }
      depth += 1;
    } else if (depth > 0) {
      if (character === '"') inString = true;
      else if (character === '}' && --depth === 0) end = i + 1;
    } else if (character === '}') {
      return trimmed;
    }
  }
  if (end >= 0) return trimmed.slice(start, end);
  return trimmed;
}

function readPreviewText(obj, errors, prefix = '') {
  const text = {};
  for (const key of PREVIEW_TEXT_KEYS) {
    if (!Object.hasOwn(obj, key)) continue;
    const value = obj[key];
    if (typeof value !== 'string' || value.length > MAX_TEXT_LENGTH) {
      errors.push(`Invalid ${prefix}${key}`);
    } else {
      text[key] = value;
    }
  }
  return text;
}

export function validatePlan(obj) {
  const failure = (error) => ({ ok: false, plan: null, errors: [error] });
  if (typeof obj === 'string') {
    if (obj.length > MAX_PLAN_BYTES || new TextEncoder().encode(obj).length > MAX_PLAN_BYTES) {
      return failure('Plan exceeds 256 KB limit');
    }
    try {
      obj = JSON.parse(extractPlanJson(obj));
    } catch {
      return failure('Plan must be valid JSON');
    }
  }
  if (!isPlainObject(obj)) {
    return failure('Plan must be a JSON object');
  }

  let byteLength = 0;
  try {
    byteLength = new TextEncoder().encode(JSON.stringify(obj)).length;
  } catch {
    return failure('Plan cannot be serialized');
  }
  if (byteLength > MAX_PLAN_BYTES) {
    return failure('Plan exceeds 256 KB limit');
  }

  const errors = [];
  const badTop = hasUnknownKeys(obj, TOP_KEYS);
  if (badTop !== null) {
    errors.push(`Unknown field: ${badTop}`);
  }

  if (obj.schema !== PLAN_SCHEMA) {
    errors.push('Invalid or missing schema');
  }

  if (
    typeof obj.source !== 'string' ||
    obj.source.trim().length === 0 ||
    obj.source.length > MAX_TEXT_LENGTH
  ) {
    errors.push('Invalid source');
  }

  let summary = '';
  if (obj.summary !== undefined) {
    if (typeof obj.summary !== 'string' || obj.summary.length > MAX_TEXT_LENGTH) {
      errors.push('Invalid summary');
    } else {
      summary = obj.summary;
    }
  }

  const planText = readPreviewText(obj, errors);
  if (!Array.isArray(obj.actions)) {
    errors.push('actions must be an array');
  } else if (obj.actions.length > MAX_PLAN_ACTIONS) {
    errors.push('Too many actions (max 500)');
  }

  if (errors.length > 0) {
    return { ok: false, plan: null, errors };
  }

  const normalizedActions = [];

  for (let i = 0; i < obj.actions.length; i += 1) {
    const action = obj.actions[i];
    if (!isPlainObject(action)) {
      errors.push(`actions[${i}] must be an object`);
      continue;
    }

    const type = action.type === 'reorder' ? 'order' : action.type;
    const previewText = readPreviewText(action, errors, `actions[${i}].`);
    const reason = previewText.reason || previewText.note || previewText.why || '';
    if (type === 'close' || type === 'keep' || type === 'note') {
      const extra = hasUnknownKeys(action, SINGLE_TAB_ACTION_KEYS);
      if (extra !== null) {
        errors.push(`actions[${i}] has unknown field: ${extra}`);
        continue;
      }
      if (!isValidTabId(action.tabId)) {
        errors.push(`actions[${i}].tabId is invalid`);
      }
      if (typeof action.url !== 'string' || !action.url || action.url.length > MAX_URL_LENGTH) {
        errors.push(`actions[${i}].url is invalid`);
      }

      if (type === 'note' && reason.trim().length === 0) {
        errors.push(`actions[${i}].reason is required for note`);
      }

      if (errors.length === 0) {
        normalizedActions.push({
          type,
          tabId: action.tabId,
          url: action.url,
          ...previewText,
          reason: previewText.reason ?? '',
        });
      }
    } else if (type === 'group' || type === 'order') {
      const isGroup = type === 'group';
      const extra = hasUnknownKeys(action, isGroup ? GROUP_ACTION_KEYS : ORDER_ACTION_KEYS);
      if (extra !== null) {
        errors.push(`actions[${i}] has unknown field: ${extra}`);
        continue;
      }
      if (isGroup && (
        typeof action.title !== 'string' ||
        action.title.trim().length === 0 ||
        action.title.length > MAX_TEXT_LENGTH
      )) {
        errors.push(`actions[${i}].title is invalid`);
      }
      if (isGroup && !COLOR_SET.has(action.color)) {
        errors.push(`actions[${i}].color is invalid`);
      }
      if (isGroup && 'collapsed' in action && typeof action.collapsed !== 'boolean') {
        errors.push(`actions[${i}].collapsed must be boolean`);
      }
      if (
        !Array.isArray(action.tabs) ||
        action.tabs.length === 0 ||
        action.tabs.length > MAX_PLAN_ACTIONS
      ) {
        errors.push(`actions[${i}].tabs must be a non-empty array`);
        continue;
      }

      const normTabs = [];
      const seenIds = new Set();
      for (let j = 0; j < action.tabs.length; j += 1) {
        const entry = action.tabs[j];
        if (!isPlainObject(entry)) {
          errors.push(`actions[${i}].tabs[${j}] must be an object`);
          continue;
        }
        const badTabKey = hasUnknownKeys(entry, GROUP_TAB_KEYS);
        if (badTabKey !== null) {
          errors.push(`actions[${i}].tabs[${j}] has unknown field: ${badTabKey}`);
          continue;
        }
        if (!isValidTabId(entry.tabId)) {
          errors.push(`actions[${i}].tabs[${j}].tabId is invalid`);
        }
        if (typeof entry.url !== 'string' || !entry.url || entry.url.length > MAX_URL_LENGTH) {
          errors.push(`actions[${i}].tabs[${j}].url is invalid`);
        }
        if (!isGroup && seenIds.has(entry.tabId)) {
          errors.push(`actions[${i}].tabs[${j}].tabId is duplicated`);
        }
        seenIds.add(entry.tabId);
        if (errors.length === 0) {
          normTabs.push({ tabId: entry.tabId, url: entry.url });
        }
      }

      if (errors.length === 0) {
        normalizedActions.push({
          type,
          ...(isGroup ? { title: action.title, color: action.color } : {}),
          ...('collapsed' in action ? { collapsed: action.collapsed } : {}),
          tabs: normTabs,
          ...previewText,
          reason: previewText.reason ?? '',
        });
      }
    } else {
      errors.push(`actions[${i}] has unknown type`);
    }
  }

  if (errors.length > 0) {
    return { ok: false, plan: null, errors };
  }

  return {
    ok: true,
    plan: {
      schema: PLAN_SCHEMA,
      source: obj.source,
      summary,
      ...planText,
      actions: normalizedActions,
    },
    errors: [],
  };
}

function snapshotUrl(tab) {
  return redactUrl(tab.url || tab.pendingUrl || (isBlank(tab) ? 'about:blank' : ''));
}

function matchTab(tabId, expectedUrl, byId, settings) {
  const tab = byId.get(tabId);
  if (!tab) return { ok: false, reason: 'gone', tab: null };
  if (tab.incognito) return { ok: false, reason: 'incognito', tab };
  if (isHiddenTab(tab, settings)) return { ok: false, reason: 'hidden', tab };

  const tabRedacted = snapshotUrl(tab);
  const expectedCanonical = canonicalizePlanUrl(expectedUrl);
  if (tabRedacted !== expectedUrl && tabRedacted !== expectedCanonical) {
    return { ok: false, reason: 'changed', tab };
  }
  return { ok: true, reason: null, tab };
}

function previewTextForAction({ reason, note, why }) {
  return {
    reason: reason || note || why || '',
    ...(note === undefined ? {} : { note }),
    ...(why === undefined ? {} : { why }),
  };
}

export function resolvePlan(plan, tabs = [], settings = {}, context = {}) {
  const close = [];
  const group = [];
  const order = [];
  const note = [];
  const keep = [];
  const rejected = [];

  const actions = Array.isArray(plan?.actions) ? plan.actions : [];
  const byId = new Map();
  for (const tab of Array.isArray(tabs) ? tabs : []) {
    if (tab && tab.id !== undefined && tab.id !== null) {
      byId.set(tab.id, tab);
    }
  }

  const seenCloseIds = new Set();
  const retainedIds = new Set();
  for (const action of actions) {
    if (action?.type === 'keep') {
      retainedIds.add(action.tabId);
    } else if (action?.type === 'group' && Array.isArray(action.tabs)) {
      for (const item of action.tabs) retainedIds.add(item?.tabId);
    }
  }

  for (const [actionIndex, action] of actions.entries()) {
    if (!action || typeof action !== 'object') continue;

    if (action.type === 'close') {
      const matched = matchTab(action.tabId, action.url, byId, settings);
      if (!matched.ok) {
        rejected.push({ action, reason: matched.reason });
        continue;
      }
      const prot = protectedReason(matched.tab, settings, context);
      if (prot !== null) {
        rejected.push({ action, reason: prot });
        continue;
      }
      if (retainedIds.has(matched.tab.id)) {
        rejected.push({ action, reason: 'conflict' });
        continue;
      }
      if (seenCloseIds.has(matched.tab.id)) {
        continue;
      }
      seenCloseIds.add(matched.tab.id);
      close.push({
        tabId: matched.tab.id,
        url: action.url,
        ...previewTextForAction(action),
        tab: { ...matched.tab },
      });
    } else if (action.type === 'group') {
      const validGroupTabs = [];
      const seenInGroup = new Set();
      const matches = action.tabs.map((item) => ({
        item, matched: matchTab(item.tabId, item.url, byId, settings),
      }));
      const stale = matches.find(({ matched }) =>
        matched.reason === 'gone' || matched.reason === 'changed');
      if (stale) {
        rejected.push({ action, tabId: stale.item.tabId, reason: stale.matched.reason });
        continue;
      }

      for (const { item, matched } of matches) {
        if (!matched.ok) {
          rejected.push({ action, tabId: item.tabId, reason: matched.reason });
          continue;
        }
        if (matched.tab.pinned) {
          rejected.push({ action, reason: 'pinned' });
          continue;
        }
        const prot = protectedReason(matched.tab, settings, context);
        // Active, audible, and allowlisted tabs may be grouped; own/incognito/pinned cannot.
        if (prot === 'own' || prot === 'incognito' || prot === 'pinned') {
          rejected.push({ action, reason: prot });
          continue;
        }
        if (seenInGroup.has(matched.tab.id)) continue;
        seenInGroup.add(matched.tab.id);
        validGroupTabs.push({
          tabId: matched.tab.id,
          url: item.url,
          tab: { ...matched.tab },
        });
      }

      if (validGroupTabs.length > 0) {
        group.push({
          actionIndex,
          title: action.title,
          color: action.color,
          ...('collapsed' in action ? { collapsed: action.collapsed } : {}),
          ...previewTextForAction(action),
          tabs: validGroupTabs,
        });
      }
    } else if (action.type === 'order') {
      const entries = [];
      let reason = null;
      let tabId;
      for (const item of action.tabs) {
        const matched = matchTab(item.tabId, item.url, byId, settings);
        if (!matched.ok) {
          reason = matched.reason;
          tabId = item.tabId;
          break;
        }
        entries.push({ tabId: item.tabId, url: item.url, tab: matched.tab });
      }
      if (!reason) reason = orderRejection(entries.map((entry) => entry.tab), settings, context);
      if (reason) rejected.push({ action, tabId, reason });
      else order.push({ actionIndex, tabs: entries, ...previewTextForAction(action) });
    } else if (action.type === 'note') {
      const matched = matchTab(action.tabId, action.url, byId, settings);
      if (!matched.ok) {
        rejected.push({ action, reason: matched.reason });
        continue;
      }
      const prot = protectedReason(matched.tab, settings, context);
      if (prot === 'own') {
        rejected.push({ action, reason: 'own' });
        continue;
      }
      note.push({
        actionIndex,
        tabId: matched.tab.id,
        url: action.url,
        ...previewTextForAction(action),
        tab: { ...matched.tab },
      });
    } else if (action.type === 'keep') {
      const matched = matchTab(action.tabId, action.url, byId, settings);
      if (!matched.ok) {
        rejected.push({ action, reason: matched.reason });
        continue;
      }
      keep.push({
        tabId: matched.tab.id,
        url: action.url,
        ...previewTextForAction(action),
        tab: { ...matched.tab },
      });
    }
  }

  return { close, group, order, note, keep, rejected };
}

function orderRejection(tabs, settings, context) {
  const first = tabs[0];
  for (const tab of tabs) {
    if (tab.pinned) return 'pinned';
    if (protectedReason(tab, settings, context) === 'own') return 'own';
    if (tab.windowId !== first.windowId) return 'differentWindow';
    if ((tab.groupId ?? -1) !== (first.groupId ?? -1)) return 'differentGroup';
  }
  return null;
}

export function resolveOrderMove(wanted, tabs, settings, context) {
  const byId = new Map(tabs.map((tab) => [tab.id, tab]));
  const current = wanted.tabs.map(({ tabId }) => byId.get(tabId));
  if (current.some((tab, index) => {
    const previous = wanted.tabs[index].tab;
    return !sameTabAddress(previous, tab) || tab.windowId !== previous.windowId
      || tab.incognito || isHiddenTab(tab, settings);
  }) || orderRejection(current, settings, context)) return null;

  const index = Math.min(...current.map((tab) => tab.index));
  return { tabIds: current.map((tab) => tab.id), index };
}
