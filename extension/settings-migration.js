export const LEGACY_AUTO_NAME = /^(Pencere|Sekmeler)\s+\d/;
// Compatibility table for settings saved by v1. User text is preserved.
const KEYS = {
  "takip_temizle": "clean_tracking",
  "dislanan_alanlar": "excluded_domains",
  "kopya": "duplicates",
  "kopya_baslik": "duplicate_title",
  "anlik_dakika": "autosave_minutes",
  "anlik_sayi": "autosave_count",
  "anlik_gun": "autosave_days",
  "kurallar": "rules",
  "acma_ust_sinir": "open_limit",
  "sekme_tarih_goster": "show_tab_date",
  "acma_onayi": "confirm_open",
  "acma_onay_esigi": "open_confirmation_threshold",
  "acma_hedefi": "open_target",
  "uyuyan_ac": "discard_tabs",
  "arka_planda_ac": "open_in_background",
  "acma_parti_boyutu": "open_batch_size",
  "cop_saklama": "trash_retention",
  "kaydedince_kutuphane_ac": "open_library_after_save",
  "eski_isaretleri_goster": "show_legacy_marks",
  "renk_anlamlari": "color_meanings",
  "ai_modu": "ai_mode",
  "ayiklama_kurallari": "cleanup_rules",
  "alan": "domain",
  "klasor": "folder",
  "adres_gorunumu": "address_display"
};
const VALUES = {izin_ver:'allow',reddet:'refuse',koru:'keep',guncelle:'update',
  serbest:'free',onayli:'approval',klasor:'folder',zaman:'time',sistem:'system',acik:'light',koyu:'dark'};
const ENUMS = new Set(['duplicates','duplicate_title','ai_mode','layout','theme']);

export function migrateOpeningSettings(settings) {
  return settings?.open_target==='incognito' ? {...settings,open_target:'new'} : settings;
}

export async function migrateOpenTabsWarningThreshold(local, run) {
  const {openTabsWarningThreshold: value} = await local.get('openTabsWarningThreshold');
  if (value === undefined) return;
  if (Number.isSafeInteger(value) && value >= 0) {
    const settings = await run({op: 'read_settings'});
    if (!Object.hasOwn(settings, 'open_tabs_warning_threshold')) {
      await run({op: 'write_settings', settings: {open_tabs_warning_threshold: value}});
    }
  }
  await local.remove('openTabsWarningThreshold');
}

export function migrateSettings(value) {
  if(Array.isArray(value))return value.map(migrateSettings);
  if(!value || typeof value!=='object')return value;
  const result={};
  for(const [key,item] of Object.entries(value)) {
    const name=KEYS[key]||key;
    const converted=ENUMS.has(name)&&typeof item==='string'?(VALUES[item]||item):migrateSettings(item);
    if(!(name in result)||name===key)result[name]=converted;
  }
  return migrateOpeningSettings(result);
}

export function migrateUiPrefs(value={}) {
  const prefs={...value};
  if(prefs.density!=='compact'&&prefs.density!=='comfortable')
    prefs.density=prefs.compact?'compact':'comfortable';
  delete prefs.compact;
  return prefs;
}

export function visibleFolderIds(folders,query='',locale) {
  if(!query)return null;
  const visible=new Set(), normalized=query.toLocaleLowerCase(locale);
  for(const folder of folders)if(folder.name.toLocaleLowerCase(locale).includes(normalized)){
    let current=folder;
    while(current&&!visible.has(current.id)){
      visible.add(current.id);current=folders.find(item=>item.id===current.parent);
    }
  }
  return visible;
}

export function hasAiHistory(groups,suggestions=[],journals=[]) {
  return groups.some(group=>group.ai_locked||group.ai)||suggestions.length>0||journals.length>0;
}

const pending=new WeakMap();
export function migrateStoredSettings(api) {
  if(!api?.storage?.local)return Promise.resolve();
  if(pending.has(api))return pending.get(api);
  const promise=(async()=>{
    const stored=await api.storage.local.get(null);
    if(!stored)return;
    if(stored.settingsSchema==='raf/v2'){
      const converted=migrateOpeningSettings(stored);
      if(converted!==stored)await api.storage.local.set({open_target:converted.open_target});
      return;
    }
    const converted=migrateSettings(stored);
    const changes=Object.fromEntries(Object.entries(converted).filter(([key,value])=>
      JSON.stringify(stored[key])!==JSON.stringify(value)));
    await api.storage.local.set({...changes,settingsSchema:'raf/v2'});
    const obsolete=Object.keys(stored).filter(key=>KEYS[key]&&KEYS[key]!==key);
    if(obsolete.length)await api.storage.local.remove(obsolete);
  })();
  pending.set(api,promise);
  promise.catch(()=>pending.delete(api));
  return promise;
}
