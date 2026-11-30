import {migrateStoredSettings} from './settings-migration.js';
// Languages supported by the Raf UI.
// Catalogs use the chrome.i18n format in _locales/<language>/messages.json.
// This module loads notifications independently of browser language.
// Users can choose a Raf language independently of the browser.
// The browser resolves manifest messages using chrome.i18n.

export const LOCALES = ['en', 'tr', 'zh_CN', 'hi', 'es', 'fr', 'ar', 'pl',
  'de', 'pt_BR', 'ja', 'ru', 'it', 'ko', 'id', 'nl', 'uk', 'vi'];
export const DEFAULT_LOCALE = 'en';
// Display language names in their own language.
export const NATIVE_NAMES = {en: 'English', tr: 'Türkçe', zh_CN: '中文（简体）', hi: 'हिन्दी',
  es: 'Español', fr: 'Français', ar: 'العربية', pl: 'Polski',
  de: 'Deutsch', pt_BR: 'Português (Brasil)', ja: '日本語', ru: 'Русский', it: 'Italiano', ko: '한국어',
  id: 'Bahasa Indonesia', nl: 'Nederlands', uk: 'Українська', vi: 'Tiếng Việt'};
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
  if (base === 'pt') return 'pt_BR';
  return LOCALES.find(locale => locale.toLowerCase() === base) || null;
}

// Follow chrome.i18n substitution rules for named and positional placeholders.
// A doubled dollar sign produces a literal dollar sign.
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

export function backupReasonLabel(reason) {
  const aliases = {'bookmarks-imports': 'backup_bookmarks_imported',
    'readingList-imports': 'backup_readingList_imported', 'bulk-trash-move': 'backup_bulk_move_to_trash'};
  const key = Object.hasOwn(aliases, reason) ? aliases[reason] : 'backup_' + String(reason).replace(/-/g, '_');
  return has(key) ? t(key) : reason;
}

// Choose a locale plural category, falling back to key_other.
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

// Catalog failures fall back to message keys without rejecting initialization.
export async function initI18n(api = globalThis.browser ?? globalThis.chrome) {
  try {
    await migrateStoredSettings(api).catch(()=>{});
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

// Apply translated text and attributes to annotated elements.
export function applyI18n(root = globalThis.document) {
  for (const element of root.querySelectorAll('[data-i18n]')) element.textContent = t(element.dataset.i18n);
  for (const attribute of ['title', 'placeholder', 'aria-label']) {
    for (const element of root.querySelectorAll(`[data-i18n-${attribute}]`))
      element.setAttribute(attribute, t(element.getAttribute(`data-i18n-${attribute}`)));
  }
  const html = root.documentElement;
  if (html) { html.lang = bcp47(); html.dir = direction(); }
}
