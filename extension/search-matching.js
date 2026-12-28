import {savedUrl} from './saved-url.js';

// Letters that Unicode does not split into a base letter and an accent.
const PLAIN_LETTERS = {ł: 'l', ø: 'o', đ: 'd'};

// Text as searches compare it: "Ayakkabı" and "ayakkabi" are equal. host/search_query.py has the same rules.
export function casefold(value) {
  const text = String(value ?? '');
  if (/^[\x00-\x7f]*$/.test(text)) return text.toLowerCase();
  // Only the accents of European letters are dropped; other scripts use combining marks as letters.
  return text.toUpperCase().toLowerCase().replaceAll('ς', 'σ').replaceAll('ß', 'ss').normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '').normalize('NFC').replace(/[łøđ]/g, letter => PLAIN_LETTERS[letter]);
}

export function searchMatcher(query, options) {
  const transform = options.case_sensitive ? value => String(value ?? '') : casefold;
  const needle = transform(query);
  if (!needle) return () => true;
  const word = options.whole_word && new RegExp(
    '(?<![\\p{L}\\p{N}_])' + needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?![\\p{L}\\p{N}_])', 'u');
  return values => values.some(value => word ? word.test(transform(value)) : transform(value).includes(needle));
}

// Tests a name (command, folder, tag) for every word of the query.
export function nameMatcher(query) {
  const words = casefold(query).split(/\s+/).filter(Boolean);
  return name => words.every(word => casefold(name).includes(word));
}

const tabAddress = tab => tab.blocked_url ?? tab.url;
export const tabSearchValues = tab => [tab.title, tabAddress(tab), tab.note];

const TOKEN = /(?<!\S)(-(?!-))?(?:(title|url|site|note|group):)?(?:"([^"]+)"|(\S+))(?!\S)/gi;

const queryTokens = query => [...String(query ?? '').matchAll(TOKEN)];
export const hasOperators = query => queryTokens(query).some(([, minus, field, phrase]) => minus || field || phrase);

// The query's terms, or null when it is one plain word. host/search_query.py implements the same rules.
export function searchTerms(query) {
  const found = queryTokens(query);
  if (found.length < 2 && !hasOperators(query)) return null;
  return found.map(([, minus, field = '', phrase, word]) =>
    ({exclude: !!minus, field: field.toLowerCase(), text: phrase || word}));
}

// Splits off the query's site: term for the site filter. Several sites stay in the query as operators.
export function splitSiteTerm(query) {
  const sites = [...query.matchAll(TOKEN)].filter(([, minus, field]) => !minus && field?.toLowerCase() === 'site');
  if (sites.length !== 1) return {site: null, query};
  const [{0: token, 3: phrase, 4: word, index}] = sites;
  return {site: (phrase || word).toLowerCase(), query: (query.slice(0, index) + query.slice(index + token.length)).trim()};
}

// A site as addresses hold it: "münchen.de" is saved as "xn--mnchen-3ya.de". host/search_query.py has the same rules.
export function siteName(value) {
  const site = String(value || '').toLowerCase().replace(/^[. ]+|[. ]+$/g, '');
  if (!/[^\x00-\x7f]/.test(site) || /[/?#@:\\]/.test(site)) return site;
  return URL.canParse('https://' + site) ? new URL('https://' + site).hostname : site;
}

function siteMatcher(site) {
  const wanted = siteName(site);
  return ([address]) => {
    try {
      const host = new URL(address).hostname;
      return host === wanted || host.endsWith('.' + wanted);
    } catch { return false; }
  };
}

const TERM_VALUES = {
  title: tab => [tab.title],
  url: tab => [tabAddress(tab)],
  site: tab => [tabAddress(tab)],
  note: (tab, group) => [tab.note, group.note],
  group: (tab, group) => [group.name, group.folderName],
  '': (tab, group) => [...tabSearchValues(tab), group.name, group.note, group.folder, group.folderName]
};

// Tests one tab ({} for an empty group) together with its group's name, note, folder and folderName.
export function tabMatcher(query, options) {
  const checks = (searchTerms(query) ?? [{field: '', text: String(query ?? '').trim()}]).map(({exclude = false, field, text}) =>
    ({exclude, values: TERM_VALUES[field], test: field === 'site' ? siteMatcher(text) : searchMatcher(text, options)}));
  return (tab, group = {}) => checks.every(({exclude, values, test}) => test(values(tab, group)) !== exclude);
}

// The newest saved tabs, one per address. The store has already checked the query, which may name the group;
// without operators at least one word must also be in the tab's own title, address or note.
export async function findSavedTabs(ask, query, limit) {
  const words = hasOperators(query) ? [] : (searchTerms(query) ?? [{text: query}]).map(({text}) => searchMatcher(text, {}));
  const matches = tab => !words.length || words.some(word => word(tabSearchValues(tab)));
  const found = new Map();
  // A matching group name returns every tab of the group, so a few pages may hold no match.
  for (let page = 0; page != null && page < 3 && found.size < limit;) {
    const {rows, next_page} = await ask({op: 'time_list', filter: {query}, page});
    for (const row of rows) {
      if (found.size < limit && !found.has(row.url) && savedUrl(row.url, true) && matches(row))
        found.set(row.url, row);
    }
    page = next_page;
  }
  return [...found.values()];
}

// A search shows only the matching tabs. A group found by its name or folder keeps all its tabs.
// Terms such as -word still apply to the tabs of a group found by its name.
export function searchedTabs(tabs, matches, group = {}) {
  const matching = tabs.filter(tab => matches(tab));
  if (matching.length) return matching;
  const inGroup = tabs.filter(tab => matches(tab, group));
  return inGroup.length ? inGroup : tabs;
}

export async function searchHelperFolders(ask, payload, folders) {
  const result = await ask(payload);
  // A helper that splits the query into terms also looks at folder names.
  if (!payload.query || result.limited || result.operators) return result;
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
  if (!filter.query || searchTerms(filter.query)) return null;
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
