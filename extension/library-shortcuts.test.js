import assert from 'node:assert/strict';
import {test} from 'node:test';
import {toggleGroupList} from './core.js';
import {libraryShortcut} from './library-shortcuts.js';

test('library shortcuts move DOM focus, toggle the heading and use the open button', () => {
  const document = new EventTarget();
  const body = {closest: () => null, matches: () => false};
  document.activeElement = body;
  const search = Object.assign(new EventTarget(), {
    closest: () => null, matches: () => true, value: '',
    focus() { document.activeElement = this; },
    blur() { document.activeElement = body; }
  });
  let inputEvents = 0;
  let opens = 0;
  search.addEventListener('input', () => inputEvents++);
  const groups = ['first', 'second'].map(id => {
    const tabs = {hidden: false};
    const open = {click: () => opens++};
    const collapsed = new Set(), expanded = new Set();
    const card = {querySelector: selector => selector === '.toggle-title' ? title : open};
    const title = {dataset: {}, closest: () => card, matches: selector => selector === 'h2[tabindex]',
      focus() { document.activeElement = this; },
      click() { toggleGroupList(id, tabs, this, collapsed, expanded, false); },
      setAttribute(name, value) { this[name] = value; }};
    return {card, title, tabs};
  });
  const [first, second] = groups;
  const root = {ownerDocument: document, querySelectorAll: () => groups.map(group => group.title),
    contains: node => groups.some(group => group.card === node || group.title === node)};
  document.addEventListener('keydown', event => libraryShortcut(event, root, search));
  const press = (key, flags) => document.dispatchEvent(Object.assign(new Event('keydown', {cancelable: true}), {key, ...flags}));

  assert.equal(press('/', {shiftKey: true}), false);
  assert.equal(document.activeElement, search);
  assert.equal(press('/', {shiftKey: true}), true);
  search.blur();
  assert.equal(press('/'), false);
  assert.equal(document.activeElement, search);
  search.value = 'saved';
  assert.equal(press('j'), true);
  assert.equal(press('ArrowDown'), true);
  assert.equal(document.activeElement, search);
  assert.equal(press('Escape'), false);
  assert.equal(search.value, '');
  assert.equal(inputEvents, 1);
  assert.equal(document.activeElement, body);

  assert.equal(press('j'), false);
  assert.equal(document.activeElement, first.title);
  press('ArrowDown');
  assert.equal(document.activeElement, second.title);
  press('k');
  assert.equal(document.activeElement, first.title);
  press('j', {ctrlKey: true});
  assert.equal(document.activeElement, first.title);
  press('j');
  assert.equal(document.activeElement, second.title);
  press('ArrowUp');
  assert.equal(document.activeElement, first.title);
  press('Enter');
  assert.equal(first.tabs.hidden, true);
  assert.equal(first.title['aria-expanded'], 'false');
  press('Enter');
  assert.equal(first.title['aria-expanded'], 'true');
  press('Enter', {repeat: true});
  assert.equal(first.title['aria-expanded'], 'true');
  press('o');
  press('o', {repeat: true});
  assert.equal(opens, 1);
});
