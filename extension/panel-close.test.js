import test from 'node:test';
import assert from 'node:assert/strict';
import {hasSidePanel, initPanelClose} from './platform.js';

test('side panel menu availability requires an open API', () => {
  assert.equal(hasSidePanel({sidebarAction: {open() {}}}), true);
  assert.equal(hasSidePanel({sidePanel: {open() {}}}), true);
  assert.equal(hasSidePanel({sidePanel: {}}), false);
});

for (const panel of [true, false]) {
  test(`Firefox close control in ${panel ? 'sidebar' : 'library tab'}`, async () => {
    const view = {};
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
    if (panel) button.onclick();
    else assert.equal(button.onclick, undefined);
    assert.equal(calls, Number(panel));
  });
}

for (const context of ['panel', 'tab', 'other', 'legacy panel']) {
  test(`Chromium close control in ${context}`, async () => {
    const button = {hidden: true};
    let calls = 0;
    const view = {location: {href: 'library.html'}, close() { calls++; }};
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
    if (panel) button.onclick();
    else assert.equal(button.onclick, undefined);
    assert.equal(calls, Number(panel));
  });
}
