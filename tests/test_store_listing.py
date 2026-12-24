"""Store listing sources: docs/store/listing/<locale>/ must be complete and within store limits."""
import json
import re
import shutil
import subprocess
import unittest
from pathlib import Path

PROJECT = Path(__file__).resolve().parent.parent
LISTING = PROJECT / 'docs' / 'store' / 'listing'
LOCALES_DIR = PROJECT / 'extension' / '_locales'
NAME_MAX, SUMMARY_MAX, DESCRIPTION_MAX = 50, 132, 15000


def read(locale, file):
    return (LISTING / locale / file).read_text(encoding='utf-8')


class StoreListingTests(unittest.TestCase):
    def test_same_locales_as_the_extension(self):
        self.assertEqual(sorted(p.name for p in LISTING.iterdir() if p.is_dir()),
                         sorted(p.name for p in LOCALES_DIR.iterdir() if p.is_dir()))

    def test_every_locale_has_three_non_empty_files(self):
        for locale in sorted(p.name for p in LISTING.iterdir() if p.is_dir()):
            for file in ('name.txt', 'summary.txt', 'description.md'):
                with self.subTest(locale=locale, file=file):
                    text = read(locale, file)
                    self.assertTrue(text.strip())
                    self.assertNotIn('�', text)
                    self.assertTrue(text.endswith('\n'))

    def test_limits_and_format(self):
        for locale in sorted(p.name for p in LISTING.iterdir() if p.is_dir()):
            with self.subTest(locale=locale):
                name, summary, description = (read(locale, f).strip() for f in ('name.txt', 'summary.txt', 'description.md'))
                self.assertEqual(name, 'Raf')
                self.assertLessEqual(len(summary), SUMMARY_MAX)
                self.assertLessEqual(len(description), DESCRIPTION_MAX)
                self.assertNotRegex(summary, r'https?://|www\.')  # AMO rejects URLs in the summary
                self.assertNotRegex(description, r'(?m)^#')  # AMO markdown drops headings
                self.assertNotRegex(description, r'<[a-z/][^>]*>')  # no raw HTML
                self.assertIn('Raf', description)
                self.assertIn('MIT', description)
                self.assertIn('Markdown', description)
                self.assertIn('18', description)

    def test_summary_matches_extension_description(self):
        for locale in sorted(p.name for p in LISTING.iterdir() if p.is_dir()):
            with self.subTest(locale=locale):
                catalog = json.loads((LOCALES_DIR / locale / 'messages.json').read_text(encoding='utf-8'))
                self.assertEqual(read(locale, 'summary.txt').strip(), catalog['extDescription']['message'])
                self.assertEqual(read(locale, 'name.txt').strip(), catalog['extName']['message'])

    def test_description_structure_is_the_same_in_every_language(self):
        shapes = {}
        for locale in sorted(p.name for p in LISTING.iterdir() if p.is_dir()):
            text = read(locale, 'description.md')
            shapes[locale] = (len(re.findall(r'(?m)^- ', text)), len(re.findall(r'(?m)^\*\*[^*\n]+\*\*$', text)), text.count('`raf`'))
        self.assertEqual(len(set(shapes.values())), 1, shapes)

    @unittest.skipUnless(shutil.which('node'), 'node is not installed')
    def test_listing_script_unit_tests(self):
        result = subprocess.run(['node', '--test', *(str(PROJECT / 'scripts' / f'{name}.test.mjs') for name in ('amo-listing', 'store-listing'))],
                                capture_output=True, text=True, cwd=PROJECT, timeout=120)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)


if __name__ == '__main__':
    unittest.main()
