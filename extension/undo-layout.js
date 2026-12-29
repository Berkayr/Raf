// Undo puts closed tabs back into the windows, positions and browser tab groups they came from.
// The layout only lives as long as the browser session: window and tab group IDs mean nothing after a restart.

import {containerField, openInContainer, targetContainer} from './tab-container.js';
import {createWindow} from './window-place.js';

export const UNDO_LAYOUT = 'rafUndoLayout';

// tabs: the closed browser tabs in the order of the undo record; groups: tab ID -> saved tab_group value;
// openers: tab ID -> ID of the tab it was opened from; bounds: window ID -> where the window stood.
export const undoLayout = (tabs, groups, openers = new Map(), bounds = new Map()) => {
  const parents = new Set(openers.values());
  return tabs.map(({id, url, windowId, index, groupId, cookieStoreId}) => ({url, windowId, index,
    ...containerField({cookieStoreId}), ...(groupId >= 0 && groups.get(id) ? {groupId, group: groups.get(id)} : {}),
    ...(bounds.get(windowId) ? {bounds: bounds.get(windowId)} : {}),
    ...(parents.has(id) ? {id} : {}), ...(openers.get(id) === undefined ? {} : {opener: openers.get(id)})}));
};

// remember(layout) stores the windows, tabs and tab groups made here, so another try after an interruption reuses them.
export function createUndoLayout(api, layout, tabs, remember = async () => {}) {
  // A layout left by another save must not steer this one.
  const places = Array.isArray(layout) && layout.length === tabs.length &&
    layout.every(({url}, index) => url === tabs[index].url) ? layout : null;
  const windows = new Set(), reopened = [], linked = [];
  let missing = 0;

  async function replace(key, from, to) {
    for (const place of places) if (place[key] === from) place[key] = to;
    await remember(places);
  }

  async function openWindow(address, bounds) {
    if (!api.windows.create) {
      const tab = await api.tabs.create({...address, active: false});
      return {windowId: tab.windowId, tab};
    }
    // Firefox does not support focused:false here.
    const window = await createWindow(api, {...address, focused: false}, bounds).catch(() => createWindow(api, address, bounds));
    return {windowId: window.id, tab: window.tabs[0]};
  }

  async function reopen(tab, url) {
    const place = places?.[tabs.indexOf(tab)];
    if (!place) return api.tabs.create({url, active: false});
    if (!windows.has(place.windowId)) {
      const window = await api.windows.get(place.windowId).catch(() => null);
      if (window && !window.incognito) windows.add(place.windowId);
    }
    const created = await openInContainer(await targetContainer(api, place), async inside => {
      const address = {url, ...inside};
      if (windows.has(place.windowId))
        return api.tabs.create({...address, active: false, windowId: place.windowId, index: place.index});
      const opened = await openWindow(address, place.bounds);
      windows.add(opened.windowId);
      await replace('windowId', place.windowId, opened.windowId);
      return opened.tab;
    }, () => { missing++; });
    if (place.group) reopened.push({place, tabId: created.id});
    if (place.id !== undefined) await replace('opener', place.id, created.id);
    if (place.opener !== undefined) linked.push({place, tabId: created.id});
    return created;
  }

  async function regroup() {
    if (!api.tabs.group || !api.tabGroups) return;
    for (const groupId of new Set(reopened.map(({place}) => place.groupId))) {
      const members = reopened.filter(({place}) => place.groupId === groupId);
      const {windowId, group: {name, color, collapsed}} = members[0].place;
      const tabIds = members.map(({tabId}) => tabId);
      const remaining = await api.tabGroups.get(groupId).catch(() => null);
      if (remaining?.windowId === windowId) {
        await api.tabs.group({tabIds, groupId});
        continue;
      }
      const id = await api.tabs.group({tabIds, createProperties: {windowId}});
      await api.tabGroups.update(id, {title: name || '', ...(color && {color}), collapsed: collapsed === true});
      await replace('groupId', groupId, id);
    }
  }

  // [tab ID, opener's tab ID] for the reopened tabs, whichever of the two came back first.
  const openers = () => linked.map(({place, tabId}) => [tabId, place.opener]);

  return {reopen, regroup, openers, containersMissing: () => missing};
}
