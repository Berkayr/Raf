// Normalize browser differences in one module.
// Firefox uses the Promise-based browser namespace; Chromium uses chrome.
export const api = globalThis.browser ?? globalThis.chrome;

// Only Firefox provides runtime.getBrowserInfo.
export const isFirefox = typeof globalThis.browser?.runtime?.getBrowserInfo === 'function';

// Safari has both namespaces and no getBrowserInfo; only its extension address tells it apart.
const isSafari = Boolean(api?.runtime?.getURL?.('')?.startsWith('safari-web-extension:'));

export const hasSidePanel = api =>
  typeof (api?.sidebarAction?.open ?? api?.sidePanel?.open) === 'function';

export const supports = {
  // Chromium provides a local favicon cache; Firefox and Safari do not.
  // Do not fetch remote favicons, to preserve privacy.
  favicon: !isFirefox && !isSafari,
  notifications: Boolean(api?.notifications),
  // Firefox does not support notification action buttons.
  notificationButtons: !isFirefox,
  // Chromium hides optional APIs until their permission is granted, so these cannot be probed.
  // The reading list API is Chromium-only.
  readingList: !isFirefox && !isSafari,
  bookmarks: !isSafari,
  downloads: !isSafari,
  sessions: !isSafari,
  // Safari passes native messages only to the app that contains the extension.
  helper: !isSafari,
  // Firefox without tab groups keeps these choices and opens plain tabs.
  tabGroupChoices: !isSafari,
  newWindow: Boolean(api?.windows?.create),
  // Tab group support depends on the browser version.
  tabGroups: Boolean(api?.tabGroups && api?.tabs?.group),
  tabDiscard: typeof api?.tabs?.discard === 'function',
  // Safari on iPhone and iPad has no context menus.
  contextMenus: Boolean(api?.contextMenus)
};

// Open the sidebar within a user gesture using the appropriate browser API.
export async function openSidePanel(windowId) {
  if (api.sidebarAction?.open) return api.sidebarAction.open();
  return api.sidePanel?.open?.({windowId});
}

// The library tab and sidebar share a document URL.
export async function initPanelClose(button, api, view) {
  let close;
  if (api.sidebarAction) {
    if (!api.extension.getViews({type: 'sidebar'}).includes(view)) return;
    close = () => api.sidebarAction.close();
  } else {
    if (!api.sidePanel || await api.tabs.getCurrent()) return;
    // Chromium 114 has sidePanel but predates runtime.getContexts.
    let panels;
    try {
      panels = await api.runtime.getContexts?.({
        contextTypes: ['SIDE_PANEL'], documentUrls: [view.location.href]
      });
    } catch { /* A failed check must not stop the library from starting. */ }
    if (panels && !panels.length) return;
    close = () => view.close();
  }
  button.onclick = async () => {
    if (button.disabled) return;
    button.disabled = true;
    const surface = view.document.body;
    surface.classList.add('surface-closing');
    try {
      const animation = surface.getAnimations().find(item => item.animationName === 'raf-surface-close');
      if (animation) await animation.finished.catch(() => {});
      await close();
    } finally {
      surface.classList.remove('surface-closing');
      button.disabled = false;
    }
  };
  button.hidden = false;
}
