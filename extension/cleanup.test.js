import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  DEFAULT_ALLOWLIST, groupTabs, isBlank, matchesAllowlist, normalizeDomain,
  normalizeUrl, planClose, protectedReason, recheck, sameTabAddress,
} from './cleanup.js';

describe('normalizeUrl', () => {
  it('strips standard hash fragments while keeping SPA #/ and #! hashes', () => {
    assert.equal(normalizeUrl('https://example.com/docs#section-2'), 'https://example.com/docs');
    assert.equal(normalizeUrl('https://example.com/docs#'), 'https://example.com/docs');
    assert.equal(
      normalizeUrl('https://example.com/app/#/inbox/42'),
      'https://example.com/app#/inbox/42',
    );
    assert.equal(
      normalizeUrl('https://example.com/#!/settings'),
      'https://example.com/#!/settings',
    );
  });

  it('removes utm_*, fbclid, and gclid parameters while keeping meaningful params', () => {
    assert.equal(
      normalizeUrl(
        'https://example.com/item?utm_source=news&UTM_MEDIUM=email&id=99&fbclid=abc&gclid=xyz&page=2',
      ),
      'https://example.com/item?id=99&page=2',
    );
    assert.equal(normalizeUrl('https://example.com/?utm_campaign=launch'), 'https://example.com');
  });

  it('ignores trailing slash differences and returns unparseable strings unchanged', () => {
    assert.equal(normalizeUrl('https://example.com/'), normalizeUrl('https://example.com'));
    assert.equal(
      normalizeUrl('https://example.com/path/sub/'),
      normalizeUrl('https://example.com/path/sub'),
    );
    assert.equal(normalizeUrl('chrome://settings/'), normalizeUrl('chrome://settings'));
    assert.equal(normalizeUrl('not a valid url'), 'not a valid url');
    assert.equal(normalizeUrl(''), '');
  });
});

describe('isBlank', () => {
  it('detects all blank new-tab URLs and empty url+pendingUrl', () => {
    for (const url of ['about:blank', 'about:newtab', 'edge://newtab/', 'vivaldi://newtab/'])
      assert.equal(isBlank({url}), true);
    assert.equal(isBlank({ url: 'chrome://newtab/' }), true);
    assert.equal(isBlank({ url: 'brave://newtab/' }), true);
    assert.equal(isBlank({ url: 'chrome://new-tab-page/' }), true);
    assert.equal(isBlank({ url: '', pendingUrl: '' }), true);
    assert.equal(isBlank({}), true);
  });

  it('treats tabs with pendingUrl as loading (not blank)', () => {
    assert.equal(isBlank({ url: '', pendingUrl: 'https://example.com' }), false);
    assert.equal(isBlank({ url: 'about:blank', pendingUrl: 'https://example.com' }), false);
    assert.equal(isBlank({ url: 'https://example.com' }), false);
    assert.equal(isBlank({ url: 'chrome://extensions/' }), false);
  });
});

describe('matchesAllowlist and DEFAULT_ALLOWLIST', () => {
  it('contains web.telegram.org and web.whatsapp.com by default', () => {
    assert.deepEqual([...DEFAULT_ALLOWLIST], ['web.telegram.org', 'web.whatsapp.com']);
  });

  it('matches exact domain and subdomains over http/https only', () => {
    const entries = ['web.whatsapp.com'];
    assert.equal(matchesAllowlist('https://web.whatsapp.com/', entries), true);
    assert.equal(matchesAllowlist('http://x.web.whatsapp.com/session', entries), true);
    assert.equal(matchesAllowlist('https://evil-whatsapp.com/', entries), false);
    assert.equal(matchesAllowlist('https://evil-web.whatsapp.com/', entries), false);
    assert.equal(matchesAllowlist('chrome://web.whatsapp.com/', entries), false);
    assert.equal(matchesAllowlist('ftp://web.whatsapp.com/', entries), false);
    assert.equal(matchesAllowlist('javascript:alert(1)', entries), false);
  });

  it('normalizes user domain entries safely', () => {
    assert.equal(normalizeDomain('  Web.WhatsApp.com '), 'web.whatsapp.com');
    assert.equal(normalizeDomain('https://sub.example.org/path'), 'sub.example.org');
    assert.equal(normalizeDomain('bad domain'), null);
    assert.equal(normalizeDomain('javascript:alert(1)'), null);
  });
});

describe('protectedReason', () => {
  const settings = { allowlist: ['web.whatsapp.com', 'web.telegram.org'] };
  const context = { ownTabId: 99, ownUrl: 'chrome-extension://abc/library.html' };

  it('returns exact protection reasons and null when unprotected', () => {
    assert.equal(
      protectedReason({ id: 99, url: 'chrome-extension://abc/library.html', active: true }, settings, context),
      'own',
    );
    assert.equal(
      protectedReason({ id: 100, url: 'chrome-extension://xyz/library.html' }, settings, {}),
      'own',
    );
    assert.equal(
      protectedReason({ id: 1, url: 'https://a.com', incognito: true }, settings, context),
      'incognito',
    );
    assert.equal(
      protectedReason({ id: 2, url: 'https://a.com', pinned: true }, settings, context),
      'pinned',
    );
    assert.equal(
      protectedReason({ id: 3, url: 'https://a.com', audible: true }, settings, context),
      'audible',
    );
    assert.equal(
      protectedReason({ id: 4, url: 'https://a.com', active: true }, settings, context),
      'active',
    );
    assert.equal(
      protectedReason({ id: 5, url: 'https://sub.web.whatsapp.com/' }, settings, context),
      'allowlist',
    );
    assert.equal(
      protectedReason({ id: 6, url: 'https://example.com/', windowId: 7 }, settings, context),
      null,
    );
  });
});

describe('groupTabs', () => {
  it('excludes blank tabs from duplicates/domains and groups non-http(s) under a browser group', () => {
    const tabs = [
      { id: 1, url: 'about:blank', title: 'Blank' },
      { id: 2, url: 'chrome://newtab/', title: 'New Tab' },
      { id: 3, url: 'chrome://extensions/', title: 'Extensions' },
      { id: 4, url: 'file:///tmp/notes.txt', title: 'Notes' },
      { id: 5, url: 'https://example.com/a#part1', title: 'A1', lastAccessed: 100 },
      { id: 6, url: 'https://example.com/a/?utm_source=x', title: 'A2', lastAccessed: 300 },
    ];

    const grouped = groupTabs(tabs, { allowlist: [] }, {});
    assert.deepEqual(
      grouped.blank.map((t) => t.id),
      [1, 2],
    );
    assert.equal(grouped.duplicates.length, 1);
    assert.equal(grouped.duplicates[0].keep.id, 6);
    assert.deepEqual(
      grouped.duplicates[0].extras.map((t) => t.id),
      [5],
    );

    const browserGroup = grouped.domains.find((d) => d.domain === null);
    assert.ok(browserGroup);
    assert.deepEqual(
      browserGroup.tabs.map((t) => t.id),
      [3, 4],
    );
  });

  it('selects duplicate keep by protected > lastAccessed > smaller id', () => {
    const byProtection = groupTabs(
      [
        { id: 1, url: 'https://example.com/p', lastAccessed: 9999 },
        { id: 2, url: 'https://example.com/p/', lastAccessed: 10, pinned: true },
      ],
      { allowlist: [] },
      {},
    );
    assert.equal(byProtection.duplicates[0].keep.id, 2);

    const byLastAccessed = groupTabs(
      [
        { id: 1, url: 'https://example.com/p', lastAccessed: 100 },
        { id: 5, url: 'https://example.com/p', lastAccessed: 500 },
      ],
      { allowlist: [] },
      {},
    );
    assert.equal(byLastAccessed.duplicates[0].keep.id, 5);

    const bySmallestId = groupTabs(
      [
        { id: 9, url: 'https://example.com/p', lastAccessed: 200 },
        { id: 3, url: 'https://example.com/p', lastAccessed: 200 },
      ],
      { allowlist: [] },
      {},
    );
    assert.equal(bySmallestId.duplicates[0].keep.id, 3);
  });
});

describe('planClose and recheck', () => {
  const settings = { allowlist: ['web.whatsapp.com'] };
  const context = { ownTabId: 50 };

  it('planClose filters protected tabs unconditionally and reports missingIds', () => {
    const tabs = [
      { id: 1, url: 'https://a.com', title: 'A' },
      { id: 2, url: 'https://b.com', title: 'B', pinned: true },
      { id: 3, url: 'https://web.whatsapp.com', title: 'WA' },
      { id: 50, url: 'chrome-extension://id/library.html', title: 'Panel', active: true },
    ];

    const plan = planClose([1, 2, 3, 50, 999, 1], tabs, settings, context);
    assert.deepEqual(
      plan.close.map((t) => t.id),
      [1],
    );
    assert.deepEqual(
      plan.skipped.map((s) => ({ id: s.tab.id, reason: s.reason })),
      [
        { id: 2, reason: 'pinned' },
        { id: 3, reason: 'allowlist' },
        { id: 50, reason: 'own' },
      ],
    );
    assert.deepEqual(plan.missingIds, [999]);
  });

  it('recheck skips gone, URL-changed, and newly-protected tabs', () => {
    const initialTabs = [
      { id: 1, url: 'https://keep-closing.com' },
      { id: 2, url: 'https://will-close-already.com' },
      { id: 3, url: 'https://old-url.com' },
      { id: 4, url: 'https://music.com' },
    ];
    const plan = planClose([1, 2, 3, 4], initialTabs, settings, context);

    const freshTabs = [
      { id: 1, url: 'https://keep-closing.com' },
      { id: 3, url: 'https://new-url.com' },
      { id: 4, url: 'https://music.com', audible: true },
    ];

    const checked = recheck(plan, freshTabs, settings, context);
    assert.deepEqual(
      checked.close.map((t) => t.id),
      [1],
    );
    assert.deepEqual(
      checked.skipped.map((s) => ({ id: s.tab.id, reason: s.reason })),
      [
        { id: 2, reason: 'gone' },
        { id: 3, reason: 'changed' },
        { id: 4, reason: 'audible' },
      ],
    );
  });
});

it('protects both loaded and pending addresses and cannot bypass tab protection through settings', () => {
  const context = { ownUrl: 'chrome-extension://raf/library.html' };
  assert.equal(protectedReason({ url: 'about:blank', pendingUrl: context.ownUrl }, {}, context), 'own');
  const firefox = { ownUrl: 'moz-extension://raf/library.html' };
  assert.equal(protectedReason({ url: 'moz-extension://raf/options.html' }, {}, firefox), 'own');
  assert.equal(protectedReason({ url: 'https://example.test', pendingUrl: 'https://web.telegram.org' }), 'allowlist');
  assert.equal(protectedReason({ url: 'https://web.telegram.org', pendingUrl: 'https://example.test' }), 'allowlist');
  assert.equal(protectedReason({ active: true }, { protectActive: false }), 'active');
});

it('detects a changed pending address even when the loaded address stays the same', () => {
  const planned = { id: 1, url: 'about:blank', pendingUrl: 'https://example.test/first' };
  const fresh = { ...planned, pendingUrl: 'https://example.test/second' };
  assert.equal(sameTabAddress(planned, fresh), false);
  assert.equal(sameTabAddress(planned, undefined), false);
  assert.deepEqual(recheck({ close: [planned] }, [fresh]), {
    close: [], skipped: [{ tab: fresh, reason: 'changed' }],
  });
});
