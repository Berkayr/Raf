import {normalizeDomain} from './cleanup.js';
import {autoCloseSetting, sessionsPermission} from './auto-close-journal.js';
import {supports} from './platform.js';
import {t} from './i18n.js';

export async function saveAutoCloseSetting(api, enabled) {
  if (enabled && supports.sessions) {
    // Permission denial still leaves URL-based Undo available.
    await api.permissions.request(sessionsPermission).catch(error =>
      console.warn('Raf sessions permission:', error.message));
  }
  await api.storage.local.set({[autoCloseSetting]: enabled});
  if (!enabled && supports.sessions) await api.permissions.remove(sessionsPermission).catch(error =>
    console.warn('Raf sessions permission:', error.message));
}

export function parseSiteList(value) {
  const sites = new Set();
  for (const entry of value.split(',').map(site => site.trim()).filter(Boolean)) {
    const domain = normalizeDomain(entry);
    if (!domain) throw Error(t('invalidSite', entry));
    sites.add(domain);
  }
  return [...sites].join(', ');
}

export function aiModeChange(control, storageMode) {
  return storageMode === 'helper' && control.value !== control.dataset.originalValue
    ? {ai_mode: control.value}
    : {};
}

export function trapDialogFocus(event) {
  if (event.key !== 'Tab') return;
  const focusable = [...event.currentTarget.querySelectorAll('button,input,select,textarea,[tabindex],summary,a[href]')]
    .filter(item => item.tabIndex >= 0 && !item.matches(':disabled') &&
      item.getClientRects().length && getComputedStyle(item).visibility === 'visible');
  const first = focusable[0], last = focusable.at(-1);
  if (!first || document.activeElement === (event.shiftKey ? first : last)) {
    event.preventDefault();
    (event.shiftKey ? last : first)?.focus();
  }
}

export function showDialog(dialog, invoker = document.activeElement) {
  if (dialog.open) return;
  dialog.showModal();
  dialog.addEventListener('keydown', trapDialogFocus);
  dialog.addEventListener('close', () => {
    if (dialog.open) return;
    dialog.removeEventListener('keydown', trapDialogFocus);
    if (document.activeElement === document.body || dialog.contains(document.activeElement))
      invoker?.focus();
  }, {once: true});
}

export const DONATE_URL = '';

export function appendDonation(panel, label, url = DONATE_URL) {
  if (!url) return;
  const row = document.createElement('p');
  row.className = 'meta';
  const link = document.createElement('a');
  link.href = url;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.textContent = label('supportRaf');
  row.append(label('donationMessage'), ' ', link);
  panel.append(row);
}

export function settingsTabs(dialog, heading, categories, label) {
  const nav = document.createElement('div');
  nav.className = 'settings-tabs';
  nav.setAttribute('role', 'tablist');
  nav.setAttribute('aria-labelledby', heading.id);
  const content = document.createElement('div');
  content.className = 'settings-content';
  const panels = {}, tabs = {};
  const keys = Object.keys(categories);
  const visibleKeys = () => keys.filter(name => !tabs[name].hidden);
  let active = keys[0];

  function select(key, focus = true) {
    const available = visibleKeys();
    const nextKey = available.includes(key) ? key : (available[0] ?? keys[0]);
    active = nextKey;
    for (const name of keys) {
      const chosen = name === nextKey && !tabs[name].hidden;
      tabs[name].setAttribute('aria-selected', String(chosen));
      tabs[name].tabIndex = chosen ? 0 : -1;
      panels[name].hidden = !chosen;
    }
    if (focus) tabs[nextKey]?.focus();
  }

  for (const [key, title] of Object.entries(categories)) {
    const tab = document.createElement('button');
    tab.id = 'settings-tab-' + key;
    tab.textContent = label(title);
    tab.setAttribute('role', 'tab');
    const panel = document.createElement('section');
    panel.id = 'settings-panel-' + key;
    panel.tabIndex = 0;
    panel.setAttribute('role', 'tabpanel');
    panel.setAttribute('aria-labelledby', tab.id);
    tab.setAttribute('aria-controls', panel.id);
    tab.addEventListener('click', () => select(key));
    tabs[key] = tab;
    panels[key] = panel;
    nav.append(tab);
    content.append(panel);
  }
  nav.addEventListener('keydown', event => {
    const available = visibleKeys();
    if (!available.length) return;
    const rtl = getComputedStyle(nav).direction === 'rtl';
    const offset = {ArrowLeft: rtl ? 1 : -1, ArrowRight: rtl ? -1 : 1, ArrowUp: -1, ArrowDown: 1}[event.key];
    const position = Math.max(0, available.indexOf(active));
    if (offset === undefined && !['Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? available.length - 1 :
      (position + offset + available.length) % available.length;
    select(available[next]);
  });
  const body = document.createElement('div');
  body.className = 'settings-body';
  body.append(nav, content);
  heading.after(body);
  select(active, false);
  return {
    panels,
    tabs,
    select,
    open(key) {
      showDialog(dialog);
      select(key ?? visibleKeys()[0] ?? keys[0]);
    }
  };
}
