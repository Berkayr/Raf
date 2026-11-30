import {FILE_LIMIT, externalImportFiles} from './local-store.js';
import {t} from './i18n.js';
import {isHiddenTab} from './plan.js';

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

export function prepareImport(value) {
  if (!value.trim()) throw Error(t('errNothingToImport'));
  if (!/^[{\[]/.test(value.trimStart())) return {op: 'import_onetab', text: value};

  let data;
  try { data = JSON.parse(value); } catch { throw Error(t('errNothingToImport')); }
  if (data?.format === 'raf-export') {
    if (data.version !== 1 || !data.files || typeof data.files !== 'object' || Array.isArray(data.files))
      throw Error(t('invalidRafExport'));
    return {op: 'import_library', files: data.files};
  }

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

const markdownText = value => value.replace(/\r\n?|\n/g, ' ').replace(/[\\`*_\[\]<>!&~]/g, '\\$&');
const markdownAddress = value => value
  .replace(/[\u0000-\u0020\u007f]/g, char => encodeURIComponent(char))
  .replace(/[\\()<>]/g, '\\$&').replace(/&(?=#?\w+;)/g, '\\&');

export function markdownLinks(tabs) {
  return tabs.map(({title, url}) => `- [${markdownText(title || url)}](${markdownAddress(url)})`).join('\n');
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
        !isHiddenTab({url: tab.original_url, pendingUrl: tab.title}, {hiddenDomains}));
      if (visible.length !== tabs.length || isHiddenTab({url: name}, {hiddenDomains})) name = '';
      tabs = visible;
    }
    const clean = value => String(value || '').replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').replace(/\s+/g, ' ').trim();
    const lines = tabs.map(({title, url}) => {
      let address = String(url || '');
      try {
        const parsed = new URL(address); parsed.hash = '';
        for (const key of [...parsed.searchParams.keys()])
          if (/^(utm_.*|fbclid|gclid)$/i.test(key)) parsed.searchParams.delete(key);
        address = parsed.href;
      } catch { address = address.split('#')[0]; }
      const label = clean(title);
      const heading = label && label !== url ? label : clean(address);
      return `- ${heading.slice(0, 120)}${heading.length > 120 ? '…' : ''} — ${address}`;
    });
    return `${name ? `# ${clean(name)} (${tabs.length} tabs)\n` : `(${tabs.length} tabs)\n`}${lines.join('\n')}`;
  }}
};
