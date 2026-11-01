import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {timeBuckets} from './core.js';

test('30 günlük grafikte boş günler yerini korur ve tek gün çubuğu genişlemez',()=>{
  const now=new Date('2026-09-30T12:00:00').getTime();
  const rows=timeBuckets({savedDates:[now,now],openedDates:[]},'30d',now);
  assert.equal(rows.length,30);
  assert.equal(rows.at(-1).saved,2);
  assert.equal(rows.slice(0,-1).reduce((sum,row)=>sum+row.saved,0),0);
  const source=readFileSync(new URL('./library.js',import.meta.url),'utf8');
  // Boş günler kova olarak durduğu için tek gün tüm genişliği kaplamaz; çubuk genişliği de üstten sınırlı.
  assert.match(source,/Math\.min\(compact\?14:22,span\*0\.7\/fields\.length\)/);
});

test('7 gün ve 12 ay aralıkları (Claude 30.09)',()=>{
  const now=new Date('2026-09-30T12:00:00').getTime();
  const week=timeBuckets({savedDates:[now,now-3*86400000,now-9*86400000],openedDates:[]},'7d',now);
  assert.equal(week.length,7);
  assert.equal(week.reduce((n,row)=>n+row.saved,0),2);
  const year=timeBuckets({savedDates:[now,now-40*86400000,now-400*86400000],openedDates:[]},'12m',now);
  assert.equal(year.reduce((n,row)=>n+row.saved,0),2);
  assert.ok(year.every(row=>/^\d{4}-\d{2}$/.test(row.label)));
});

test('uzun başlıklar DOM metninde tam kalır ve son CSS kuralı kırpmayı kapatır',()=>{
  const script=readFileSync(new URL('./library.js',import.meta.url),'utf8');
  const css=readFileSync(new URL('./style.css',import.meta.url),'utf8');
  assert.match(script,/const title=text\('h2',group\.ad/);
  assert.match(script,/const li=text\('li'\); const a=text\('a',tab\.baslik\|\|tab\.adres\)/);
  assert.match(css,/\.group h2,\.tabinfo a \{white-space:normal;overflow:visible;text-overflow:clip/);
  const lastRule=css.lastIndexOf('.group h2,.tabinfo a');
  assert.ok(lastRule>css.lastIndexOf('text-overflow:ellipsis'));
});
