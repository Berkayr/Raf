import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {timeBuckets} from './core.js';

const source = readFileSync(new URL('./library.js', import.meta.url), 'utf8');
const section = (start, end) => source.slice(source.indexOf(start), source.indexOf(end));

function node(tag) {
  return {
    tag, children: [], listeners: [], style: {}, classList: {add() {}},
    append(...children) { this.children.push(...children); },
    replaceChildren(...children) { this.children = children; },
    addEventListener(type, listener) { this.listeners.push(listener); },
    setAttribute() {},
    get firstChild() { return this.children[0]; }
  };
}

function treeSize(root) {
  const nodes = [root];
  for (const element of nodes) nodes.push(...element.children);
  return {nodes: nodes.length, listeners: nodes.reduce((count, element) => count + element.listeners.length, 0)};
}

function setup({statistics, doc}) {
  const root = node('div');
  const state = {groups: [{special: 'cleanup'}], settings: {}};
  const dependencies = {
    state, statistics, doc, timeBuckets,
    document: {createElement: node, createElementNS: (namespace, tag) => node(tag)},
    uiPrefs: {statsSiteLimit: 10, statsRange: '30d'}, t: key => key, tp: key => key, fullDate: value => value
  };
  const redraw = new Function(...Object.keys(dependencies), `
    ${section('const button = ', 'const colors=')}
    ${section('const svgNode=', 'const uiPrefs=')}
    ${section('const rangeLabels=', 'async function statistics(')}
    ${section('async function renderStats(', 'async function renderBackups(')}
    let renderGeneration = 0;
    return (root, view) => {
      renderGeneration++;
      state.view = view;
      root.replaceChildren();
      if (view === 'stats') return renderStats(root);
      root.append(text('h2', view));
    };
  `)(...Object.values(dependencies));
  return {root, redraw: (view = 'stats') => redraw(root, view)};
}

const data = {sites: [['example.test', 1]], openedSites: [], mostOpened: [], folders: [['Examples', 1]],
  savedDates: [], openedDates: []};

// Promise.withResolvers needs Node 22; the test matrix also runs Node 20.
function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return {promise, resolve};
}

test('overlapping Statistics redraws keep the attached node and listener counts stable', async () => {
  const pending = deferred();
  let statistics = Promise.resolve(data);
  const {root, redraw} = setup({statistics: () => statistics, doc: async () => ({tabs: []})});
  await redraw();
  const expected = treeSize(root);
  assert.ok(expected.nodes > 1 && expected.listeners > 0);

  statistics = pending.promise;
  const redraws = Array.from({length: 5}, () => redraw());
  pending.resolve(data);
  await Promise.all(redraws);
  assert.deepEqual(treeSize(root), expected);
});

test('a pending Statistics cleanup read cannot add nodes to another view', async () => {
  const pending = deferred();
  const reading = deferred();
  const {root, redraw} = setup({statistics: async () => data, doc: () => {
    reading.resolve();
    return pending.promise;
  }});
  const drawing = redraw();
  await reading.promise;
  redraw('all');
  const expected = treeSize(root);
  pending.resolve({tabs: []});
  await drawing;
  assert.deepEqual(treeSize(root), expected);
});
