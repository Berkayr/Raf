import test from 'node:test';
import assert from 'node:assert/strict';
import {groupExportFormats} from './import-export.js';

test('Markdown escapes link delimiters and keeps multiline titles on a single list row', () => {
  const tabs = [
    {title: 'A [note] "quote" \r\nB\nC\rD *word*', url: 'https://fixture.test/(a)?q=1&x=2'},
    {url: 'https://other.test'}
  ];
  assert.equal(groupExportFormats.markdown.content(tabs),
    '- [A \\[note\\] "quote"  B C D \\*word\\*](https://fixture.test/\\(a\\)?q=1&x=2)\n' +
    '- [https://other.test](https://other.test)');
});

test('CSV escapes quotes, commas and line breaks and guards formulas in both columns', () => {
  const tabs = [
    {title: 'A "quote", [note]\r\nB', url: 'https://fixture.test'},
    {title: '=1+1', url: '+1'},
    {title: '-5', url: '@sum(5,2)'}
  ];
  assert.equal(groupExportFormats.csv.content(tabs),
    'title,url\r\n"A ""quote"", [note]\r\nB",https://fixture.test\r\n\'=1+1,\'+1\r\n\'-5,"\'@sum(5,2)"');
});

test('plain text exports only addresses in group order', () => {
  assert.equal(groupExportFormats.text.content([
    {title: 'First', url: 'https://fixture.test'},
    {title: 'Second', url: 'https://other.test'}
  ]), 'https://fixture.test\nhttps://other.test');
});

test('AI context cleans titles and tracking data and handles unnamed groups', () => {
  const title = 'A'.repeat(120) + '\n\u0001Z';
  const tabs = [{title, url:'https://fixture.test/p?x=1&utm_source=mail&fbclid=abc&gclid=z#part'}];
  assert.equal(groupExportFormats.ai.content(tabs, 'Research'),
    '# Research (1 tabs)\n- ' + '… Z — https://fixture.test/…');
  assert.equal(groupExportFormats.ai.content([{title:'Name',url:'https://x.test/#frag'}]),
    '(1 tabs)\n- Name — https://x.test/');
});

test('AI context for a saved group omits hidden domains, references and mixed-group labels', () => {
  const tabs = [
    {title:'Public', url:'https://example.test/'},
    {title:'Hidden', url:'blob:https://private.test/preview'},
    {title:'From https://news.private.test/', url:'https://example.test/ref'},
    {title:'Redirect', url:'https://example.test/redacted', original_url:'https://private.test/'}
  ];
  assert.equal(groupExportFormats.ai.content(tabs, 'Private notes', ['private.test']),
    '(1 tabs)\n- Public — https://example.test/');
  assert.equal(groupExportFormats.text.content(tabs).split('\n').length, 4);
});

test('AI context uses the cleaned address when a tab has no distinct title', () => {
  const url = 'https://fixture.test/p?utm_medium=email&topic=books#section';
  const address = 'https://fixture.test/…';
  const line = '- ' + address + ' — ' + address;
  assert.equal(groupExportFormats.ai.content([{url}, {url, title: url}, {url, title: '  '}]),
    ['(3 tabs)', line, line, line].join('\n'));
});

test('saved AI context redacts synthetic account labels and page metadata', () => {
  const result = groupExportFormats.ai.content([
    {title: 'Reader reader@example.test', url: 'https://example.test/42?reference=sample'}
  ], 'Team team@example.test');
  assert.doesNotMatch(result, /@example|reference|\/42/);
  assert.match(result, /https:\/\/example\.test\//);
});

test('saved AI context omits opaque content from addresses and titles', () => {
  const dataUrl = 'data:text/plain;base64,Zml4dHVyZQ==';
  const result = groupExportFormats.ai.content([
    {title: 'Preview ' + dataUrl, url: dataUrl},
    {url: 'data:,fixture%20text'},
    {title: 'Preview local:internal-name', url: 'local:internal-name'},
    {title: 'Data: Notes', url: 'https://example.test/'}
  ]);
  assert.match(result, /Preview data:text\/plain,… — data:text\/plain,…/);
  assert.match(result, /data:text\/plain,… — data:text\/plain,…/);
  assert.match(result, /Preview local: — local:/);
  assert.match(result, /Data: Notes — https:\/\/example\.test\//);
  assert.doesNotMatch(result, /base64|Zml4|fixture|internal-name/);
});

test('Markdown export escapes a single-line heading and requires a supported link scheme', () => {
  assert.equal(groupExportFormats.markdown.content([
    {title: 'Example', url: 'urn:example:fixture'}
  ], '<em>Group</em>\nSecond line'), '# \\<em\\>Group\\</em\\> Second line\n\n- Example');
});

test('AI context leaves out a blocked address on a hidden site', async () => {
  const {groupExportFormats} = await import('./import-export.js');
  const text = groupExportFormats.ai.content(
    [{url: 'about:invalid', blocked_url: 'blob:https://secret.test/file', title: 'Secret plan'}], 'Group', ['secret.test']);
  assert.equal(text.includes('Secret plan'), false);
});
