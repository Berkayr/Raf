// A group remembers where its window stood and how large it was, and opens there again.
// Kept in this browser instead of the group file: screens belong to one computer, a library can be on several.

import {isFirefox} from './platform.js';

const PLACES = 'windowPlaces';
// shortcut: beyond this many the oldest place is dropped, even if its group still exists.
const LIMIT = 500;

export function windowPlace(window) {
  const {left, top, width, height, state} = window ?? {};
  if (![left, top, width, height].every(Number.isInteger) || width < 1 || height < 1) return undefined;
  // Chromium reports where a minimized window was; Firefox reports where its icon is.
  if (state === 'minimized' && isFirefox) return undefined;
  return {left, top, width, height, ...(['maximized', 'fullscreen'].includes(state) ? {maximized: true} : {})};
}

export const windowPlaces = async api =>
  new Map((await api.windows.getAll().catch(() => [])).map(window => [window.id, windowPlace(window)]));

export const savedPlace = async (storage, groupId) => (await storage.get(PLACES))[PLACES]?.[groupId];

export async function rememberPlace(storage, groupId, place) {
  if (!place) return;
  const {[groupId]: known, ...others} = (await storage.get(PLACES))[PLACES] ?? {};
  if (JSON.stringify(known) === JSON.stringify(place)) return;
  await storage.set({[PLACES]: Object.fromEntries([...Object.entries(others), [groupId, place]].slice(-LIMIT))});
}

// Chromium refuses a place outside every screen. Firefox does not promise that, so there it must be on this screen.
function onThisScreen({left, top, width, height}, screen) {
  const x = left + width / 2 - screen?.availLeft, y = top + height / 2 - screen?.availTop;
  return x >= 0 && x < screen?.availWidth && y >= 0 && y < screen?.availHeight;
}

// The screen may be gone or smaller since the save: keep at least the size, and open the window in any case.
export async function createWindow(api, options, place, screen = globalThis.screen) {
  if (!place) return api.windows.create(options);
  const {maximized, left, top, ...size} = place;
  const position = !isFirefox || onThisScreen(place, screen) ? [{left, top, ...size}] : [];
  let window, failure;
  for (const bounds of [...position, size, {}]) {
    try { window = await api.windows.create({...options, ...bounds}); break; } catch (error) { failure = error; }
  }
  if (!window) throw failure;
  if (maximized) {
    const front = options.focused === false ? await api.windows.getLastFocused().catch(() => null) : null;
    await api.windows.update(window.id, {state: 'maximized'}).catch(() => {});
    // Maximizing also brings the window to the front.
    if (front) await api.windows.update(front.id, {focused: true}).catch(() => {});
  }
  return window;
}
