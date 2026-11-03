import {t, bcp47} from './i18n.js';

// Yerel ana bilgisayar (native host) adı. Mevcut kurulumlar buna bağlı; değiştirmeyin.
export const HOST = 'tr.berkay.raf';
// Kaydedilemeyen iç sayfalar: Chromium (brave:, chrome:, chrome-extension:, devtools:) ve
// Firefox (about:, moz-extension:, resource:, view-source:). Raf'ın kendi sayfası da bunlardandır.
export const internal = url => !url || /^(?:brave|chrome|chrome-extension|about|devtools|moz-extension|resource|view-source):/i.test(url);
export const eligible = tab => !tab.pinned && !internal(tab.url);

export function effectiveSortKey(tab) {
  const dated = Boolean(tab.eklendi);
  const instant = Date.parse(tab.eklendi || tab.ice_aktarma || '') || 0;
  const order = Number.isInteger(tab.kaynak_sira) ? tab.kaynak_sira : Number.MAX_SAFE_INTEGER;
  return {instant, order: dated ? 0 : order, dated};
}

export function compareTimeRows(a, b, direction = 'yeni') {
  const x = effectiveSortKey(a), y = effectiveSortKey(b);
  const primary = direction === 'eski' ? x.instant - y.instant : y.instant - x.instant;
  if (primary) return primary;
  const secondary = direction === 'eski' ? y.order - x.order : x.order - y.order;
  return secondary || String(a.grup || '').localeCompare(String(b.grup || '')) ||
    String(a.id || '').localeCompare(String(b.id || ''));
}

export function matchesColorAndTag(group,color,tag){
  return (!color || group.renk===color) && (!tag || (group.etiketler||[]).includes(tag));
}
export const hasTabs = group => Number(group.sekme_sayisi)>0;
export function requireOpenTabs(tabs, selected=false){
  if(!tabs.length)throw Error(selected?t('errTabMissing'):t('errGroupEmpty'));
  return tabs;
}
export async function prepareSavedGroups(groups, settings, call, showLibrary){
  await call({islem:'son_kayit_yaz',gruplar:groups.map(g=>({id:g.id,ozet:g.ozet}))});
  if(settings.kaydedince_kutuphane_ac)await showLibrary();
}
export function toggleGroupList(id, list, title, collapsed, expanded, compact){
  if(list.hidden){collapsed.delete(id);expanded.add(id);}
  else {collapsed.add(id);expanded.delete(id);}
  list.hidden=collapsed.has(id)||(compact&&!expanded.has(id));
  title.dataset.collapsed=list.hidden?'1':'';
}

export function sortGroups(groups,mode){
  const locale=bcp47();
  return [...groups].sort((a,b)=>mode==='name' ? a.ad.localeCompare(b.ad,locale) :
    mode==='tab_count' ? b.sekme_sayisi-a.sekme_sayisi || a.ad.localeCompare(b.ad,locale) :
    mode==='newest_tab' ? (a.en_yeni_kaynak&&a.en_yeni_kaynak===b.en_yeni_kaynak ?
      (a.en_yeni_kaynak_sira??Infinity)-(b.en_yeni_kaynak_sira??Infinity) :
      (b.en_yeni_sekme||0)-(a.en_yeni_sekme||0)) ||
      (a.en_yeni_kaynak_sira??Infinity)-(b.en_yeni_kaynak_sira??Infinity) :
    mode==='last_opened' ? String(b.son_acilis||'').localeCompare(String(a.son_acilis||'')) :
    mode==='folder' ? String(a.klasor||'').localeCompare(String(b.klasor||'')) || a.ad.localeCompare(b.ad,locale) :
    mode==='old' ? a.olusturma.localeCompare(b.olusturma) :
    mode==='updated' ? b.guncelleme.localeCompare(a.guncelleme) :
    mode==='importance' ? Number(b.onem||0)-Number(a.onem||0) :
    mode==='color' ? String(a.renk||'').localeCompare(String(b.renk||'')) :
    mode==='topic' ? String(a.konu||a.etiketler?.[0]||'').localeCompare(String(b.konu||b.etiketler?.[0]||''),locale) :
    mode==='due' ? String(a.son_tarih||'9999').localeCompare(String(b.son_tarih||'9999')) :
    b.olusturma.localeCompare(a.olusturma));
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
  const tabs = documents.flatMap(doc => doc.sekmeler || []);
  const sites = new Map(), openedSites = new Map(), addresses = new Map();
  const savedDates = [], openedDates = [], folders = new Map();
  let neverOpened = 0, stale90 = 0, undated = 0, thisWeek = 0, reminders = 0;
  const upcoming = [];
  for (const group of groups) {
    const folder = group.klasor || t('root');
    folders.set(folder, (folders.get(folder) || 0) + 1);
    if (group.erteleme && new Date(group.erteleme).getTime() > now) {
      reminders++; upcoming.push({title:group.ad,when:group.erteleme});
    }
  }
  for (const tab of tabs) {
    const address = tab.adres || '';
    addresses.set(address, (addresses.get(address) || 0) + 1);
    let site = '';
    try { site = new URL(address).hostname || t('localFile'); } catch { site = t('otherSite'); }
    sites.set(site, (sites.get(site) || 0) + 1);
    openedSites.set(site, (openedSites.get(site) || 0) + Number(tab.acilma_sayisi || 0));
    const added = tab.eklendi && new Date(tab.eklendi).getTime();
    if (Number.isFinite(added) && added > 0) {
      savedDates.push(added);
      if (added >= now - 7 * 86400000) thisWeek++;
    } else undated++;
    const opened = tab.son_acilis && new Date(tab.son_acilis).getTime();
    if (Number.isFinite(opened) && opened > 0) {
      openedDates.push(opened);
      if (opened < now - 90 * 86400000) stale90++;
    } else neverOpened++;
    if (tab.erteleme && new Date(tab.erteleme).getTime() > now) {
      reminders++; upcoming.push({title:tab.baslik||address,when:tab.erteleme});
    }
  }
  const descending = map => [...map].sort((a,b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  return {
    groups: groups.length, tabs: tabs.length, siteCount: sites.size,
    duplicateAddresses: [...addresses.values()].filter(count => count > 1).length,
    neverOpened, stale90, undated, thisWeek, reminders,
    upcoming: upcoming.sort((a,b)=>a.when.localeCompare(b.when)).slice(0,5),
    sites: descending(sites), openedSites: descending(openedSites), folders: descending(folders),
    mostOpened: [...tabs].sort((a,b) => Number(b.acilma_sayisi || 0) - Number(a.acilma_sayisi || 0))
      .filter(tab => Number(tab.acilma_sayisi || 0) > 0).slice(0,10),
    recentOpened: [...tabs].filter(tab => tab.son_acilis)
      .sort((a,b) => String(b.son_acilis).localeCompare(String(a.son_acilis))).slice(0,5),
    savedDates, openedDates,
    starred: groups.filter(group => group.yildiz).length,
    tasks: groups.filter(group => group.gorev).length,
    archived: groups.filter(group => group.arsiv).length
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
  const add = (dates, field) => {for (const value of dates) if (value >= start) {
    const key = format(value);
    if (!buckets.has(key)) buckets.set(key,{label:key,saved:0,opened:0});
    buckets.get(key)[field]++;
  }};
  add(stats.savedDates,'saved');
  add(stats.openedDates,'opened');
  return [...buckets.values()].sort((a,b) => a.label.localeCompare(b.label));
}

export function openingPlan(count, singleTab, settings = {}) {
  const limit = Number(settings.acma_ust_sinir || 100);
  if (count > limit) throw Error(t('errMaxTabs',limit));
  return {
    confirm: !singleTab && settings.acma_onayi !== false &&
      count > Number(settings.acma_onay_esigi ?? 8),
    target: settings.acma_hedefi || 'current',
    discard: settings.uyuyan_ac !== false,
    batch: Math.max(1,Number(settings.acma_parti_boyutu) || 5),
    delay: 300
  };
}

export async function ensureLibrary(api, libraryUrl) {
  const existing = (await api.tabs.query({})).find(t => t.url?.startsWith(libraryUrl));
  if (existing) {
    await api.windows.update(existing.windowId,{focused:true});
    await api.tabs.update(existing.id,{active:true});
    return existing;
  }
  return api.tabs.create({url:libraryUrl,active:true});
}

export async function tabGroupMeta(api, tab) {
  if(tab.groupId == null || tab.groupId < 0 || !api.tabGroups)return {sekme_grubu:null};
  const group=await api.tabGroups.get(tab.groupId);
  return {sekme_grubu:{ad:group.title||'',renk:group.color,daraltilmis:group.collapsed}};
}

export async function restoreGroups(opened, api, fallbackName, collapsed=false, fallbackColor='grey') {
  // Sekme grubu API'si olmayan tarayıcıda (bazı Firefox sürümleri) sekmeler grupsuz açık kalır.
  if(!api.tabs?.group||!api.tabGroups)return;
  const buckets=new Map();
  for(const {tab,result} of opened){
    const data=tab.sekme_grubu||{};
    const key=JSON.stringify([data.ad||fallbackName,data.renk||fallbackColor]);
    if(!buckets.has(key))buckets.set(key,[]);
    buckets.get(key).push(result.id);
  }
  for(const [key,ids] of buckets){
    const [title,color]=JSON.parse(key);
    const id=await api.tabs.group({tabIds:ids});
    await api.tabGroups.update(id,{title,color,collapsed});
  }
}

export async function undoGroups(saved, trash, reopen) {
  for(const group of saved.groups)await trash(group);
  for(const tab of saved.tabs)await reopen(tab);
}

export function reminderTime(choice, current = new Date()) {
  const result=new Date(current);
  if(choice==='1 saat')result.setHours(result.getHours()+1);
  else if(choice==='yarın 09:00'){result.setDate(result.getDate()+1);result.setHours(9,0,0,0);}
  else if(choice==='pazartesi 09:00'){
    const days=(8-result.getDay())%7 || 7;
    result.setDate(result.getDate()+days);result.setHours(9,0,0,0);
  } else {
    const custom=new Date(choice);
    if(!Number.isFinite(custom.getTime()))throw Error(t('errInvalidDate'));
    return custom.getTime();
  }
  return result.getTime();
}

export async function buildLiveTabs(existing, browserTabs, metadata, at = new Date().toISOString()) {
  const previous=new Map();
  for(const tab of existing){
    if(!previous.has(tab.adres))previous.set(tab.adres,[]);
    previous.get(tab.adres).push(tab);
  }
  return Promise.all(browserTabs.filter(eligible).map(async tab=>{
    const old=previous.get(tab.url)?.shift();
    return old?{...old,baslik:tab.title||old.baslik}:{baslik:tab.title||tab.url,adres:tab.url,
      eklendi:at,acilma_sayisi:0,...await metadata(tab)};
  }));
}

export function cleanUrl(address, enabled = false) {
  if (!enabled || !/^https?:/i.test(address || '')) return {adres: address};
  const url = new URL(address);
  for (const key of [...url.searchParams.keys()]) {
    if (/^utm_/i.test(key) || ['fbclid', 'gclid', 'mc_eid', 'ref'].includes(key.toLowerCase())) url.searchParams.delete(key);
  }
  return url.href === address ? {adres: address} : {adres: url.href, ozgun_adres: address};
}

export async function saveWindows(windows, write, close, options = {}) {
  const groups = [];
  const closings = [];
  const savedTabs = [];
  let skipped = 0;
  try {
  for (const [index, window] of windows.entries()) {
    const tabs = (window.tabs || []).filter(tab => {
      const excluded = options.excludedDomains?.some(domain => {
        try { const host = new URL(tab.url).hostname; return host === domain || host.endsWith('.' + domain); }
        catch { return false; }
      });
      if (!eligible(tab) || excluded) { skipped++; return false; }
      return true;
    });
    if (!tabs.length) continue;
    const payload = {
      islem: 'olustur', ad: options.name || t('autoNameWindow',new Date().toLocaleString(bcp47())),
      sekmeler: await Promise.all(tabs.map(async tab => {
        const address=cleanUrl(tab.url, options.cleanTracking);
        const {youtubeSeconds,...meta}=options.tabMeta ? await options.tabMeta(tab) : {};
        if(Number.isFinite(youtubeSeconds) && youtubeSeconds>0){
          const url=new URL(address.adres);url.searchParams.set('t',String(Math.floor(youtubeSeconds))+'s');
          address.adres=url.href;
        }
        return {baslik:tab.title||tab.url,...address,sabit:false,kaynak_pencere:index,...meta};
      })),
      // ad_kaynak: otomatik adlar dil bağımsız tanınsın (adın kendisi arayüz dilindedir).
      alanlar: {sistem: options.system || null, ...(!options.name || options.autoNamed ? {ad_kaynak: 'otomatik'} : {})}
    };
    const saved = await write(payload);
    if (!saved?.id || !saved?.ozet) throw Error(t('errNotVerified'));
    closings.push(tabs.map(tab => tab.id));
    savedTabs.push(...tabs);
    groups.push(saved);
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
  for (const ids of closings) await close(ids);
  return {groups, skipped, savedTabs};
}

export function openMode(event = {}, locked = false) {
  return {keep: locked || Boolean(event.button === 1 || event.ctrlKey || event.metaKey),
    archive: Boolean(event.altKey), newWindow: Boolean(event.shiftKey),
    background: event.button === 1};
}

export async function restoreTabs(tabs, create, remove, mode, locked = false) {
  const opened = [];
  for (const tab of tabs) {
    const result = await create(tab);
    if (!result?.id) throw Error(t('errTabNotOpened'));
    opened.push(tab);
  }
  if (!mode.keep && !locked && opened.length) await remove(opened);
  return opened;
}
