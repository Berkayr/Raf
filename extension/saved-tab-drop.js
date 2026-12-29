import {t} from './i18n.js';
import {typedUrl} from './saved-url.js';

// Moves whose target may already hold the tab while the source still has it: the moved content and the target rows
// that were there before. Session storage keeps them when the page is reloaded after the error.
const UNFINISHED = 'rafUnfinishedMove:';
// The raw Markdown line repeats the id.
const content = ({id, raw, ...fields}) => JSON.stringify(Object.entries(fields).sort(([a], [b]) => a < b ? -1 : 1));

export async function transferSavedTab(source, target, tabId, copy, {read, write, session}) {
  const from = await read(source);
  const to = await read(target);
  const matches = from.tabs.filter(item => item.id === tabId);
  if (matches.length !== 1) throw Error(t('errTabNotFound'));
  const [tab] = matches;
  const key = UNFINISHED + JSON.stringify([source.id, target.id, tabId]);
  const earlier = copy ? undefined : (await session.get(key))[key];
  // An address or id alone could be the user's own copy; only a row that appeared with the unfinished move counts.
  const landed = earlier && to.tabs.find(item => !earlier.before.includes(item.id) && content(item) === earlier.content);
  if (landed) {
    if (content(landed) !== content(tab)) {
      await write(target, {}, to.tabs.map(item => item === landed ? {...tab, id: landed.id} : item), 0, to);
      await session.set({[key]: {...earlier, content: content(tab)}});
    }
  } else {
    const appended = copy || to.tabs.some(item => item.id === tabId) ? {...tab, id: null} : tab;
    if (!copy) await session.set({[key]: {target: target.id, content: content(tab), before: to.tabs.map(item => item.id)}});
    await write(target, {}, [...to.tabs, appended], 0, to);
  }
  if (copy) {
    const waiting = Object.entries(await session.get(null))
      .filter(([name, move]) => name.startsWith(UNFINISHED) && move.target === target.id);
    if (!waiting.length) return;
    const known = new Set(to.tabs.map(item => item.id));
    const added = (await read(target)).tabs.map(({id}) => id).filter(id => !known.has(id));
    await session.set(Object.fromEntries(waiting.map(([name, move]) =>
      [name, {...move, before: [...move.before, ...added]}])));
    return;
  }
  await removeFromSource(source, from, tab, {read, write});
  await session.remove(key);
}

async function removeFromSource(source, from, tab, {read, write}) {
  try {
    await write(source, {}, from.tabs.filter(item => item !== tab), 1, from);
  } catch {
    try {
      const current = await read(source);
      const matches = current.tabs.filter(item => item.id === tab.id);
      if (!matches.length) return;
      if (current.fields.locked) throw Error(t('errLockedMove'));
      // The target has the original snapshot, so keep any edits made to this tab in the source.
      if (matches.length !== 1 || JSON.stringify(matches[0]) !== JSON.stringify(tab))
        throw Error(t('errSavedTabChanged'));
      await write(source, {}, current.tabs.filter(item => item !== matches[0]), 1, current);
    } catch (error) {
      throw Error(t('errMovedTabStillInSource'), {cause: error});
    }
  }
}

export async function savedTabDrop(event, groupId, tabId, apply) {
  event.preventDefault();
  const moved = JSON.parse(event.dataTransfer.getData('application/x-raf-tab') || 'null');
  if (!moved?.group || !moved.tab) return;
  const sameGroup = moved.group === groupId;
  const onRow = tabId !== null;
  // Cross-group drops bubble from the tab row to its group card.
  if (onRow !== sameGroup) return;
  if (onRow) event.stopPropagation();
  if (moved.tab === tabId) return;
  await apply(moved, event.ctrlKey);
}

// Links dragged in from a web page or the address bar; rows and groups of Raf itself are handled above.
export function droppedLinks(transfer, parse = html => new DOMParser().parseFromString(html, 'text/html')) {
  if ([...transfer.types].some(type => type.startsWith('application/x-raf-'))) return [];
  const addresses = transfer.getData('text/uri-list').split(/\r?\n/).filter(line => line && !line.startsWith('#'));
  if (!addresses.length) return [];
  const links = addresses.map(typedUrl).filter(Boolean);
  if (!links.length) throw Error(t('errUnopenable', addresses[0].slice(0, 200)));
  // Firefox sends "address newline title"; Chromium only the link's HTML.
  const named = transfer.getData('text/x-moz-url').split('\n')[1] ||
    parse(transfer.getData('text/html')).querySelector('a')?.textContent || '';
  return links.map(url => ({url, title: links.length === 1 ? named.replace(/\s+/g, ' ').trim() : ''}));
}

// Shows where a drop would land: a frame around another group, a line beside a row of the same group.
export function showDropTargets(root, accepts) {
  let dragged = null, marked = null;
  const mark = (element, className) => {
    if (marked?.element === element && marked?.className === className) return;
    marked?.element.classList.remove(marked.className);
    marked = element ? {element, className} : null;
    element?.classList.add(className);
  };
  root.addEventListener('dragstart', event => {
    const row = event.target.closest?.('li[data-tab-id]');
    dragged = row && {group: row.closest('.group')?.dataset.groupId, tab: row.dataset.tabId};
  });
  const level = row => Number(row.ariaLevel) || 1;
  const page = root.ownerDocument;
  page.addEventListener('dragover', event => {
    const card = root.contains(event.target) ? event.target.closest?.('.group') : null;
    const types = [...event.dataTransfer.types];
    const tab = types.includes('application/x-raf-tab');
    if (!card || !tab && (!types.includes('text/uri-list') || types.includes('application/x-raf-group'))) return mark(null);
    if (!tab || dragged?.group !== card.dataset.groupId)
      return mark(accepts(card.dataset.groupId, !tab) ? card : null, 'drop-target');
    const rows = [...card.querySelectorAll('li[data-tab-id]')];
    const to = rows.indexOf(event.target.closest('li[data-tab-id]'));
    const from = rows.findIndex(row => row.dataset.tabId === dragged.tab);
    // A row moves with the tabs opened from it, and lands below those of the row it is dropped on.
    const end = index => {
      const next = rows.findIndex((row, at) => at > index && level(row) <= level(rows[index]));
      return next < 0 ? rows.length - 1 : next - 1;
    };
    if (to < 0 || from < 0 || (to >= from && to <= end(from))) return mark(null);
    mark(rows[from < to ? end(to) : to], from < to ? 'drop-after' : 'drop-before');
  });
  page.addEventListener('dragleave', event => { if (!event.relatedTarget) mark(null); });
  // The dragged row can be redrawn meanwhile and then sends no dragend, so a drop clears the mark too.
  for (const type of ['drop', 'dragend']) page.addEventListener(type, () => { mark(null); dragged = null; }, true);
}
