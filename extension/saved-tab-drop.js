import {t} from './i18n.js';

// Moves whose target may already hold the tab while the source still has it: the moved tab and the target rows that
// were there before. shortcut: kept for this page only, so a move repeated after reloading Raf still adds a second
// row; store it with the group write if that is ever reported.
const unfinished = new Map();
// The raw Markdown line repeats the id.
const content = ({id, raw, ...fields}) => JSON.stringify(Object.entries(fields).sort(([a], [b]) => a < b ? -1 : 1));

export async function transferSavedTab(source, target, tabId, copy, {read, write}) {
  const from = await read(source);
  const to = await read(target);
  const matches = from.tabs.filter(item => item.id === tabId);
  if (matches.length !== 1) throw Error(t('errTabNotFound'));
  const [tab] = matches;
  const key = JSON.stringify([source.id, target.id, tabId]);
  const earlier = copy ? undefined : unfinished.get(key);
  // An address or id alone could be the user's own copy; only a row that appeared with the unfinished move counts.
  const landed = earlier && to.tabs.find(item => !earlier.before.has(item.id) && content(item) === content(earlier.tab));
  if (landed) {
    if (content(landed) !== content(tab)) {
      await write(target, {}, to.tabs.map(item => item === landed ? {...tab, id: landed.id} : item), 0, to);
      earlier.tab = tab;
    }
  } else {
    const appended = copy || to.tabs.some(item => item.id === tabId) ? {...tab, id: null} : tab;
    if (!copy) unfinished.set(key, {target: target.id, tab, before: new Set(to.tabs.map(item => item.id))});
    await write(target, {}, [...to.tabs, appended], 0, to);
  }
  if (copy) {
    const waiting = [...unfinished.values()].filter(move => move.target === target.id);
    if (!waiting.length) return;
    const known = new Set(to.tabs.map(item => item.id));
    for (const {id} of (await read(target)).tabs) if (!known.has(id)) for (const move of waiting) move.before.add(id);
    return;
  }
  await removeFromSource(source, from, tab, {read, write});
  unfinished.delete(key);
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
