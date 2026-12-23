import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {LOCALES, formatMessage, normalizeLocale, setMessages, t, tp, has, direction, bcp47,
  applyI18n, initI18n, backupReasonLabel} from './i18n.js';

const read = code => JSON.parse(readFileSync(new URL(`./_locales/${code}/messages.json`, import.meta.url), 'utf8'));

test('chrome.i18n named, positional and escaped dollar substitutions',()=>{
  const entry={message:'$P1$ / $P2$ cost $$5',placeholders:{p1:{content:'$1'},P2:{content:'$2'}}};
  assert.equal(formatMessage(entry,['a','b']),'a / b cost $5');
  assert.equal(formatMessage({message:'x $1 y'},'z'),'x z y');
  assert.equal(formatMessage(undefined,[]),null);
});

test('language tags normalize to supported locales',()=>{
  assert.equal(normalizeLocale('tr-TR'),'tr');
  assert.equal(normalizeLocale('zh-CN'),'zh_CN');
  assert.equal(normalizeLocale('zh-TW'),'zh_CN');
  assert.equal(normalizeLocale('ar-EG'),'ar');
  assert.equal(normalizeLocale('de-DE'),'de');
  assert.equal(normalizeLocale('pt-BR'),'pt_BR');
  assert.equal(normalizeLocale('pt-PT'),'pt_BR');
  assert.equal(normalizeLocale('sv-SE'),null);
  assert.deepEqual(LOCALES,['en','tr','zh_CN','hi','es','fr','ar','pl','de','pt_BR','ja','ru','it','ko','id','nl','uk','vi']);
});

test('all keys resolve and missing translations fall back to English',()=>{
  const english=read('en');
  for(const code of LOCALES){
    setMessages(code,read(code),english);
    const own=read(code);
    for(const key of Object.keys(english)){
      const text=t(key,'1','2');
      assert.ok(text.trim()&&!/\$P\d\$/.test(text),`${code}:${key}`);
      if(own[key])assert.equal(text,formatMessage(own[key],['1','2']),`${code}:${key}`);
    }
  }
  setMessages('tr',{},english);
  assert.equal(t('save'),'Save');
  assert.equal(t('noSuchKey'),'noSuchKey');
});

test('each locale ships the same keys and preserves message substitutions', () => {
  const english = read('en');
  const keys = Object.keys(english).sort();
  // These Arabic plural forms express the fixed count in words.
  const implicitArabicCounts = new Set([
    'confirmDeleteEmpty_one', 'confirmOpenTabs_one', 'confirmTrashGroups_one', 'confirmTrashTabs_one',
    'deletedEmpty_one', 'lastOpenedTooltip_one', 'nGroups_one', 'nGroups_two', 'nGroups_zero',
    'nInvalid_one', 'nOps_one', 'nSites_one', 'nSites_two', 'nTabs_one', 'nTabs_two',
    'nTabs_zero', 'nTimes_one', 'opsApplied_one', 'showMoreTabs_one', 'syncConflicts_one',
    'tabsSavedTitle_one', 'willOpenTabs_one', 'cleanupReview_one'
  ]);
  const substitutions = (entry, label) => {
    const used = [];
    const names = new Set();
    for (const [token, name] of entry.message.matchAll(/\$\$|\$([\w@]+)\$|\$[1-9]/g)) {
      if (token === '$$') continue;
      const position = name ? entry.placeholders?.[name.toLowerCase()]?.content : token;
      assert.match(position ?? '', /^\$[1-9]$/, label + ': ' + token);
      if (name) names.add(name.toLowerCase());
      used.push(position);
    }
    assert.deepEqual(Object.keys(entry.placeholders ?? {}).sort(), [...names].sort(), label);
    return used.sort();
  };
  for (const code of LOCALES) {
    const catalog = read(code);
    assert.deepEqual(Object.keys(catalog).sort(), keys, code);
    for (const key of keys) {
      const expected = substitutions(english[key], 'en:' + key);
      if (code === 'ar' && implicitArabicCounts.has(key)) expected.splice(expected.indexOf('$1'), 1);
      assert.deepEqual(substitutions(catalog[key], code + ':' + key), expected, code + ':' + key);
    }
  }
});

test('AI plan prompt keeps the JSON field names in every locale', () => {
  const fields = ['actions', 'close', 'keep', 'group', 'order', 'tabId', 'url', 'title', 'color', 'tabs', 'reason', 'note', 'why'];
  const broken = [];
  for (const code of LOCALES) {
    const {message} = read(code).aiTabListPrompt;
    for (const text of ['"schema": "sekme-plan/1"', '"source": "AI"', '"type"'])
      if (!message.includes(text)) broken.push(`${code}: ${text}`);
    for (const field of fields)
      if (!new RegExp(`(?<![A-Za-z])${field}(?![A-Za-z])`).test(message)) broken.push(`${code}: ${field}`);
  }
  assert.deepEqual(broken, []);
});

test('plural categories and right-to-left direction',()=>{
  setMessages('en',read('en'));
  assert.equal(tp('nTabs',1),'1 tab');
  assert.equal(tp('nTabs',3),'3 tabs');
  assert.equal(direction(),'ltr');
  setMessages('ar',read('ar'),read('en'));
  assert.equal(direction(),'rtl');
  assert.equal(bcp47(),'ar');
  assert.equal(tp('nTabs',2),'علامتا تبويب');
  assert.equal(tp('nTabs',11),'11 علامة تبويب');
  assert.ok(has('nTabs_few'));
  setMessages('fr',read('fr'),read('en'));
  assert.equal(tp('nGroups',0),'0 groupe');
  assert.equal(tp('nGroups',2),'2 groupes');
});

test('applyI18n updates text, attributes, language and direction',()=>{
  setMessages('ar',read('ar'),read('en'));
  const element=(dataset,attributes={})=>({dataset,attributes,textContent:'',
    getAttribute(name){return this.attributes[name];},setAttribute(name,value){this.attributes[name]=value;}});
  const button=element({i18n:'save'});
  const input=element({},{'data-i18n-placeholder':'search'});
  const root={documentElement:{},querySelectorAll(selector){
    if(selector==='[data-i18n]')return [button];
    if(selector==='[data-i18n-placeholder]')return [input];
    return [];
  }};
  applyI18n(root);
  assert.equal(button.textContent,read('ar').save.message);
  assert.equal(input.attributes.placeholder,read('ar').search.message);
  assert.equal(root.documentElement.dir,'rtl');
  assert.equal(root.documentElement.lang,'ar');
});

test('initialization prefers user language and survives API errors',async()=>{
  const fetchOld=globalThis.fetch;
  globalThis.fetch=async url=>({ok:true,json:async()=>read(String(url).match(/_locales\/(\w+)\//)[1])});
  try{
    const api=lang=>({runtime:{getURL:p=>'ext://x/'+p},i18n:{getUILanguage:()=>'fr-FR'},
      storage:{local:{get:async()=>({uiLanguage:lang})}}});
    assert.equal(await initI18n(api('hi')),'hi');
    assert.equal(t('save'),read('hi').save.message);
    assert.equal(await initI18n(api('auto')),'fr');
    // Broken browser APIs fall back to a supported locale without rejecting.
    assert.ok(LOCALES.includes(await initI18n({runtime:{getURL:()=>{throw Error('x');}}})));
  }finally{globalThis.fetch=fetchOld;}
});

test('backup history translates stored operation names and preserves custom reasons', () => {
  const french = read('fr');
  setMessages('fr', french, read('en'));
  for (const [reason, key] of [
    ['bookmarks-imports', 'backup_bookmarks_imported'],
    ['readingList-imports', 'backup_readingList_imported'],
    ['bulk-trash-move', 'backup_bulk_move_to_trash'],
    ['before-restore', 'backup_before_restore']
  ]) assert.equal(backupReasonLabel(reason), french[key].message);
  assert.equal(backupReasonLabel('custom'), 'custom');
});
