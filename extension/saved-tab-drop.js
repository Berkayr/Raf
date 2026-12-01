import {t} from './i18n.js';

export async function transferSavedTab(source, target, tabId, copy, {read, write}) {
  const from = await read(source);
  const to = await read(target);
  const matches = from.tabs.filter(item => item.id === tabId);
  if (matches.length !== 1) throw Error(t('errTabNotFound'));
  const [tab] = matches;
  const appended = copy || to.tabs.some(item => item.id === tabId) ? {...tab, id: null} : tab;
  await write(target, {}, [...to.tabs, appended], 0, to);
  if (!copy) {
    await write(source, {}, from.tabs.filter(item => item !== tab), 1, from);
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
