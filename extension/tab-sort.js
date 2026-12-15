// Pure ordering for "Sort tabs": returns tab ids in the new order (stable, never mutates the input).

export const SORT_KEYS = ['title', 'address', 'added'];

// Address order ignores the scheme and a leading "www." so http/https and www variants sit together.
const addressKey = url => String(url ?? '').replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').replace(/^www\./i, '').toLowerCase();
const addedTime = tab => {
  const time = Date.parse(tab.added);
  return Number.isFinite(time) ? time : null;
};

export function sortedTabIds(tabs, key, locale) {
  if (!SORT_KEYS.includes(key)) throw Error('Invalid sort key: ' + key);
  const collator = new Intl.Collator(locale, {numeric: true, sensitivity: 'base'});
  const rows = tabs.map((tab, index) => ({tab, index}));
  const compare = {
    title: (a, b) => collator.compare(a.tab.title || a.tab.url || '', b.tab.title || b.tab.url || ''),
    address: (a, b) => {
      const left = addressKey(a.tab.url), right = addressKey(b.tab.url);
      return left < right ? -1 : left > right ? 1 : 0;
    },
    // Oldest first; tabs without a date (imports) go last in their original order.
    added: (a, b) => {
      const left = addedTime(a.tab), right = addedTime(b.tab);
      return left === right ? 0 : left === null ? 1 : right === null ? -1 : left - right;
    }
  }[key];
  return rows.sort((a, b) => compare(a, b) || a.index - b.index).map(({tab}) => tab.id);
}

const same = (a, b) => a.length === b.length && a.every((id, index) => id === b[index]);

// Builds the organize plan for one group, or null when the tabs are already in that order.
export function sortPlan(group, tabs, key, locale) {
  const order = sortedTabIds(tabs, key, locale);
  if (same(order, tabs.map(tab => tab.id))) return null;
  return {ops: [{op: 'sort_tabs', group: group.id, expected_revision: group.revision, order}]};
}
