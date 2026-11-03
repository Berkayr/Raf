// Tarayıcı farkları tek yerde. Firefox/LibreWolf söz (Promise) tabanlı `browser` ad alanını,
// Chromium tabanlılar (Brave, Chrome) `chrome` ad alanını sağlar; API adları aynıdır.
export const api = globalThis.browser ?? globalThis.chrome;

// Yalnız Firefox'ta runtime.getBrowserInfo vardır.
export const isFirefox = typeof globalThis.browser?.runtime?.getBrowserInfo === 'function';

export const supports = {
  // Chromium'un yerel favicon önbelleği (_favicon/, "favicon" izni). Firefox'ta yoktur;
  // ağdan favicon çekmek gizlilik ilkesine aykırı olduğu için simge gösterilmez.
  favicon: !isFirefox,
  // Bildirim düğmeleri (Son kaydı geri al) Firefox'ta desteklenmez.
  notificationButtons: !isFirefox,
  // Okuma listesi yalnız Chromium'da vardır.
  readingList: !isFirefox,
  // Sekme grupları: Chromium tabGroups; Firefox sürüme göre olmayabilir.
  tabGroups: Boolean(api?.tabGroups && api?.tabs?.group)
};

// Yan panel: Chromium sidePanel.open, Firefox sidebarAction.open (kullanıcı eylemi içinde).
export async function openSidePanel(windowId) {
  if (api.sidebarAction?.open) return api.sidebarAction.open();
  return api.sidePanel.open({windowId});
}
