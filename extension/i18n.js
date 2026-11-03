// Raf arayüz dilleri.
// Mesajlar _locales/<dil>/messages.json dosyalarındadır (chrome.i18n biçimi). Bildirim
// metinleri tarayıcıdan bağımsız olarak bu modülle okunur; böylece kullanıcı Raf için
// tarayıcı dilinden farklı bir dil seçebilir ve Chrome/Firefox aynı davranır.
// Manifest metinleri (__MSG_...__) tarayıcının kendi chrome.i18n desteğiyle çözülür.

export const LOCALES = ['en', 'tr', 'zh_CN', 'hi', 'es', 'fr', 'ar'];
export const DEFAULT_LOCALE = 'en';
// Dil seçicide her dil kendi adıyla gösterilir (çevrilmez).
export const NATIVE_NAMES = {en: 'English', tr: 'Türkçe', zh_CN: '中文（简体）', hi: 'हिन्दी',
  es: 'Español', fr: 'Français', ar: 'العربية'};
const RTL = new Set(['ar']);

let messages = {};
let fallback = {};
let active = DEFAULT_LOCALE;

export function normalizeLocale(tag) {
  if (!tag) return null;
  const lower = String(tag).replace(/-/g, '_').toLowerCase();
  const exact = LOCALES.find(locale => locale.toLowerCase() === lower);
  if (exact) return exact;
  const base = lower.split('_')[0];
  if (base === 'zh') return 'zh_CN';
  return LOCALES.find(locale => locale.toLowerCase() === base) || null;
}

// chrome.i18n ile aynı kurallar: $AD$ yer tutucusu "content" değerine, $1..$9 sırayla
// verilen değerlere, $$ tek $ işaretine dönüşür.
export function formatMessage(entry, substitutions = []) {
  if (!entry || typeof entry.message !== 'string') return null;
  const values = (Array.isArray(substitutions) ? substitutions : [substitutions]).map(value => String(value ?? ''));
  const placeholders = {};
  for (const [name, item] of Object.entries(entry.placeholders || {})) placeholders[name.toLowerCase()] = item.content;
  const expanded = entry.message.replace(/\$([A-Za-z0-9_@]+)\$/g,
    (match, name) => name.toLowerCase() in placeholders ? placeholders[name.toLowerCase()] : match);
  return expanded.replace(/\$(\$|[1-9])/g, (match, digit) => digit === '$' ? '$' : (values[Number(digit) - 1] ?? ''));
}

export function setMessages(locale, primary, english = primary) {
  active = normalizeLocale(locale) || DEFAULT_LOCALE;
  messages = primary || {};
  fallback = english || {};
}

export const has = key => Boolean(messages[key] || fallback[key]);

export function t(key, ...substitutions) {
  const entry = messages[key] || fallback[key];
  return entry ? formatMessage(entry, substitutions) : key;
}

// Sayıya göre çoğul biçim: önce key_<kategori> (one, few, many...), yoksa key_other.
export function tp(key, count, ...rest) {
  let category = 'other';
  try { category = new Intl.PluralRules(bcp47()).select(Number(count)); } catch {}
  const chosen = has(`${key}_${category}`) ? `${key}_${category}` : `${key}_other`;
  return t(chosen, String(count), ...rest);
}

export const locale = () => active;
export const bcp47 = () => active.replace('_', '-');
export const direction = () => RTL.has(active) ? 'rtl' : 'ltr';

async function loadCatalog(api, code) {
  const response = await fetch(api.runtime.getURL(`_locales/${code}/messages.json`));
  if (!response.ok) throw Error(`HTTP ${response.status}`);
  return response.json();
}

export async function storedLanguage(api) {
  try { return (await api.storage.local.get('uiLanguage')).uiLanguage || 'auto'; } catch { return 'auto'; }
}

// Hiçbir koşulda reddedilmez; katalog yüklenemezse t() anahtarı döndürür.
export async function initI18n(api = globalThis.browser ?? globalThis.chrome) {
  try {
    const chosen = await storedLanguage(api);
    let browserTag = globalThis.navigator?.language;
    try { browserTag = api.i18n.getUILanguage() || browserTag; } catch {}
    const code = (chosen !== 'auto' && normalizeLocale(chosen)) || normalizeLocale(browserTag) || DEFAULT_LOCALE;
    const english = await loadCatalog(api, DEFAULT_LOCALE).catch(() => ({}));
    const primary = code === DEFAULT_LOCALE ? english : await loadCatalog(api, code).catch(() => english);
    setMessages(code, primary, english);
  } catch {}
  return active;
}

// data-i18n="anahtar" → metin; data-i18n-title / -placeholder / -aria-label → öznitelik.
export function applyI18n(root = globalThis.document) {
  for (const element of root.querySelectorAll('[data-i18n]')) element.textContent = t(element.dataset.i18n);
  for (const attribute of ['title', 'placeholder', 'aria-label']) {
    for (const element of root.querySelectorAll(`[data-i18n-${attribute}]`))
      element.setAttribute(attribute, t(element.getAttribute(`data-i18n-${attribute}`)));
  }
  const html = root.documentElement;
  if (html) { html.lang = bcp47(); html.dir = direction(); }
}
