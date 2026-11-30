"""i18n completeness: every key in every locale, matching placeholders, no hard-coded UI text."""
import json
import re
import tempfile
import unittest
from html.parser import HTMLParser
from pathlib import Path

from host import messages
from host.raf import Raf, parse

PROJECT = Path(__file__).resolve().parent.parent
EXTENSION = PROJECT / 'extension'
LOCALES = ('en', 'tr', 'zh_CN', 'hi', 'es', 'fr', 'ar', 'pl',
           'de', 'pt_BR', 'ja', 'ru', 'it', 'ko', 'id', 'nl', 'uk', 'vi')
PLURAL = re.compile(r'_(zero|one|two|few|many|other)$')
SOURCES = ('library.js', 'background.js', 'core.js', 'tab-opening.js', 'open-tabs-review.js', 'settings-dialog.js', 'tab-actions.js', 'workspace-switch.js')


def extension_catalog(code):
    return json.loads((EXTENSION / '_locales' / code / 'messages.json').read_text(encoding='utf-8'))


def substitutions(entry):
    """Positional arguments ($1..$9) a chrome.i18n message really uses."""
    names = {name.lower(): item['content'] for name, item in entry.get('placeholders', {}).items()}
    used = set(re.findall(r'\$([1-9])', entry['message']))
    for name in re.findall(r'\$([A-Za-z0-9_@]+)\$', entry['message']):
        used |= set(re.findall(r'\$([1-9])', names.get(name.lower(), '')))
    return used


class ExtensionCatalogTests(unittest.TestCase):
    def test_locale_folders_are_exactly_the_supported_languages(self):
        folders = {p.name for p in (EXTENSION / '_locales').iterdir() if p.is_dir()}
        self.assertEqual(folders, set(LOCALES))
        manifest = json.loads((EXTENSION / 'manifest.json').read_text(encoding='utf-8'))
        self.assertEqual(manifest['default_locale'], 'en')

    def test_every_key_is_present_in_every_locale(self):
        english = extension_catalog('en')
        base = {PLURAL.sub('', key) for key in english}
        plural_bases = {PLURAL.sub('', key) for key in english if PLURAL.search(key)}
        for code in LOCALES:
            with self.subTest(locale=code):
                catalog = extension_catalog(code)
                self.assertEqual(set(catalog), set(english))
                self.assertEqual({PLURAL.sub('', key) for key in catalog}, base)
                for name in plural_bases:
                    self.assertIn(name + '_other', catalog)
                for key, entry in catalog.items():
                    self.assertRegex(key, r'^[A-Za-z0-9_@]+$')
                    self.assertTrue(entry['message'].strip(), key)

    def test_placeholders_match_english(self):
        english = extension_catalog('en')
        for code in LOCALES:
            for key, entry in extension_catalog(code).items():
                reference = english.get(key) or english[PLURAL.sub('', key) + '_other']
                with self.subTest(locale=code, key=key):
                    used, expected = substitutions(entry), substitutions(reference)
                    if PLURAL.search(key):
                        # "one tab" may spell the number out; it may not invent new arguments.
                        self.assertLessEqual(used, expected)
                    else:
                        self.assertEqual(used, expected)

    def test_manifest_messages_exist(self):
        text = (EXTENSION / 'manifest.json').read_text(encoding='utf-8')
        keys = set(re.findall(r'__MSG_([A-Za-z0-9_@]+)__', text))
        self.assertTrue(keys)
        for code in LOCALES:
            self.assertLessEqual(keys, set(extension_catalog(code)), code)

    def test_every_key_used_in_code_exists(self):
        english = extension_catalog('en')
        used = set()
        for path in EXTENSION.glob('*.js'):
            if path.name.endswith('.test.js'):
                continue
            source = path.read_text(encoding='utf-8')
            used |= set(re.findall(r"\bt\('([A-Za-z0-9_]+)'[,)]", source))
            used |= {key + '_other' for key in re.findall(r"\btp\('([A-Za-z0-9_]+)'", source)}
        html = (EXTENSION / 'library.html').read_text(encoding='utf-8')
        used |= set(re.findall(r'data-i18n(?:-[a-z-]+)?="([A-Za-z0-9_]+)"', html))
        dynamic = {'color_' + c for c in ('grey', 'blue', 'red', 'yellow', 'green', 'pink', 'purple', 'cyan', 'orange')}
        dynamic |= {'kind_' + k for k in ('video', 'article', 'document', 'tool', 'shopping', 'social', 'other')}
        dynamic |= {'reason_' + r for r in ('blank_page', 'duplicates', 'dead_link', 'stale', 'other')}
        dynamic |= {'menu_' + m for m in ('window', 'tab', 'other', 'left', 'right', 'selected', 'group',
                                          'link', 'exclude', 'library', 'panel')}
        dynamic |= {'nOpens_other', 'oneTabOrder', 'sourceOrder'}
        self.assertEqual(sorted((used | dynamic) - set(english)), [])

    @unittest.skip('Backup history needs translated labels for three stored operation names')
    def test_missing_backup_history_labels(self):
        reasons = {'import_external', 'import_library', 'apply_folder_changes'}
        required = {'backup_' + reason for reason in reasons}
        for code in LOCALES:
            with self.subTest(locale=code):
                self.assertFalse(required - set(extension_catalog(code)))

    def test_unused_catalog_keys(self):
        scripts = [p.read_text(encoding='utf-8') for p in EXTENSION.glob('*.js')
                   if not p.name.endswith('.test.js')]
        source = '\n'.join(scripts + [(EXTENSION / name).read_text(encoding='utf-8')
                                      for name in ('manifest.json', 'library.html')])
        literals = set(re.findall(r"""["'`]([A-Za-z_][A-Za-z0-9_]*)["'`]""", source))
        literals.update(re.findall(r'__MSG_(\w+)__', source))
        # Preset object keys and backup reasons are rendered through runtime lookups.
        literals.update(re.findall(r'^  (preset\w+):', source, re.M))
        catalog = extension_catalog('en')
        unused = set()
        for key in catalog:
            prefix, _, suffix = key.partition('_')
            if key in {'reason_dead_link', 'reason_stale', 'backup_before_restore'}:
                continue
            if prefix in {'color', 'kind', 'reason', 'menu', 'backup'} and suffix in literals:
                continue
            if PLURAL.sub('', key) not in literals:
                unused.add(key)
        known = {'agentTabs', 'importOneTab', 'importFromOneTab', 'noticeWelcome',
                 'readingListUnsupported'}
        self.assertEqual(unused, known)

    def test_no_literal_english_labels_in_scripts(self):
        sink = re.compile(
            r"""(?:\.(?:textContent|innerText|placeholder|ariaLabel|title)\s*=|"""
            r"""\b(?:button|confirm|alert|prompt)\(\s*|"""
            r"""\btext\(\s*['"][a-z][a-z0-9]*['"]\s*,|\.setAttribute\(\s*['"](?:aria-label|title|placeholder)['"]\s*,)"""
            r"""\s*(?P<quote>['"`])(?P<label>[A-Za-z][^'"`\n]*?)(?P=quote)""")
        problems = []
        for path in EXTENSION.glob('*.js'):
            if path.name.endswith('.test.js'):
                continue
            for match in sink.finditer(path.read_text(encoding='utf-8')):
                # "AI" is a short badge acronym kept untranslated on purpose.
                if match['label'] != 'AI':
                    problems.append(f"{path.name}: {match['label']}")
        self.assertEqual(problems, [])

    def test_no_hard_coded_turkish_ui_strings_in_scripts(self):
        # Option values that are internal identifiers (stored data or protocol), not UI text.
        allowed = {'tomorrow_09', 'monday_09', 'custom', 'order'}
        literal = re.compile(r"'([^'\n]*)'|`([^`\n]*)`")
        for name in SOURCES:
            for number, line in enumerate((EXTENSION / name).read_text(encoding='utf-8').splitlines(), 1):
                if line.lstrip().startswith('//'):
                    continue
                for match in literal.finditer(line):
                    value = match.group(1) or match.group(2) or ''
                    if re.search(r'[çğıöşüÇĞİÖŞÜ]', value) and value not in allowed:
                        self.fail(f'{name}:{number}: hard-coded text {value!r}')

    def test_every_visible_html_text_is_translated(self):
        class Checker(HTMLParser):
            def __init__(self):
                super().__init__()
                self.stack, self.problems = [], []

            def handle_starttag(self, tag, attrs):
                attributes = dict(attrs)
                for name in ('title', 'placeholder', 'aria-label'):
                    if name in attributes and f'data-i18n-{name}' not in attributes:
                        self.problems.append(f'<{tag}> {name}={attributes[name]!r}')
                if tag not in ('meta', 'link', 'input', 'hr', 'br'):
                    self.stack.append((tag, 'data-i18n' in attributes))

            def handle_endtag(self, tag):
                while self.stack and self.stack.pop()[0] != tag:
                    pass

            def handle_data(self, data):
                text = data.strip()
                if text and text != 'Raf' and self.stack and not self.stack[-1][1]:
                    self.problems.append(repr(text))

        checker = Checker()
        checker.feed((EXTENSION / 'library.html').read_text(encoding='utf-8'))
        self.assertEqual(checker.problems, [])


class HostCatalogTests(unittest.TestCase):
    def catalog(self, code):
        return json.loads((PROJECT / 'host' / 'locales' / f'{code}.json').read_text(encoding='utf-8'))

    def test_every_key_and_placeholder_in_every_locale(self):
        self.assertEqual(set(messages.LOCALES), set(LOCALES))
        english = self.catalog('en')
        for code in LOCALES:
            catalog = self.catalog(code)
            with self.subTest(locale=code):
                self.assertEqual(set(catalog), set(english))
                for key, text in catalog.items():
                    self.assertEqual(set(re.findall(r'\{(\w+)\}', text)),
                                     set(re.findall(r'\{(\w+)\}', english[key])), key)

    def test_every_key_used_by_the_host_exists(self):
        used = set()
        for name in ('raf.py', 'organize.py', 'migration.py'):
            used |= set(re.findall(r"\bt\('([a-z0-9_]+)'", (PROJECT / 'host' / name).read_text(encoding='utf-8')))
        self.assertTrue(used)
        self.assertEqual(sorted(used - set(self.catalog('en'))), [])

    def test_no_hard_coded_turkish_messages_in_host(self):
        for name in ('raf.py', 'organize.py', 'migration.py'):
            source = (PROJECT / 'host' / name).read_text(encoding='utf-8')
            for number, line in enumerate(source.splitlines(), 1):
                if re.search(r"(raise \w+|parser\.error)\((?!t\()['f]", line):
                    self.fail(f'{name}:{number}: {line.strip()}')

    def test_language_selection(self):
        self.assertEqual(messages.normalize('tr-TR'), 'tr')
        self.assertEqual(messages.normalize('zh-Hans-CN'), 'zh_CN')
        self.assertEqual(messages.normalize('pt-BR'), 'pt_BR')
        self.assertEqual(messages.normalize('pt-PT'), 'pt_BR')
        self.assertEqual(messages.normalize('sv-SE'), None)
        with messages.language('en'):
            with self.assertRaisesRegex(ValueError, 'Unsupported schema'):
                parse('---\nschema: raf/v99\n---\n')
        with messages.language('fr'):
            with self.assertRaisesRegex(ValueError, 'Schéma non pris en charge'):
                parse('---\nschema: raf/v99\n---\n')
        with tempfile.TemporaryDirectory(dir=PROJECT) as tmp:
            config = Path(tmp) / 'config.json'
            config.write_text(json.dumps({'data_root': str(Path(tmp) / 'data')}), encoding='utf-8')
            raf = Raf(config)
            with self.assertRaisesRegex(ValueError, 'Unknown operation'):
                raf.run({'op': 'unknown_op'})
            with self.assertRaisesRegex(ValueError, 'Bilinmeyen işlem'):
                raf.run({'op': 'unknown_op', '_locale': 'tr-TR'})
            with self.assertRaisesRegex(ValueError, 'عملية غير معروفة'):
                raf.run({'op': 'unknown_op', '_locale': 'ar'})
            created = raf.run({'op': 'create', '_locale': 'es', 'tabs': []})
            self.assertEqual(created['name'], 'Grupo nuevo')
            config.write_text(json.dumps({'data_root': str(Path(tmp) / 'data'), 'language': 'tr'}), encoding='utf-8')
            with self.assertRaisesRegex(ValueError, 'Bilinmeyen işlem'):
                Raf(config).run({'op': 'unknown_op'})

    def test_auto_named_groups_are_recognised_in_any_language(self):
        with tempfile.TemporaryDirectory(dir=PROJECT) as tmp:
            config = Path(tmp) / 'config.json'
            config.write_text(json.dumps({'data_root': str(Path(tmp) / 'data')}), encoding='utf-8')
            raf = Raf(config)
            tab = [{'title': 'A', 'url': 'https://a.test'}]
            raf.run({'op': 'create', 'name': 'Window 1/11/2026', 'tabs': tab,
                     'fields': {'name_source': 'automatic'}})
            legacy = raf.run({'op': 'create', 'name': 'Pencere 01.11.2026', 'tabs': tab})
            self.assertEqual(legacy['name_source'], 'automatic')
            named = raf.run({'op': 'create', 'name': 'Research', 'tabs': tab})
            self.assertEqual(raf.run({'op': 'search', 'query': '', 'named': True})['ids'], [named['id']])


if __name__ == '__main__':
    unittest.main()
