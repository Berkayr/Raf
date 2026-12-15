import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {normalizeAppearance, applyAppearance, loadAppearance, THEME_PRESETS, DEFAULT_APPEARANCE} from './appearance.js';

const css = readFileSync(new URL('./style.css', import.meta.url), 'utf8');

test('buttons and selects pick up the new theme colors immediately', () => {
  const [, controls] = css.match(/^button, select \{([^}]+)\}/m);
  assert.match(controls, /background: var\(--surface\)/);
  assert.doesNotMatch(controls, /\btransition(?:-[\w-]+)?\s*:/);
});

test('selected navigation labels use readable theme text on their accent tint', () => {
  const [, sidebar] = css.match(/^aside button\.active \{([^}]+)\}/m);
  const [, settings] = css.match(/^\.settings-tabs button\[aria-selected="true"\] \{([^}]+)\}/m);
  assert.match(sidebar, /color: var\(--text\)/);
  assert.match(settings, /color: var\(--text\)/);
});

test('appearance defaults, legacy theme and invalid values',()=>{
  assert.deepEqual(normalizeAppearance(undefined),{...DEFAULT_APPEARANCE});
  assert.equal(normalizeAppearance(undefined,'auto').theme,'system');
  assert.equal(normalizeAppearance(undefined,'koyu').theme,'dark');
  assert.equal(normalizeAppearance({theme:'light'},'dark').theme,'light');
  const odd=normalizeAppearance({accent:'red',background:'image',image:'javascript:x',dim:500});
  assert.equal(odd.accent,DEFAULT_APPEARANCE.accent);
  assert.equal(odd.background,'none');
  assert.equal(odd.image,'');
  assert.equal(odd.dim,90);
});

test('applyAppearance sets data attributes and custom properties',()=>{
  const props={};
  const root={dataset:{},style:{setProperty:(k,v)=>{props[k]=v;},removeProperty:k=>{delete props[k];}}};
  applyAppearance(root,{theme:'dark',accent:'#DB2777',background:'image',image:'data:image/jpeg;base64,AA=='});
  assert.equal(root.dataset.theme,'dark');
  assert.equal(root.dataset.background,'image');
  assert.equal(props['--accent-base'],'#db2777');
  assert.match(props['--custom-image'],/^url\("data:image\/jpeg/);
  applyAppearance(root,{background:'tint'});
  assert.equal(props['--custom-image'],undefined);
});

test('accent text keeps at least 4.5:1 contrast on preset and custom accents', async () => {
  const {ACCENTS: presets, effectiveAccent, accentTextColor, contrastRatio} = await import('./appearance.js');
  const colors = [...Object.values(presets), '#000000', '#ffffff', '#777777', '#ffff00'];
  for (const color of colors) for (const dark of [false, true])
    assert.ok(contrastRatio(effectiveAccent(color, dark), accentTextColor(color, dark)) >= 4.5, `${color} ${dark}`);
});

test('hovered primary buttons keep at least 4.5:1 contrast', async () => {
  const {ACCENTS, effectiveAccent, contrastRatio} = await import('./appearance.js');
  const colors = [...Object.values(ACCENTS), '#000000', '#ffffff', '#777777', '#ffff00'];
  for (const accent of colors) for (const dark of [false, true]) {
    const props = {};
    applyAppearance({dataset: {}, style: {setProperty: (key, value) => { props[key] = value; }, removeProperty() {}}},
      {theme: dark ? 'dark' : 'light', accent});
    const channels = effectiveAccent(accent, dark).slice(1).match(/../g).map(hex => Number.parseInt(hex, 16));
    const hover = '#' + channels.map(value => Math.round(dark ? value * .85 + 255 * .15 : value * .88)
      .toString(16).padStart(2, '0')).join('');
    assert.ok(contrastRatio(hover, props['--accent-hover-text']) >= 4.5, `${accent} ${dark}`);
  }
});

test('theme presets work with existing preferences and retain the selected background image', () => {
  const image = 'data:image/jpeg;base64,AQID';
  for (const preset of Object.values(THEME_PRESETS)) {
    const pref = normalizeAppearance({image, dim: 18, ...preset});
    for (const [key, value] of Object.entries(preset)) assert.equal(pref[key], value);
    assert.equal(pref.image, image);
    assert.equal(pref.dim, 18);
  }
});

test('a temporary storage read failure preserves the mirrored theme until a successful read', async () => {
  const root = {dataset: {}, style: {setProperty() {}, removeProperty() {}}};
  let cached = JSON.stringify({theme: 'dark', accent: '#123456'});
  const mirror = {getItem: () => cached, setItem: (_, value) => { cached = value; }};
  const local = {get: async () => { throw Error('Unavailable'); }};
  const prefs = await loadAppearance({storage: {local}}, root, mirror);
  assert.equal(root.dataset.theme, 'dark');
  assert.equal(prefs.accent, '#123456');
  assert.equal(JSON.parse(cached).theme, 'dark');
  local.get = async () => ({});
  await loadAppearance({storage: {local}}, root, mirror);
  assert.equal(root.dataset.theme, DEFAULT_APPEARANCE.theme);
  assert.equal(JSON.parse(cached).theme, DEFAULT_APPEARANCE.theme);
});
