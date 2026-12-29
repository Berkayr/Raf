import {t, bcp47} from './i18n.js';
import {LEGACY_AUTO_NAME} from './settings-migration.js';

// Native messaging host name; the Python host and installers use the same constant.
export const HOST = 'raf_host';
export const STATUS_NOTIFICATION_ID = 'raf-status';
// Exclude browser internal pages and extension pages, including Raf itself.
// Both Chromium and Firefox internal URL schemes are covered.
export const internal = url => !url || /^(?:brave|chrome|chrome-extension|about|devtools|moz-extension|safari-web-extension|resource|view-source|edge|vivaldi|data|blob|javascript):/i.test(url);
// `includePinned` is an options object, not a boolean, because callers pass `eligible` straight to Array#filter.
export const eligible = (tab, options) => !tab.incognito && (options?.includePinned === true || !tab.pinned) && !internal(tab.url);
export function tabsToDiscard(tabs, windowId) {
  return tabs.filter(tab => !tab.incognito && tab.windowId === windowId && !tab.active && !tab.pinned &&
    !tab.audible && !tab.discarded);
}

export function helperErrorMessage(raw, translate = t) {
  const message = String(raw || '').trim();
  if (!message) return translate('errHelperDisconnected');
  if (/specified native messaging host not found|no such native application|host not found/i.test(message))
    return translate('errHelperNotFound');
  if (/forbidden|access denied|access to the specified native messaging host/i.test(message))
    return translate('errHelperForbidden');
  if (/native host has exited|communicating with the native messaging host|disconnected/i.test(message))
    return translate('errHelperDisconnected');
  return message;
}

const clampInt = (value, min, max, fallback) => {
  const n = Number(value);
  if (value === '' || value === null || value === undefined || !Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(n)));
};

export function normalizeNumericSettings(raw = {}) {
  return {
    open_confirmation_threshold: clampInt(raw.open_confirmation_threshold, 1, 1000, 8),
    open_batch_size: clampInt(raw.open_batch_size, 1, 100, 5),
    autosave_minutes: clampInt(raw.autosave_minutes, 0, 10080, 15),
    autosave_count: clampInt(raw.autosave_count, 1, 500, 50),
    autosave_days: clampInt(raw.autosave_days, 1, 3650, 14),
    open_limit: clampInt(raw.open_limit, 1, 1000, 100)
  };
}

export const reminderNotificationId = alarmName => String(alarmName || '');

export async function handleNotificationButton(id, index, undoSave, onError) {
  if (id !== STATUS_NOTIFICATION_ID || index !== 0) return false;
  try {
    await undoSave();
  } catch (error) {
    await onError?.(error);
  }
  return true;
}

export async function handleNotificationClick(id, clear, openLibrary) {
  const isReminder = typeof id === 'string' && id.startsWith('reminder:');
  if (id !== STATUS_NOTIFICATION_ID && !isReminder) return false;
  await clear?.(id);
  const groupId = isReminder ? id.split(':')[1] || null : null;
  await openLibrary?.(groupId);
  return true;
}

export function effectiveSortKey(tab) {
  const dated = Boolean(tab.added);
  const instant = Date.parse(tab.added || tab.imported || '') || 0;
  const order = Number.isInteger(tab.source_order) ? tab.source_order : Number.MAX_SAFE_INTEGER;
  return {instant, order: dated ? 0 : order, dated};
}

export function compareTimeRows(a, b, direction = 'newest') {
  const x = effectiveSortKey(a), y = effectiveSortKey(b);
  const primary = direction === 'oldest' ? x.instant - y.instant : y.instant - x.instant;
  if (primary) return primary;
  const secondary = direction === 'oldest' ? y.order - x.order : x.order - y.order;
  return secondary || String(a.group || '').localeCompare(String(b.group || '')) ||
    String(a.id || '').localeCompare(String(b.id || ''));
}

export function matchesColorAndTag(group,color,tag){
  return (!color || group.color===color) && (!tag || (group.tags||[]).includes(tag));
}
export const hasTabs = group => Number(group.tab_count)>0;
export function requireOpenTabs(tabs, selected=false){
  if(!tabs.length)throw Error(selected?t('errTabMissing'):t('errGroupEmpty'));
  return tabs;
}
export async function prepareSavedGroups(groups, settings, call, showLibrary){
  if(settings.open_library_after_save)await showLibrary();
  await call({op:'write_last_save',groups:groups.map(g=>({id:g.id,summary:g.summary})),tabs:[]});
}
export function toggleGroupList(id, list, title, collapsed, expanded, compact){
  if(list.hidden){collapsed.delete(id);expanded.add(id);}
  else {collapsed.add(id);expanded.delete(id);}
  list.hidden=collapsed.has(id)||(compact&&!expanded.has(id));
  title.dataset.collapsed=list.hidden?'1':'';
  title.setAttribute?.('aria-expanded',String(!list.hidden));
}

export function sortGroups(groups,mode){
  const locale=bcp47();
  return [...groups].sort((a,b)=>mode==='name' ? a.name.localeCompare(b.name,locale) :
    mode==='tab_count' ? b.tab_count-a.tab_count || a.name.localeCompare(b.name,locale) :
    mode==='newest_tab' ? (a.newest_source&&a.newest_source===b.newest_source ?
      (a.newest_source_order??Infinity)-(b.newest_source_order??Infinity) :
      (b.newest_tab||0)-(a.newest_tab||0)) ||
      (a.newest_source_order??Infinity)-(b.newest_source_order??Infinity) :
    mode==='last_opened' ? String(b.last_opened||'').localeCompare(String(a.last_opened||'')) :
    mode==='folder' ? String(a.folder||'').localeCompare(String(b.folder||'')) || a.name.localeCompare(b.name,locale) :
    mode==='old' ? a.created.localeCompare(b.created) :
    mode==='updated' ? b.updated.localeCompare(a.updated) :
    mode==='importance' ? Number(b.priority||0)-Number(a.priority||0) :
    mode==='color' ? String(a.color||'').localeCompare(String(b.color||'')) :
    mode==='topic' ? String(a.topic||a.tags?.[0]||'').localeCompare(String(b.topic||b.tags?.[0]||''),locale) :
    mode==='due' ? String(a.due_date||'9999').localeCompare(String(b.due_date||'9999')) :
    b.created.localeCompare(a.created));
}

export function reconcileGroupCards(root, groups, changed, createCard) {
  const retained = new Map([...root.children].filter(node => node.dataset?.groupId)
    .map(node => [node.dataset.groupId, node]));
  const wanted = new Set(groups.map(group => group.id));
  for (const [id, card] of retained) if (!wanted.has(id)) {
    card.remove();
    retained.delete(id);
  }
  for (const [index, group] of groups.entries()) {
    let card = retained.get(group.id);
    if (!card || changed.has(group.id)) {
      const replacement = createCard(group);
      if (card) card.replaceWith(replacement);
      card = replacement;
    }
    if (root.children[index] !== card) root.insertBefore(card, root.children[index] || null);
  }
}

export function computeStatistics(groups, documents, now = Date.now()) {
  const tabs = documents.flatMap(doc => doc.tabs || []);
  const sites = new Map(), openedSites = new Map(), addresses = new Map();
  const savedDates = [], openedDates = [], folders = new Map();
  let neverOpened = 0, stale90 = 0, undated = 0, thisWeek = 0, reminders = 0;
  const upcoming = [];
  for (const group of groups) {
    const folder = group.folder || t('root');
    folders.set(folder, (folders.get(folder) || 0) + 1);
    if (group.snooze_until && new Date(group.snooze_until).getTime() > now) {
      reminders++; upcoming.push({title:group.name,when:group.snooze_until});
    }
  }
  for (const tab of tabs) {
    const address = tab.url || '';
    addresses.set(address, (addresses.get(address) || 0) + 1);
    let site = '';
    try { site = new URL(address).hostname || t('localFile'); } catch { site = t('otherSite'); }
    sites.set(site, (sites.get(site) || 0) + 1);
    openedSites.set(site, (openedSites.get(site) || 0) + Number(tab.open_count || 0));
    const added = tab.added && new Date(tab.added).getTime();
    if (Number.isFinite(added) && added > 0) {
      savedDates.push(added);
      if (added >= now - 7 * 86400000) thisWeek++;
    } else undated++;
    const opened = tab.last_opened && new Date(tab.last_opened).getTime();
    if (Number.isFinite(opened) && opened > 0) {
      openedDates.push(opened);
      if (opened < now - 90 * 86400000) stale90++;
    } else neverOpened++;
    if (tab.snooze_until && new Date(tab.snooze_until).getTime() > now) {
      reminders++; upcoming.push({title:tab.title||address,when:tab.snooze_until});
    }
  }
  const descending = map => [...map].sort((a,b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  return {
    groups: groups.length, tabs: tabs.length, siteCount: sites.size,
    duplicateAddresses: [...addresses.values()].filter(count => count > 1).length,
    neverOpened, stale90, undated, thisWeek, reminders,
    upcoming: upcoming.sort((a,b)=>a.when.localeCompare(b.when)).slice(0,5),
    sites: descending(sites), openedSites: descending(openedSites), folders: descending(folders),
    mostOpened: [...tabs].sort((a,b) => Number(b.open_count || 0) - Number(a.open_count || 0))
      .filter(tab => Number(tab.open_count || 0) > 0).slice(0,10),
    recentOpened: [...tabs].filter(tab => tab.last_opened)
      .sort((a,b) => String(tab.last_opened).localeCompare(String(a.last_opened))).slice(0,5),
    savedDates, openedDates,
    starred: groups.filter(group => group.starred).length,
    tasks: groups.filter(group => group.task).length,
    archived: groups.filter(group => group.archived).length
  };
}

export function timeBuckets(stats, range = '30d', now = Date.now()) {
  const days = {'7d': 7, '30d': 30}[range] || 0;
  const month = !days;
  const format = value => {
    const date = new Date(value);
    return month ? `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}` :
      `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}`;
  };
  const firstDay=new Date(now);
  firstDay.setHours(0,0,0,0);
  firstDay.setDate(firstDay.getDate()-(days||30)+1);
  const start = days ? firstDay.getTime() :
    range === '12m' ? now - 365 * 86400000 : 0;
  const buckets = new Map();
  if(days){
    for(let offset=days-1;offset>=0;offset--){
      const date=new Date(now);
      date.setHours(12,0,0,0);
      date.setDate(date.getDate()-offset);
      const key=format(date);
      buckets.set(key,{label:key,saved:0,opened:0});
    }
  }
  const add = (dates, field) => {for (const value of dates) if (value >= start && value <= now) {
    const key = format(value);
    if (!buckets.has(key)) buckets.set(key,{label:key,saved:0,opened:0});
    buckets.get(key)[field]++;
  }};
  add(stats.savedDates,'saved');
  add(stats.openedDates,'opened');
  return [...buckets.values()].sort((a,b) => a.label.localeCompare(b.label));
}

export function openingPlan(count, singleTab, settings = {}) {
  const limit = Number(settings.open_limit || 100);
  if (count > limit) throw Error(t('errMaxTabs',limit));
  return {
    confirm: !singleTab && settings.confirm_open !== false &&
      count > Number(settings.open_confirmation_threshold ?? 8),
    target: settings.open_target || 'current',
    discard: settings.discard_tabs !== false,
    batch: Math.max(1,Number(settings.open_batch_size) || 5),
    delay: 300
  };
}

export async function ensureLibrary(api, libraryUrl) {
  const isLibrary = url => url === libraryUrl ||
    url?.startsWith(libraryUrl + '?') || url?.startsWith(libraryUrl + '#');
  const existing = (await api.tabs.query({})).find(t => !t.incognito && isLibrary(t.url) &&
    (!t.pendingUrl || isLibrary(t.pendingUrl)));
  if (existing) {
    await api.windows.update?.(existing.windowId,{focused:true});
    await api.tabs.update(existing.id,{active:true});
    return existing;
  }
  return api.tabs.create({url:libraryUrl,active:true});
}

// Chrome serializes this function into the tab, which may have navigated since the save began.
export function youtubePlaybackSeconds(page = location, doc = document) {
  if (page.origin !== 'https://www.youtube.com' || page.pathname !== '/watch') return 0;
  return doc.querySelector('video')?.currentTime || 0;
}

export async function tabGroupMeta(api, tab) {
  if(tab.groupId == null || tab.groupId < 0 || !api.tabGroups)return {tab_group:null};
  // The group can disappear while the window is being saved; the address matters more than its group.
  const group=await api.tabGroups.get(tab.groupId).catch(()=>null);
  if(!group)return {tab_group:null};
  return {tab_group:{name:group.title||'',color:group.color,collapsed:group.collapsed}};
}

export async function restoreGroups(opened, api, fallbackName, collapsed=false, fallbackColor='grey') {
  // Browsers without tab group APIs keep restored tabs ungrouped.
  if(!api.tabs?.group||!api.tabGroups)return;
  const buckets=new Map();
  for(const {tab,result} of opened){
    const data=tab.tab_group||{};
    const key=JSON.stringify([data.name||fallbackName,data.color||fallbackColor]);
    if(!buckets.has(key))buckets.set(key,[]);
    buckets.get(key).push(result);
  }
  for(const [key,tabs] of buckets){
    const [title,color]=JSON.parse(key);
    // Without a window the browser moves the tabs to the focused one, which may have changed while they opened.
    const {windowId}=tabs[0];
    const id=await api.tabs.group({tabIds:tabs.map(tab=>tab.id),...(windowId===undefined?{}:{createProperties:{windowId}})});
    await api.tabGroups.update(id,{title,color,collapsed});
  }
}

export async function undoGroups(saved, trash, reopen, checkpoint = async()=>{}) {
  await checkpoint(saved);
  for(const group of saved.groups){
    if(group.trash_file)continue;
    const result=await trash(group);
    group.trash_file=result?.file || true;
    await checkpoint(saved);
  }
  let failed=false;
  for(const tab of saved.tabs){
    if(tab.opened)continue;
    try{await reopen(tab);}
    catch{failed=true;continue;}
    tab.opened=true;
    // shortcut: creation and checkpoint are separate; reconcile tab IDs if crash-atomic undo is required.
    await checkpoint(saved);
  }
  if(failed)throw Error(t('undoIncomplete',saved.tabs.filter(tab=>tab.opened).length,
    saved.tabs.filter(tab=>!tab.opened).length));
}

// Reminders still ahead in a group: the group's own (tabId undefined) and each saved tab's.
export function dueReminders({fields = {}, tabs = []} = {}, now = Date.now()) {
  const due = [];
  for (const {tabId, when, repeat} of reminders({fields, tabs})) {
    const next = when > now ? when : nextReminder(when, repeat, now);
    if (next) due.push({tabId, when: next});
  }
  return due;
}

export function reminders({fields = {}, tabs = []}) {
  return [[undefined, fields], ...tabs.filter(tab => tab.id).map(tab => [tab.id, tab])]
    .map(([tabId, item]) => ({tabId, when: Date.parse(item.snooze_until), repeat: item.snooze_repeat}))
    .filter(({when}) => Number.isFinite(when));
}

// A monthly reminder set on the 29th-31st stores that day; a short month would otherwise move it for good.
export function reminderRepeat(choice, when) {
  const day = new Date(when).getDate();
  return choice === 'monthly' && day > 28 ? 'monthly-' + day : choice || null;
}

// The first round after now at the same local time. Null when the reminder does not repeat.
export function nextReminder(when, repeat, now = Date.now()) {
  const [unit, day] = String(repeat || '').split('-');
  if (!Number.isFinite(when) || !['daily', 'weekly', 'monthly'].includes(unit)) return null;
  const start = new Date(when);
  // Start close to now; a reminder missed for years needs no round-by-round walk.
  const days = unit === 'daily' ? 1 : 7;
  let round = unit === 'monthly'
    ? Math.max(1, (new Date(now).getFullYear() - start.getFullYear()) * 12 + new Date(now).getMonth() - start.getMonth())
    : Math.max(1, Math.floor((now - when) / 86400000 / days));
  for (;; round++) {
    const next = new Date(start);
    if (unit === 'monthly') {
      next.setDate(1);
      next.setMonth(next.getMonth() + round);
      next.setDate(Math.min(Number(day) || start.getDate(), new Date(next.getFullYear(), next.getMonth() + 1, 0).getDate()));
    } else next.setDate(next.getDate() + round * days);
    if (next.getTime() > now) return next.getTime();
  }
}

// The value a datetime-local field takes: local time without a zone.
export function localDateTime(when) {
  const date = new Date(when);
  return new Date(when - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

export function reminderTime(choice, current = new Date()) {
  const result=new Date(current);
  if(choice==='one_hour')result.setTime(result.getTime()+3600000);
  else if(choice==='tomorrow_09'){result.setDate(result.getDate()+1);result.setHours(9,0,0,0);}
  else if(choice==='monday_09'){
    const days=(8-result.getDay())%7 || 7;
    result.setDate(result.getDate()+days);result.setHours(9,0,0,0);
  } else {
    const custom=new Date(choice);
    if(!Number.isFinite(custom.getTime()))throw Error(t('errInvalidDate'));
    return custom.getTime();
  }
  return result.getTime();
}

function withoutPlayback(address) {
  try {
    const url=new URL(address);
    if(url.hostname!=='www.youtube.com'||url.pathname!=='/watch')return address;
    url.searchParams.delete('t');
    return url.href;
  } catch { return address; }
}

export async function buildLiveTabs(existing, browserTabs, metadata, at = new Date().toISOString()) {
  // A saved row can differ from the open tab: tracking cleanup, a playback position or a blocked address.
  const previous=new Map();
  const remember=(address,tab)=>{
    if(!address)return;
    if(!previous.has(address))previous.set(address,[]);
    previous.get(address).push(tab);
  };
  for(const tab of existing)for(const address of new Set([tab.blocked_url??tab.url,tab.original_url,
    withoutPlayback(tab.url)]))remember(address,tab);
  const open=browserTabs.filter(eligible),used=new Set(),matched=new Map();
  const match=(tab,rows)=>{
    const row=rows.find(row=>!used.has(row));
    if(row){used.add(row);matched.set(tab,row);}
  };
  // Exact addresses first, so a similar address cannot take the row of another open tab.
  for(const tab of open)match(tab,(previous.get(tab.url)??[]).filter(row=>(row.blocked_url??row.url)===tab.url));
  for(const tab of open)if(!matched.has(tab))
    match(tab,[...previous.get(tab.url)??[],...previous.get(withoutPlayback(tab.url))??[]]);
  return Promise.all(open.map(async tab=>{
    const old=matched.get(tab);
    return old?{...old,title:tab.title||old.title}:{title:tab.title||tab.url,url:tab.url,
      added:at,open_count:0,...await metadata(tab)};
  }));
}

export function cleanUrl(address, enabled = false) {
  if (!enabled || !/^https?:/i.test(address || '')) return {url: address};
  const url = new URL(address);
  for (const key of [...url.searchParams.keys()]) {
    if (/^utm_/i.test(key) || ['fbclid', 'gclid', 'mc_eid', 'ref'].includes(key.toLowerCase())) url.searchParams.delete(key);
  }
  return url.href === address ? {url: address} : {url: url.href, original_url: address};
}

// Recheck save eligibility because a tab can be pinned after the initial snapshot.
export async function closableTabs(tabs, get) {
  const current = await Promise.all(tabs.map(tab => get(tab.id).catch(() => null)));
  return tabs.filter((tab, index) => {
    const now = current[index];
    return now && eligible(now) && now.url === tab.url && (!now.pendingUrl || now.pendingUrl === tab.url);
  });
}

export const isAutoNamed = group => group.name_source === 'automatic' || LEGACY_AUTO_NAME.test(group.name || '');

export function automaticGroupLabel(group, tabs) {
  if (!isAutoNamed(group)) return '';
  const locale = bcp47();
  const names = tabs.map(tab => {
    try {
      const site = new URL(tab.url).hostname.replace(/^www\./, '').split('.')[0];
      return site.charAt(0).toLocaleUpperCase(locale) + site.slice(1);
    } catch { return ''; }
  }).filter(Boolean);
  return [...new Set(names)].slice(0, 3).join(', ');
}

// Names a saved window after its most common sites; the date is already shown on the card.
export function siteName(tabs) {
  const counts = new Map();
  for (const tab of tabs) {
    let host;
    try {
      const url = new URL(tab.url);
      if (!/^https?:$/.test(url.protocol)) continue;
      host = url.hostname.replace(/^www\./, '');
    } catch { continue; }
    if (host) counts.set(host, (counts.get(host) || 0) + 1);
  }
  const hosts = [...counts.keys()].sort((a, b) => counts.get(b) - counts.get(a));
  if (!hosts.length) return '';
  const rest = hosts.length - 2;
  return hosts.slice(0, 2).join(', ') + (rest > 0 ? ` +${rest}` : '');
}

export const excludedSite = (address, domains = []) => domains.some(domain => {
  try { const host = new URL(address).hostname; return host === domain || host.endsWith('.' + domain); }
  catch { return false; }
});

export async function saveWindows(windows, write, close, options = {}) {
  const groups = [];
  const closings = [];
  const savedTabs = [];
  let skipped = 0, known = 0;
  try {
  for (const [index, window] of windows.entries()) {
    if (window.incognito) continue;
    const tabs = (window.tabs || []).filter(tab => {
      if (!eligible(tab, options)) { skipped++; return false; }
      if (excludedSite(tab.url, options.excludedDomains)) { skipped++; return false; }
      return true;
    });
    if (!tabs.length) continue;
    const unsaved = [];
    for (const tab of tabs) if (!await options.isSaved?.(tab)) unsaved.push(tab);
    known += tabs.length - unsaved.length;
    // Pinned tabs are saved but stay open.
    const closing = tabs.filter(tab => !tab.pinned);
    if (closing.length || unsaved.length) closings.push(closing);
    if (!unsaved.length) continue;
    const rows = await Promise.all(unsaved.map(async tab => {
      const address=cleanUrl(tab.url, options.cleanTracking);
      const {youtubeSeconds,...meta}=options.tabMeta ? await options.tabMeta(tab) : {};
      if(Number.isFinite(youtubeSeconds) && youtubeSeconds>0){
        const url=new URL(address.url);url.searchParams.set('t',String(Math.floor(youtubeSeconds))+'s');
        address.url=url.href;
      }
      // Pinned tabs are only recorded as pinned when the user opted in; otherwise they never get here.
      return {title:tab.title||tab.url,...address,pinned:options.includePinned===true&&tab.pinned===true,source_window:index,...meta};
    }));
    const payload = {
      op: 'create', name: options.name || siteName(unsaved) || t('autoNameWindow',new Date().toLocaleString(bcp47())),
      tabs: options.linkRows ? options.linkRows(unsaved, rows) : rows,
      // Automatic names are identified independently of their translated display text.
      fields: {system: options.system || null, ...(!options.name || options.autoNamed ? {name_source: 'automatic'} : {})}
    };
    const saved = await write(payload);
    if (!saved?.id || !saved?.summary) throw Error(t('errNotVerified'));
    groups.push(saved);
    await options.onGroup?.(saved, window);
  }
  if (closings.length && options.prepare) await options.prepare(groups);
  } catch (error) {
    const failures = [];
    if(groups.length && !options.rollback)throw Error(t('errSavePartial',groups.length,error.message));
    for (const group of groups) {
      try { await options.rollback?.(group); } catch (failure) { failures.push(failure.message); }
    }
    if (failures.length) throw Error(t('errSaveRollbackFailed',failures.join('; '),error.message));
    if (groups.length) throw Error(t('errSaveRolledBack',error.message));
    throw error;
  }
  for (const tabs of closings) {
    const closable = options.getTab ? await closableTabs(tabs, options.getTab) : tabs;
    if (!closable.length) continue;
    const removed = await close(closable.map(tab => tab.id));
    // A close handler may report partial success for the Undo record.
    savedTabs.push(...(Array.isArray(removed) ? closable.filter(tab => removed.includes(tab.id)) : closable));
    // A crash between removal and this checkpoint can leave the latest batch unrecorded.
    await options.checkpoint?.(groups, savedTabs);
  }
  return {groups, skipped, known, savedTabs};
}

export function openMode(event = {}, locked = false) {
  return {keep: locked || Boolean(event.button === 1 || event.ctrlKey || event.metaKey),
    archive: Boolean(event.altKey), newWindow: Boolean(event.shiftKey),
    background: event.button === 1};
}

export async function restoreTabs(tabs, create, remove, mode, locked = false, options = {}) {
  const opened = new Array(tabs.length);
  const limit = Math.max(1, Math.min(tabs.length || 1, Number(options.concurrency) || 1));
  let next = 0, completed = 0, failure;
  await Promise.all(Array.from({length:limit}, async()=>{
    while (next < tabs.length && !failure) {
      const index = next++;
      try {
        const result = await create(tabs[index], index);
        if (!result?.id) throw Error(t('errTabNotOpened'));
        opened[index] = tabs[index];
        options.onProgress?.(++completed, tabs.length);
      } catch (error) { failure ||= error; }
    }
  }));
  if (failure) throw failure;
  if (!mode.keep && !locked && opened.length) await remove(opened);
  return opened;
}

// Merge host counts so www.example.com and example.com form one site, largest first.
export function mergeSites(rows) {
  const counts = new Map();
  for (const [host, count] of rows || []) {
    const site = String(host).toLowerCase().replace(/^www\./, '');
    counts.set(site, (counts.get(site) || 0) + Number(count || 0));
  }
  return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}

// Opening a site also lists its subdomains, so its count includes them.
export function siteTotals(rows) {
  const counts = new Map(mergeSites(rows));
  const totals = new Map(counts);
  for (const [site, count] of counts)
    for (let dot = site.indexOf('.'); dot >= 0; dot = site.indexOf('.', dot + 1)) {
      const parent = site.slice(dot + 1);
      if (counts.has(parent)) totals.set(parent, totals.get(parent) + count);
    }
  return [...totals].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}
