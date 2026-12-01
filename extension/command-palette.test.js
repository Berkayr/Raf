import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {commandPalette} from './command-palette.js';

function setup(t) {
  const body = {};
  const document = {body, activeElement: body};
  const previousDocument = globalThis.document;
  globalThis.document = document;
  t.after(() => {
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
  });
  const control = () => Object.assign(new EventTarget(), {
    click() { this.dispatchEvent(new Event('click')); },
    focus() { document.activeElement = this; }
  });
  const more = control(), launcher = control(), close = control(), query = control();
  const dialog = Object.assign(new EventTarget(), {
    open: false,
    showModal() { this.open = true; },
    close() {
      this.open = false;
      document.activeElement = body;
      this.dispatchEvent(new Event('close'));
    }
  });
  const results = {
    replaceChildren(...children) { this.children = children; },
    get firstElementChild() { return this.children[0]; }
  };
  const empty = {hidden: true};
  const button = (label, action) => {
    const element = control();
    element.label = label;
    element.addEventListener('click', action);
    return element;
  };
  const shown = [];
  const commands = () => ['Open tabs', 'Group: Recipe · Cooking', 'Group: Recipe · Reference']
    .map(label => [label, () => shown.push({label, dialogOpen: dialog.open})]);
  const open = commandPalette({
    dialog, query, results, empty, close, launcher, commands, button, closeMenu: () => more.focus()
  });
  return {document, dialog, more, launcher, close, query, results, shown, empty, open};
}

test('the More menu opens Commands and Enter runs the matching group after closing the dialog', t => {
  const html = readFileSync(new URL('./library.html', import.meta.url), 'utf8');
  assert.match(html, /id="moreMenu"[^>]*><button id="commandsMenu"[^>]*data-i18n="commands"/);
  const {document, dialog, more, launcher, query, results, shown} = setup(t);
  launcher.focus();
  launcher.click();
  assert.equal(document.activeElement, query);
  assert.equal(dialog.open, true);

  query.value = ' reference ';
  query.dispatchEvent(new Event('input'));
  assert.deepEqual(results.children.map(result => result.label), ['Group: Recipe · Reference']);
  const enter = Object.assign(new Event('keydown', {cancelable: true}), {key: 'Enter'});
  query.dispatchEvent(enter);
  assert.equal(enter.defaultPrevented, true);
  assert.deepEqual(shown, [{label: 'Group: Recipe · Reference', dialogOpen: false}]);
  assert.equal(document.activeElement, more);
});

test('an empty command search reports no results and reopening clears the previous search', t => {
  const {dialog, close, query, results, shown, empty, open} = setup(t);
  open();
  query.value = 'missing';
  query.dispatchEvent(new Event('input'));
  assert.equal(empty.hidden, false);
  assert.deepEqual(results.children, []);
  query.dispatchEvent(Object.assign(new Event('keydown'), {key: 'Enter'}));
  assert.deepEqual(shown, []);
  assert.equal(dialog.open, true);

  close.click();
  open();
  assert.equal(query.value, '');
  assert.equal(empty.hidden, true);
  assert.equal(results.firstElementChild.label, 'Open tabs');
});
