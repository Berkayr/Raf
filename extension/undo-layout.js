// Undo puts closed tabs back into the windows, positions and browser tab groups they came from.
// The layout only lives as long as the browser session: window and tab group IDs mean nothing after a restart.

export const UNDO_LAYOUT = 'rafUndoLayout';

// tabs: the closed browser tabs in the order of the undo record; groups: tab ID -> saved tab_group value.
export const undoLayout = (tabs, groups) => tabs.map(({id, url, windowId, index, groupId}) =>
  ({url, windowId, index, ...(groupId >= 0 && groups.get(id) ? {groupId, group: groups.get(id)} : {})}));

export function createUndoLayout(api, layout, tabs) {
  // A layout left by another save must not steer this one.
  const places = Array.isArray(layout) && layout.length === tabs.length &&
    layout.every(({url}, index) => url === tabs[index].url) ? layout : null;
  const windows = new Map(), reopened = [];

  async function openWindow(url) {
    if (!api.windows.create) {
      const tab = await api.tabs.create({url, active: false});
      return {windowId: tab.windowId, tab};
    }
    // Firefox does not support focused:false here.
    const window = await api.windows.create({url, focused: false}).catch(() => api.windows.create({url}));
    return {windowId: window.id, tab: window.tabs[0]};
  }

  async function reopen(tab, url) {
    const place = places?.[tabs.indexOf(tab)];
    if (!place) return api.tabs.create({url, active: false});
    if (!windows.has(place.windowId)) {
      const window = await api.windows.get(place.windowId).catch(() => null);
      if (window && !window.incognito) windows.set(place.windowId, place.windowId);
    }
    let created;
    if (windows.has(place.windowId)) {
      created = await api.tabs.create({url, active: false, windowId: windows.get(place.windowId), index: place.index});
    } else {
      const opened = await openWindow(url);
      windows.set(place.windowId, opened.windowId);
      created = opened.tab;
    }
    if (place.group) reopened.push({place, tabId: created.id});
    return created;
  }

  async function regroup() {
    if (!api.tabs.group || !api.tabGroups) return;
    for (const groupId of new Set(reopened.map(({place}) => place.groupId))) {
      const members = reopened.filter(({place}) => place.groupId === groupId);
      const {windowId: oldWindow, group: {name, color, collapsed}} = members[0].place;
      const windowId = windows.get(oldWindow), tabIds = members.map(({tabId}) => tabId);
      const remaining = await api.tabGroups.get(groupId).catch(() => null);
      if (remaining?.windowId === windowId) {
        await api.tabs.group({tabIds, groupId});
        continue;
      }
      const id = await api.tabs.group({tabIds, createProperties: {windowId}});
      await api.tabGroups.update(id, {title: name || '', ...(color && {color}), collapsed: collapsed === true});
    }
  }

  return {reopen, regroup};
}
