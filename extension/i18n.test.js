import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {LOCALES, formatMessage, normalizeLocale, setMessages, t, tp, has, direction, bcp47,
  applyI18n, initI18n} from './i18n.js';

const read = code => JSON.parse(readFileSync(new URL(`./_locales/${code}/messages.json`, import.meta.url), 'utf8'));

test('chrome.i18n biçimi: adlı yer tutucu, $n ve $$',()=>{
  const entry={message:'$P1$ / $P2$ cost $$5',placeholders:{p1:{content:'$1'},P2:{content:'$2'}}};
  assert.equal(formatMessage(entry,['a','b']),'a / b cost $5');
  assert.equal(formatMessage({message:'x $1 y'},'z'),'x z y');
  assert.equal(formatMessage(undefined,[]),null);
});

test('dil etiketleri desteklenen dillere eşlenir',()=>{
  assert.equal(normalizeLocale('tr-TR'),'tr');
  assert.equal(normalizeLocale('zh-CN'),'zh_CN');
  assert.equal(normalizeLocale('zh-TW'),'zh_CN');
  assert.equal(normalizeLocale('ar-EG'),'ar');
  assert.equal(normalizeLocale('de-DE'),null);
  assert.deepEqual(LOCALES,['en','tr','zh_CN','hi','es','fr','ar']);
});

test('her dilde her anahtar çözülür; eksik anahtar İngilizceye düşer',()=>{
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

test('çoğul biçimler ve sağdan sola yön',()=>{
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

test('applyI18n metinleri, öznitelikleri, lang ve dir değerini ayarlar',()=>{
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

test('initI18n kullanıcı seçimini tarayıcı dilinden önce uygular ve hata vermez',async()=>{
  const fetchOld=globalThis.fetch;
  globalThis.fetch=async url=>({ok:true,json:async()=>read(String(url).match(/_locales\/(\w+)\//)[1])});
  try{
    const api=lang=>({runtime:{getURL:p=>'ext://x/'+p},i18n:{getUILanguage:()=>'fr-FR'},
      storage:{local:{get:async()=>({uiLanguage:lang})}}});
    assert.equal(await initI18n(api('hi')),'hi');
    assert.equal(t('save'),read('hi').save.message);
    assert.equal(await initI18n(api('auto')),'fr');
    // Bozuk API: reddetmez, desteklenen bir dile (navigator.language ya da en) düşer.
    assert.ok(LOCALES.includes(await initI18n({runtime:{getURL:()=>{throw Error('x');}}})));
  }finally{globalThis.fetch=fetchOld;}
});
