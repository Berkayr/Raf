import {nameMatcher} from './search-matching.js';
import {showDialog} from './settings-dialog.js';

export function commandPalette({dialog, query, results, empty, close, launcher, commands, findTabs, button, closeMenu}) {
  let search = 0;
  let timer;
  const entries = matches => matches.map(([label, action]) => button(label, () => {
    dialog.close();
    return action();
  }));

  function renderResults() {
    const filter = query.value.trim();
    const matchesName = nameMatcher(filter);
    const current = ++search;
    clearTimeout(timer);
    const matches = commands().filter(([label]) => matchesName(label)).slice(0, 20);
    results.replaceChildren(...entries(matches));
    const searchTabs = filter.length > 1;
    empty.hidden = matches.length > 0 || searchTabs;
    // Tabs are looked up once typing pauses and join below, so the listed commands never move.
    if (searchTabs) timer = setTimeout(async () => {
      const tabs = await findTabs(filter);
      if (current !== search || !dialog.open) return;
      results.append(...entries(tabs));
      empty.hidden = matches.length + tabs.length > 0;
    }, 150);
  }

  function open() {
    if (dialog.open) return;
    closeMenu();
    query.value = '';
    renderResults();
    showDialog(dialog);
    query.focus();
  }

  launcher.addEventListener('click', open);
  close.addEventListener('click', () => dialog.close());
  query.addEventListener('input', renderResults);
  dialog.addEventListener('keydown', event => {
    if (event.isComposing || (event.key !== 'ArrowDown' && event.key !== 'ArrowUp')) return;
    const stops = [query, ...results.children];
    const at = stops.indexOf(document.activeElement);
    if (at < 0) return;
    event.preventDefault();
    stops[(at + (event.key === 'ArrowDown' ? 1 : -1) + stops.length) % stops.length].focus();
  });
  query.addEventListener('keydown', event => {
    if (event.isComposing || event.key !== 'Enter' || !results.firstElementChild) return;
    event.preventDefault();
    if (!event.repeat) results.firstElementChild.click();
  });
  return open;
}
