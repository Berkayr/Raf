import {savedUrl} from './saved-url.js';

export const casefold = value => String(value ?? '').replace(/[^ı]+/gu,
  part => part.toUpperCase().toLowerCase().replaceAll('ς', 'σ').replaceAll('ß', 'ss'));

export function searchMatcher(query, options) {
  const transform = options.case_sensitive ? value => String(value ?? '') : casefold;
  const needle = transform(query);
  if (!needle) return () => true;
  const word = options.whole_word && new RegExp(
    '(?<![\\p{L}\\p{N}_])' + needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?![\\p{L}\\p{N}_])', 'u');
  return values => values.some(value => word ? word.test(transform(value)) : transform(value).includes(needle));
}

export const tabSearchValues = tab => [tab.title, tab.blocked_url ?? tab.url, tab.note];

// The newest saved tabs whose own title, address or note matches, one per address.
export async function findSavedTabs(ask, query, limit) {
  const matches = searchMatcher(query, {});
  const found = new Map();
  // A matching group name returns every tab of the group, so a few pages may hold no match.
  for (let page = 0; page != null && page < 3 && found.size < limit;) {
    const {rows, next_page} = await ask({op: 'time_list', filter: {query}, page});
    for (const row of rows) {
      if (found.size < limit && !found.has(row.url) && savedUrl(row.url, true) && matches(tabSearchValues(row)))
        found.set(row.url, row);
    }
    page = next_page;
  }
  return [...found.values()];
}

// A search shows only the matching tabs. A group found by its name or folder keeps all its tabs.
export function searchedTabs(tabs, matches) {
  const matching = tabs.filter(tab => matches(tabSearchValues(tab)));
  return matching.length ? matching : tabs;
}

export async function searchHelperFolders(ask, payload, folders) {
  const result = await ask(payload);
  if (!payload.query || result.limited) return result;
  const matches = searchMatcher(payload.query, payload);
  const ids = new Set(result.ids);
  for (const folder of folders) {
    if (!matches([folder.name]) || (payload.folder && payload.folder !== folder.id)) continue;
    const extra = await ask({...payload, folder: folder.id, query: '', whole_word: false});
    for (const id of extra.ids) ids.add(id);
    if (extra.limited || ids.size > 500) return {ids: [...ids].slice(0, 500), limited: true};
  }
  return {ids: [...ids], limited: false};
}

export async function helperTimeMatches(ask, request, groups, folders, current) {
  const {filter} = request;
  if (!filter.query) return null;
  const matches = searchMatcher(filter.query, filter);
  const folderNames = new Map(folders.map(folder => [folder.id, folder.name]));
  const allowed = new Set(filter.groups);
  const groupHits = new Set();
  let folderHit = false;
  for (const group of groups) {
    if (!allowed.has(group.id)) continue;
    const nameMatch = matches([folderNames.get(group.folder)]);
    folderHit ||= nameMatch;
    if (nameMatch || matches([group.name, group.note, group.folder])) groupHits.add(group.id);
  }
  if (!folderHit) return null;
  // The helper accepts group IDs but only matches folder IDs as text. Keep its timeline order.
  const rows = [];
  let page = 0;
  while (page != null && current()) {
    const data = await ask({...request, filter: {...filter, query: ''}, page});
    for (const row of data.rows) {
      if (groupHits.has(row.group) || matches(tabSearchValues(row))) rows.push(row);
    }
    page = data.next_page;
  }
  return rows;
}
