import {FILE_LIMIT, externalImportFiles} from './local-store.js';
import {t, tp} from './i18n.js';
import {isArcSidebar, readArcSidebar, readBookmarkHtml, readLinkCsv} from './link-files.js';
import {isHiddenTab, redactTitle, redactUrl} from './plan.js';
import {savedUrl} from './saved-url.js';

const list = value => Array.isArray(value) ? value : [];
const firstList = (...values) => values.find(value => list(value).length) ?? [];
const firstText = (...values) => values.find(value => typeof value === 'string' && value.trim());
const createdDate = item => date(item.added, item.createdAt, item.created_at, item.created,
  item.dateCreated, item.savedAt, item.date, item.timestamp);

function date(...values) {
  for (const value of values) {
    let time;
    if (typeof value === 'number') time = value < 1e11 ? value * 1000 : value;
    else if (typeof value === 'string' && /^\d{4}-\d\d-\d\d/.test(value)) {
      const iso = value.trim().replace(' ', 'T');
      time = Date.parse(/^\d{4}-\d\d-\d\dT[\d:.]+$/.test(iso) ? iso + 'Z' : iso);
    }
    if (Number.isFinite(time) && time >= -62_135_596_800_000 && time < 253_402_300_800_000)
      return new Date(time).toISOString();
  }
}

function sessionTabs(group) {
  const tabs = item => firstList(item?.tabs, item?.links, item?.items);
  return firstList(group.windows, group.folders, tabs(group)).flatMap(item =>
    firstText(item?.url) ? [item] : tabs(item));
}

// Tab Session Manager exports a JSON array of sessions: {name, date, tag, windows: {windowId: {tabId: tab}},
// windowsInfo, tabsNumber, sessionStartTime, tabGroups?: [{id, windowId, title, color, collapsed}]}.
// Detection mirrors the extension's own import check (src/options/components/ImportSessionsComponent.js).
const TSM_KEYS = ['windows', 'tabsNumber', 'name', 'date', 'tag', 'sessionStartTime'];
const isTabSessionManager = data => Array.isArray(data) && data.length > 0 && data.every(session =>
  session && typeof session === 'object' && !Array.isArray(session) && TSM_KEYS.every(key => key in session) &&
  session.windows && typeof session.windows === 'object');

function tsmTabs(session, source, nextOrder) {
  const groups = new Map(list(session.tabGroups).filter(group => group && typeof group === 'object')
    .map(group => [`${group.windowId}:${group.id}`, group]));
  const added = createdDate(session);
  return Object.entries(session.windows).flatMap(([windowId, window], index) =>
    Object.values(window && typeof window === 'object' ? window : {})
      .filter(tab => tab && typeof tab === 'object').sort((a, b) => (a.index ?? 0) - (b.index ?? 0))
      .flatMap(tab => {
        const url = firstText(tab.url)?.trim();
        if (!url) return [];
        const group = tab.groupId > 0 ? groups.get(`${tab.windowId ?? windowId}:${tab.groupId}`) : null;
        const order = nextOrder();
        return [{url, title: firstText(tab.title) || url, added, source, source_order: order,
          source_order_source: source, source_window: index, ...(tab.pinned ? {pinned: true} : {}),
          ...(group ? {tab_group: {name: String(group.title ?? ''), color: firstText(group.color) || 'grey',
            collapsed: group.collapsed === true}} : {})}];
      }));
}

function prepareTabSessionManager(sessions, value) {
  if (value.length > FILE_LIMIT || new TextEncoder().encode(value).length > FILE_LIMIT)
    throw Error(t('errImportFileLimit'));
  const source = 'tsm-import';
  let sourceOrder = 0;
  const normalized = sessions.map(session => {
    const created = date(session.date);
    const label = firstText(session.name)?.trim() ||
      `Tab Session Manager${created ? ' ' + created.slice(0, 10) : ''}`;
    return {name: label, tabs: tsmTabs(session, source, () => sourceOrder++), created,
      updated: date(session.lastEditedTime)};
  }).filter(group => group.tabs.length);
  if (!normalized.length) throw Error(t('errNothingToImport'));
  return {op: 'import_external', files: externalImportFiles(normalized, source, 'Tab Session Manager',
    t('errImportFileLimit')), group_count: normalized.length, tab_count: sourceOrder,
    skipped: t('importSkippedTsm')};
}

const LINKS_PER_GROUP = 500;

function prepareLinks(folders, source, fallbackName, notice = '') {
  let sourceOrder = 0, invalid = 0;
  const groups = folders.flatMap(({name, tabs}) => {
    const links = tabs.flatMap(({url, title, added, note, tags}) => {
      if (!savedUrl(url, true)) {
        invalid++;
        return [];
      }
      return [{url, title: title || url, added: date(added), source, source_order: sourceOrder++,
        source_order_source: source, ...(note && {note}), ...(tags.length && {tags})}];
    });
    return Array.from({length: Math.ceil(links.length / LINKS_PER_GROUP)}, (_, part) => ({
      name: (name || fallbackName) + (part ? ` (${part + 1})` : ''),
      tabs: links.slice(part * LINKS_PER_GROUP, (part + 1) * LINKS_PER_GROUP)}));
  });
  if (!groups.length) throw Error(t('errNothingToImport'));
  return {op: 'import_external', files: externalImportFiles(groups, source, fallbackName, t('errImportFileLimit')),
    group_count: groups.length, tab_count: sourceOrder, skipped: [invalid && tp('nInvalid', invalid), notice].filter(Boolean).join('. ')};
}

export function prepareImport(value) {
  value = value.replace(/^\uFEFF/, '');
  if (!value.trim()) throw Error(t('errNothingToImport'));
  if (/^\s*</.test(value)) return prepareLinks(readBookmarkHtml(value), 'bookmarks-file', t('bookmarks'));
  if (!/^[{\[]/.test(value.trimStart())) {
    const links = readLinkCsv(value);
    return links ? prepareLinks(links, 'csv-import', t('importSection')) : {op: 'import_onetab', text: value};
  }

  let data;
  try { data = JSON.parse(value); } catch { throw Error(t('errNothingToImport')); }
  if (data?.format === 'raf-export') {
    if (data.version !== 1 || !data.files || typeof data.files !== 'object' || Array.isArray(data.files))
      throw Error(t('invalidRafExport'));
    return {op: 'import_library', files: data.files};
  }

  if (isArcSidebar(data)) return prepareLinks(readArcSidebar(data), 'arc-import', 'Arc', t('importSkippedArc'));
  if (isTabSessionManager(data)) return prepareTabSessionManager(data, value);

  const toby = Array.isArray(data?.lists);
  const groups = toby ? data.lists : firstList(data?.collections, data?.sessions);
  if (!groups.length) throw Error(t('errNothingToImport'));
  if (value.length > FILE_LIMIT || new TextEncoder().encode(value).length > FILE_LIMIT)
    throw Error(t('errImportFileLimit'));
  const source = toby ? 'toby-import' : 'session-buddy-import';
  let sourceOrder = 0;
  const normalized = groups.filter(group => group && typeof group === 'object').map(group => {
    const tabs = (toby ? list(group.cards) : sessionTabs(group)).flatMap(tab => {
      const url = firstText(tab?.url)?.trim();
      if (!url) return [];
      const title = (toby ? firstText(tab.customTitle, tab.title) : firstText(tab.title, tab.name)) || url;
      return [{url, title, added: createdDate(tab), source, source_order: sourceOrder++, source_order_source: source}];
    });
    return {name: firstText(group.name, group.title), tabs, created: createdDate(group),
      updated: date(group.updatedAt, group.updated_at, group.updated, group.modifiedAt, group.modified)};
  }).filter(group => group.tabs.length);
  if (!normalized.length) throw Error(t('errNothingToImport'));
  const fallbackName = t('unnamedGroup', toby ? 'Toby' : 'Session Buddy');
  return {op: 'import_external', files: externalImportFiles(normalized, source, fallbackName, t('errImportFileLimit')),
    group_count: normalized.length, tab_count: sourceOrder};
}

const markdownText = value => value.replace(/\r\n?|\n/g, ' ').replace(/[\\`*_\[\]<>!&~#]/g, '\\$&');
const markdownAddress = value => value
  .replace(/[\u0000-\u0020\u007f]/g, char => encodeURIComponent(char))
  .replace(/[\\()<>]/g, '\\$&').replace(/&(?=#?\w+;)/g, '\\&');

function markdownLinks(tabs, name) {
  const links = tabs.map(({title, url}) => {
    const label = markdownText(title || url);
    const address = savedUrl(url, true);
    return address ? `- [${label}](${markdownAddress(address)})` : `- ${label}`;
  }).join('\n');
  return name === undefined ? links : `# ${markdownText(name)}\n\n${links}`;
}

function csvCell(value) {
  const safe = /^[=+\-@]/.test(value) ? "'" + value : value;
  return /[",\r\n]/.test(safe) ? '"' + safe.replace(/"/g, '""') + '"' : safe;
}

export const groupExportFormats = {
  markdown: {extension: 'md', type: 'text/markdown', content: markdownLinks},
  csv: {extension: 'csv', type: 'text/csv', content: tabs => [
    'title,url', ...tabs.map(({title, url}) => [title || url, url].map(csvCell).join(','))
  ].join('\r\n')},
  text: {extension: 'txt', type: 'text/plain', content: tabs => tabs.map(({url}) => url).join('\n')},
  ai: {extension: 'txt', type: 'text/plain', content: (tabs, name, hiddenDomains = []) => {
    if (hiddenDomains.length) {
      const visible = tabs.filter(tab => !isHiddenTab(tab, {hiddenDomains}) &&
        !isHiddenTab({url: tab.blocked_url, pendingUrl: tab.blocked_original_url}, {hiddenDomains}) &&
        !isHiddenTab({url: tab.original_url, pendingUrl: tab.title}, {hiddenDomains}));
      if (visible.length !== tabs.length || isHiddenTab({url: name}, {hiddenDomains})) name = '';
      tabs = visible;
    }
    const clean = value => String(value || '').replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').replace(/\s+/g, ' ').trim();
    const lines = tabs.map(({title, url}) => {
      const address = redactUrl(url);
      const label = title && title !== url ? clean(redactTitle(title, url)) : '';
      const heading = label || address;
      return `- ${heading.slice(0, 120)}${heading.length > 120 ? '…' : ''} — ${address}`;
    });
    return `${name ? `# ${clean(redactTitle(name))} (${tabs.length} tabs)\n` : `(${tabs.length} tabs)\n`}${lines.join('\n')}`;
  }}
};
