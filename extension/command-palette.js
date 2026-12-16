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
  query.addEventListener('keydown', event => {
    if (event.isComposing || event.key !== 'Enter' || !results.firstElementChild) return;
    event.preventDefault();
    if (!event.repeat) results.firstElementChild.click();
  });
  return open;
}
