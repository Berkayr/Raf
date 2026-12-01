import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {openTabsReview} from './open-tabs-review.js';
import {t} from './i18n.js';

class Node extends EventTarget {
  children = [];
  value = '';
  constructor(tag) { super(); this.tag = tag; }
  append(...nodes) { this.children.push(...nodes); }
  replaceChildren(...nodes) { this.children = nodes; }
  querySelectorAll(tag) {
    return this.children.flatMap(node => [
      ...(node.tag === tag ? [node] : []), ...node.querySelectorAll(tag)
    ]);
  }
  querySelector() { return this.error ??= new Node('div'); }
  showModal() { this.open = true; }
  close() { if (this.open) this.dispatchEvent(new Event('close')); this.open = false; }
  contains(node) { return this.children.includes(node); }
  focus() { document.activeElement = this; }
  select() { this.selected = true; }
  click() { if (!this.disabled) this.dispatchEvent(new Event('click')); }
  get text() { return [this.textContent,...this.children.map(child => child.text)].join(' '); }
}

const html = readFileSync(new URL('./library.html',import.meta.url),'utf8');
const settle = () => new Promise(resolve => setImmediate(resolve));

function setup(test, responses, clipboard = {}) {
  const nodes = new Map([...html.matchAll(/<(\w+) id="(openTabs[^"]+)"[^>]*>/g)]
    .map(([,tag,id]) => [id,new Node(tag)]));
  const get = id => nodes.get('openTabs' + id);
  const globals = {
    document: {getElementById: id => nodes.get(id), createElement: tag => new Node(tag)},
    navigator: {clipboard}
  };
  for (const [name,value] of Object.entries(globals)) {
    const prior = Object.getOwnPropertyDescriptor(globalThis,name);
    Object.defineProperty(globalThis,name,{configurable:true,value});
    test.after(() => prior ? Object.defineProperty(globalThis,name,prior) : delete globalThis[name]);
  }
  const requests = [];
  const errors = [];
  const ui = openTabsReview({
    message: async (type,data) => {
      requests.push([type,data]);
      return responses[type];
    },
    report: error => errors.push(error),
    refresh: () => {}
  });
  ui.setAvailable(true);
  return {get,requests,errors,ui};
}

const tab = {id:1, title:'Article', url:'https://example.test/a'};
const pinned = {id:2, title:'Reference', url:'https://example.test/b', protectionReason:'pinned'};

test('cleanup reviews the selected group, shows protected tabs and waits for confirmation', async test => {
  const {get,requests,errors} = setup(test,{
    'cleanup-list': {listId:'list-1',groups:{
      blank:[], duplicates:[], domains:[{domain:'example.test',tabs:[tab,pinned]}]
    }},
    'cleanup-preview': {previewId:'preview-1',close:[{tab}],rejected:[{tab:pinned,reason:'pinned'}]},
    'apply-tab-preview': {closed:1,skipped:1}
  });
  get('Cleanup').checked = true;
  get('Cleanup').dispatchEvent(new Event('change'));
  await settle();
  const [group,article,reference] = get('CleanupList').querySelectorAll('input');
  group.checked = true;
  group.dispatchEvent(new Event('change'));
  assert.ok(article.checked && reference.checked);
  article.checked = false;
  article.dispatchEvent(new Event('change'));
  assert.equal(group.indeterminate,true);
  article.checked = true;
  article.dispatchEvent(new Event('change'));
  get('CleanupReview').click();
  await settle();
  assert.deepEqual(requests.map(([type]) => type),['cleanup-list','cleanup-preview']);
  assert.deepEqual(new Set(requests[1][1].tabIds),new Set([1,2]));
  assert.equal(requests[1][1].listId,'list-1');
  assert.match(get('ReviewBody').text,/Reference/);
  assert.ok(get('ReviewBody').text.includes(t('cleanupProtectedPinned')));
  assert.equal(document.activeElement,get('ReviewCancel'));
  get('ReviewApply').click();
  await settle();
  assert.equal(requests[2][1].previewId,'preview-1');
  assert.equal(requests[2][1].scope,requests[0][1].scope);
  assert.equal(get('Result').textContent,t('cleanupResult',1,1));
  assert.deepEqual(errors,[]);
});

test('AI context copies only redacted tabs in the selected window and falls back to selected text', async test => {
  const snapshot = {schema:'sekme-snapshot/1',tabs:[
    {tabId:1,windowId:5,title:'Visible'},
    {tabId:2,windowId:5,title:'Filtered'},
    {tabId:3,windowId:6,title:'Other window'}
  ]};
  const {get,requests,errors,ui} = setup(test,{'ai-tab-snapshot':snapshot});
  await ui.copyWindow(5,new Set([1,3,4]),tabs => tabs.map(({title}) => title).join(','));
  assert.equal(requests[0][1].contextOnly,true);
  assert.equal(get('ManualCopy').value,'Visible');
  assert.equal(get('ManualCopy').selected,true);
  get('CopyClose').click();
  assert.equal(get('ManualCopy').value,'');
  get('CopyAi').click();
  await settle();
  assert.equal(requests[1][1].contextOnly,undefined);
  assert.ok(get('ManualCopy').value.includes('sekme-snapshot/1'));
  assert.ok(get('ManualCopy').value.includes('"source": "AI"'));
  assert.ok(get('ManualCopy').value.includes('grey, blue'));
  assert.ok(get('ManualCopy').value.includes(t('aiTabListNotePrompt')));
  assert.deepEqual(errors,[]);
});

test('pasting AI text only requests a preview and displays annotations before approval', async test => {
  const {get,requests,errors} = setup(test,{
    'ai-plan-preview': {
      previewId:'preview-ai',planWhy:'Plan annotation',close:[],group:[],order:[],keep:[{tab,why:'Keep annotation'}],
      note:[{tab,note:'Tab annotation'}],rejected:[]
    },
    'apply-tab-preview': {closed:0,grouped:0,ordered:0,kept:1,skipped:0}
  });
  get('PasteAi').click();
  get('AiText').value = 'Pasted plan';
  assert.deepEqual(requests,[]);
  get('InspectPlan').click();
  await settle();
  assert.deepEqual(requests.map(([type]) => type),['ai-plan-preview']);
  assert.equal(requests[0][1].text,'Pasted plan');
  assert.match(get('ReviewBody').text,/Plan annotation/);
  assert.match(get('ReviewBody').text,/Keep annotation/);
  assert.match(get('ReviewBody').text,/Tab annotation/);
  get('ReviewApply').click();
  await settle();
  assert.deepEqual(requests.map(([type]) => type),['ai-plan-preview','apply-tab-preview']);
  assert.equal(requests[1][1].previewId,'preview-ai');
  assert.equal(get('Result').textContent,t('aiPlanResult',0,0,0,1,0));
  assert.deepEqual(errors,[]);
});

test('a note-only plan can be confirmed and reports the saved note', async test => {
  const {get,requests,errors} = setup(test,{
    'ai-plan-preview': {
      previewId:'note-only',close:[],group:[],order:[],keep:[],
      note:[{tab,reason:'Finish this article'}],rejected:[]
    },
    'apply-tab-preview': {closed:0,grouped:0,ordered:0,kept:0,skipped:0,noted:1}
  });
  get('PasteAi').click();
  get('InspectPlan').click();
  await settle();
  assert.equal(get('ReviewApply').disabled,false);
  assert.match(get('ReviewBody').text,/Finish this article/);
  assert.ok(get('ReviewBody').text.includes(t('aiPlanNoteStorage')));
  get('ReviewApply').click();
  await settle();
  assert.equal(requests[1][1].previewId,'note-only');
  assert.ok(get('Result').textContent.includes(t('aiPlanNotesSaved',1)));
  assert.deepEqual(errors,[]);
});
