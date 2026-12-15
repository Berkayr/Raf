import {showDialog} from './settings-dialog.js';

export function commandPalette({dialog, query, results, empty, close, launcher, commands, button, closeMenu, locale}) {
  function renderResults() {
    const filter = query.value.trim().toLocaleLowerCase(locale);
    const matches = commands().filter(([label]) => label.toLocaleLowerCase(locale).includes(filter)).slice(0, 20);
    results.replaceChildren(...matches.map(([label, action]) => button(label, () => {
      dialog.close();
      return action();
    })));
    empty.hidden = matches.length > 0;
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
  // Enter in the search box runs nothing: a command runs only once it is visibly focused.
  query.addEventListener('keydown', event => {
    if (event.isComposing) return;
    if (event.key === 'Enter') event.preventDefault();
    else if (event.key === 'ArrowDown' && results.firstElementChild) {
      event.preventDefault();
      results.firstElementChild.focus();
    }
  });
  results.addEventListener('keydown', event => {
    if (event.isComposing) return;
    const items = [...results.children];
    const index = items.indexOf(event.target);
    if (index < 0) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      (event.key === 'ArrowDown' ? items[index + 1] : items[index - 1] || query)?.focus();
    } else if (event.key.length === 1 && event.key !== ' ' && !event.ctrlKey && !event.metaKey && !event.altKey) {
      query.focus();
    }
  });
  return open;
}
