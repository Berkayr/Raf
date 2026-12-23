import test from 'node:test';
import assert from 'node:assert/strict';
import {hasSidePanel, initPanelClose} from './platform.js';

test('side panel menu availability requires an open API', () => {
  assert.equal(hasSidePanel({sidebarAction: {open() {}}}), true);
  assert.equal(hasSidePanel({sidePanel: {open() {}}}), true);
  assert.equal(hasSidePanel({sidePanel: {}}), false);
});

function surface(animations = []) {
  const classes = new Set();
  return {
    body: {
      classList: {add: name => classes.add(name), remove: name => classes.delete(name)},
      getAnimations: () => animations
    },
    classes
  };
}

for (const panel of [true, false]) {
  test(`Firefox close control in ${panel ? 'sidebar' : 'library tab'}`, async () => {
    const view = {document: surface()};
    const button = {hidden: true};
    let calls = 0;
    const api = {
      extension: {getViews(filter) {
        assert.deepEqual(filter, {type: 'sidebar'});
        return panel ? [view] : [{}];
      }},
      sidebarAction: {close() { calls++; }}
    };
    await initPanelClose(button, api, view);
    assert.equal(button.hidden, !panel);
    assert.equal(calls, 0);
    if (panel) await button.onclick();
    else assert.equal(button.onclick, undefined);
    assert.equal(calls, Number(panel));
  });
}

for (const context of ['panel', 'tab', 'other', 'legacy panel']) {
  test(`Chromium close control in ${context}`, async () => {
    const button = {hidden: true};
    let calls = 0;
    const view = {location: {href: 'library.html'}, document: surface(), close() { calls++; }};
    const api = {
      sidePanel: {},
      tabs: {getCurrent: async () => context === 'tab' ? {id: 1} : undefined},
      runtime: context === 'legacy panel' ? {} : {getContexts(filter) {
        assert.deepEqual(filter, {contextTypes: ['SIDE_PANEL'], documentUrls: ['library.html']});
        return context === 'other' ? [] : [{}];
      }}
    };
    await initPanelClose(button, api, view);
    const panel = context.endsWith('panel');
    assert.equal(button.hidden, !panel);
    assert.equal(calls, 0);
    if (panel) await button.onclick();
    else assert.equal(button.onclick, undefined);
    assert.equal(calls, Number(panel));
  });
}

test('panel close waits for the exit animation and ignores a repeated click', async () => {
  let finish;
  const animation = {animationName: 'raf-surface-close', finished: new Promise(resolve => {finish = resolve;})};
  const document = surface([animation]);
  const button = {};
  let calls = 0;
  const view = {document, location: {href: 'library.html'}, close() { calls++; }};
  await initPanelClose(button, {sidePanel: {}, runtime: {}, tabs: {getCurrent: async () => undefined}}, view);
  const closing = button.onclick();
  await button.onclick();
  assert.equal(document.classes.has('surface-closing'), true);
  assert.equal(calls, 0);
  finish();
  await closing;
  assert.equal(calls, 1);
});

test('a failed side panel check does not stop the library from starting', async () => {
  await initPanelClose({}, {sidePanel: {}, tabs: {getCurrent: async () => undefined},
    runtime: {getContexts: async () => { throw Error('context lost'); }}}, {location: {href: 'chrome-extension://raf/library.html'}});
});
