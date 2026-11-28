export function filterOpenTabs(windows, query, locale) {
  const term = query.trim().toLocaleLowerCase(locale);
  const firstWindowByUrl = new Map();
  const duplicates = new Set();
  for (const {id, tabs} of windows) {
    for (const {url} of tabs) {
      if (!url) continue;
      if (!firstWindowByUrl.has(url)) firstWindowByUrl.set(url, id);
      else if (firstWindowByUrl.get(url) !== id) duplicates.add(url);
    }
  }
  return windows.map(({id, tabs}, index) => ({
    id,
    number: index + 1,
    tabs: tabs.filter(({title, url}) => [title, url].some(value =>
      value.toLocaleLowerCase(locale).includes(term)))
      .map(tab => ({...tab, duplicate: duplicates.has(tab.url)}))
  })).filter(window => window.tabs.length);
}
