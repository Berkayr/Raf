import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {setMessages} from './i18n.js';
import {createReceipt, receiptText, runGroups, stillSaved, summarize, trashOpened} from './open-receipt.js';

const english = JSON.parse(readFileSync(new URL('./_locales/en/messages.json', import.meta.url), 'utf8'));
setMessages('en', english, english);

test('a fully successful open has no receipt, a reused tab is not counted as new', () => {
  const receipt = createReceipt();
  receipt.add('g1', {id:'a'}, 'created');
  receipt.add('g1', {id:'b'}, 'existing');
  const result = receipt.result();
  assert.equal(result.exception, false);
  assert.deepEqual([result.counts.created, result.counts.existing], [1, 1]);
});

test('mixed selection reports new and skipped rows and offers only the remaining row', () => {
  const receipt = createReceipt();
  receipt.add('g1', {id:'a'}, 'created');
  receipt.add('g1', {id:'b'}, 'skipped');
  receipt.add('g1', {id:'c'}, 'created');
  const result = receipt.result();
  assert.equal(result.exception, true);
  assert.equal(receiptText(result), '2 new · 1 skipped');
  assert.deepEqual([...result.left], [['g1', new Set(['b'])]]);
});

test('a refusal keeps finished tabs, labels unconfirmed and untried rows apart', () => {
  const result = summarize([
    {groupId:'g1', tabId:'a', state:'created'},
    {groupId:'g1', tabId:'b', state:'unconfirmed'},
    {groupId:'g1', tabId:'c', state:'created'},
    {groupId:'g2', tabId:'d', state:'untried'},
  ]);
  assert.equal(receiptText(result), '2 new · 1 could not be confirmed · 1 not tried');
  assert.deepEqual([...result.left.keys()], ['g1', 'g2']);
});

test('a failed library write says the tabs opened and offers no rows to reopen', () => {
  const receipt = createReceipt();
  receipt.add('g1', {id:'a'}, 'created');
  receipt.add('g1', {id:'b'}, 'created');
  receipt.writeFailed();
  const result = receipt.result();
  assert.equal(result.exception, true);
  assert.equal(receiptText(result), 'Tabs opened; Raf could not update the library. 2 new');
  assert.equal(result.left.size, 0);
});

test('show in Raf matches the current library by group and tab id, never by address', () => {
  const left = new Map([['g1', new Set(['b', 'gone'])], ['g2', new Set(['x'])]]);
  const docs = new Map([
    ['g1', {tabs:[{id:'a', url:'https://same.example/'}, {id:'b', url:'https://same.example/'}]}],
    ['g2', {tabs:[{id:'y', url:'https://moved.example/'}]}],
  ]);
  assert.deepEqual([...stillSaved(left, docs)], [['g1', new Set(['b'])]]);
  assert.equal(stillSaved(new Map([['g3', new Set(['z'])]]), docs).size, 0);
});

const group = (id, ...tabIds) => ({group:{id}, tabs:tabIds.map(tabId => ({id:tabId}))});

test('a refusal in the middle keeps the finished tabs, skips the write and leaves the next group untried', async () => {
  let release;
  const barrier = new Promise(resolve => { release = resolve; });
  const writes = [];
  const receipt = createReceipt();
  const opened = await runGroups([group('g1', 'a', 'b', 'c'), group('g2', 'd')], {
    async openGroup(item, attempts) {
      if (item.group.id === 'g2') throw Error('must not be called');
      // Rows a and c are queued before b is refused, like the parallel workers in restoreTabs.
      attempts[0] = {result:{id:1}};
      attempts[2] = {result:{id:3}, reused:true};
      attempts[1] = {};
      release();
      await barrier;
      throw Error('tabs.create refused');
    },
    async record(item) { writes.push(item.group.id); },
  }, receipt);
  const result = receipt.result();
  assert.deepEqual(opened, []);
  assert.deepEqual(writes, []);
  assert.equal(receiptText(result), '1 new · 1 already open · 1 could not be confirmed · 1 not tried');
  assert.deepEqual([...result.left], [['g1', new Set(['b'])], ['g2', new Set(['d'])]]);
});

test('a write conflict keeps the opened tabs, is not retried and stops the following groups', async () => {
  const writes = [];
  const receipt = createReceipt();
  const opened = await runGroups([group('g1', 'a', 'b'), group('g2', 'c')], {
    async openGroup(item, attempts) {
      item.tabs.forEach((tab, index) => { attempts[index] = {result:{id:index + 1}}; });
      return item.tabs;
    },
    async record(item) { writes.push(item.group.id); throw Error('revision conflict'); },
  }, receipt);
  const result = receipt.result();
  assert.deepEqual(opened.map(tab => tab.id), ['a', 'b']);
  assert.deepEqual(writes, ['g1']);
  assert.equal(result.writeFailed, true);
  assert.equal(receiptText(result), 'Tabs opened; Raf could not update the library. 2 new · 1 not tried');
  assert.deepEqual([...result.left], [['g2', new Set(['c'])]]);
});

test('single opens still throw the original error', async () => {
  await assert.rejects(runGroups([group('g1', 'a')], {
    async openGroup() { throw Error('refused'); }, async record() {}, single:true,
  }, createReceipt()), /refused/);
  await assert.rejects(runGroups([group('g1', 'a')], {
    async openGroup(item, attempts) { attempts[0] = {result:{id:1}}; return item.tabs; },
    async record() { throw Error('conflict'); }, single:true,
  }, createReceipt()), /conflict/);
});

test('a group left on the shelf is named as such; a lost reply after the move is not an error', async () => {
  const calls = [];
  const library = ({trash = [], documents = {}}) => async request => {
    calls.push(request.op);
    if (request.op === 'move_to_trash') throw Error('refused');
    return request.op === 'list_trash' ? {groups: trash} : {documents};
  };
  await trashOpened('g1', 'v2', library({trash: [{id: 'g1', summary: 'v2'}]}));
  assert.deepEqual(calls, ['move_to_trash', 'list_trash']);
  // An older copy of the group in the trash is no proof.
  const kept = await trashOpened('g1', 'v2', library({trash: [{id: 'g1', summary: 'v1'}], documents: {g1: {}}})).catch(error => error);
  assert.deepEqual(kept.keptGroup, {id: 'g1', summary: 'v2'});
  const unknown = await trashOpened('g1', 'v2', library({})).catch(error => error);
  assert.equal(unknown.keptGroup, undefined);

  const receipt = createReceipt();
  receipt.add('g1', {id:'a'}, 'created');
  receipt.writeFailed(kept);
  assert.match(receiptText(receipt.result()), /^Tabs opened, but the group could not be moved to the trash .* 1 new$/);
  assert.deepEqual(receipt.result().kept, {id: 'g1', summary: 'v2'});
});
