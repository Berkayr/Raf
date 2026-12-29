// "Switch this window to a group": the window's own tabs go to their group, the target group's tabs open asleep
// (back in their saved browser tab groups),
// the old tabs close and the window is linked live to the target. Pinned tabs and browser pages stay untouched.

import {t} from './i18n.js';
import {eligible, closableTabs, restoreTabs, restoreGroups} from './core.js';
import {createLibraryTab} from './tab-opening.js';
import {savedUrl} from './saved-url.js';
import {openerPairs} from './tab-tree.js';

// Tabs the switch may replace: savable (not a browser page), never pinned, regardless of the include-pinned setting.
export const switchableTabs = tabs => tabs.filter(tab => eligible(tab) && !tab.pinned);

async function openAsleep(api, tabs, windowId, linkOpeners, onContainerMissing) {
  const opened = [], grouped = [], results = [];
  let chain = Promise.resolve();
  // Tabs are created one by one in saved order; only the wait for the discard overlaps.
  const serial = fn => { const step = chain.then(fn); chain = step.catch(() => {}); return step; };
  try {
    await restoreTabs(tabs, async tab => {
      // Saved pinned flags are dropped: the window keeps its own pinned tabs, and a live link never stores pins.
      const created = await createLibraryTab(api, {...tab, pinned: false}, {background: true}, windowId,
        {target: 'current', discard: true, serial, onContainerMissing}, {});
      opened.push(created.id);
      results.push({tab, result: created});
      if (tab.tab_group?.name || tab.tab_group?.color) grouped.push({tab, result: created});
      return created;
    }, async () => {}, {keep: true}, false, {concurrency: 3});
  } catch (error) {
    await api.tabs.remove(opened).catch(() => {});
    throw error;
  }
  // Tabs saved inside a browser tab group get that group (name and color) back; the rest stay ungrouped.
  // Grouping is cosmetic: a browser that refuses it keeps the switched tabs.
  if (grouped.length) await restoreGroups(grouped, api, '', false, 'grey').catch(() => {});
  await linkOpeners(openerPairs(tabs, results));
  return opened;
}

// deps: api, call, permitted(), normalWindow(id), normalTabs(id), liveSource(windowId) -> {id, doc} | null,
// showLinked(groupId) -> true when another window already shows the group, syncLive(groupId, windowId), saveNewGroup(windows, close), recordLiveUndo(tabs), unlink(groupId), linkOpeners(pairs),
// link(groupId, windowId), remember({targetId, windowId, openedIds})
export async function switchWindow({windowId, targetId}, deps) {
  const {api, call} = deps;
  if (!Number.isInteger(windowId) || typeof targetId !== 'string' || !targetId) throw Error(t('errInvalidRequest'));
  if (!await deps.permitted()) throw Error(t('reviewConsent'));
  const info = await api.windows.get(windowId).catch(() => null);
  if (!info) throw Error(t('errWindowNotFound'));
  if (info.incognito) throw Error(t('errSwitchPrivate'));
  if (!await deps.normalWindow(windowId)) throw Error(t('errWindowNotFound'));
  const target = await call({op: 'read', id: targetId});
  const toOpen = target.tabs.filter(tab => savedUrl(tab.url, true));
  if (!toOpen.length) throw Error(t('errGroupEmpty'));
  const source = await deps.liveSource(windowId);
  if (source?.id === targetId) throw Error(t('errSwitchSame'));
  // The group is open elsewhere: a second copy would leave the other window without its link.
  if (await deps.showLinked(targetId)) return {name: target.fields.name, opened: 0, shown: true};
  const tabs = await deps.normalTabs(windowId);
  if (!tabs) throw Error(t('errWindowNotFound'));
  const movable = switchableTabs(tabs);
  let openedIds = [], containersMissing = 0;
  const openTarget = async () => {
    openedIds = await openAsleep(api, toOpen, windowId, deps.linkOpeners, () => { containersMissing++; });
  };
  const closeOld = async list => {
    const closable = await closableTabs(list, async id => {
      const current = await api.tabs.get(id);
      return current?.windowId === windowId ? current : null;
    });
    const ids = closable.map(tab => tab.id);
    if (ids.length) await api.tabs.remove(ids);
    return ids;
  };
  // Locked groups are read-only: their window is saved to a new group instead of being written back.
  const writable = source && !source.doc.fields.locked;
  if (writable) {
    await deps.syncLive(source.id, windowId);
    // The tabs are already in the source group; Undo only has to bring them back.
    await deps.recordLiveUndo(movable);
    await openTarget();
    await closeOld(movable);
  } else {
    let opened = false;
    await deps.saveNewGroup([{id: windowId, tabs: movable}], async ids => {
      await openTarget();
      opened = true;
      return closeOld(movable.filter(tab => ids.includes(tab.id)));
    });
    // Nothing savable in the window: there was nothing to close, but the target must still open.
    if (!opened) await openTarget();
  }
  if (source) await deps.unlink(source.id);
  await deps.link(targetId, windowId);
  await deps.remember({targetId, windowId, openedIds});
  return {name: target.fields.name, opened: openedIds.length, ...(containersMissing && {containersMissing})};
}
