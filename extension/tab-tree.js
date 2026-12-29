// A saved tab can name the tab of the same group it was opened from (`opener`, that tab's id).
// Rows keep their stored order; only the list shows them as a tree.

// Rows in reading order: {tab, parent, depth, size}, where the next `size` rows were opened from this one.
// A missing opener or a loop, possible in files edited by hand, makes the tab a root.
export function tabTree(tabs) {
  const byId = new Map(), parents = new Map(), children = new Map(), rows = [];
  for (const tab of tabs) if (tab.id && !byId.has(tab.id)) byId.set(tab.id, tab);
  for (const tab of tabs) {
    let ancestor = tab.opener && byId.get(tab.opener);
    const parent = ancestor;
    while (ancestor && ancestor !== tab) ancestor = parents.get(ancestor);
    const key = parent && !ancestor ? parent : undefined;
    parents.set(tab, key);
    if (!children.has(key)) children.set(key, []);
    children.get(key).push(tab);
  }
  const waiting = (children.get(undefined) || []).map(tab => ({tab, depth: 0, size: 0})).reverse();
  const path = [];
  while (waiting.length) {
    const row = waiting.pop();
    path.length = row.depth;
    for (const above of path) above.size++;
    path.push(row);
    rows.push(row);
    const opened = (children.get(row.tab) || []).map(tab => ({tab, parent: row.tab, depth: row.depth + 1, size: 0}));
    waiting.push(...opened.reverse());
  }
  return rows;
}

export const branch = (rows, index) => rows.slice(index, index + rows[index].size + 1);

export function visibleRows(rows, collapsed) {
  const visible = [];
  for (let index = 0; index < rows.length; index++) {
    visible.push(rows[index]);
    if (collapsed(rows[index].tab)) index += rows[index].size;
  }
  return visible;
}

function withOpener(tab, opener) {
  if (tab.opener === opener) return tab;
  const {opener: _, ...rest} = tab;
  return opener ? {...rest, opener} : rest;
}

// The new list after dropping one row on another, or null when nothing moves. The dragged row takes its branch along
// and stands beside the other row: above it when dragged up, below it and its branch when dragged down.
export function moveRow(tabs, from, to) {
  const rows = tabTree(tabs);
  const source = rows.findIndex(({tab}) => tab.id === from), target = rows.findIndex(({tab}) => tab.id === to);
  if (source < 0 || target < 0 || (target >= source && target <= source + rows[source].size)) return null;
  const moved = branch(rows, source).map(({tab}) => tab);
  if (rows[source].parent !== rows[target].parent) moved[0] = withOpener(moved[0], rows[target].parent?.id);
  const rest = rows.map(({tab}) => tab).filter((_, index) => index < source || index > source + rows[source].size);
  const at = rest.indexOf(rows[target].tab);
  rest.splice(source < target ? at + rows[target].size + 1 : at, 0, ...moved);
  return rest;
}

// Tabs opened from a removed row move up to its own opener, as in the browser when a tab closes.
export function withoutRows(tabs, removed) {
  const gone = new Map(removed.filter(tab => tab.id).map(tab => [tab.id, tab.opener]));
  return tabs.filter(tab => !removed.includes(tab)).map(tab => {
    let {opener} = tab;
    for (let step = 0; step < gone.size && gone.has(opener); step++) opener = gone.get(opener);
    return withOpener(tab, opener === tab.id ? undefined : opener);
  });
}

// Rows about to be written for these browser tabs, in the same order. Only a relation inside the list is written, and
// a list without one stays as it is.
export function linkRows(browserTabs, rows, openerOf, newId) {
  const position = new Map(browserTabs.map((tab, index) => [tab.id, index])), openers = [];
  for (const [index, tab] of browserTabs.entries()) {
    const opener = position.get(openerOf(tab));
    let above = opener;
    while (above !== undefined && above !== index) above = openers[above];
    // An extension can make two browser tabs each other's opener.
    openers.push(above === index ? undefined : opener);
  }
  if (openers.every(index => index === undefined)) return rows;
  const ids = rows.map((row, index) => row.id || (openers[index] !== undefined || openers.includes(index) ? newId() : undefined));
  return rows.map((row, index) => ({...row, ...(ids[index] ? {id: ids[index]} : {}),
    ...(openers[index] === undefined ? {} : {opener: ids[openers[index]]})}));
}

// [tab id, opener's tab id] for the saved tabs that were just opened. When the opener itself was not opened, its own
// opener takes its place; a tab that was already open keeps the relation it has.
export function openerPairs(saved, opened) {
  const parents = new Map(tabTree(saved).map(({tab, parent}) => [tab, parent]));
  const results = new Map(opened.map(({tab, result}) => [tab, result]));
  return opened.flatMap(({tab, result, reused}) => {
    let parent = parents.get(tab);
    while (parent && !results.has(parent)) parent = parents.get(parent);
    const opener = results.get(parent);
    return reused || !opener || opener.id === result.id ? [] : [[result.id, opener.id]];
  });
}
