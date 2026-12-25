// Puts removed tabs back beside the tabs they stood after; tabs added, moved or edited since then stay as they are.
export function putBack(before, removed, now) {
  const tabs = [...now];
  const position = id => id ? tabs.findIndex(tab => tab.id === id) : -1;
  // Old files can hold two rows with one id.
  const count = (list, id) => list.filter(tab => tab.id === id).length;
  for (const [index, tab] of before.entries()) {
    if (!removed.includes(tab) || tab.id && count(tabs, tab.id) >= count(before, tab.id)) continue;
    const neighbour = before.slice(0, index).findLast(item => position(item.id) >= 0);
    tabs.splice(neighbour ? position(neighbour.id) + 1 : 0, 0, tab);
  }
  return tabs;
}
