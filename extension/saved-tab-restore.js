// Puts removed tabs back beside the tabs they stood after; tabs added, moved or edited since then stay as they are.
export function putBack(before, removed, now) {
  const tabs = [...now];
  const known = new Set(before.map(tab => tab.id));
  // A row without an id got one when the removal was written.
  const position = ({id, url, title}) => tabs.findIndex(tab =>
    id ? tab.id === id : !known.has(tab.id) && tab.url === url && tab.title === title);
  // Old files can hold two rows with one id, or rows without one; an undo whose answer was lost may have run already.
  const count = (list, {id, url, title, note}) => list.filter(tab => id ? tab.id === id :
    !(tab.id && known.has(tab.id)) && tab.url === url && tab.title === title && (tab.note || '') === (note || '')).length;
  for (const [index, tab] of before.entries()) {
    if (!removed.includes(tab) || count(tabs, tab) >= count(before, tab)) continue;
    const neighbour = before.slice(0, index).findLast(item => position(item) >= 0);
    tabs.splice(neighbour ? position(neighbour) + 1 : 0, 0, tab);
  }
  return tabs;
}
