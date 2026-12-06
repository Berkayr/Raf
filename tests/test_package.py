import json
import tempfile
import unittest
import zipfile

from tools import package


class PackageTests(unittest.TestCase):
    def test_packages_hold_only_runtime_files(self):
        with tempfile.TemporaryDirectory() as folder:
            for target in ('chrome', 'firefox'):
                with zipfile.ZipFile(package.build(target, folder)) as archive:
                    names = archive.namelist()
                    data = json.loads(archive.read('manifest.json'))
                self.assertNotIn('key', data)
                self.assertEqual('browser_specific_settings' in data, target == 'firefox')
                self.assertFalse([n for n in names if 'test' in n or n.endswith(('.mjs', '.pem'))])
                self.assertNotIn('dev-reload.json', names)
                self.assertIn('library.html', names)
                self.assertIn('_locales/en/messages.json', names)
                self.assertEqual(len(names), len(set(names)))

    def test_locale_listing_limits(self):
        for path in package.SOURCE.glob('_locales/*/messages.json'):
            messages = json.loads(path.read_text(encoding='utf-8'))
            self.assertLessEqual(len(messages['extName']['message']), 75, path)
            self.assertLessEqual(len(messages['extDescription']['message']), 132, path)


if __name__ == '__main__':
    unittest.main()
