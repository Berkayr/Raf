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
    children: [],
    replaceChildren(...children) { this.children = children; },
    append(...children) { this.children.push(...children); },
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
  const searches = [];
  const findTabs = query => new Promise(resolve => searches.push({query, resolve}));
  const open = commandPalette({
    dialog, query, results, empty, close, launcher, commands, findTabs, button, closeMenu: () => more.focus()
  });
  return {document, dialog, more, launcher, close, query, results, shown, empty, open, searches};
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

test('an empty command search reports no results and reopening clears the previous search', async t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  const {dialog, close, query, results, shown, empty, open, searches} = setup(t);
  open();
  query.value = 'missing';
  query.dispatchEvent(new Event('input'));
  // "Nothing matches" waits until the tab search has answered too.
  assert.equal(empty.hidden, true);
  t.mock.timers.tick(150);
  searches[0].resolve([]);
  await new Promise(setImmediate);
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

test('tabs found while typing join below the commands and an older answer is ignored', async t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  const {document, dialog, query, results, shown, empty, open, searches} = setup(t);
  open();
  query.value = 're';
  query.dispatchEvent(new Event('input'));
  t.mock.timers.tick(100);
  query.value = 'recipe';
  query.dispatchEvent(new Event('input'));
  t.mock.timers.tick(150);
  assert.deepEqual(searches.map(item => item.query), ['recipe']);
  query.value = 'recipe ';
  query.dispatchEvent(new Event('input'));
  t.mock.timers.tick(150);
  const found = label => [label, () => shown.push({label, dialogOpen: dialog.open})];
  searches[0].resolve([found('Open tab: Stale')]);
  searches[1].resolve([found('Open tab: Recipe blog · food.test'), found('Saved tab: Soup · Cooking')]);
  await new Promise(setImmediate);
  assert.deepEqual(results.children.map(item => item.label), ['Group: Recipe · Cooking', 'Group: Recipe · Reference',
    'Open tab: Recipe blog · food.test', 'Saved tab: Soup · Cooking']);
  assert.equal(empty.hidden, true);

  // Arrow keys move through the list and wrap around to the search box.
  const key = name => {
    const event = Object.assign(new Event('keydown', {cancelable: true}), {key: name});
    dialog.dispatchEvent(event);
    return event.defaultPrevented;
  };
  query.focus();
  assert.equal(key('ArrowUp'), true);
  assert.equal(document.activeElement.label, 'Saved tab: Soup · Cooking');
  key('ArrowDown');
  assert.equal(document.activeElement, query);
  key('ArrowDown');
  key('ArrowDown');
  assert.equal(document.activeElement.label, 'Group: Recipe · Reference');
  document.activeElement.click();
  assert.deepEqual(shown, [{label: 'Group: Recipe · Reference', dialogOpen: false}]);
});

test('one typed letter searches commands only, and a closed dialog drops a late answer', async t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  const {dialog, query, results, open, searches} = setup(t);
  open();
  query.value = 'r';
  query.dispatchEvent(new Event('input'));
  t.mock.timers.tick(150);
  assert.equal(searches.length, 0);
  query.value = 'ref';
  query.dispatchEvent(new Event('input'));
  t.mock.timers.tick(150);
  dialog.close();
  searches[0].resolve([['Open tab: Late', () => {}]]);
  await new Promise(setImmediate);
  assert.deepEqual(results.children.map(item => item.label), ['Group: Recipe · Reference']);
});
