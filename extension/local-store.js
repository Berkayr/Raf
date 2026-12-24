import {migrateOpeningSettings} from './settings-migration.js';
import {casefold,searchTerms,tabMatcher} from './search-matching.js';

const SCHEMA = 'raf/v2';
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const ID = /^[0-9A-HJKMNP-TV-Z]{26}$/;
const LINK = /^- \[((?:\\.|[^\]\\])*)\]\((?:<([^>]*)>|([^)]*))\)(.*)$/u;
const LINE_BREAK = /[\r\n\v\f\x1c-\x1e\x85\u2028\u2029]/gu;
const COMMENT = ['tags', 'color', 'priority', 'kind', 'duration', 'status', 'ai_note',
  'cleanup_reason', 'cleanup_source', 'cleanup_rejected'];
const SUMMARY = ('name revision folder starred locked archived task quick_list created updated note ' +
  'live_window live_session snooze_until snooze_repeat imported name_source color priority tags topic part status ' +
  'due_date ai ai_locked ai_note special').split(' ');
const CRITICAL = new Set(['import_onetab', 'import_library', 'merge', 'empty_trash', 'organize',
  'cleanup_by_rules', 'delete_empty_groups', 'restore_trash_tab']);
const HOST_WRITES = new Set(['accept_suggestion', 'reject_suggestion', 'resolve_conflict',
  'undo_organize', 'ai_mode']);
const DAY = 86_400_000;
export const FILE_LIMIT = 10 * 1024 * 1024;
const LIBRARY_LIMIT = 100 * 1024 * 1024;
const RESPONSE_LIMIT = 900_000;
const FOLDER_SYNC_SOURCES = 'folder-sync-sources';
const encoder = new TextEncoder();
const defaults = {
  clean_tracking: false, excluded_domains: [], duplicates: 'allow', duplicate_title: 'keep',
  autosave_minutes: 15, autosave_count: 50, autosave_days: 14, rules: [], open_limit: 100,
  show_tab_date: true, confirm_open: true, open_confirmation_threshold: 8, open_target: 'current',
  discard_tabs: true, open_in_background: true, open_batch_size: 5, trash_retention: '30',
  open_library_after_save: false, show_legacy_marks: false, color_meanings: {}, ai_mode: 'free',
  cleanup_rules: [], include_pinned: false
};

const fail = message => { throw new Error(message); };
const object = value => value != null && [Object.prototype, null].includes(Object.getPrototypeOf(value)) &&
  typeof value === 'object';
const plainLine = value => String(value).replace(LINE_BREAK, ' ');
const json = value => JSON.stringify(value).replace(/[\x85\u2028\u2029]/gu,
  char => '\\u' + char.charCodeAt(0).toString(16).padStart(4, '0'));
const bytes = text => encoder.encode(text).length;
const cmp = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const lex = (a, b) => cmp(a.file, b.file);
const slug = name => String(name).toLowerCase().replace(/[^a-z0-9]+/g, '-')
  .replace(/^-|-$/g, '').slice(0, 40) || 'group';
const month = date => date.slice(0, 7);
const part = (file, prefix) => file.slice(prefix.length + 1);
const fieldObject = (fields, keys) => Object.fromEntries(keys.map(key => [key, fields[key] ?? null]));
const extras = body => body.split('\n').filter(line =>
  line.trim() && !line.startsWith('# ') && !LINK.test(line) && !line.startsWith('  - meta: ')).join('\n');
function trashBody({body}) {
  const lines = body.split('\n');
  const first = lines.findIndex(line => line.trim());
  const heading = lines[first]?.startsWith('# ') ? lines.splice(first, 1)[0] : undefined;
  const extra = lines.filter(line => !LINK.test(line) && !line.startsWith('  - meta: '))
    .join('\n').replace(/^\n+|\n+$/gu, '');
  return {heading, extra};
}
const withoutFixed = ({id, schema, revision, ...fields}) => fields;
const normalizedScheme = url => url.replace(/^[\x00-\x20]+|[\t\r\n]/g, '');
const unsafe = url => /^(?:javascript|data|vbscript):/i.test(normalizedScheme(url));
const host = url => /^([\w+.-]+:)?\/\//.test(url) ? (address(url)?.hostname || '') : '';
const address = value => typeof value === 'string' && URL.canParse(value.startsWith('//') ? 'https:' + value : value)
  ? new URL(value.startsWith('//') ? 'https:' + value : value) : null;
const dateValue = value => typeof value === 'string' && value ? Date.parse(value) : NaN;
function epoch(value) {
  // The helper treats timeline dates without an explicit offset as UTC.
  const naive = typeof value === 'string' && /^\d{4}-\d\d-\d\d[T ]\d\d:\d\d(?::\d\d(?:[.,]\d+)?)?$/u.test(value);
  return (dateValue(naive ? value.replace(',', '.') + 'Z' : value) || 0) / 1000;
}
const tabTime = (tab, group) => epoch(tab.added || tab.imported || group.imported);
const secureKey = key => key !== '__proto__' && key !== 'constructor';
const headerKey = key => secureKey(key) && /^[^\s:#][^:\r\n\v\f\x1c-\x1e\x85\u2028\u2029]*$/u.test(key) &&
  key === key.trim();

function checkData(value) {
  const visit = [{value, depth: 0}];
  while (visit.length) {
    const {value: item, depth} = visit.pop();
    if (item === null || ['string', 'boolean', 'undefined'].includes(typeof item) ||
        (typeof item === 'number' && Number.isFinite(item))) continue;
    if (depth > 100 || (!Array.isArray(item) && !object(item))) fail('Invalid data');
    for (const key of Object.keys(item)) {
      if (!secureKey(key)) fail('Unsafe object key');
      visit.push({value: item[key], depth: depth + 1});
    }
  }
}

function localDate(date) {
  const offset = -date.getTimezoneOffset();
  const pad = number => String(number).padStart(2, '0');
  const time = new Date(date.getTime() + offset * 60_000).toISOString().slice(0, 19);
  return time + (offset < 0 ? '-' : '+') + pad(Math.floor(Math.abs(offset) / 60)) + ':' + pad(Math.abs(offset) % 60);
}

function idGenerator(clock) {
  let last = 0n;
  return () => {
    let value = BigInt(Math.max(0, clock().getTime()));
    for (const byte of crypto.getRandomValues(new Uint8Array(10))) value = (value << 8n) | BigInt(byte);
    last = value > last ? value : last + 1n;
    return Array.from({length: 26}, (_, index) =>
      ALPHABET[Number((last >> BigInt((25 - index) * 5)) & 31n)]).join('');
  };
}

function safeTab(tab) {
  const original = typeof tab.original_url === 'string' && unsafe(tab.original_url)
    ? {original_url: null, blocked_original_url: tab.original_url} : {};
  if (unsafe(tab.url))
    return {...tab, ...original, title: tab.title || tab.url, blocked_url: tab.url, url: 'about:invalid'};
  const result = {...tab, ...original};
  if (result.url !== 'about:invalid') delete result.blocked_url;
  return result;
}

function parseMarkdown(source) {
  const text = source.replace(/\r\n/g, '\n');
  if (/[\r\v\f\x1c-\x1e\x85\u2028\u2029]/u.test(text)) fail('Invalid Markdown line break');
  const end = text.indexOf('\n---\n', 4);
  if (!text.startsWith('---\n') || end < 0) fail('Invalid Markdown header');
  const fields = {};
  for (const line of text.slice(4, end).split('\n')) {
    if (!line || /^\s|^#/u.test(line)) continue;
    const colon = line.indexOf(':');
    const key = line.slice(0, colon).trim();
    if (colon < 0 || !headerKey(key) || Object.hasOwn(fields, key)) fail('Invalid Markdown header field');
    fields[key] = JSON.parse(line.slice(colon + 1));
  }
  checkData(fields);
  if (fields.schema !== SCHEMA || !validId(fields.id) || !Number.isSafeInteger(fields.revision) ||
      fields.revision < 1 || typeof fields.name !== 'string') fail('Invalid raf/v2 fields');
  const body = text.slice(end + 5);
  const tabs = [];
  let previous;
  for (const line of body.split('\n')) {
    if (line.startsWith('  - meta: ')) {
      if (!previous) fail('Unexpected tab metadata');
      const details = JSON.parse(line.slice(10));
      checkData(details);
      if (!object(details) || ['id', 'title', 'url', 'raw'].some(key => Object.hasOwn(details, key)))
        fail('Invalid tab metadata');
      Object.assign(previous, details);
      previous = undefined;
      continue;
    }
    const match = LINK.exec(line);
    if (!match) {
      if (line.startsWith('- [')) fail('Invalid Markdown tab link');
      previous = undefined;
      continue;
    }
    const tab = {id: null, title: match[1].replace(/\\([\[\]\\])/g, '$1'),
      url: match[2] ?? match[3], note: '', added: null, raw: line};
    const comment = /^\s*<!-- (.*) -->\s*$/u.exec(match[4]);
    if (comment) readComment(tab, comment[1]);
    tabs.push(tab);
    previous = tab;
  }
  return {fields, tabs, body};
}

function readComment(tab, comment) {
  for (const [, key, token] of comment.matchAll(/(?:^|\s)([\w]+)=("(?:\\.|[^"\\])*"|[^\s>]+)/gu)) {
    if (!secureKey(key)) fail('Unsafe object key');
    if (key === 'id' && ID.test(token)) tab.id = token;
    if (key === 'note') tab.note = JSON.parse(token);
    if (key === 'added') tab.added = token;
    if (!COMMENT.includes(key)) continue;
    const decode = value => decodeURIComponent(value);
    if (key === 'tags') tab.tags = token.split(',').map(decode);
    else if (key === 'cleanup_rejected') tab[key] = token === 'true';
    else if (key === 'priority' || key === 'duration') {
      const value = decode(token);
      const number = Number(value);
      if (!/^[+-]?\d+$/u.test(value) || !Number.isSafeInteger(number)) fail('Invalid numeric tab metadata');
      tab[key] = number;
    } else tab[key] = decode(token);
  }
}

function renderTab(input, uid) {
  if (!object(input) || (input.url != null && typeof input.url !== 'string'))
    fail('Invalid tab');
  const tab = safeTab({...input, url: input.url || ''});
  const title = plainLine(tab.title || tab.url).replace(/[\[\]\\]/g, '\\$&');
  const url = tab.url.replace(LINE_BREAK, char => encodeURIComponent(char)).replaceAll('>', '%3E');
  if (tab.id && !validId(tab.id)) fail('Invalid tab id');
  const tokens = ['id=' + (tab.id || uid())];
  if (tab.note) tokens.push('note=' + json(plainLine(tab.note))
    .replace(/[=<>]/g, char => '\\u00' + char.charCodeAt(0).toString(16)));
  const quote = value => encodeURIComponent(value).replace(/[!'()*]/g,
    char => '%' + char.charCodeAt(0).toString(16).toUpperCase());
  for (const key of COMMENT) {
    const value = tab[key];
    if (value == null || value === '' || (Array.isArray(value) && !value.length)) continue;
    tokens.push(key + '=' + (key === 'tags' ? value.map(quote).join(',') : quote(value)));
  }
  const detailKeys = [...new Set(['added', 'imported', 'source', 'last_opened', 'open_count', 'source_window',
    'tab_group', 'system', 'original_url', 'snooze_until', 'cleanup_date', 'cleanup_description', ...Object.keys(tab)])];
  const details = Object.fromEntries(detailKeys.filter(key =>
    tab[key] != null && !['id', 'title', 'url', 'note', 'raw', 'valid', ...COMMENT].includes(key))
    .map(key => [key, tab[key]]));
  const line = `- [${title}](<${url}>) <!-- ${tokens.join(' ')} -->`;
  return Object.keys(details).length ? [line, '  - meta: ' + json(details)] : [line];
}

function header(fields) {
  const lines = Object.entries(fields).filter(([, value]) => value !== undefined)
    .map(([key, value]) => headerField(key, value));
  return ['---', ...lines, '---', ''].join('\n');
}

function updateHeader(text, updates) {
  const end = text.indexOf('\n---\n', 4);
  const pending = new Map(Object.entries(updates));
  const lines = text.slice(4, end).split('\n').map(line => {
    if (/^\s|^#/u.test(line)) return line;
    const key = line.slice(0, line.indexOf(':')).trim();
    if (!pending.has(key)) return line;
    const value = pending.get(key);
    pending.delete(key);
    return headerField(key, value);
  });
  return ['---', ...lines, ...Array.from(pending, ([key, value]) => headerField(key, value)), '---', ''].join('\n');
}

function headerField(key, value) {
  if (!headerKey(key)) fail('Invalid Markdown header field');
  return key + ': ' + json(value);
}

function renderBody(fields, tabs, extra, uid, heading = '# ' + plainLine(fields.name)) {
  const lines = ['', heading, '', ...tabs.flatMap(tab => renderTab(tab, uid))];
  if (extra) {
    const body = extra.replace(/\r\n/g, '\n').replace(/\n+$/u, '');
    if (body.split('\n').some(line => /^- \[|^  - meta: /u.test(line))) fail('Invalid extra Markdown body');
    lines.push('', body);
  }
  return lines.join('\n') + '\n';
}

export async function sha256(text) {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(text)));
  return Array.from(hash, byte => byte.toString(16).padStart(2, '0')).join('');
}

async function makeRecord(file, text, expectedCount) {
  const doc = parseMarkdown(text);
  if (expectedCount !== undefined && doc.tabs.length !== expectedCount) fail('Tab count dropped unexpectedly');
  if (bytes(text) > FILE_LIMIT) fail('File exceeds 10 MB');
  return {file, ...doc, text, summary: await sha256(text)};
}

function summarize(record) {
  const {fields, tabs, file, summary, trashed_at} = record;
  let order = null, newest = tabs.length ? -Infinity : 0, source = null, last = '';
  for (const tab of tabs) {
    if (Number.isInteger(tab.source_order)) order = order === null ? tab.source_order : Math.min(order, tab.source_order);
    newest = Math.max(newest, tabTime(tab, fields));
    source ||= tab.source_order_source || null;
    if (tab.last_opened > last) last = tab.last_opened;
  }
  return {id: fields.id, file, summary, tab_count: tabs.length, ...fieldObject(fields, SUMMARY),
    newest_tab: newest, newest_source_order: order, newest_source: source, last_opened: last,
    description: fields.summary ?? null, ...(trashed_at === undefined ? {} : {trashed_at})};
}

function timeList(groups, folderNames, request, error) {
  const {sort = 'newest', page = 0} = request;
  const filter = request.filter ?? {};
  if (!['newest', 'oldest'].includes(sort)) error('sort_invalid');
  if (!Number.isInteger(page) || page < 0) error('page_invalid');
  if (!object(filter)) error('filter_invalid');
  if (filter.groups != null && (!Array.isArray(filter.groups) || filter.groups.some(id => typeof id !== 'string')))
    error('group_filter_invalid');
  const allowed = filter.groups && new Set(filter.groups);
  const site = String(filter.site || '').toLowerCase().replace(/^[. ]+|[. ]+$/g, '');
  const rows = [], batch = new Map();
  const duplicateAddresses = filter.duplicates_only ? new Map() : null;
  if (duplicateAddresses) {
    for (const {tabs} of groups) for (const tab of tabs) {
      const address = tab.blocked_url ?? tab.url;
      if (address) duplicateAddresses.set(address, (duplicateAddresses.get(address) || 0) + 1);
    }
  }
  const matches = tabMatcher(filter.query, filter);
  for (const {fields: f, tabs, summary} of groups) {
    if (allowed && !allowed.has(f.id)) continue;
    const seenIds = new Set(), duplicateIds = new Set();
    for (const {id} of tabs) {
      if (seenIds.has(id)) duplicateIds.add(id);
      seenIds.add(id);
    }
    const group = {name: f.name, note: f.note, folder: f.folder, folderName: folderNames.get(f.folder)};
    for (const [position, tab] of tabs.entries()) {
      if (duplicateAddresses && !(duplicateAddresses.get(tab.blocked_url ?? tab.url) > 1)) continue;
      const domain = host(tab.url);
      if (site && domain !== site && !(filter.subdomains && domain.endsWith('.' + site))) continue;
      if (filter.with_notes && !f.note && !tab.note) continue;
      if (!matches(tab, group)) continue;
      const stamp = tabTime(tab, f);
      const key = tab.source_order_source || null;
      const ordered = Number.isInteger(tab.source_order);
      if (!tab.added && key && ordered) batch.set(key, Math.min(batch.get(key) ?? stamp, stamp));
      rows.push({stamp, position, order: tab.added ? 0 : ordered ? tab.source_order : 2 ** 31,
        row: {id: tab.id, group: f.id, group_name: f.name, folder: f.folder ?? null,
          group_color: f.color ?? null, ...fieldObject(tab, ['title', 'url', 'added', 'source_order',
            'source_order_source', 'note', 'color']), imported: tab.imported || f.imported || null,
          tags: tab.tags || [], ...(!tab.id || duplicateIds.has(tab.id)
            ? {tab_position: position, group_summary: summary} : {})}});
    }
  }
  const stamp = ({row, stamp}) => (!row.added && Number.isInteger(row.source_order)
    ? batch.get(row.source_order_source) : undefined) ?? stamp;
  rows.sort((a, b) => stamp(b) - stamp(a) || a.order - b.order ||
    cmp(b.row.group, a.row.group) || a.position - b.position);
  if (sort === 'oldest') rows.reverse();
  return {rows: rows.slice(page * 200, (page + 1) * 200).map(item => item.row),
    total: rows.length, next_page: (page + 1) * 200 < rows.length ? page + 1 : null,
    ...(duplicateAddresses && {duplicates_only: true}),
    ...(searchTerms(filter.query) && {operators: true})};
}

function statistics(groups, folders, current, label) {
  const folderMap = new Map(folders.map(item => [item.id, item]));
  const folderLabel = id => {
    if (!id) return label('no_folder', 'No folder');
    const parts = [], seen = new Set();
    while (id && !seen.has(id)) {
      seen.add(id);
      const folder = folderMap.get(id);
      parts.unshift(folder?.name ?? id);
      id = folder?.parent;
    }
    return parts.join(' / ');
  };
  const sites = new Map(), openedSites = new Map(), addresses = new Map(), folderCounts = new Map();
  const count = (map, key, n = 1) => map.set(key, (map.get(key) || 0) + n);
  const descending = map => [...map].sort((a, b) => b[1] - a[1] || cmp(a[0], b[0]));
  const folderIds = {}, savedDates = [], openedDates = [], mostOpened = [], recentOpened = [], upcoming = [];
  let neverOpened = 0, stale90 = 0, undated = 0, thisWeek = 0, reminders = 0, tabs = 0;
  const reminder = (title, when) => {
    if (dateValue(when) > current) {
      reminders++;
      upcoming.push({title, when});
    }
  };
  for (const {fields: f, tabs: items} of groups) {
    const folder = folderLabel(f.folder);
    count(folderCounts, folder);
    Object.defineProperty(folderIds, folder, {value: f.folder ?? null, enumerable: true, configurable: true});
    reminder(f.name, f.snooze_until);
    for (const tab of items) {
      tabs++;
      const url = tab.url || '';
      count(addresses, tab.blocked_url ?? url);
      const site = host(url) || (url.startsWith('file:')
        ? label('local_file', '(local file)') : label('other_site', '(other)'));
      count(sites, site);
      count(openedSites, site, Math.trunc(Number(tab.open_count)) || 0);
      const added = dateValue(tab.added);
      if (added) {
        savedDates.push(added);
        if (added >= current - 7 * DAY) thisWeek++;
      } else undated++;
      const opened = dateValue(tab.last_opened);
      if (opened) {
        openedDates.push(opened);
        recentOpened.push(tab);
        if (opened < current - 90 * DAY) stale90++;
      } else neverOpened++;
      if (tab.open_count) mostOpened.push(tab);
      reminder(tab.title || url, tab.snooze_until);
    }
  }
  return {groups: groups.length, tabs, siteCount: sites.size,
    duplicateAddresses: [...addresses.values()].filter(n => n > 1).length,
    neverOpened, stale90, undated, thisWeek, reminders,
    upcoming: upcoming.sort((a, b) => cmp(a.when, b.when)).slice(0, 5),
    sites: descending(sites), openedSites: descending(openedSites), folders: descending(folderCounts), folderIds,
    mostOpened: mostOpened.sort((a, b) => b.open_count - a.open_count).slice(0, 10),
    recentOpened: recentOpened.sort((a, b) => cmp(b.last_opened, a.last_opened)).slice(0, 5),
    savedDates, openedDates, starred: groups.filter(g => g.fields.starred).length,
    tasks: groups.filter(g => g.fields.task).length, archived: groups.filter(g => g.fields.archived).length};
}

export const GROUP_FILE = /^groups\/([0-9A-HJKMNP-TV-Z]{26})--[\p{L}\p{N}_-]+\.md$/u;
export const FOLDER_JSON_FILE = /^folders\/([0-9A-HJKMNP-TV-Z]{26})\.json$/u;
export const FOLDER_FILE = /^folders\/([0-9A-HJKMNP-TV-Z]{26})\.(?:json|md)$/u;
const validId = value => typeof value === 'string' && ID.test(value);
const groupFile = (id, name) => `groups/${id}--${slug(name)}.md`;
const entries = (data, prefix) => Object.entries(data).filter(([key]) => key.startsWith(prefix + ':'));
const values = (data, prefix) => entries(data, prefix).map(([, value]) => value);
const countTabs = data => values(data, 'group').reduce((count, item) => count + item.tabs.length, 0);
const backupEntry = ({records, ...item}) => item;
const fileCount = data => Object.keys(data).filter(key => key !== FOLDER_SYNC_SOURCES).length +
  entries(data, 'trash').length;
const snapshots = data => values(data, 'backup').sort((a, b) => cmp(b.file, a.file));
const document = ({fields, tabs, body, text, summary}) => ({fields, tabs, body, text, summary});
const minutePrefix = date => date.slice(0, 19).replaceAll(':', '-');

const ENGLISH = {
  batch_too_large: 'The batch response exceeds the 1 MB limit',
  duplicate_refused: 'Duplicate address found; no tab was closed',
  filter_invalid: 'Invalid filter',
  fixed_field: 'Fixed fields cannot be changed',
  folder_cycle: 'Folder cycle',
  folder_invalid: 'Invalid folder',
  folder_not_empty: 'The folder is not empty',
  group_filter_invalid: 'Invalid group filter',
  group_id_invalid: 'Invalid group id',
  group_too_large: 'The group exceeds the 1 MB limit',
  import_date_invalid: 'Invalid import date',
  last_save_invalid: 'Invalid last-save record',
  locked_no_move: 'Tabs cannot be moved out of a locked group',
  merge_locked: 'A locked group cannot be merged',
  merge_needs_two: 'Select at least two groups',
  not_cleanup_group: 'Not a cleanup group',
  page_invalid: 'Invalid page',
  parent_folder_missing: 'Parent folder not found',
  plan_needs_ops: 'The plan must contain an operations list',
  read_max_30: 'At most 30 groups can be read at once',
  revision_conflict: 'Revision conflict',
  setting_invalid: 'Invalid setting',
  sort_invalid: 'Invalid sort order',
  startup_too_large: 'The startup response exceeds the 1 MB limit',
  tab_order_mismatch: 'The tab order ids do not match',
  tab_count_dropped: 'The tab count dropped unexpectedly; the operation was rolled back',
  tab_not_found: 'Tab not found',
  time_page_too_large: 'The time page exceeds the 1 MB limit',
  unknown_operation: 'Unknown operation'
};
const UI_LABELS = {no_folder: 'noFolder', local_file: 'localFile', other_site: 'otherSite'};

function labeler(t) {
  return (key, fallback, ...args) => {
    const catalogKey = UI_LABELS[key] || key;
    const text = t(catalogKey, ...args);
    return text && text !== catalogKey ? text : fallback;
  };
}

function parseOneTab(text, uid) {
  if (typeof text !== 'string' || bytes(text) > FILE_LIMIT) fail('Invalid OneTab input or file exceeds 10 MB');
  const groups = [], invalid = [];
  let group = [], index = 0;
  for (const [line, raw] of text.replace(/\r\n/g, '\n').split(LINE_BREAK).entries()) {
    if (!raw.trim()) {
      if (group.length) groups.push(group);
      group = [];
      continue;
    }
    const sep = raw.indexOf(' | ');
    const url = (sep < 0 ? raw : raw.slice(0, sep)).trim();
    const title = sep < 0 ? url : raw.slice(sep + 3).trim();
    let valid = false;
    try {
      valid = /^(?:https?|file|chrome|chrome-extension):$/u.test(new URL(url).protocol);
    } catch {
      // Keep the row and include its line number in the preview.
    }
    group.push({id: uid(), title, url, source_order: index++});
    if (!valid) invalid.push({line: line + 1, text: raw});
  }
  if (group.length) groups.push(group);
  return {groups, invalid, group_count: groups.length, tab_count: index};
}

function folderParent(id, parent, find, error) {
  const seen = new Set([id]);
  while (parent) {
    if (seen.has(parent)) error('folder_cycle');
    seen.add(parent);
    const item = validId(parent) && find(parent);
    if (!item) error('parent_folder_missing');
    parent = item.parent;
  }
}

export function importFiles(files) {
  if (!object(files)) fail('Invalid library files');
  let size = 0;
  for (const content of Object.values(files)) {
    if (typeof content !== 'string' || content.length > FILE_LIMIT) fail('Invalid library file or file exceeds 10 MB');
    const length = bytes(content);
    size += length;
    if (length > FILE_LIMIT || size > LIBRARY_LIMIT) fail('Library exceeds its 10 MB file or 100 MB total limit');
  }
  const groups = new Map(), folders = new Map();
  let preferences;
  for (const [file, content] of Object.entries(files)) {
    if (/[\\:\x00-\x1f\x7f]/u.test(file)) fail('Invalid library path');
    const group = GROUP_FILE.exec(file);
    const folder = FOLDER_FILE.exec(file);
    if (group) {
      const doc = parseMarkdown(content);
      if (doc.fields.id !== group[1] || groups.has(group[1])) fail('Invalid or repeated group identity');
      const {folder, created, updated, imported} = doc.fields;
      if ((folder && !validId(folder)) || [created, updated, imported].some(value =>
        value != null && typeof value !== 'string')) fail('Invalid group metadata');
      groups.set(group[1], {file, text: content.replace(/\r\n/g, '\n'), ...doc});
    } else if (folder) {
      const item = JSON.parse(content);
      checkData(item);
      if (!object(item) || item.schema !== SCHEMA || item.id !== folder[1] || folders.has(item.id) ||
          typeof item.name !== 'string' || (item.parent != null && !validId(item.parent))) fail('Invalid folder data');
      folders.set(item.id, item);
    } else if (file === 'settings.json' || file === 'settings.md') {
      if (preferences) fail('Repeated settings file');
      preferences = JSON.parse(content);
      checkData(preferences);
      if (!object(preferences)) fail('Invalid settings');
      for (const key of ['excluded_domains', 'cleanup_rules']) {
        if (preferences[key] != null && (!Array.isArray(preferences[key]) ||
          preferences[key].some(item => typeof item !== 'string'))) fail('Invalid settings');
      }
      if (preferences.rules != null && (!Array.isArray(preferences.rules) ||
        preferences.rules.some(rule => !object(rule)))) fail('Invalid folder rules');
    } else fail('Invalid library path');
  }
  return {groups, folders, preferences};
}

export function externalImportFiles(groups, source, fallbackName, sizeError) {
  const date = new Date();
  const uid = idGenerator(() => date);
  const imported = localDate(date);
  let size = 0;
  return Object.fromEntries(groups.map(({name = fallbackName, tabs, created = imported, updated = created}) => {
    const fields = {schema: SCHEMA, id: uid(), revision: 1, name, source, created, updated, imported};
    const content = header(fields) + renderBody(fields, tabs.map(safeTab), '', uid);
    const length = bytes(content);
    size += length;
    if (length > FILE_LIMIT || size > LIBRARY_LIMIT) fail(sizeError);
    return [`groups/${fields.id}--${slug(name)}.md`, content];
  }));
}

// Normalize legacy helper headers while preserving current Markdown exports.
export async function portableGroup(doc, readFull) {
  try {
    parseMarkdown(doc.text);
    return doc.text;
  } catch {
    const {fields, tabs, body} = await readFull();
    return header(fields) + renderBody(fields, tabs, extras(body), idGenerator(() => new Date()));
  }
}

export function helperGroup(doc) {
  return {fields: doc.fields, tabs: doc.tabs.map(safeTab), extraBody: extras(doc.body)};
}

class Operation {
  constructor(data, date, uid, t, settingsDefaults) {
    this.data = data;
    this.date = date;
    this.uid = uid;
    this.t = t;
    this.settingsDefaults = settingsDefaults;
    this.label = labeler(t);
    this.error = (key, fallback = ENGLISH[key] || key) => fail(this.label(key, fallback));
  }

  time() { return localDate(this.date); }
  groups() { return values(this.data, 'group').sort(lex); }
  folders() { return values(this.data, 'folder').sort((a, b) => cmp(a.id, b.id)); }
  folderNames() { return new Map(this.folders().map(folder => [folder.id, folder.name])); }
  settings() { return migrateOpeningSettings({...this.settingsDefaults, ...this.data.settings}); }

  byKey(prefix, key) {
    const item = this.data[prefix + ':' + key];
    if (!item) fail(`Record not found: ${key}`);
    return item;
  }

  group(id) {
    if (!validId(id)) this.error('group_id_invalid');
    const record = this.data['group:' + id];
    if (!record) fail(this.label('group_not_found', 'Group not found: ' + id, id));
    return record;
  }

  file(prefix, file, suffix = '.md') {
    if (typeof file !== 'string' || !file.startsWith(prefix + '/') || !file.endsWith(suffix) ||
        file.split('/').some(piece => !piece || piece === '..' || piece === '.') || file.includes('\\'))
      this.error(prefix + '_path_invalid', `Invalid ${prefix} path`);
    return this.byKey(prefix === 'backups' ? 'backup' : prefix, file);
  }

  newId(prefix, key = id => id) {
    for (let attempt = 0; attempt < 100; attempt++) {
      const id = this.uid();
      if (!validId(id)) fail('Invalid generated id');
      if (!Object.hasOwn(this.data, prefix + ':' + key(id))) return id;
    }
    fail('Unable to allocate an id');
  }

  checkFolder(id, parent) {
    folderParent(id, parent, key => this.data['folder:' + key], this.error);
  }

  createFolder({name, parent = null, order = 0}) {
    const id = this.newId('folder');
    this.checkFolder(id, parent);
    const item = {schema: SCHEMA, id, name: String(name), parent, order: Math.trunc(Number(order)), pinned: false};
    this.data['folder:' + id] = item;
    return item;
  }

  changeFolder(request) {
    const {id, op} = request;
    if (!validId(id)) this.error('folder_invalid');
    const item = this.byKey('folder', id);
    if (op === 'delete_folder') {
      if (this.groups().some(group => group.fields.folder === id) || this.folders().some(folder => folder.parent === id))
        this.error('folder_not_empty');
      delete this.data['folder:' + id];
      return {deleted: id};
    }
    const updated = {...item};
    for (const key of ['name', 'parent', 'order', 'pinned']) {
      if (Object.hasOwn(request, key)) updated[key] = request[key];
    }
    this.checkFolder(id, updated.parent);
    this.data['folder:' + id] = updated;
    return updated;
  }

  async putGroup(fields, tabs, extra = '', file = groupFile(fields.id, fields.name), heading) {
    const text = header(fields) + renderBody(fields, tabs, extra, this.uid, heading);
    const record = await makeRecord(file, text, tabs.length);
    this.data['group:' + fields.id] = record;
    return record;
  }

  async create(request, heading) {
    const {source = 'raf', author = 'brave', system = null} = request;
    const id = this.newId('group');
    const name = request.name || this.label('name_new_group', 'New group');
    let tabs = request.tabs ?? [], folder = request.folder ?? null;
    if (!Array.isArray(tabs) || tabs.some(tab => !object(tab))) fail('Invalid tabs');
    const preferences = this.settings();
    if (tabs.length && !request.skip_duplicates) {
      const known = new Map(this.groups().flatMap(g => g.tabs.map(tab => [tab.blocked_url ?? tab.url, tab.title])));
      if (preferences.duplicates === 'refuse' && tabs.some(tab => known.has(tab.blocked_url ?? tab.url)))
        this.error('duplicate_refused');
      if (preferences.duplicate_title === 'keep')
        tabs = tabs.map(tab => ({...tab, title: known.get(tab.blocked_url ?? tab.url) ?? tab.title}));
    }
    if (!folder && tabs.length) {
      const domains = tabs.map(tab => host(tab.url));
      const rule = (preferences.rules || []).find(rule => {
        const domain = String(rule.domain || '').toLowerCase();
        return domain && domains.some(value => value === domain || value.endsWith('.' + domain));
      });
      folder = rule?.folder ?? null;
    }
    const imported = ['onetab-import', 'bookmarks', 'readingList'].includes(source);
    const time = this.time();
    const importedAt = imported ? request.imported || time : null;
    if (imported && !Number.isFinite(dateValue(importedAt))) this.error('import_date_invalid');
    const fields = {
      schema: SCHEMA, id, name, created: time, updated: time, revision: 1, author, folder,
      starred: false, locked: false, archived: false, task: null, quick_list: false,
      tab_group: {name: null, color: null, collapsed: false}, tags: [], note: '', source,
      merged_from: [], reopen_history: [], system, name_source: name.startsWith('Pencere ') ? 'automatic' : 'user',
      summary: '', color: null, priority: null, topic: null, part: null, status: null, due_date: null,
      ai: null, ai_locked: false, ai_note: '', ...(imported ? {imported: importedAt} : {}),
      ...request.fields
    };
    Object.assign(fields, {id, schema: SCHEMA, revision: 1});
    const prepared = tabs.map((tab, index) => ({
      ...tab, added: Object.hasOwn(tab, 'added') ? tab.added : imported ? null : time,
      imported: tab.imported || importedAt, source: tab.source || (imported ? source : null),
      ...(imported ? {
        source_order: tab.source_order ?? (request.source_order_start ?? 0) + index,
        source_order_source: tab.source_order_source || (source === 'onetab-import'
          ? 'onetab-' + importedAt.slice(0, 10) : source)
      } : {}),
      open_count: tab.open_count ?? 0, system: tab.system || fields.system
    }));
    return summarize(await this.putGroup(fields, prepared, request.extra_body, groupFile(id, name), heading));
  }

  async edit(request) {
    const old = this.group(request.id);
    if (old.fields.revision !== request.expected_revision || old.summary !== request.expected_summary)
      this.error('revision_conflict');
    const patch = request.fields ?? {};
    if (!object(patch)) fail('Invalid fields');
    if (['id', 'schema', 'revision'].some(key => Object.hasOwn(patch, key))) this.error('fixed_field');
    const {author = 'brave'} = request;
    const updates = {...Object.fromEntries(Object.entries(patch).filter(([, value]) => value !== undefined)),
      revision: old.fields.revision + 1,
      updated: this.time(), author};
    const fields = {...old.fields, ...updates};
    const front = updateHeader(old.text, updates);
    const {tabs} = request;
    let body = old.body;
    if (tabs != null) {
      if (!Array.isArray(tabs)) fail('Invalid tabs');
      if (tabs.length < old.tabs.length) this.trashRecord(old, '--previous-' + this.uid());
      body = renderBody(fields, tabs, request.extra_body ?? extras(old.body), this.uid);
    } else if (old.tabs.some(tab => !tab.id)) {
      let index = 0;
      body = body.split('\n').map(line => {
        const match = LINK.exec(line);
        if (!match || old.tabs[index++].id) return line;
        const id = 'id=' + this.uid();
        return /^\s*<!-- .* -->\s*$/u.test(match[4])
          ? line.replace(/ -->\s*$/u, ' ' + id + ' -->')
          : line + ' <!-- ' + id + ' -->';
      }).join('\n');
    }
    const record = await makeRecord(old.file, front + body, tabs?.length ?? old.tabs.length);
    this.data['group:' + request.id] = record;
    return summarize(record);
  }

  trashRecord(record, suffix = '') {
    const stem = 'trash/' + month(this.time()) + '/' + part(record.file, 'groups').slice(0, -3) + suffix;
    let file = stem + '.md';
    if (this.data['trash:' + file]) file = stem + '-' + this.uid() + '.md';
    this.data['trash:' + file] = {...record, file, trashed_at: this.time()};
    return {file};
  }

  moveToTrash(request) {
    const record = this.group(request.id);
    if (request.expected_summary && request.expected_summary !== record.summary) this.error('revision_conflict');
    const result = this.trashRecord(record);
    delete this.data['group:' + request.id];
    return result;
  }

  async merge({ids = [], name}) {
    if (!Array.isArray(ids) || new Set(ids).size < 2) this.error('merge_needs_two');
    const originals = ids.map(id => this.group(id));
    if (originals.some(doc => doc.fields.locked)) this.error('merge_locked');
    const seen = new Set();
    const tabs = originals.flatMap(doc => doc.tabs).map(tab => {
      if (seen.has(tab.id)) return {...tab, id: null};
      seen.add(tab.id);
      return tab;
    });
    const group = await this.create({name: name || originals[0].fields.name,
      tabs, fields: {merged_from: ids}, skip_duplicates: true});
    for (const record of originals) this.moveToTrash({id: record.fields.id, expected_summary: record.summary});
    return group;
  }

  async restoreTrash(request) {
    const old = this.file('trash', request.file);
    const single = request.op === 'restore_trash_tab';
    const picked = single ? old.tabs.find(tab => tab.id === request.tab) : null;
    if (single && !picked) this.error('tab_not_found');
    const remaining = single ? old.tabs.filter(tab => tab !== picked) : [];
    const {heading, extra} = trashBody(old);
    const fields = withoutFixed(old.fields);
    // The reminder belongs to the group and stays with the rest of it; copied, it would ring twice.
    if (remaining.length) delete fields.snooze_until;
    const created = await this.create({name: old.fields.name, fields,
      extra_body: remaining.length ? '' : extra,
      tabs: single ? [picked] : old.tabs, skip_duplicates: true}, remaining.length ? undefined : heading);
    const key = 'trash:' + request.file;
    if (remaining.length) {
      const text = header(old.fields) + renderBody(old.fields, remaining, extra, this.uid, heading);
      this.data[key] = {...await makeRecord(old.file, text, remaining.length), trashed_at: old.trashed_at};
    } else delete this.data[key];
    return created;
  }

  trashKeys(prune) {
    if (prune && this.settings().trash_retention !== '30') return [];
    const cutoff = this.date.getTime() - 30 * DAY;
    return entries(this.data, 'trash').filter(([, item]) => !prune || dateValue(item.trashed_at) < cutoff)
      .map(([key]) => key);
  }

  listTrash(request) {
    const page = Math.trunc(Number(request.page || 0));
    if (!Number.isFinite(page) || page < 0) this.error('page_invalid');
    const query = casefold(request.query);
    const items = values(this.data, 'trash').filter(item => !query ||
      [item.fields.name, ...item.tabs.flatMap(tab => [tab.title, tab.blocked_url ?? tab.url])]
        .some(value => casefold(value).includes(query)));
    items.sort((a, b) => cmp(b.trashed_at, a.trashed_at));
    return {groups: items.slice(page * 100, (page + 1) * 100).map(summarize), total: items.length,
      next_page: (page + 1) * 100 < items.length ? page + 1 : null};
  }

  async oneTab(request) {
    const {groups, invalid, group_count, tab_count} = parseOneTab(request.text, this.uid);
    if (request.op === 'preview_onetab') return {invalid, group_count, tab_count};
    const imported = this.time();
    const day = imported.slice(0, 10);
    const folder = this.createFolder({name: this.label('name_onetab_folder', 'OneTab import ' + day, day)}).id;
    for (const [index, tabs] of groups.entries()) {
      const n = index + 1;
      await this.create({name: this.label('name_onetab_group', 'OneTab import ' + n, n),
        source: 'onetab-import', folder, imported, tabs});
    }
    return {group_count, tab_count};
  }

  async saveSnapshot({windows = []}) {
    const tabs = windows.flatMap(window => window.tabs || []);
    if (!tabs.length) return {saved: false};
    const time = this.time();
    const snapshotPath = id => `autosave/${month(time)}/${id}.md`;
    const id = this.newId('autosave', snapshotPath);
    const fields = {schema: SCHEMA, id, name: this.label('name_autosave', 'Automatic snapshot ' + time, time),
      created: time, updated: time, revision: 1, author: 'brave-autosave', source: 'raf',
      window_count: windows.length, windows: windows.map(window => (window.tabs || []).length)};
    const file = snapshotPath(id);
    const text = header(fields) + renderBody(fields, tabs, '', this.uid);
    this.data['autosave:' + file] = await makeRecord(file, text, tabs.length);
    const {autosave_count, autosave_days} = this.settings();
    const cutoff = this.date.getTime() - Number(autosave_days) * DAY;
    const records = values(this.data, 'autosave').sort((a, b) => lex(b, a));
    const kept = new Set(records.slice(0, Number(autosave_count)));
    for (const record of records) {
      if (!kept.has(record) || dateValue(record.fields.created) < cutoff) delete this.data['autosave:' + record.file];
    }
    return {saved: true, file, tab_count: tabs.length};
  }

  backup(reason = 'manual') {
    const time = this.time();
    const cleanReason = String(reason).replace(/[^a-z0-9_-]+/gi, '-').replace(/^-|-$/g, '').slice(0, 50) || 'manual';
    const backupPath = id => `backups/${month(time)}/${minutePrefix(time)}-${id}--${cleanReason}.zip`;
    const file = backupPath(this.newId('backup', backupPath));
    const records = Object.fromEntries(Object.entries(this.data).filter(([key]) =>
      key !== 'counter' && key !== 'last-save' && !key.startsWith('backup:')));
    const result = {file, reason: cleanReason, date: time, size: bytes(json(records)),
      file_count: fileCount(records), group_count: this.groups().length, tab_count: countTabs(records)};
    this.data['backup:' + file] = {...result, records};
    const keep = snapshots(this.data).filter(item => item.file !== file).slice(0, 19);
    const keys = new Set([file, ...keep.map(item => item.file)]);
    for (const [key, item] of entries(this.data, 'backup')) if (!keys.has(item.file)) delete this.data[key];
    return result;
  }

  restoreBackup(file) {
    const saved = this.file('backups', file, '.zip');
    this.backup('before-restore');
    for (const key of Object.keys(this.data)) {
      if (key !== 'counter' && key !== 'last-save' && !key.startsWith('backup:')) delete this.data[key];
    }
    Object.assign(this.data, saved.records);
    return {restored: fileCount(saved.records)};
  }

  listBackups() {
    const backups = snapshots(this.data).map(item => {
      const {file_count, ...entry} = backupEntry(item);
      return entry;
    });
    return {backups, total_size: backups.reduce((sum, item) => sum + item.size, 0)};
  }

  exportLibrary() {
    return {files: Object.fromEntries([
      ...this.groups().map(doc => [doc.file, doc.text]),
      ...this.folders().map(folder => ['folders/' + folder.id + '.json', json(folder)]),
      ['settings.json', json(this.settings())]
    ])};
  }

  async importLibrary(files) {
    const {groups, folders, preferences} = importFiles(files);
    const occupied = new Set([...groups.keys(), ...folders.keys(), ...this.groups().map(g => g.fields.id),
      ...values(this.data, 'trash').map(g => g.fields.id), ...this.folders().map(f => f.id)]);
    const freshId = () => this.freshImportId(occupied);
    const groupIds = new Map([...groups.keys()].map(id => [id,
      this.data['group:' + id] || values(this.data, 'trash').some(doc => doc.fields.id === id) ? freshId() : id]));
    const folderIds = new Map([...folders.keys()].map(id => [id, this.data['folder:' + id] ? freshId() : id]));
    const remapFolder = id => folderIds.get(id) ?? id;
    const remapGroup = id => groupIds.get(id) ?? id;
    const importedFolders = new Map([...folders.values()].map(item => {
      const updated = {...item, id: remapFolder(item.id), parent: remapFolder(item.parent ?? null)};
      return [updated.id, updated];
    }));
    for (const {id, parent} of importedFolders.values()) {
      folderParent(id, parent, key => importedFolders.get(key) ?? this.data['folder:' + key], this.error);
    }
    const importedGroups = await Promise.all([...groups.values()].map(async doc => {
      const {fields, tabs} = doc;
      const id = remapGroup(fields.id);
      const file = id === fields.id ? doc.file : 'groups/' + id + doc.file.slice(33);
      const updates = {};
      if (id !== fields.id) updates.id = id;
      const folder = remapFolder(fields.folder);
      if (folder !== fields.folder) updates.folder = folder;
      if (Array.isArray(fields.merged_from)) {
        const merged = fields.merged_from.map(remapGroup);
        if (merged.some((item, index) => item !== fields.merged_from[index])) updates.merged_from = merged;
      }
      const body = rewriteImportedBody(doc, remapGroup, this.uid);
      const text = Object.keys(updates).length ? updateHeader(doc.text, updates) + body
        : doc.text.slice(0, doc.text.length - doc.body.length) + body;
      const record = await makeRecord(file, text, tabs.length);
      return ['group:' + id, record];
    }));
    const importedSettings = preferences && {...preferences};
    if (importedSettings?.rules) {
      importedSettings.rules = importedSettings.rules.map(rule => ({...rule, folder: remapFolder(rule.folder)}));
    }
    if (importedSettings) delete importedSettings.ai_mode;
    const changed = Object.fromEntries(importedGroups);
    for (const [id, folder] of importedFolders) changed['folder:' + id] = folder;
    if (importedSettings) changed.settings = {...this.settings(), ...importedSettings};
    this.backup('import_library');
    Object.assign(this.data, changed);
    return {group_count: groups.size, folder_count: folders.size, tab_count: countTabs(changed)};
  }

  freshImportId(occupied) {
    for (let attempt = 0; attempt < 100; attempt++) {
      const id = this.uid();
      if (!validId(id)) fail('Invalid generated id');
      if (occupied.has(id)) continue;
      occupied.add(id);
      return id;
    }
    fail('Unable to allocate an import id');
  }

  async applyFolderChanges({upserts = {}, removes = [], copies = {}, expected}) {
    if (!object(upserts) || !object(copies) || !Array.isArray(removes) || removes.some(id => !validId(id)))
      this.error('errInvalidRequest', 'Invalid request');
    const {files} = this.exportLibrary();
    if (expected !== undefined && expected !== await sha256(JSON.stringify(files))) {
      this.error('mirrorChanged');
    }

    const requests = [], identities = new Set();
    let totalSize = 0;
    for (const [inputs, copy] of [[upserts, false], [copies, true]]) {
      for (const [path, content] of Object.entries(inputs)) {
        if (!GROUP_FILE.test(path) && !FOLDER_FILE.test(path))
          fail('Invalid library path');
        const {groups, folders} = importFiles({[path]: content});
        const doc = groups.values().next().value;
        const folder = folders.values().next().value;
        const key = doc ? 'group:' + doc.fields.id : 'folder:' + folder.id;
        totalSize += bytes(content);
        if (totalSize > LIBRARY_LIMIT) fail('Library exceeds its 10 MB file or 100 MB total limit');
        if (identities.has(key)) this.error('errInvalidRequest', 'Invalid request');
        identities.add(key);
        requests.push({path, content, copy, doc, folder});
      }
    }
    const removeIds = new Set(removes);
    for (const id of removeIds) this.group(id);
    const groups = new Map(this.groups().map(doc => [doc.fields.id, doc]));
    const trashedIds = new Set([...values(this.data, 'trash').map(doc => doc.fields.id), ...removeIds]);
    const folders = new Map(this.folders().map(folder => [folder.id, folder]));
    const occupied = new Set([...groups.keys(), ...trashedIds, ...folders.keys(),
      ...requests.map(({doc, folder}) => doc?.fields.id ?? folder.id)]);
    const staged = {};
    const paths = Object.create(null);
    const sources = {...this.data[FOLDER_SYNC_SOURCES]};
    let imported = 0, updated = 0, copied = 0;

    for (const {path, content, copy, doc, folder} of requests) {
      const id = doc?.fields.id ?? folder.id;
      const source = await sha256(content);
      const prior = sources[path];
      const priorGroup = GROUP_FILE.exec(prior?.target)?.[1];
      // A commit may have succeeded before the corresponding file could be written.
      if (prior?.source === source && (!prior.copy || copy) && Object.hasOwn(files, prior.target) &&
          (prior.copy || !doc || priorGroup === id || !groups.has(id)) &&
          await sha256(files[prior.target]) === prior.output &&
          !removeIds.has(priorGroup)) {
        if (!prior.copy) paths[path] = prior.target;
        continue;
      }

      const existing = doc ? groups.get(id) : folders.get(id);
      const inPlace = !copy && Boolean(existing) && !(doc && removeIds.has(id));
      // An edited incoming group can conflict with a local deletion.
      const deleteConflict = doc && !inPlace && trashedIds.has(id);
      const targetId = copy || deleteConflict ? this.freshImportId(occupied) : id;
      const name = doc?.fields.name ?? folder.name;
      const targetName = copy ? plainLine(this.label('conflictCopyName', name + ' (conflict copy)', name)) : name;
      let target, output;
      if (doc) {
        target = inPlace ? existing.file :
          copy ? groupFile(targetId, targetName) : 'groups/' + targetId + path.slice(33);
        const body = rewriteImportedBody(doc, candidate => candidate === id ? targetId : candidate, this.uid);
        const edits = {...(targetId !== id && {id: targetId}), ...(copy && {name: targetName})};
        const front = Object.keys(edits).length ? updateHeader(doc.text, edits) : doc.text.slice(0, doc.text.length - doc.body.length);
        const record = await makeRecord(target, front + body, doc.tabs.length);
        staged['group:' + targetId] = record;
        groups.set(targetId, record);
        output = record.summary;
      } else {
        target = 'folders/' + targetId + '.json';
        const item = {...folder, id: targetId, name: targetName};
        staged['folder:' + targetId] = item;
        folders.set(targetId, item);
        output = await sha256(json(item));
      }

      if (copy) copied++;
      else {
        paths[path] = target;
        if (inPlace) updated++; else imported++;
      }
      if (source !== output) sources[path] = {source, target, output, copy};
      else delete sources[path];
    }

    for (const {id, parent} of folders.values()) {
      folderParent(id, parent, key => folders.get(key), this.error);
    }
    if (removeIds.size || Object.keys(staged).length) {
      for (const [path, {target}] of Object.entries(sources)) {
        const groupId = GROUP_FILE.exec(target)?.[1];
        if (groupId ? !groups.has(groupId) || removeIds.has(groupId) :
          !folders.has(FOLDER_FILE.exec(target)?.[1])) delete sources[path];
      }
      this.backup('apply_folder_changes');
      for (const id of removeIds) this.moveToTrash({id});
      Object.assign(this.data, staged);
      if (Object.keys(sources).length) this.data[FOLDER_SYNC_SOURCES] = sources;
      else delete this.data[FOLDER_SYNC_SOURCES];
    }
    return {imported, updated, trashed: removeIds.size, copied, paths};
  }
}

// Keep manual Markdown byte-for-byte when an imported tab needs no repair.
function rewriteImportedBody(doc, remapGroup, uid) {
  let index = 0;
  const lines = doc.body.split('\n');
  return lines.flatMap((line, position) => {
    if (line.startsWith('  - meta: ')) return LINK.test(lines[position - 1] || '') &&
      changesImportedTab(doc.tabs[index - 1], remapGroup) ? [] : [line];
    if (!LINK.test(line)) return [line];
    const tab = doc.tabs[index++];
    if (!changesImportedTab(tab, remapGroup)) return [line];
    return renderTab({...tab, ...(tab.cleanup_source ? {cleanup_source: remapGroup(tab.cleanup_source)} : {})}, uid);
  }).join('\n');
}

function changesImportedTab(tab, remapGroup) {
  return unsafe(tab.url) || (typeof tab.original_url === 'string' && unsafe(tab.original_url)) ||
    (tab.cleanup_source && remapGroup(tab.cleanup_source) !== tab.cleanup_source);
}

function cleanupCandidates(operation) {
  const configured = operation.settings().cleanup_rules;
  const roots = new Set(configured?.length ? configured : [
    'youtube.com/', 'www.youtube.com/', 'google.com/', 'www.google.com/'
  ]);
  const seen = new Set(), candidates = [];
  for (const {fields, tabs} of operation.groups()) {
    if (fields.ai_locked || fields.special === 'cleanup') continue;
    for (const tab of tabs) {
      if (tab.cleanup_rejected || !tab.id) continue;
      const url = tab.blocked_url ?? tab.url;
      const parsed = address(url);
      const site = host(url);
      const path = parsed?.pathname || '';
      const root = ((parsed?.host || '') + path).toLowerCase().replace(/\/+$/u, '') + '/';
      const blank = /^(chrome:\/\/newtab|about:newtab)/u.test(url) || roots.has(root) ||
        (['google.com', 'www.google.com'].includes(site) && path === '/search');
      const reason = blank ? 'blank_page' : seen.has(url) ? 'duplicates' : null;
      seen.add(url);
      if (reason) candidates.push({group: fields.id, tab: tab.id, reason, expected_revision: fields.revision});
    }
  }
  return {candidates, blank_page: candidates.filter(item => item.reason === 'blank_page').length,
    duplicates: candidates.filter(item => item.reason === 'duplicates').length};
}

const planGroup = (id, name, author, time) => ({
  schema: SCHEMA, id, name, name_source: author === 'user' ? 'user' : 'ai',
  created: time, updated: time, revision: 1, author, source: author, tags: [], ai_locked: false,
  ai_note: '', merged_from: [], locked: false, archived: false
});

async function runLocalPlan(operation, request) {
  const {op, dry_run: dryRun} = request;
  const cleanup = op === 'cleanup_by_rules';
  const author = cleanup ? 'raf-rules' : 'user';
  const plan = cleanup ? {ops: cleanupCandidates(operation).candidates.map(item => ({op: 'cleanup_candidate', ...item}))}
    : typeof request.plan === 'string' ? JSON.parse(request.plan) : request.plan;
  checkData(plan);
  if (!object(plan) || !Array.isArray(plan.ops) || plan.ops.some(item => !object(item))) operation.error('plan_needs_ops');
  if (!cleanup && (request.author !== 'user' || plan.ops.some(item => !['split_group', 'sort_tabs'].includes(item.op))))
    fail(operation.t('errHelperOnly'));

  let staged = new Map();
  const ops = [];
  const time = operation.time();
  const current = new Map(operation.groups().map(doc => [doc.fields.id, doc]));
  const get = (id, draft) => {
    const doc = draft.get(id) || current.get(id);
    if (!doc) fail(operation.label('group_not_found', 'Group not found: ' + id, id));
    const copy = {...doc, fields: {...doc.fields}, tabs: [...doc.tabs]};
    draft.set(id, copy);
    return copy;
  };
  const add = (draft, name, fields) => {
    const id = operation.newId('group');
    if (draft.has(id)) fail('Duplicate generated id');
    const doc = {fields: {...planGroup(id, name, author, time), ...fields}, tabs: [], body: ''};
    draft.set(id, doc);
    return doc;
  };

  for (const [order, step] of plan.ops.entries()) {
    const draft = new Map(staged);
    try {
      const expected = object(step.expected_revision) ? step.expected_revision[step.group] : step.expected_revision;
      const original = current.get(step.group);
      if (original && original.fields.revision !== expected) operation.error('revision_conflict');
      const source = get(step.group, draft);
      if (cleanup) {
        if (source.fields.ai_locked) fail(operation.label('ai_locked', 'AI lock: the group is locked for AI'));
        if (source.fields.locked) operation.error('locked_no_move');
        const index = source.tabs.findIndex(tab => tab.id === step.tab);
        if (index < 0) operation.error('tab_not_found');
        const [tab] = source.tabs.splice(index, 1);
        const existing = [...current.values(), ...draft.values()].find(doc => doc.fields.special === 'cleanup');
        const target = existing ? get(existing.fields.id, draft)
          : add(draft, operation.label('name_cleanup_group', 'Ready to delete'), {special: 'cleanup'});
        if (target.fields.ai_locked) fail(operation.label('ai_locked', 'AI lock: the group is locked for AI'));
        target.tabs.push({...tab, cleanup_reason: step.reason, cleanup_description: '',
          cleanup_source: step.group, cleanup_date: time});
      } else if (step.op === 'sort_tabs') {
        sortTabs(operation, source, step);
      } else {
        splitGroup(operation, source, step, (name, fields) => add(draft, name, fields));
      }
      staged = draft;
      ops.push({order, status: 'applied', op: step.op});
    } catch (error) {
      ops.push({order, status: 'rejected', error: error.message, op: step.op});
    }
  }
  if (dryRun) return {dry_run: true, ops, changed_groups: [...staged.keys()].sort(cmp)};
  if (!staged.size) return {ops, changed: 0};
  operation.backup(op);
  for (const [id, doc] of staged) {
    const old = current.get(id);
    await operation.putGroup({...doc.fields, updated: time, author,
      revision: old ? old.fields.revision + 1 : 1}, doc.tabs, extras(doc.body), doc.file);
  }
  return {ops, changed: staged.size,
    journal: `organize-log/${month(time)}/${minutePrefix(time)}-${operation.uid()}--${author}.json`};
}

// Same contract as the helper's sort_tabs: `order` must list every tab id of the group exactly once.
function sortTabs(operation, source, step) {
  if (source.fields.locked) operation.error('locked_no_move');
  const {order} = step;
  const ids = source.tabs.map(tab => tab.id);
  if (!Array.isArray(order) || order.length !== ids.length || new Set(order).size !== order.length ||
      order.some(id => !ids.includes(id))) operation.error('tab_order_mismatch');
  const byId = new Map(source.tabs.map(tab => [tab.id, tab]));
  source.tabs = order.map(id => byId.get(id));
}

function splitGroup(operation, source, step, add) {
  if (!Array.isArray(step.clusters)) fail('Invalid split clusters');
  for (const cluster of step.clusters) {
    if (cluster.existing) {
      Object.assign(source.fields, {topic: step.topic ?? null, part: cluster.part ?? null});
      continue;
    }
    const target = add(cluster.name ?? source.fields.name, {topic: step.topic ?? null, part: cluster.part ?? null});
    if (!Array.isArray(cluster.tabs)) fail('Invalid split tabs');
    for (const id of cluster.tabs) {
      if (source.fields.locked) operation.error('locked_no_move');
      const index = source.tabs.findIndex(tab => tab.id === id);
      if (index < 0) fail(operation.label('tab_not_found_id', 'Tab not found: ' + id, id));
      target.tabs.push(...source.tabs.splice(index, 1));
    }
  }
}

async function keepCleanup(operation, request) {
  const source = operation.group(request.group);
  if (source.fields.special !== 'cleanup') operation.error('not_cleanup_group');
  const picked = source.tabs.find(tab => tab.id === request.tab);
  if (!picked) operation.error('tab_not_found');
  const target = operation.group(picked.cleanup_source);
  if (source === target) fail('Invalid cleanup target');
  const {cleanup_reason, cleanup_source, ...tab} = picked;
  const update = (doc, tabs) => operation.putGroup({...doc.fields, revision: doc.fields.revision + 1,
    updated: operation.time()}, tabs, extras(doc.body), doc.file);
  await update(target, [...target.tabs, {...tab, cleanup_rejected: true}]);
  await update(source, source.tabs.filter(tab => tab !== picked));
  return {kept: request.tab};
}

function limit(result, operation, key) {
  if (bytes(json(result)) > RESPONSE_LIMIT) operation.error(key);
  return result;
}

function groupList(operation, {page = 0, size = 30, offset}) {
  page = Math.max(0, Math.trunc(Number(page)));
  size = Math.min(100, Math.max(1, Math.trunc(Number(size))));
  const start = offset === undefined ? page * size : Math.max(0, Math.trunc(Number(offset)));
  if (!Number.isFinite(page) || !Number.isFinite(size) || !Number.isFinite(start)) operation.error('page_invalid');
  const files = operation.groups();
  // `offset` resumes right after the last group returned; a page trimmed to fit the size limit
  // would otherwise make the next page skip the trimmed groups.
  const groups = files.slice(start, start + size).map(summarize);
  while (groups.length && bytes(json(groups)) > RESPONSE_LIMIT) groups.pop();
  if (!groups.length && start < files.length) operation.error('group_too_large');
  const end = start + groups.length;
  return {groups, next_page: page * size + groups.length < files.length ? page + 1 : null,
    next_offset: end < files.length ? end : null, total: files.length};
}

function search(operation, request) {
  const ids = [];
  const folderNames = operation.folderNames();
  const matches = tabMatcher(request.query, request);
  for (const {fields: f, tabs} of operation.groups()) {
    if (['starred', 'task', 'archived'].some(key => request[key] && !f[key])) continue;
    if (request.with_notes && !f.note && !tabs.some(tab => tab.note)) continue;
    if (request.named && (!f.name || f.name_source === 'automatic' || /^(Pencere |Sekmeler )/u.test(f.name))) continue;
    if (request.folder && request.folder !== f.folder) continue;
    const created = (f.created || '').slice(0, 10);
    if ((request.startup && created < request.startup) || (request.end && created > request.end)) continue;
    const group = {name: f.name, note: f.note, folder: f.folder, folderName: folderNames.get(f.folder)};
    if ((tabs.length ? tabs : [{}]).some(tab => matches(tab, group))) ids.push(f.id);
  }
  return {ids: ids.slice(0, 500), limited: ids.length > 500,
    ...(searchTerms(request.query) && {operators: true})};
}

const reads = {
  status: () => ({host: 'browser', data_root: null, extension_id: null, platform: null}),
  startup: o => {
    const groups = o.groups().map(summarize);
    const result = {settings: o.settings(), folders: o.folders(), groups, conflicts: [], total: groups.length,
      trash_total: entries(o.data, 'trash').length, last_backup: snapshots(o.data)[0]?.date ?? null,
      counter: o.data.counter ?? []};
    // A large library sends its group summaries through `list` pages instead.
    if (bytes(json(result)) > RESPONSE_LIMIT) Object.assign(result, {groups: [], groups_paged: true});
    return limit(result, o, 'startup_too_large');
  },
  list: groupList,
  read: (o, a) => {
    const record = o.group(a.id);
    if (bytes(record.text) > RESPONSE_LIMIT) o.error('group_too_large');
    return document(record);
  },
  read_many: (o, {ids = []}) => {
    if (!Array.isArray(ids) || ids.length > 30) o.error('read_max_30');
    const docs = Object.fromEntries(ids.map(id => {
      const {fields, tabs, summary} = o.group(id);
      return [id, {fields, tabs, summary}];
    }));
    return {documents: limit(docs, o, 'batch_too_large')};
  },
  search,
  time_list: (o, a) => limit(timeList(o.groups(), o.folderNames(), a, o.error), o, 'time_page_too_large'),
  statistics: o => statistics(o.groups().filter(doc => doc.tabs.length), o.folders(), o.date.getTime(), o.label),
  read_settings: o => o.settings(),
  read_last_save: o => o.data['last-save'] ?? {groups: []},
  list_folders: o => ({folders: o.folders()}),
  list_trash: (o, a) => o.listTrash(a),
  read_trash: (o, a) => ({tabs: o.file('trash', a.file).tabs.map(tab => fieldObject(tab, ['id', 'title', 'url']))}),
  list_snapshots: o => ({records: values(o.data, 'autosave').sort((a, b) => lex(b, a)).slice(0, 50).map(summarize)}),
  read_snapshot: (o, a) => {
    const {fields, tabs, body, text} = o.file('autosave', a.file);
    return {fields, tabs, body, text};
  },
  preview_onetab: (o, a) => o.oneTab(a),
  preview_cleanup: cleanupCandidates,
  list_backups: o => o.listBackups(),
  backup_status: o => ({last_backup: snapshots(o.data)[0]?.date ?? null,
    counter: o.data.counter ?? [], total_size: o.listBackups().total_size}),
  export_library: o => o.exportLibrary(),
  conflicts: () => ({files: []}),
  read_conflict: () => ({}),
  list_suggestions: () => ({suggestions: []}),
  organize_journals: () => ({journals: []})
};

function writeSettings(operation, {settings: patch}) {
  if (!object(patch)) operation.error('setting_invalid');
  if (Object.hasOwn(patch, 'ai_mode') && patch.ai_mode !== operation.settings().ai_mode)
    fail(operation.t('errHelperOnly'));
  const before = operation.settings();
  const after = migrateOpeningSettings({...before, ...patch});
  if (json(before) !== json(after)) operation.data.settings = after;
  return after;
}

function writeLastSave(operation, {groups = [], tabs}) {
  if (!Array.isArray(groups) || groups.some(group => !object(group) || !group.id || !group.summary))
    operation.error('last_save_invalid');
  const record = {groups};
  if (tabs !== undefined) {
    if (!Array.isArray(tabs) || tabs.some(tab => !object(tab) || typeof tab.url !== 'string' ||
        (Object.hasOwn(tab, 'opened') && typeof tab.opened !== 'boolean'))) operation.error('last_save_invalid');
    record.tabs = tabs.map(safeTab);
  }
  operation.data['last-save'] = record;
  return {group_count: groups.length};
}

const writes = {
  create: (o, a) => o.create(a),
  edit: (o, a) => o.edit(a),
  merge: (o, a) => o.merge(a),
  move_to_trash: (o, a) => o.moveToTrash(a),
  restore_trash: (o, a) => o.restoreTrash(a),
  restore_trash_tab: (o, a) => o.restoreTrash(a),
  create_folder: (o, a) => o.createFolder(a),
  edit_folder: (o, a) => o.changeFolder(a),
  delete_folder: (o, a) => o.changeFolder(a),
  save_snapshot: (o, a) => o.saveSnapshot(a),
  import_onetab: (o, a) => o.oneTab(a),
  import_library: (o, a) => o.importLibrary(a.files),
  import_external: (o, a) => o.importLibrary(a.files),
  apply_folder_changes: (o, a) => o.applyFolderChanges(a),
  organize: runLocalPlan,
  cleanup_by_rules: runLocalPlan,
  keep_cleanup: keepCleanup,
  backup: (o, a) => o.backup(a.reason),
  restore_backup: (o, a) => o.restoreBackup(a.file),
  write_settings: writeSettings,
  write_last_save: writeLastSave,
  delete_last_save: o => {
    delete o.data['last-save'];
    return {deleted: true};
  },
  delete_empty_groups: operation => {
    const empty = operation.groups().filter(doc => !doc.tabs.length);
    for (const doc of empty) delete operation.data['group:' + doc.fields.id];
    return {deleted: empty.length};
  },
  empty_trash: deleteTrash,
  prune_trash: deleteTrash
};

function deleteTrash(operation, request) {
  const keys = operation.trashKeys(request.op === 'prune_trash');
  for (const key of keys) delete operation.data[key];
  return {deleted: keys.length};
}

function recordCount(operation, count) {
  const counter = operation.data.counter || [];
  if (counter.at(-1)?.tab !== count) {
    operation.data.counter = [...counter, {date: operation.time(), tab: count}].slice(-100);
  }
}

function folderDecrease(current, next, {removes = [], upserts = {}}) {
  const removed = new Set(removes);
  let total = 0;
  for (const id of removed) total += current['group:' + id]?.tabs.length ?? 0;
  for (const file of Object.keys(upserts)) {
    const match = GROUP_FILE.exec(file);
    const id = match?.[1];
    const old = id && !removed.has(id) ? current['group:' + id] : null;
    if (old && next['group:' + id]) {
      total += Math.max(0, old.tabs.length - next['group:' + id].tabs.length);
    }
  }
  return total;
}

export const localWrites = new Set([...Object.keys(writes), 'delete_all_data']);
export const localOperations = new Set([...Object.keys(reads), ...localWrites, ...HOST_WRITES, 'changes']);

export function createLocalStore({adapter, t = key => key, now = () => new Date(), uid = idGenerator(now),
  openLibraryAfterSaveDefault = defaults.open_library_after_save}) {
  const settingsDefaults = {...defaults, open_library_after_save: openLibraryAfterSaveDefault};
  const operationFor = (data, date) => new Operation(data, date, uid, t, settingsDefaults);
  let current;
  let queue = Promise.resolve();
  let signature = {};
  const helperOnly = () => fail(t('errHelperOnly'));

  async function execute(request) {
    const {op} = request;
    if (HOST_WRITES.has(op)) return helperOnly();
    current ??= Object.assign(Object.create(null), structuredClone(await adapter.load()));
    if (op === 'changes') {
      const previous = request.signature ?? signature;
      signature = Object.fromEntries(values(current, 'group').sort(lex).map(doc =>
        [doc.file, [parseInt(doc.summary.slice(0, 12), 16), bytes(doc.text)]]));
      const files = Object.keys(signature).filter(file => json(previous[file] ?? null) !== json(signature[file]));
      files.push(...Object.keys(previous).filter(file => !Object.hasOwn(signature, file)));
      return {files, signature, conflicts: []};
    }
    if (op === 'delete_all_data') {
      await adapter.commit({puts: {}, deletes: Object.keys(current)});
      current = Object.create(null);
      signature = {};
      return {deleted: true};
    }
    const date = now();
    if (Object.hasOwn(reads, op)) return reads[op](operationFor(current, date), request);
    const operation = operationFor(Object.assign(Object.create(null), current), date);
    if (!Object.hasOwn(writes, op)) operation.error('unknown_operation');
    const before = countTabs(current);
    const result = await writes[op](operation, request);
    const after = countTabs(operation.data);
    const allowed = op === 'edit' ? Math.trunc(Number(request.allowed_decrease ?? 0)) :
      op === 'move_to_trash' ? current['group:' + request.id].tabs.length :
      op === 'apply_folder_changes' ? folderDecrease(current, operation.data, request) : 0;
    if (op !== 'restore_backup' && (!Number.isFinite(allowed) || before - after > allowed))
      operation.error('tab_count_dropped');
    const changed = Object.keys(operation.data).some(key => operation.data[key] !== current[key]) ||
      Object.keys(current).some(key => !Object.hasOwn(operation.data, key));
    if (changed && !['backup', 'restore_backup', 'import_library', 'import_external', 'apply_folder_changes',
        'organize', 'cleanup_by_rules'].includes(op)) {
      const today = operation.time().slice(0, 10);
      const critical = CRITICAL.has(op) || (op === 'move_to_trash' && request.bulk);
      if (critical || !snapshots(current).some(item => item.date.startsWith(today))) {
        const previous = operationFor({...current}, date);
        previous.backup(critical ? op : 'daily');
        for (const [key] of entries(operation.data, 'backup')) delete operation.data[key];
        Object.assign(operation.data, Object.fromEntries(entries(previous.data, 'backup')));
      }
    }
    if (before !== after || op === 'restore_backup') recordCount(operation, after);
    const puts = Object.fromEntries(Object.entries(operation.data).filter(([key, value]) => value !== current[key]));
    const deletes = Object.keys(current).filter(key => !Object.hasOwn(operation.data, key));
    if (Object.keys(puts).length || deletes.length) {
      await adapter.commit({puts: structuredClone(puts), deletes});
      current = operation.data;
    }
    return result;
  }

  return {
    async run(request) {
      checkData(request);
      if (!object(request) || typeof request.op !== 'string') fail('Invalid request');
      const input = structuredClone(request);
      const pending = queue.then(() => execute(input)).then(result => structuredClone(result));
      queue = pending.catch(() => {});
      return pending;
    }
  };
}
