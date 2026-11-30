import test from 'node:test';
import assert from 'node:assert/strict';
import {appendDonation, DONATE_URL, parseSiteList} from './settings-dialog.js';

test('General only shows a donation row with a configured URL', () => {
  const element = tag => ({
    tag, children: [], append(...children) { this.children.push(...children); }
  });
  const original = globalThis.document;
  globalThis.document = {createElement: element};
  try {
    const panel = element('section');
    const label = key => key;
    assert.equal(DONATE_URL, '');
    appendDonation(panel, label);
    assert.deepEqual(panel.children, []);
    appendDonation(panel, label, 'https://fixture.test/support');
    assert.equal(panel.children.length, 1);
    const [message, space, link] = panel.children[0].children;
    assert.equal(message, 'donationMessage');
    assert.equal(space, ' ');
    assert.equal(link.tag, 'a');
    assert.equal(link.textContent, 'supportRaf');
    assert.equal(link.href, 'https://fixture.test/support');
    assert.equal(link.target, '_blank');
    assert.equal(link.rel, 'noopener noreferrer');
  } finally {
    if (original === undefined) delete globalThis.document;
    else globalThis.document = original;
  }
});

test('site settings round-trip empty lists and reject invalid entries before saving', () => {
  assert.equal(parseSiteList(' , '), '');
  assert.equal(parseSiteList('example.test, https://EXAMPLE.test/path, private.test'), 'example.test, private.test');
  assert.throws(() => parseSiteList('example.test, invalid domain'));
});
