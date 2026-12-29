// Which tab opened which. Chromium forgets every opener in a window as soon as a link opens in the foreground there or
// an address is typed, so the relation is remembered from the moment a tab opens. It lives for the browser session.

// A tab that starts on the browser's own page was opened by the user, although Chromium names an opener for it.
const BROWSER_PAGE = /^(?!about:)[a-z-]+:\/\/(?:newtab|new-tab-page|vivaldi-webui)\b/i;

export function createOpenerTracker(entries = []) {
  const openers = new Map(entries);

  return {
    created(tab) {
      if (tab.openerTabId == null) return false;
      openers.set(tab.id, BROWSER_PAGE.test(tab.pendingUrl || tab.url || '') ? null : tab.openerTabId);
      return true;
    },
    linked(id, openerTabId) {
      openers.set(id, openerTabId);
      return true;
    },
    // The browser hands the children of a closed tab to its opener.
    removed(id) {
      let changed = false;
      for (const [child, opener] of openers) if (opener === id) {
        openers.set(child, openers.get(id) ?? null);
        changed = true;
      }
      return openers.delete(id) || changed;
    },
    // A tab put to sleep can come back under a new id.
    replaced(id, oldId) {
      let changed = false;
      for (const [child, opener] of openers) if (opener === oldId) {
        openers.set(child, id);
        changed = true;
      }
      if (!openers.has(oldId)) return changed;
      openers.set(id, openers.get(oldId));
      return openers.delete(oldId);
    },
    opener({id, openerTabId}) {
      const known = openers.get(id);
      return known === null ? undefined : openerTabId ?? known;
    },
    entries() {
      return [...openers];
    },
  };
}
