import test from 'node:test';
import assert from 'node:assert/strict';

// platform.js decides once per process which browser it runs in.
globalThis.browser = {runtime: {getBrowserInfo() {}}};
const {createWindow, windowPlace} = await import('./window-place.js');

const place = {left: 100, top: 80, width: 900, height: 600};
const screen = {availLeft: 0, availTop: 0, availWidth: 1600, availHeight: 1000};

async function opened(where, on) {
  const tried = [];
  await createWindow({windows: {create: async options => { tried.push(options); return {id: 5}; }}}, {}, where, on);
  return tried;
}

test('Firefox places a window only on the screen Raf can see; elsewhere it keeps the size', async () => {
  assert.deepEqual(await opened(place, screen), [place]);
  for (const [where, on] of [[{...place, left: 1700}, screen], [{...place, top: -900}, screen], [place, undefined]])
    assert.deepEqual(await opened(where, on), [{width: 900, height: 600}]);
});

test('Firefox reports the icon of a minimized window, which is no place', () => {
  assert.equal(windowPlace({state: 'minimized', ...place}), undefined);
});
