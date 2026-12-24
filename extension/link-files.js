// Reads bookmark HTML files (Netscape format, and Raf's own HTML export) and CSV link lists.
// Both return [{name, tabs: [{url, title, added, note, tags}]}] in file order; name is '' outside folders.

const ENTITIES = {amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' '};
const decode = value => value.replace(/&(?:#(\d+)|#x([\da-f]+)|(amp|lt|gt|quot|apos|nbsp));/gi, (match, decimal, hex, name) => {
  if (name) return ENTITIES[name.toLowerCase()];
  const code = decimal ? Number(decimal) : parseInt(hex, 16);
  return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
});
const plain = html => decode(html.replace(/<[^>]*>/g, '')).replace(/\s+/g, ' ').trim();
const labels = (value, separator) => [...new Set(value.split(separator).map(tag => tag.trim()).filter(Boolean))];

function attributes(source) {
  const found = {};
  for (const [, name, double, single, bare] of source.matchAll(/([a-z_-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/gi))
    found[name.toLowerCase()] ??= decode(double ?? single ?? bare);
  return found;
}

// Groups links by folder; the same folder twice in one file stays one group. Two folders can share a shown name:
// "Work / Plans" and Plans inside Work.
function collector() {
  const groups = new Map();
  return {
    add(path, tab) {
      const key = JSON.stringify(path);
      if (!groups.has(key)) groups.set(key, {name: path.join(' / '), tabs: []});
      groups.get(key).tabs.push(tab);
      return tab;
    },
    groups: () => [...groups.values()]
  };
}

// Embedded icons make up most of a browser's bookmark file and are never imported.
export const withoutBookmarkIcons = text => /^\s*</.test(text)
  ? text.replace(/\sicon(?:_uri)?="[^"]*"/gi, '') : text;

export function readBookmarkHtml(html) {
  const {add, groups} = collector();
  const folders = [];
  let heading = '', start = 0, link = null, last = null, note = false;
  for (const match of html.matchAll(/<(\/?)([a-z][a-z0-9]*)((?:[^<>"']|"[^"]*"|'[^']*')*)>/gi)) {
    const closing = !!match[1], tag = match[2].toLowerCase();
    const text = () => plain(html.slice(start, match.index));
    if (note && last) last.note = text() || undefined;
    note = false;
    if (/^h[2-6]$/.test(tag)) {
      if (closing) heading = text();
      last = null;
    } else if (tag === 'dl') {
      if (closing) folders.pop();
      else { folders.push(heading); heading = ''; }
      last = null;
    } else if (tag === 'a') {
      if (closing && link) {
        last = add((folders.length ? folders : [heading]).filter(Boolean), {url: link.href.trim(), title: text(), added: Number(link.add_date) || undefined,
          tags: labels(link.tags ?? '', ',')});
      }
      link = closing ? null : attributes(match[3]);
      if (link && !link.href) link = null;
    } else if (tag === 'dd') {
      note = !closing;
    } else continue;
    start = match.index + match[0].length;
  }
  return groups();
}

const COLUMNS = {
  url: ['url', 'link', 'address', 'href'],
  title: ['title', 'name'],
  note: ['note', 'notes', 'selection', 'description'],
  folder: ['folder', 'collection', 'group', 'list'],
  tags: ['tags', 'labels'],
  added: ['created', 'time_added', 'timestamp', 'date_added', 'added', 'date']
};

function csvRows(source, delimiter) {
  const cell = new RegExp(`(?:"([^"]*(?:""[^"]*)*)"|([^${delimiter}\\r\\n]*))(${delimiter}|\\r\\n|\\n|\\r|$)`, 'y');
  const rows = [];
  let row = [];
  while (cell.lastIndex < source.length) {
    const match = cell.exec(source);
    if (!match) return null;
    row.push(match[1]?.replace(/""/g, '"') ?? match[2]);
    if (match[3] !== delimiter) {
      rows.push(row);
      row = [];
    } else if (cell.lastIndex === source.length) row.push('');
  }
  if (row.length) rows.push(row);
  return rows;
}

// Returns null when the first line is not a header with an address column.
export function readLinkCsv(source) {
  const first = source.trimStart().split(/[\r\n]/, 1)[0];
  if (first.includes('://')) return null;
  for (const delimiter of [',', ';', '\t']) {
    const [header] = csvRows(first, delimiter) ?? [];
    const names = header?.map(name => name.trim().toLowerCase()) ?? [];
    const column = Object.fromEntries(Object.entries(COLUMNS).map(([key, options]) =>
      [key, names.indexOf(options.find(option => names.includes(option)))]));
    if (column.url < 0) continue;
    const rows = csvRows(source.trimStart(), delimiter);
    if (!rows) return null;
    const {add, groups} = collector();
    for (const row of rows.slice(1)) {
      // Spreadsheet exports, Raf's included, put an apostrophe before a leading =, +, - or @.
      const value = key => (row[column[key]] ?? '').trim().replace(/^'(?=[=+\-@])/, '');
      const url = value('url');
      if (!url) continue;
      const added = value('added');
      add([value('folder')], {url, title: value('title').replace(/\s+/g, ' '),
        added: /^\d+$/.test(added) ? Number(added) || undefined : added || undefined,
        note: value('note') || undefined, tags: labels(value('tags'), /[,|]/)});
    }
    return groups();
  }
  return null;
}

const objects = value => (Array.isArray(value) ? value : []).filter(item => item && typeof item === 'object');
const string = value => typeof value === 'string' ? value.trim() : '';
export const isArcSidebar = data => objects(data?.sidebar?.containers).some(container => Array.isArray(container.items));

// Arc's StorableSidebar.json: `items` and `spaces` alternate ids and records, `childrenIds` holds the shown order,
// and a space names its containers as ["pinned", id, "unpinned", id] or [{pinned: {}}, id, {unpinned: {}}, id].
export function readArcSidebar(data) {
  const containers = objects(data.sidebar.containers);
  const items = new Map(containers.flatMap(container => objects(container.items)).map(item => [item.id, item]));
  const groups = [], seen = new Set();
  const read = (id, path) => {
    const group = {name: path.filter(Boolean).join(' / '), tabs: []};
    groups.push(group);
    const walk = parent => {
      for (const child of Array.isArray(parent?.childrenIds) ? parent.childrenIds : []) {
        const item = items.get(child);
        if (!item || seen.has(child)) continue;
        seen.add(child);
        const tab = item.data?.tab;
        if (tab) group.tabs.push({url: string(tab.savedURL), title: string(item.title) || string(tab.savedTitle),
          // Seconds since 2001-01-01.
          added: Number.isFinite(item.createdAt) ? (item.createdAt + 978_307_200) * 1000 : undefined, tags: []});
        if (item.data?.list) read(child, [...path, string(item.title)]);
        else walk(item); // The tabs of a split view stay where the split view is.
      }
    };
    walk(items.get(id));
  };
  for (const container of containers)
    for (const id of Array.isArray(container.topAppsContainerIDs) ? container.topAppsContainerIDs : [])
      if (typeof id === 'string') read(id, ['Favorites']);
  for (const space of containers.flatMap(container => objects(container.spaces))) {
    const name = string(space.title) || 'Arc';
    // Either list can name a container that the other one lacks.
    for (const ids of [space.newContainerIDs, space.containerIDs]) {
      if (!Array.isArray(ids)) continue;
      ids.forEach((id, index) => {
        const kind = ids[index - 1];
        if (typeof id !== 'string' || !kind) return;
        if (kind === 'pinned' || kind.pinned) read(id, [name]);
        else if (kind === 'unpinned' || kind.unpinned) read(id, [name, 'Today']);
      });
    }
  }
  return groups.filter(group => group.tabs.length);
}
