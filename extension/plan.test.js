import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  MAX_PLAN_ACTIONS, MAX_PLAN_BYTES, MAX_TEXT_LENGTH, MAX_URL_LENGTH,
  PLAN_SCHEMA, extractPlanJson, redactUrl, resolveOrderMove, resolvePlan, snapshot, validatePlan, wholeGroupId,
} from './plan.js';

const url = 'https://example.test/path';
const makePlan = (actions) => ({ schema: PLAN_SCHEMA, source: 'test', actions });
const action = (type, tabId, expectedUrl = url) => ({ type, tabId, url: expectedUrl });
const group = (...tabIds) => ({
  type: 'group',
  title: 'Work',
  color: 'blue',
  tabs: tabIds.map((tabId) => ({ tabId, url })),
});

describe('redactUrl', () => {
  it('redacts every sensitive name and substring, including mixed case and duplicates', () => {
    const names = ['token', 'code', 'key', 'sig', 'signature', 'session', 'sid', 'auth',
      'password', 'pass', 'secret', 'state', 'jwt'];
    const query = names.map((name) => `prefix_${name.toUpperCase()}_suffix=private`).join('&');
    const input = `https://user:password@example.test/path?${query}&%74oken=first&token=second&view=full#private`;
    const redacted = new URL(redactUrl(input));
    assert.equal(redacted.username, '');
    assert.equal(redacted.password, '');
    assert.equal(redacted.hash, '');
    for (const name of names) {
      assert.equal(redacted.searchParams.get(`prefix_${name.toUpperCase()}_suffix`), '…');
    }
    assert.deepEqual(redacted.searchParams.getAll('token'), ['…', '…']);
    assert.equal(redacted.searchParams.get('view'), 'full');
  });

  it('retains SPA routes and redacts their query independently of the outer query', () => {
    for (const route of ['#/x', '#!/x']) {
      assert.equal(
        redactUrl(`${url}?token=outer&view=full${route}?%74oken=inner&view=compact&auth=second`),
        `${url}?token=…&view=full${route}?token=…&view=compact&auth=…`,
      );
      assert.equal(redactUrl(`${url}${route}?secret=inner`), `${url}${route}?secret=…`);
      assert.equal(redactUrl(`${url}${route}?view=a%20b`), `${url}${route}?view=a%20b`);
    }
    assert.equal(redactUrl('invalid URL'), '');
  });
});

it('snapshot omits incognito tabs and opener IDs outside the exported set', () => {
  const tabs = [
    { id: 1, url: `${url}?key=private`, openerTabId: 99 },
    { id: 2, url, openerTabId: 98 },
    { id: 3, url, openerTabId: 1 },
    { id: 99, url, title: 'Private', incognito: true },
  ];
  const result = snapshot(tabs, [], {}, {}, new Date(0));
  assert.equal(result.schema, 'sekme-snapshot/1');
  assert.equal(result.updatedAt, '1970-01-01T00:00:00.000Z');
  assert.deepEqual(result.tabs.map((tab) => [tab.tabId, tab.openerTabId]), [
    [1, null], [2, null], [3, 1],
  ]);
  assert.equal(result.tabs[0].url, `${url}?key=…`);
  assert.doesNotMatch(JSON.stringify(result), /Private|private/);
});

describe('validatePlan', () => {
  it('accepts and resolves the collapsed group from the Sekme example plan', () => {
    const tabs = ['/a1', '/a2', '/o1', '/o2', '/o3', '/why', '/junk', '/pin'].map((path, index) => ({
      id: index + 1, url: `https://example.test${path}`, windowId: 1, groupId: -1,
    }));
    const ref = (index) => ({ tabId: tabs[index].id, url: tabs[index].url });
    const example = { schema: PLAN_SCHEMA, source: 'e2e', summary: 's', actions: [
      { type: 'group', title: 'Grup A', color: 'blue', collapsed: true, tabs: [ref(0), ref(1)], reason: 'research' },
      { type: 'order', tabs: [ref(4), ref(2), ref(3)], reason: 'sort' },
      { type: 'note', ...ref(5), reason: 'open because' },
      { type: 'close', ...ref(6), reason: 'done' },
      { type: 'close', ...ref(7), reason: 'bad idea' },
    ] };
    const result = validatePlan(JSON.stringify(example));
    assert.equal(result.ok, true);
    assert.deepEqual(result.plan.actions[0], example.actions[0]);
    assert.equal(resolvePlan(result.plan, tabs).group[0].collapsed, true);
  });

  it('preserves explicit expansion and accepts only boolean collapsed values on groups', () => {
    const tabs = [{ id: 1, url }];
    const expanded = validatePlan(makePlan([{ ...group(1), collapsed: false }]));
    assert.equal(expanded.plan.actions[0].collapsed, false);
    assert.equal(resolvePlan(expanded.plan, tabs).group[0].collapsed, false);

    const omitted = validatePlan(makePlan([group(1)]));
    assert.ok(!('collapsed' in omitted.plan.actions[0]));
    assert.ok(!('collapsed' in resolvePlan(omitted.plan, tabs).group[0]));

    for (const collapsed of [0, 'false', null]) {
      assert.match(validatePlan(makePlan([{ ...group(1), collapsed }])).errors[0], /collapsed must be boolean/);
    }
    for (const nonGroup of [action('keep', 1), { type: 'order', tabs: group(1, 2).tabs }]) {
      assert.match(validatePlan(makePlan([{ ...nonGroup, collapsed: true }])).errors[0], /unknown field: collapsed/);
    }
  });

  it('accepts each declared action type and normalizes omitted text', () => {
    const plan = makePlan([
      action('close', 1), action('keep', 2),
      { ...action('note', 3), reason: 'Read later' }, group(4),
    ]);
    const result = validatePlan(plan);
    assert.equal(result.ok, true);
    assert.equal(result.plan.summary, '');
    assert.equal(result.plan.actions[0].reason, '');
    assert.deepEqual(result.plan.actions[3].tabs, [{ tabId: 4, url }]);
  });

  it('rejects unknown fields, unknown action types and external approval', () => {
    const valid = makePlan([action('close', 1)]);
    const invalidCases = [
      [{ ...valid, extra: true }, /Unknown field/],
      [{ ...valid, approved: true }, /approved/],
      [makePlan([{ ...action('close', 1), approved: true }]), /approved/],
      [makePlan([{ ...group(1), confirmed: true }]), /confirmed/],
      [makePlan([{ ...group(1), tabs: [{ tabId: 1, url, approved: true }] }]), /approved/],
      [makePlan([action('apply', 1)]), /unknown type/],
      [makePlan([{ ...group(1), color: 'black' }]), /color/],
      [makePlan([action('close', -1)]), /tabId/],
      [makePlan([action('note', 1)]), /required for note/],
    ];
    for (const [plan, error] of invalidCases) {
      const checked = validatePlan(plan);
      assert.equal(checked.ok, false);
      assert.equal(checked.plan, null);
      assert.match(checked.errors.join(' '), error);
    }
  });

  it('enforces inclusive action, group, text, URL and UTF-8 byte limits', () => {
    const maxText = 'x'.repeat(MAX_TEXT_LENGTH);
    const maxUrl = url.padEnd(MAX_URL_LENGTH, 'a');
    assert.equal(validatePlan({
      ...makePlan(Array(MAX_PLAN_ACTIONS).fill(action('close', 1))),
      source: maxText,
      summary: maxText,
    }).ok, true);
    assert.equal(validatePlan(makePlan([action('close', 1, maxUrl)])).ok, true);
    assert.equal(validatePlan(makePlan([group(...Array(MAX_PLAN_ACTIONS).fill(1))])).ok, true);

    const overlong = maxText + 'x';
    const invalidCases = [
      [makePlan(Array(MAX_PLAN_ACTIONS + 1).fill(action('close', 1))), /Too many actions/],
      [makePlan([group(...Array(MAX_PLAN_ACTIONS + 1).fill(1))]), /tabs/],
      [{ ...makePlan([]), source: overlong }, /source/],
      [{ ...makePlan([]), summary: overlong }, /summary/],
      [makePlan([{ ...group(1), title: overlong }]), /title/],
      [makePlan([{ ...action('keep', 1), reason: overlong }]), /reason/],
      [makePlan([action('close', 1, maxUrl + 'a')]), /url/],
    ];
    for (const [plan, error] of invalidCases) {
      assert.match(validatePlan(plan).errors.join(' '), error);
    }

    const largeAction = action('keep', 1, url + 'ğ'.repeat(5100));
    const largePlan = makePlan(Array(26).fill(largeAction));
    const json = JSON.stringify(largePlan);
    assert.ok(json.length < MAX_PLAN_BYTES);
    assert.ok(Buffer.byteLength(json) > MAX_PLAN_BYTES);
    assert.match(validatePlan(largePlan).errors.join(' '), /256 KB/);
  });
});

describe('resolvePlan', () => {
  it('checks current ID and redacted URL and enforces close and group protection', () => {
    const tabs = [
      { id: 1, url: `${url}?key=private` }, { id: 2, url: `${url}/changed` },
      { id: 4, url, active: true }, { id: 5, url, pinned: true },
      { id: 6, url, incognito: true }, { id: 7, url }, { id: 8, url, audible: true },
    ];
    const plan = makePlan([
      action('close', 1, `${url}?key=…`), action('close', 2), action('close', 3),
      action('close', 4), action('close', 5), action('close', 6), action('close', 7),
      group(5, 8),
    ]);
    const result = resolvePlan(plan, tabs, {}, { ownTabId: 7 });
    assert.deepEqual(result.close.map((entry) => entry.tabId), [1]);
    assert.deepEqual(result.group[0].tabs.map((entry) => entry.tabId), [8]);
    assert.deepEqual(result.rejected.map((entry) => entry.reason), [
      'changed', 'gone', 'active', 'pinned', 'incognito', 'own', 'pinned',
    ]);
  });

  it('rejects close conflicts for both keep and group regardless of action order', () => {
    const conflictingActions = [
      action('close', 1), action('keep', 1), group(2), action('close', 2), action('close', 3),
    ];
    const tabs = [1, 2, 3].map((id) => ({ id, url }));
    for (const actions of [conflictingActions, [...conflictingActions].reverse()]) {
      const result = resolvePlan(makePlan(actions), tabs);
      assert.deepEqual(result.close.map((entry) => entry.tabId), [3]);
      assert.deepEqual(result.keep.map((entry) => entry.tabId), [1]);
      assert.deepEqual(result.group[0].tabs.map((entry) => entry.tabId), [2]);
      assert.equal(result.rejected.length, 2);
      assert.deepEqual(new Set(result.rejected.map(({ action, reason }) => `${action.tabId}:${reason}`)),
        new Set(['1:conflict', '2:conflict']));
    }
  });
});

const order = (...tabIds) => ({
  type: 'order',
  reason: 'Read in this order',
  tabs: tabIds.map((tabId) => ({ tabId, url })),
});

it('omits hidden domains and pending navigations, including opener and duplicate links', () => {
  const settings = { hiddenDomains: ['private.test'] };
  const tabs = [
    { id: 10, windowId: 1, index: 1, url, openerTabId: 90 },
    { id: 91, windowId: 1, index: 0, url, pendingUrl: 'https://private.test/loading', active: true },
    { id: 90, windowId: 1, index: 2, url: 'https://sub.private.test/x', title: 'Hidden title' },
    { id: 11, windowId: 1, index: 3, url: 'https://notprivate.test/' },
    { id: 92, windowId: 2, index: 0, url: 'https://private.test/', incognito: true },
  ];
  const result = snapshot(tabs, [], settings);
  assert.equal(result.hiddenCount, 2);
  assert.deepEqual(result.tabs.map((tab) => [tab.tabId, tab.index, tab.openerTabId, tab.duplicateOf]), [
    [10, 0, null, null], [11, 1, null, null],
  ]);
  for (const secret of ['Hidden title', 'sub.private.test', 'private.test/loading']) {
    assert.ok(!JSON.stringify(result).includes(secret));
  }

  const resolved = resolvePlan(makePlan([
    action('close', 90, 'guess'), action('keep', 91), { ...action('note', 91), reason: 'test' },
    group(91), order(10, 91),
  ]), tabs, settings);
  assert.equal(resolved.close.length + resolved.keep.length + resolved.note.length
    + resolved.group.length + resolved.order.length, 0);
  assert.deepEqual(resolved.rejected.map((entry) => entry.reason), Array(5).fill('hidden'));
});

it('excludes hidden web-origin blob tabs and references from the AI snapshot', () => {
  const tabs = [
    { id: 1, url: 'blob:https://sub.private.test/123', title: 'Private document' },
    { id: 2, url, pendingUrl: 'blob:http://private.test/456' },
    { id: 3, url, openerTabId: 1, lastAccessed: 10 },
    { id: 4, url: 'blob:https://public.test/789' },
    { id: 5, url: 'blob:null/abc' },
  ];
  const result = snapshot(tabs, [], { hiddenDomains: ['private.test'] });

  assert.equal(result.hiddenCount, 2);
  assert.deepEqual(result.tabs.map(({ tabId, openerTabId, duplicateOf }) => [
    tabId, openerTabId, duplicateOf,
  ]), [[3, null, null], [4, null, null], [5, null, null]]);
  assert.doesNotMatch(JSON.stringify(result), /private\.test|Private document/);
});

it('redacts titles and opaque URL paths at the specified thresholds', () => {
  const token = 'aB_09x'.repeat(4);
  const raw = `https://example.test/files/%61${token.slice(1)}/${token.slice(1)}?token=old#!/view/${token}?sid=old`;
  const redacted = `https://example.test/files/…/${token.slice(1)}?token=…#!/view/…?sid=…`;
  assert.equal(redactUrl(raw), redacted);
  assert.equal(redactUrl(redacted), redacted);
  const title = `józef+work@example.test 12345 678901 ${token} ${token.slice(1)}`;
  const [tab] = snapshot([{ id: 4, url: raw, title }]).tabs;
  assert.equal(tab.url, redacted);
  assert.equal(tab.title, `… 12345 … … ${token.slice(1)}`);
  assert.equal(resolvePlan(makePlan([action('keep', 4, tab.url)]), [{ id: 4, url: raw }]).keep.length, 1);
});

it('validates order fields and rejects duplicate IDs or missing tabs', () => {
  assert.deepEqual(validatePlan(makePlan([order(2, 1)])).plan.actions, [order(2, 1)]);
  for (const invalid of [
    order(), order(1, 1), { ...order(1), title: 'Unexpected' },
    { ...order(1), tabs: [{ tabId: 1, url, approved: true }] },
  ]) {
    assert.equal(validatePlan(makePlan([invalid])).ok, false);
  }
});

it('orders at the least current index and rejects tabs across windows, groups, or pinned state', () => {
  const tabs = [
    { id: 1, url, windowId: 1, groupId: 4, index: 2 },
    { id: 2, url, windowId: 1, groupId: 4, index: 3 },
    { id: 3, url, windowId: 1, groupId: 4, index: 4 },
    { id: 4, url, windowId: 2, groupId: 4, index: 0 },
    { id: 5, url, windowId: 1, groupId: -1, index: 1 },
    { id: 6, url, windowId: 1, pinned: true, index: 0 },
  ];
  const plan = makePlan([order(3, 1), order(1, 4), order(1, 5), order(6, 5)]);
  const resolved = resolvePlan(plan, tabs);
  assert.deepEqual(resolved.rejected.map(({ reason }) => reason), ['differentWindow', 'differentGroup', 'pinned']);
  assert.deepEqual(resolveOrderMove(resolved.order[0], tabs, {}, {}), { tabIds: [3, 1], index: 2 });
  const grouped = tabs.map((tab) => tab.id === 3 ? { ...tab, groupId: 9 } : tab);
  assert.equal(resolveOrderMove(resolved.order[0], grouped, {}, {}), null);
  const newlyGrouped = grouped.map((tab) => tab.id === 1 ? { ...tab, groupId: 9, index: 7 } : tab);
  assert.deepEqual(resolveOrderMove(resolved.order[0], newlyGrouped, {}, {}), { tabIds: [3, 1], index: 4 });
});

it('rejects an order after raw URLs change even when both addresses redact to the same value', () => {
  const raw = `${url}/${'a'.repeat(24)}`;
  const next = `${url}/${'b'.repeat(24)}`;
  const redacted = redactUrl(raw);
  assert.equal(redacted, redactUrl(next));
  const tabs = [{ id: 1, url: raw, windowId: 1, index: 0 }, { id: 2, url: next, windowId: 1, index: 1 }];
  const plan = makePlan([{ type: 'order', tabs: [{ tabId: 2, url: redacted }, { tabId: 1, url: redacted }] }]);
  const [wanted] = resolvePlan(plan, tabs).order;
  assert.deepEqual(resolveOrderMove(wanted, tabs, {}, {}), { tabIds: [2, 1], index: 0 });
  assert.equal(resolveOrderMove(wanted, [{ ...tabs[0], url: next }, tabs[1]], {}, {}), null);
  assert.equal(resolveOrderMove(wanted, tabs, { hiddenDomains: ['example.test'] }, {}), null);
});

it('renames in place only when the whole action is still exactly one group', () => {
  const tab = (id, groupId, windowId = 1) => ({ id, groupId, windowId });
  const planned = [{ tabId: 1 }, { tabId: 2 }];
  const preview = [tab(1, 10), tab(2, 10)];
  assert.equal(wholeGroupId(planned, preview, [1, 2], preview), 10);
  assert.equal(wholeGroupId(planned, preview, [1], [tab(1, 10)]), -1, 'member closed after preview');
  assert.equal(wholeGroupId(planned, preview, [1, 2], [...preview, tab(3, 10)]), -1, 'partial group');
  assert.equal(wholeGroupId(planned, preview, [1, 2], [tab(1, 11), tab(2, 11)]), -1, 'moved after preview');
  const mixed = [...preview, tab(3, -1, 2)];
  assert.equal(wholeGroupId([...planned, { tabId: 3 }], mixed, [1, 2], mixed), -1, 'mixed windows');
  assert.equal(wholeGroupId(planned, [tab(1, -1), tab(2, -1)], [1, 2], [tab(1, -1), tab(2, -1)]), -1);
});

it('rejects an entire group action if one tab is gone or changed', () => {
  const plan = makePlan([group(1, 2, 3)]);
  const current = [{ id: 1, url }, { id: 2, url, pinned: true }];
  for (const [tabs, reason] of [
    [current, 'gone'],
    [[...current, { id: 3, url: `${url}/changed` }], 'changed'],
  ]) {
    const result = resolvePlan(plan, tabs);
    assert.deepEqual(result.group, []);
    assert.deepEqual(result.rejected, [{ action: plan.actions[0], tabId: 3, reason }]);
  }
});

it('withholds hidden group references and tabs that link to hidden pages', () => {
  const tabs = [
    { id: 1, url, groupId: 7, title: 'See https://private.test/path' },
    { id: 2, url: 'https://private.test', groupId: 7 },
    { id: 3, url: 'https://public.test/?to=https%3A%2F%2Fprivate.test%2Fsecret' },
    { id: 4, url, groupId: 9 },
  ];
  const settings = { hiddenDomains: ['private.test'] };
  const groups = new Map([[7, 'Hidden title'], [9, 'Reference https://private.test']]);
  const result = snapshot(tabs, groups, settings);
  assert.equal(result.hiddenCount, 2);
  assert.deepEqual(result.tabs.map(({ tabId, groupId, groupTitle, title }) =>
    [tabId, groupId, groupTitle, title]), [[1, -1, null, ''], [4, 9, null, '']]);
  assert.doesNotMatch(JSON.stringify(result), /private\.test|Hidden title/);
  assert.equal(resolvePlan(makePlan([action('close', 3, tabs[2].url)]), tabs, settings)
    .rejected[0].reason, 'hidden');
});

it('redacts credentials and sensitive queries inside web-origin blob URLs', () => {
  assert.equal(redactUrl('blob:https://user:pass@example.test/123?token=secret#private'),
    'blob:https://example.test/123?token=…');
});

it('extracts a single fenced or prose-wrapped JSON plan and rejects oversize pasted text', () => {
  const input = JSON.stringify({ ...makePlan([action('keep', 1)]),
    summary: 'Braces { } and an escaped quote "' });
  assert.equal(extractPlanJson(`Here:\n\`\`\`json\n${input}\n\`\`\`\nDone.`), input);
  assert.equal(extractPlanJson(`Here:\n${input}\nDone.`), input);
  assert.equal(validatePlan(`Here:\n${input}\nDone.`).ok, true);
  assert.equal(validatePlan(`${input}\n${input}`).ok, false);
  assert.equal(validatePlan(`${input}}`).ok, false);
  assert.equal(validatePlan(`[${input}]`).ok, false);
  assert.match(validatePlan(`${'ğ'.repeat(MAX_PLAN_BYTES / 2)}\n${input}`).errors[0], /256 KB/);
});

it('supports reorder and preserves plan and action explanations for preview', () => {
  const result = validatePlan({
    ...makePlan([{ ...order(2, 1), type: 'reorder', note: 'Read later', why: 'Save time' }]),
    note: 'Plan note',
  });
  assert.equal(result.ok, true);
  assert.equal(result.plan.note, 'Plan note');
  assert.equal(result.plan.actions[0].type, 'order');
  const tabs = [1, 2].map((id) => ({ id, url, windowId: 1, index: id }));
  const [resolved] = resolvePlan(result.plan, tabs).order;
  assert.equal(resolved.reason, 'Read in this order');
  assert.equal(resolved.note, 'Read later');
  assert.equal(resolved.why, 'Save time');
  assert.match(validatePlan({ ...makePlan([]), why: 'x'.repeat(MAX_TEXT_LENGTH + 1) }).errors[0], /why/);
  assert.doesNotThrow(() => validatePlan(makePlan([{ type: { toString: 1 } }])));
});

it('exports a matchable address for blank tabs whose browser address is empty', () => {
  const tabs = [{ id: 1, url: '' }];
  const [exported] = snapshot(tabs).tabs;
  assert.equal(exported.url, 'about:blank');
  const plan = validatePlan(makePlan([action('close', 1, exported.url)])).plan;
  assert.equal(resolvePlan(plan, tabs).close[0].tabId, 1);
});
