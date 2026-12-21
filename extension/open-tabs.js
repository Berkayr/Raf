import {bcp47, t} from './i18n.js';

export const DEFAULT_OPEN_TABS_WARNING_THRESHOLD = 30;

export function updateOpenTabCount(status, windows, threshold) {
  let message = '';
  if (windows) {
    const count = windows.reduce((total, window) => total + window.tabs.length, 0);
    const format = new Intl.NumberFormat(bcp47());
    message = t('openTabsTotal', format.format(count));
    if (threshold > 0 && count > threshold) {
      message += ' ' + t('openTabsAboveThreshold', format.format(threshold));
    }
  }
  if (status.textContent !== message) status.textContent = message;
}

export function filterOpenTabs(windows, query, locale, {withNotesOnly = false, onlyIds} = {}) {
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
    tabs: tabs.filter(({id, title, url, note}) => (!onlyIds || onlyIds.has(id)) && (!withNotesOnly || note) &&
      (!term || [title, url, note].some(value => value?.toLocaleLowerCase(locale).includes(term))))
      .map(tab => ({...tab, duplicate: duplicates.has(tab.url)}))
  })).filter(window => window.tabs.length);
}

export function cleanupChoices({domains, duplicates, blank}, query, locale) {
  const term = query.trim().toLocaleLowerCase(locale);
  const matches = tab => [tab.title, tab.url, tab.pendingUrl].some(value =>
    value?.toLocaleLowerCase(locale).includes(term)) || !term;
  const entries = groups => groups.map(group => ({...group, tabs: group.tabs.filter(matches)}))
    .filter(group => group.tabs.length);
  return {
    domains: entries(domains),
    duplicates: entries(duplicates.map(({key, keep, extras}) => ({key, keep, tabs: extras}))),
    blank: blank.filter(matches)
  };
}

export function quickCleanupIds({duplicates, blank}) {
  const ids = blank.filter(tab => !tab.protectionReason).map(tab => tab.id);
  for (const {keep, extras} of duplicates) {
    const stable = [keep, ...extras].filter(tab => tab.url &&
      (!tab.pendingUrl || tab.pendingUrl === tab.url));
    const retained = new Set(stable.filter(tab => tab.protectionReason).map(tab => tab.url));
    for (const tab of stable) {
      if (retained.has(tab.url) && !tab.protectionReason) ids.push(tab.id);
      retained.add(tab.url);
    }
  }
  return ids;
}

export function agentTabs(windows, names = []) {
  const groups = new Set(names.map(name => name.trim().toLowerCase()).filter(Boolean));
  return windows.map(window => ({...window, tabs: window.tabs.filter(tab =>
    !tab.pinned && !tab.audible && !tab.pendingUrl && tab.status !== 'loading' &&
    (tab.url === 'about:blank' || !tab.url ||
      (tab.groupTitle && groups.has(tab.groupTitle.trim().toLowerCase()))))}));
}

export async function saveOrCloseAgentTabs(tabs, save, close) {
  const byWindow = new Map(), blank = [];
  for (const tab of tabs) {
    if (!tab.url || tab.url === 'about:blank') blank.push(tab);
    else byWindow.set(tab.windowId, [...(byWindow.get(tab.windowId) || []), tab]);
  }
  // Blank tabs have no Undo, so they stay open when saving the others fails.
  if (byWindow.size) await save([...byWindow].map(([id, tabs]) => ({id, tabs})));
  for (const tab of blank) await close(tab);
}
