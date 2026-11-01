import test from 'node:test';
import assert from 'node:assert/strict';
import {compareTimeRows, effectiveSortKey} from './core.js';

test('tarihli ve tarihsiz içe aktarılan sekmeler iki yönde sıralanır',()=>{
  const rows=[
    {id:'old',eklendi:'2026-09-29T12:00:00+02:00'},
    {id:'import2',ice_aktarma:'2026-09-30T12:00:00+02:00',kaynak_sira:12},
    {id:'new',eklendi:'2026-10-01T12:00:00+02:00'},
    {id:'import1',ice_aktarma:'2026-09-30T12:00:00+02:00',kaynak_sira:3}
  ];
  assert.deepEqual([...rows].sort((a,b)=>compareTimeRows(a,b,'yeni')).map(x=>x.id),
    ['new','import1','import2','old']);
  assert.deepEqual([...rows].sort((a,b)=>compareTimeRows(a,b,'eski')).map(x=>x.id),
    ['old','import2','import1','new']);
  assert.equal(effectiveSortKey(rows[1]).order,12);
  assert.equal(effectiveSortKey(rows[2]).order,0);
});
