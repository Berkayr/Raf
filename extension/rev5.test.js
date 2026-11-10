import test from 'node:test';
import assert from 'node:assert/strict';
import {compareTimeRows, effectiveSortKey} from './core.js';

test('dated and undated imports sort in both directions',()=>{
  const rows=[
    {id:'old',added:'2026-09-29T12:00:00+02:00'},
    {id:'import2',imported:'2026-09-30T12:00:00+02:00',source_order:12},
    {id:'new',added:'2026-10-01T12:00:00+02:00'},
    {id:'import1',imported:'2026-09-30T12:00:00+02:00',source_order:3}
  ];
  assert.deepEqual([...rows].sort((a,b)=>compareTimeRows(a,b,'newest')).map(x=>x.id),
    ['new','import1','import2','old']);
  assert.deepEqual([...rows].sort((a,b)=>compareTimeRows(a,b,'oldest')).map(x=>x.id),
    ['old','import2','import1','new']);
  assert.equal(effectiveSortKey(rows[1]).order,12);
  assert.equal(effectiveSortKey(rows[2]).order,0);
});
