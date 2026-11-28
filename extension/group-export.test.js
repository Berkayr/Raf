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
