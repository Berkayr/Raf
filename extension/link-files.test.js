import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {groupExportFormats, prepareImport} from './import-export.js';
import {withoutBookmarkIcons} from './link-files.js';
import {importFiles} from './local-store.js';

const groups = text => [...importFiles(prepareImport(text).files).groups.values()]
  .map(({fields, tabs}) => ({name: fields.name, tabs}));
const links = text => groups(text).map(({name, tabs}) => [name, tabs.map(tab => [tab.title, tab.url])]);

test('a bookmark file keeps nested folders, dates, tags, notes and escaped text', () => {
  const file = `<!DOCTYPE NETSCAPE-Bookmark-file-1>
<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">
<TITLE>Bookmarks</TITLE><H1>Bookmarks</H1>
<DL><p>
    <DT><H3 ADD_DATE="1700000000" PERSONAL_TOOLBAR_FOLDER="true">Bookmarks bar</H3>
    <DL><p>
        <DT><A HREF="https://a.test/?x=1&amp;y=2" ADD_DATE="1706958733" ICON="data:image/png;base64,AA==" TAGS="read,later">Tom &amp; &#39;Jerry&#39; &lt;3</A>
        <DD>First &gt; second
        <DT><H3>Work</H3>
        <DD>A folder description
        <DL><p>
            <DT><A HREF="https://b.test/">B</A>
            <DT><A HREF="javascript:alert(1)">Bookmarklet</A>
        </DL><p>
        <DT><A HREF="https://c.test/" ADD_DATE="0"></A>
    </DL><p>
    <DT><A HREF="https://d.test/">Loose <b>link</b></A>
</DL><p>`;
  const prepared = prepareImport(file);
  assert.equal(prepared.op, 'import_external');
  assert.equal(prepared.group_count, 3);
  assert.equal(prepared.tab_count, 4);
  assert.match(prepared.skipped, /1/);
  assert.deepEqual(links(file), [
    ['Bookmarks bar', [["Tom & 'Jerry' <3", 'https://a.test/?x=1&y=2'], ['https://c.test/', 'https://c.test/']]],
    ['Bookmarks bar / Work', [['B', 'https://b.test/']]],
    ['Bookmarks', [['Loose link', 'https://d.test/']]]
  ]);
  const [{tabs: [first, second]}] = groups(file);
  assert.equal(first.added, '2024-02-03T11:12:13.000Z');
  assert.equal(first.note, 'First > second');
  assert.deepEqual(first.tags, ['read', 'later']);
  assert.equal(second.added ?? null, null);
  assert.equal(second.note || null, null);
  assert.doesNotMatch(withoutBookmarkIcons(file), /base64/);
  assert.deepEqual(links(withoutBookmarkIcons(file)), links(file));
  assert.equal(withoutBookmarkIcons('https://a.test | An icon="x"'), 'https://a.test | An icon="x"');
});

test('a CSV list uses its header, folders, quoted cells and either separator', () => {
  const raindrop = 'id,title,note,excerpt,url,folder,tags,created,cover\r\n' +
    '1,"Bread, ""slow""","Line one\nline two",Auto text,https://a.test/,Cooking / Bread,"food, oven",2024-02-03T11:12:13.000Z,\r\n' +
    '2,Second,,,https://b.test/,Unsorted,,,\r\n';
  assert.deepEqual(links(raindrop), [['Cooking / Bread', [['Bread, "slow"', 'https://a.test/']]],
    ['Unsorted', [['Second', 'https://b.test/']]]]);
  const [{tabs: [bread]}] = groups(raindrop);
  assert.deepEqual([bread.note, bread.tags, bread.added],
    ['Line one line two', ['food', 'oven'], '2024-02-03T11:12:13.000Z']);
  assert.deepEqual(links('Name;Link\nA;https://a.test/\n;https://b.test/'),
    [['Import', [['A', 'https://a.test/'], ['https://b.test/', 'https://b.test/']]]]);
  assert.throws(() => prepareImport('url,title\n'));
});

test('Raf reads its own CSV and HTML exports back', () => {
  const tabs = [{title: '=Sum, "quoted"', url: 'https://a.test/?a=1&b=2'}, {title: 'Plain', url: 'https://b.test/'}];
  const wanted = tabs.map(tab => [tab.title, tab.url]);
  assert.deepEqual(links(groupExportFormats.csv.content(tabs)).map(([, rows]) => rows), [wanted]);
  const source = readFileSync(new URL('./library.js', import.meta.url), 'utf8');
  const code = source.slice(source.indexOf('const escapeHtml'), source.indexOf('function standaloneHtml'));
  const groupHtml = Function('savedUrl', code + 'return groupHtml;')(url => url);
  const html = '<!doctype html><title>Raf</title><h1>Raf</h1>' +
    [['One & two', tabs], ['Three', tabs.slice(1)]].map(([name, list]) => groupHtml({name}, {tabs: list})).join('\n');
  assert.deepEqual(links(html), [['One & two', wanted], ['Three', wanted.slice(1)]]);
});

test('large folders are split and OneTab text is still read as OneTab', () => {
  const anchors = Array.from({length: 1001}, (_, index) => `<DT><A HREF="https://a.test/${index}">${index}</A>`).join('\n');
  assert.deepEqual(groups(`<DL><DT><H3>Big</H3><DL>${anchors}</DL></DL>`).map(({name, tabs}) => [name, tabs.length]),
    [['Big', 500], ['Big (2)', 500], ['Big (3)', 1]]);
  assert.equal(prepareImport('https://a.test/ | A, url, title').op, 'import_onetab');
  assert.throws(() => prepareImport('<p>No links here</p>'));
  const start = performance.now();
  assert.deepEqual(links("<a href=x title=it's ".repeat(20000) + '<a href="https://b.test/">B</a>'), [['Bookmarks', [['B', 'https://b.test/']]]]);
  assert.ok(performance.now() - start < 2000, 'broken markup is read in linear time');
});

test('a nested bookmark folder and a folder whose name holds the separator stay apart', () => {
  const file = `<!DOCTYPE NETSCAPE-Bookmark-file-1><DL><p>
    <DT><H3>Work</H3><DL><p><DT><H3>Plans</H3><DL><p><DT><A HREF="https://nested.test/">Nested</A></DL><p></DL><p>
    <DT><H3>Work / Plans</H3><DL><p><DT><A HREF="https://flat.test/">Flat</A></DL><p></DL><p>`;
  assert.deepEqual(links(file), [['Work / Plans', [['Nested', 'https://nested.test/']]],
    ['Work / Plans', [['Flat', 'https://flat.test/']]]]);
});

test('an Arc sidebar keeps spaces, folders, given names and the shown order', () => {
  const tab = (id, title = null, url = `https://${id}.test/`) =>
    ({id, title, childrenIds: [], createdAt: 700000000, data: {tab: {savedURL: url, savedTitle: `Page ${id}`}}});
  const box = (id, childrenIds, data = {itemContainer: {}}, title = null) => ({id, title, childrenIds, data});
  const items = [
    // Stored out of order; childrenIds has the order Arc shows.
    tab('late'), tab('mail', 'My mail'), tab('a'), tab('b'), tab('deep'), tab('news'), tab('fav'), tab('old'), tab('gone'),
    tab('script', null, 'javascript:alert(1)'),
    box('top', ['fav']),
    box('pin', ['mail', 'split', 'reading', 'late', 'missing', 'script']),
    box('split', ['a', 'b'], {splitView: {}}),
    box('reading', ['deep', 'reading'], {list: {}}, 'Reading'),
    box('today', ['news', 'fav']),
    box('pin-old', ['old'])
  ];
  const space = {id: 'S', title: 'Work', containerIDs: ['pinned', 'pin-old', 'unpinned', 'today'],
    newContainerIDs: [{pinned: {}}, 'pin', {unpinned: {_0: {shared: {}}}}, 'today']};
  const file = JSON.stringify({sidebar: {containers: [{global: {}}, {spaces: ['S', space],
    topAppsContainerIDs: [{default: true}, 'top'], items: items.flatMap(item => [item.id, item])}]}});
  const prepared = prepareImport(file);
  assert.equal(prepared.tab_count, 8);
  assert.match(prepared.skipped, /^1 .*\. Not imported: archived tabs/);
  assert.deepEqual(groups(file).map(({name, tabs}) => [name, tabs.map(item => item.title)]), [
    ['Favorites', ['Page fav']],
    ['Work', ['My mail', 'Page a', 'Page b', 'Page late']],
    ['Work / Reading', ['Page deep']],
    ['Work / Today', ['Page news']],
    ['Work', ['Page old']]
  ]);
  const saved = groups(file)[1].tabs[0];
  assert.equal(saved.url, 'https://mail.test/');
  assert.equal(new Date(saved.added).toISOString(), '2023-03-08T20:26:40.000Z');
  assert.throws(() => prepareImport('{"sidebar":{"containers":[{"items":[null,1,{"id":"x","childrenIds":7}],"spaces":[null,{}]}]}}'));
});
