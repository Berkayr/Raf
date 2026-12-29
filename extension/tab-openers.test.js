import test from 'node:test';
import assert from 'node:assert/strict';
import {createOpenerTracker} from './tab-openers.js';

const page = 'https://example.test/';

test('an opener is remembered after the browser forgets it, also across a worker restart', () => {
  const tracker = createOpenerTracker();
  assert.equal(tracker.created({id: 1, url: page}), false);
  tracker.created({id: 2, openerTabId: 1, pendingUrl: page});
  // A link that opens in the foreground has no address yet.
  tracker.created({id: 3, openerTabId: 2, pendingUrl: '', url: ''});
  const restarted = createOpenerTracker(JSON.parse(JSON.stringify(tracker.entries())));
  assert.deepEqual([1, 2, 3].map(id => restarted.opener({id})), [undefined, 1, 2]);
  assert.equal(restarted.opener({id: 2, openerTabId: 9}), 9);
  assert.equal(restarted.opener({id: 5, openerTabId: 1}), 1);
});

test('a new blank tab has no opener, although Chromium names one', () => {
  const tracker = createOpenerTracker();
  for (const [id, pendingUrl] of ['chrome://newtab/', 'brave://newtab', 'edge://newtab/', 'chrome://vivaldi-webui/startpage'].entries()) {
    tracker.created({id, openerTabId: 50, pendingUrl});
    assert.equal(tracker.opener({id, openerTabId: 50}), undefined, pendingUrl);
  }
  tracker.created({id: 9, openerTabId: 50, pendingUrl: 'about:blank'});
  assert.equal(tracker.opener({id: 9}), 50);
});

test('a closed tab hands its children to its own opener, a replaced tab keeps them', () => {
  const tracker = createOpenerTracker([[2, 1], [3, 2], [4, 3], [6, 5]]);
  assert.equal(tracker.removed(2), true);
  assert.equal(tracker.opener({id: 3}), 1);
  tracker.replaced(30, 3);
  assert.deepEqual([tracker.opener({id: 30}), tracker.opener({id: 4}), tracker.opener({id: 3})], [1, 30, undefined]);
  tracker.removed(5);
  assert.equal(tracker.opener({id: 6}), undefined);
  assert.equal(tracker.removed(70), false);
  assert.equal(tracker.replaced(71, 70), false);
  tracker.linked(6, 4);
  assert.equal(tracker.opener({id: 6}), 4);
});
