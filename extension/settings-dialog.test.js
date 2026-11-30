import test from 'node:test';
import assert from 'node:assert/strict';
import {aiModeChange, appendDonation, DONATE_URL, parseSiteList, trapDialogFocus} from './settings-dialog.js';

test('modal Tab wraps across visible, enabled controls and stays put during pending work', t => {
  const control = (disabled = false, visible = true) => ({
    tabIndex: 0, matches: () => disabled, getClientRects: () => visible ? [{}] : [],
    focus() { document.activeElement = this; }
  });
  const first = control(), last = control();
  const previousDocument = globalThis.document, previousStyle = globalThis.getComputedStyle;
  globalThis.document = {};
  globalThis.getComputedStyle = () => ({visibility: 'visible'});
  t.after(() => {
    globalThis.document = previousDocument;
    globalThis.getComputedStyle = previousStyle;
  });
  const tab = (shiftKey, controls) => {
    let prevented = false;
    trapDialogFocus({key: 'Tab', shiftKey, currentTarget: {querySelectorAll: () => controls},
      preventDefault() { prevented = true; }});
    return prevented;
  };
  const controls = [control(true), first, last, control(false, false)];
  last.focus();
  assert.equal(tab(false, controls), true);
  assert.equal(document.activeElement, first);
  assert.equal(tab(false, controls), false);
  assert.equal(tab(true, controls), true);
  assert.equal(document.activeElement, last);
  assert.equal(tab(false, [control(true)]), true);
});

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

test('saving unrelated settings does not resend a stale AI mode', () => {
  const control = (originalValue, value) => ({dataset: {originalValue}, value});
  assert.deepEqual(aiModeChange(control('free', 'free'), 'helper'), {});
  assert.deepEqual(aiModeChange(control('approval', 'free'), 'helper'), {ai_mode: 'free'});
  assert.deepEqual(aiModeChange(control('free', 'approval'), 'helper'), {ai_mode: 'approval'});
  assert.deepEqual(aiModeChange(control('approval', 'free'), 'browser'), {});
});
