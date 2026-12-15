import assert from 'node:assert/strict';
import { it } from 'node:test';

import { createPristineBlankTracker, safeCloseReason } from './auto-close.js';

const now = 100_000_000;
const url = 'https://example.test/article#part';
const group = { id: 4, windowId: 1, title: 'Playwright · suite', color: 'blue' };
const base = { id: 1, windowId: 1, index: 1, groupId: -1, url, status: 'complete', lastAccessed: now - 100 };
const blank = { ...base, url: 'about:blank' };
const agent = { ...base, groupId: group.id };
const newer = { ...base, id: 2, lastAccessed: now };
const old = now - 7_200_000;
const oldCopy = { ...base, lastAccessed: old, discarded: true };
const idleCopy = { ...base, lastAccessed: now - 25 * 60 * 60 * 1000, discarded: false };
const idleThreshold = now - 24 * 60 * 60 * 1000;
const dataAge = now - 600_000;
const anchor = { ...base, id: 8, url: 'https://example.test/other' };
const opener = { ...agent, id: 6, url: 'https://example.test/runner' };

for (const [name, tab, copies, title, reason, settings, options] of [
  ['about:blank', blank, [], '', 'safe: blank'],
  ['about:blank with an opener may be an OAuth popup', { ...blank, openerTabId: 0 }, [], '', null],
  ['about:blank with a custom title may have scripted content', { ...blank, title: 'Verify identity' }, [], '', null],
  ['about:blank with its URL as title', { ...blank, title: 'about:blank' }, [], '', 'safe: blank'],
  ['about:blank with a New Tab title', { ...blank, title: 'New Tab' }, [], '', null],
  ['Chrome new tab', { ...blank, url: 'chrome://newtab/' }, [], '', 'safe: blank'],
  ['Brave new tab', { ...blank, url: 'brave://newtab' }, [], '', 'safe: blank'],
  ['Chrome new tab without pristine tracking', { ...blank, url: 'chrome://newtab/' }, [], '', null, {}, {pristineBlank: false}],
  ['Brave new tab without pristine tracking', { ...blank, url: 'brave://newtab/' }, [], '', null, {}, {pristineBlank: false}],
  ['completed empty URL', { ...blank, url: '' }, [], '', null],
  ['Playwright data tab at ten minutes', { ...agent, openerTabId: opener.id, lastAccessed: dataAge,
    url: 'data:text/plain,ok' }, [opener], group.title, 'safe: agent'],
  ['Playwright data tab younger than ten minutes', { ...agent, openerTabId: opener.id, lastAccessed: dataAge + 1,
    url: 'data:text/plain,ok' }, [opener], group.title, null],
  ['recent discarded data duplicate still requires ten minutes', { ...agent, discarded: true, openerTabId: opener.id,
    url: 'data:text/plain,ok' }, [opener, { ...newer, url: 'data:text/plain,ok' }], group.title, null],
  ['Playwright data tab whose opener has closed', { ...agent, openerTabId: 99, lastAccessed: dataAge,
    url: 'data:text/plain,ok' }, [], group.title, null],
  ['Playwright data tab whose opener is outside the group', { ...agent, openerTabId: opener.id, lastAccessed: dataAge,
    url: 'data:text/plain,ok' }, [{ ...opener, groupId: -1 }], group.title, null],
  ['Playwright data tab that names itself as opener', { ...agent, openerTabId: agent.id, lastAccessed: dataAge,
    url: 'data:text/plain,ok' }, [], group.title, null],
  ['Playwright content with a same-group opener', { ...agent, openerTabId: opener.id, lastAccessed: old },
    [opener], group.title, null],
  ['user-created group with the same Playwright title', { ...agent, lastAccessed: old }, [], group.title, null],
  ['Playwright opener in another group', { ...agent, lastAccessed: old, openerTabId: newer.id },
    [{ ...newer, url: opener.url }], group.title, null],
  ['exact older copy across windows', oldCopy, [{ ...newer, windowId: 3 }], '', 'safe: duplicate'],
  ['discarded copy is safe at ten minutes with sessions', { ...oldCopy, lastAccessed: dataAge }, [newer], '', 'safe: duplicate'],
  ['discarded copy stays open one millisecond before ten minutes',
    { ...oldCopy, lastAccessed: dataAge + 1 }, [newer], '', null],
  ['discarded copy stays open without sessions', oldCopy, [newer], '', null, {}, {sessions: false}],
  ['non-discarded exact copy remains open after two hours', { ...oldCopy, discarded: false }, [newer], '', null],
  ['non-discarded exact copy is safe after 25 hours', idleCopy, [newer], '', 'safe: duplicate'],
  ['non-discarded exact copy is safe at 24 hours', { ...idleCopy, lastAccessed: idleThreshold },
    [newer], '', 'safe: duplicate'],
  ['non-discarded exact copy remains open one millisecond before 24 hours',
    { ...idleCopy, lastAccessed: idleThreshold + 1 }, [newer], '', null],
  ['audible non-discarded exact copy remains open after 25 hours',
    { ...idleCopy, audible: true }, [newer], '', null, { protectAudible: false }],
  ['most recently accessed non-discarded copy remains open after 25 hours', idleCopy,
    [{ ...newer, lastAccessed: idleCopy.lastAccessed - 1 }], '', null],
  ['non-discarded exact copy remains open when access times tie', idleCopy,
    [{ ...newer, lastAccessed: idleCopy.lastAccessed }], '', null],
  ['non-discarded exact copy remains open when its access time is missing',
    { ...idleCopy, lastAccessed: undefined }, [newer], '', null],
  ['non-discarded exact copy remains open when the keeper access time is missing', idleCopy,
    [{ ...newer, lastAccessed: undefined }], '', null],
  ['non-discarded exact copy remains open when the newer copy is loading', idleCopy,
    [{ ...newer, status: 'loading' }], '', null],
  ['non-discarded bank transfer duplicate remains open after 25 hours',
    { ...idleCopy, url: 'https://bank.example.test/transfer' },
    [{ ...newer, url: 'https://bank.example.test/transfer' }], '', null],
  ['non-discarded login duplicate remains open after 25 hours', { ...idleCopy, url: 'https://example.test/login' },
    [{ ...newer, url: 'https://example.test/login' }], '', null],
  ['non-discarded Playwright data duplicate remains open after 25 hours',
    { ...idleCopy, groupId: group.id, openerTabId: opener.id, url: 'data:text/plain,ok' },
    [opener, { ...newer, url: 'data:text/plain,ok' }], group.title, null],
  ['recent copy with a draft the browser does not report', base, [newer], '', null],
  ['discarded login duplicate', { ...base, url: 'https://example.test/login', discarded: true },
    [{ ...newer, url: 'https://example.test/login' }], '', null],
  ['discarded bank transfer duplicate', { ...oldCopy, url: 'https://bank.example.test/transfer' },
    [{ ...newer, url: 'https://bank.example.test/transfer' }], '', null],
  ['pinned blank even with protection off', { ...blank, pinned: true }, [], '', null, { protectPinned: false }],
  ['active blank in any window even with protection off', { ...blank, active: true, windowId: 8 }, [], '', null,
    { protectActive: false }],
  ['audible exact copy even with protection off', { ...oldCopy, audible: true }, [newer], '', null, { protectAudible: false }],
  ['incognito blank even with protection off', { ...blank, incognito: true }, [], '', null, { protectIncognito: false }],
  ['unsaved form with a neutral URL', { ...oldCopy, unsaved: true }, [newer], '', null],
  ['ordinary unique content', base, [], '', null],
  ['same URL except fragment', oldCopy, [{ ...newer, url: url.replace('#part', '#end') }], '', null],
  ['same URL except tracking query', oldCopy, [{ ...newer, url: url.replace('#', '?utm_source=x#') }], '', null],
  ['HTTP and HTTPS are different addresses', oldCopy, [{ ...newer, url: url.replace('https:', 'http:') }], '', null],
  ['query parameter order stays significant', { ...oldCopy, url: 'https://example.test/?a=1&b=2' },
    [{ ...newer, url: 'https://example.test/?b=2&a=1' }], '', null],
  ...['file:///tmp/fixture.txt', 'chrome://settings/'].map(address =>
    [`unsupported duplicate ${address}`, { ...oldCopy, url: address }, [{ ...newer, url: address }], '', null]),
  ['same URL except trailing slash', { ...oldCopy, url: 'https://example.test/article' },
    [{ ...newer, url: 'https://example.test/article/' }], '', null],
  ['latest exact copy survives', { ...newer, discarded: true }, [base], '', null],
  ['tied access times', oldCopy, [{ ...newer, lastAccessed: old }], '', null],
  ['discarded copy with a future timestamp', { ...oldCopy, lastAccessed: now + 1 },
    [{ ...newer, lastAccessed: now + 2 }], '', null],
  ['a future timestamp cannot establish a keeper', oldCopy, [{ ...newer, lastAccessed: now + 1 }], '', null],
  ['missing candidate access time', { ...oldCopy, lastAccessed: undefined }, [newer], '', null],
  ['missing keeper access time', oldCopy, [{ ...newer, lastAccessed: undefined }], '', null],
  ['incognito copy cannot be the keeper', oldCopy, [{ ...newer, incognito: true }], '', null],
  ['navigating copy cannot be the keeper', oldCopy, [{ ...newer, pendingUrl: 'about:blank' }], '', null],
  ['loading copy cannot be the keeper', oldCopy, [{ ...newer, status: 'loading' }], '', null],
  ['discarded content duplicate in a Playwright group', { ...oldCopy, groupId: group.id }, [newer], group.title, null],
  ['recent Playwright content', { ...agent, openerTabId: opener.id, lastAccessed: old + 1 }, [opener], group.title, null],
  ['Playwright content without a timestamp', { ...agent, openerTabId: opener.id, lastAccessed: undefined },
    [opener], group.title, null],
  ['group named only Playwright', { ...agent, lastAccessed: old }, [], 'Playwright', null],
  ['title prefix without actual group membership', { ...base, lastAccessed: old }, [], group.title, null],
  ['standalone data tab', { ...base, url: 'data:text/plain,ok' }, [], '', null],
  ['standalone discarded data duplicate', { ...oldCopy, url: 'data:text/plain,ok' },
    [{ ...newer, url: 'data:text/plain,ok' }], '', null],
  ['blank with a pending navigation', { ...blank, pendingUrl: url }, [], '', null],
  ['blank that is still loading', { ...blank, status: 'loading' }, [], '', null],
  ['empty loading URL', { ...blank, url: '', status: 'loading' }, [], '', null],
  ['empty URL without completion', { ...blank, url: '', status: undefined }, [], '', null],
  ['unknown internal new tab', { ...blank, url: 'edge://newtab/' }, [], '', null],
  ['blank URL with a fragment', { ...blank, url: 'about:blank#work' }, [], '', null],
  ['extension page even when it is not the panel', { ...agent, url: 'chrome-extension://fake/options.html', lastAccessed: old },
    [], group.title, null],
  ['protected domain exact copy', oldCopy, [newer], '', null, { allowlist: ['example.test'] }],
  ['hidden domain exact copy', oldCopy, [newer], '', null, { hiddenDomains: ['example.test'] }],
  ...['login', 'SIGNIN', 'checkout', 'payment', 'oauth', '%6Cogin',
    'account', 'password', 'billing', 'bank', 'verify', 'otp', '2fa',
    'giris', 'odeme', 'sepet', 'kart', 'sifre', 'dogrula', 'cart', 'signup', 'register', 'sso', 'mfa', '3ds'].map((path) => {
    const address = `https://example.test/${path}`;
    return [`protected URL marker ${path}`, { ...oldCopy, url: address }, [{ ...newer, url: address }], '', null];
  }),
]) {
  it(name, () => {
    const groups = new Map([[tab.groupId, { title }]]);
    assert.equal(safeCloseReason(tab, [tab, anchor, ...copies], groups, now, settings, {}, {
      pristineBlank: true, sessions: true, ...options,
    }), reason);
  });
}

it('preserves the last tab when the only copy is in another window', () => {
  const tabs = [oldCopy, { ...newer, windowId: 3 }];
  assert.equal(safeCloseReason(oldCopy, tabs, new Map(), now, {}, {}, {sessions: true}), null);
});

it('rechecks the current tabs when the keeper disappears or the candidate becomes active', () => {
  const groups = new Map();
  const reason = (tab, tabs) => safeCloseReason(tab, tabs, groups, now, {}, {}, {sessions: true});
  assert.equal(reason(oldCopy, [oldCopy, anchor, newer]), 'safe: duplicate');
  assert.equal(reason(oldCopy, [oldCopy, anchor]), null);
  const active = { ...oldCopy, active: true };
  assert.equal(reason(active, [active, anchor, newer]), null);
});

it('keeps a discarded duplicate open if the only newer copy belongs to Playwright', () => {
  const groups = new Map([[group.id, group]]);
  assert.equal(safeCloseReason(oldCopy, [oldCopy, anchor, { ...newer, groupId: group.id }], groups, now,
    {}, {}, {sessions: true}), null);
});

it('keeps duplicates with an invalid URL escape or matching the extension tab ID', () => {
  const invalid = { ...oldCopy, url: `${url}%` };
  const reason = (tab, tabs, context) =>
    safeCloseReason(tab, tabs, new Map(), now, {}, context, {sessions: true});
  assert.equal(reason(invalid, [invalid, { ...newer, url: invalid.url }]), null);
  assert.equal(reason(oldCopy, [oldCopy, newer], {ownTabId: oldCopy.id}), null);
});

const classifyBlank = (tracker) => safeCloseReason(blank, [blank, anchor], new Map(), now, {}, {}, {
  pristineBlank: tracker.isPristine(blank.id),
});

it('recognizes an observed blank until removal and forgets history on restart', () => {
  const tracker = createPristineBlankTracker();
  tracker.updated(blank.id, { url: blank.url }, blank);
  assert.equal(classifyBlank(tracker), null);
  tracker.created(blank);
  assert.equal(classifyBlank(tracker), 'safe: blank');
  assert.equal(classifyBlank(createPristineBlankTracker()), null);
  tracker.removed(blank.id);
  assert.equal(classifyBlank(tracker), null);
});

it('a tab reopened by Undo is never counted as an untouched blank again', () => {
  const tracker = createPristineBlankTracker();
  tracker.exclude(blank.id);
  tracker.created(blank);
  assert.equal(classifyBlank(tracker), null);
  const later = createPristineBlankTracker();
  later.created(blank);
  later.exclude(blank.id);
  assert.equal(classifyBlank(later), null);
});

for (const [name, initial, change, current] of [
  ['the original opener was closed', { openerTabId: 99 }, { openerTabId: undefined }, blank],
  ['it was created for a different URL', { url }, { url: blank.url }, blank],
  ['it was created with a pending navigation', { pendingUrl: url }, { pendingUrl: undefined }, blank],
  ['a committed navigation appears in the change', {}, { url }, blank],
  ['a pending navigation appears in the change', {}, { pendingUrl: url }, blank],
  ['a pending navigation only appears in the current tab', {}, {}, { ...blank, pendingUrl: url }],
]) {
  it(`keeps about:blank open after ${name}`, () => {
    const tracker = createPristineBlankTracker();
    tracker.created({ ...blank, ...initial });
    tracker.updated(blank.id, change, current);
    tracker.updated(blank.id, { url: blank.url, pendingUrl: undefined }, blank);
    assert.equal(classifyBlank(tracker), null);
  });
}
