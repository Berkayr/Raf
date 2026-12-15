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
  const results = Object.defineProperties(new EventTarget(), {
    children: {value: [], writable: true},
    replaceChildren: {value(...children) { this.children = children; }},
    firstElementChild: {get() { return this.children[0]; }}
  });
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

const key = (name, extra = {}) => Object.assign(new Event('keydown', {cancelable: true}), {key: name, ...extra});

function press(target, name, extra) {
  const event = key(name, extra);
  // Results are children of the list, so their key events reach its listener.
  (target.label ? target.parent : target).dispatchEvent(Object.defineProperty(event, 'target', {value: target}));
  return event;
}

test('the More menu opens Commands and Enter runs only the result chosen with the arrow keys', t => {
  const html = readFileSync(new URL('./library.html', import.meta.url), 'utf8');
  assert.match(html, /id="moreMenu"[^>]*><button id="commandsMenu"[^>]*data-i18n="commands"/);
  const {document, dialog, more, launcher, query, results, shown} = setup(t);
  launcher.focus();
  launcher.click();
  assert.equal(document.activeElement, query);
  assert.equal(dialog.open, true);

  query.value = ' recipe ';
  query.dispatchEvent(new Event('input'));
  assert.deepEqual(results.children.map(result => result.label),
    ['Group: Recipe · Cooking', 'Group: Recipe · Reference']);
  for (const child of results.children) child.parent = results;
  assert.equal(press(query, 'Enter').defaultPrevented, true);
  assert.deepEqual(shown, []);
  assert.equal(press(query, 'ArrowDown', {isComposing: true}).defaultPrevented, false);
  assert.equal(document.activeElement, query);

  assert.equal(press(query, 'ArrowDown').defaultPrevented, true);
  assert.equal(document.activeElement, results.children[0]);
  press(results.children[0], 'ArrowDown');
  assert.equal(document.activeElement, results.children[1]);
  press(results.children[1], 'ArrowDown');
  assert.equal(document.activeElement, results.children[1]);
  press(results.children[1], 'ArrowUp');
  press(results.children[0], 'ArrowUp');
  assert.equal(document.activeElement, query);
  press(query, 'ArrowDown');
  press(results.children[0], 'ArrowDown');
  press(results.children[1], 'r');
  assert.equal(document.activeElement, query);

  press(query, 'ArrowDown');
  press(results.children[0], 'ArrowDown');
  document.activeElement.click();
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
