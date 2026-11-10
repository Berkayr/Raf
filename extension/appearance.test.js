import test from 'node:test';
import assert from 'node:assert/strict';
import {normalizeAppearance, applyAppearance, DEFAULT_APPEARANCE} from './appearance.js';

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
