// Appearance preferences: theme, accent colour and page background.
// Stored per browser in storage.local ("appearance") and mirrored to localStorage
// so the next page load can paint with the right colours before storage answers.

export const ACCENTS = {
  indigo: '#5b5bd6', blue: '#2563eb', teal: '#0d9488', green: '#16a34a', amber: '#d97706',
  rose: '#e11d48', pink: '#db2777', violet: '#7c3aed', graphite: '#52525b'
};
export const THEME_PRESETS = {
  presetRose: {theme: 'light', accent: ACCENTS.rose, background: 'color', backgroundColor: '#fff1f2'},
  presetMidnight: {theme: 'dark', accent: ACCENTS.indigo, background: 'color', backgroundColor: '#141426'}
};
export const DEFAULT_APPEARANCE = Object.freeze({
  theme: 'system', accent: ACCENTS.indigo, background: 'none',
  backgroundColor: '#fde2ec', image: '', dim: 35
});
const THEMES = ['system', 'light', 'dark'];
const BACKGROUNDS = ['none', 'tint', 'color', 'image'];
const LEGACY_THEME = {auto: 'system', sistem: 'system', acik: 'light', koyu: 'dark'};
const MIRROR = 'raf.appearance';
const HEX = /^#[0-9a-f]{6}$/i;

const pick = (value, allowed, fallback) => allowed.includes(value) ? value : fallback;

function parseHex(hex) {
  const clean = HEX.test(hex) ? hex.slice(1) : DEFAULT_APPEARANCE.accent.slice(1);
  return [0, 2, 4].map(i => parseInt(clean.slice(i, i + 2), 16));
}

function toHex(rgb) {
  return '#' + rgb.map(v => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('');
}

// Dark theme mixes 72% --accent-base with 28% white in sRGB.
export function effectiveAccent(hex, dark = false) {
  const rgb = parseHex(hex);
  if (!dark) return toHex(rgb);
  return toHex(rgb.map(v => v * 0.72 + 255 * 0.28));
}

export function relativeLuminance(hex) {
  const [r, g, b] = parseHex(hex).map(v => {
    const s = v / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrastRatio(hexA, hexB) {
  const a = relativeLuminance(hexA), b = relativeLuminance(hexB);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

export function accentTextColor(hex, dark = false) {
  return legibleTextColor(effectiveAccent(hex, dark));
}

function legibleTextColor(background) {
  return contrastRatio(background, '#000000') >= contrastRatio(background, '#ffffff') ? '#000000' : '#ffffff';
}

export function normalizeAppearance(raw, legacyTheme) {
  const value = raw && typeof raw === 'object' ? raw : {};
  const theme = value.theme ?? LEGACY_THEME[legacyTheme] ?? legacyTheme;
  const image = typeof value.image === 'string' && value.image.startsWith('data:image/') ? value.image : '';
  const background = pick(value.background, BACKGROUNDS, DEFAULT_APPEARANCE.background);
  return {
    theme: pick(LEGACY_THEME[theme] || theme, THEMES, DEFAULT_APPEARANCE.theme),
    accent: HEX.test(value.accent) ? value.accent.toLowerCase() : DEFAULT_APPEARANCE.accent,
    background: background === 'image' && !image ? 'none' : background,
    backgroundColor: HEX.test(value.backgroundColor) ? value.backgroundColor.toLowerCase() : DEFAULT_APPEARANCE.backgroundColor,
    image,
    dim: Math.max(0, Math.min(90, Math.round(Number(value.dim ?? DEFAULT_APPEARANCE.dim)) || 0))
  };
}

export function applyAppearance(root, prefs) {
  const p = normalizeAppearance(prefs);
  const dark = p.theme === 'dark' ||
    (p.theme === 'system' && Boolean(globalThis.matchMedia?.('(prefers-color-scheme: dark)')?.matches));
  root.dataset.theme = p.theme;
  root.dataset.background = p.background;
  root.style.setProperty('--accent-base', p.accent);
  root.style.setProperty('--accent-text', accentTextColor(p.accent, dark));
  // Match the sRGB hover mix in style.css.
  const hover = toHex(parseHex(dark ? effectiveAccent(p.accent, true) : p.accent)
    .map(channel => dark ? channel * 0.85 + 255 * 0.15 : channel * 0.88));
  root.style.setProperty('--accent-hover-text', legibleTextColor(hover));
  root.style.setProperty('--custom-bg', p.backgroundColor);
  root.style.setProperty('--image-dim', `${p.dim}%`);
  if (p.background === 'image') root.style.setProperty('--custom-image', `url("${p.image}")`);
  else root.style.removeProperty('--custom-image');
  return p;
}

function readMirror(storage) {
  try { return JSON.parse(storage?.getItem(MIRROR) || 'null'); } catch { return null; }
}
function writeMirror(storage, prefs) {
  // The image can be large; the mirror only needs what prevents a colour flash.
  try { storage?.setItem(MIRROR, JSON.stringify({...prefs, image: ''})); } catch { /* storage may be blocked */ }
}

// Paint immediately from the mirror, then from extension storage (which wins).
export async function loadAppearance(api, root, storage = globalThis.localStorage) {
  const mirrored = readMirror(storage);
  const fallback = applyAppearance(root, mirrored);
  let stored = {};
  try { stored = await api.storage.local.get(['appearance', 'theme']) || {}; } catch { return fallback; }
  const prefs = applyAppearance(root, normalizeAppearance(stored.appearance, stored.theme));
  writeMirror(storage, prefs);
  return prefs;
}

export async function saveAppearance(api, root, prefs, storage = globalThis.localStorage) {
  const value = applyAppearance(root, prefs);
  await api.storage.local.set({appearance: value});
  try { await api.storage.local.remove('theme'); } catch { /* legacy key is optional */ }
  writeMirror(storage, value);
  return value;
}

// Downscale a picked image so storage stays small (longest side <= 2560 px, JPEG).
export async function imageToDataUrl(file, maxSide = 2560) {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close?.();
  return canvas.toDataURL('image/jpeg', 0.85);
}
