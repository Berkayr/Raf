import hashlib
import json
import os
import shutil
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest import mock

from tools import package


class PackageTests(unittest.TestCase):
    def test_packages_hold_only_runtime_files(self):
        with tempfile.TemporaryDirectory() as folder:
            for target in ('chrome', 'firefox', 'safari'):
                with zipfile.ZipFile(package.build(target, folder)) as archive:
                    names = archive.namelist()
                    data = json.loads(archive.read('manifest.json'))
                self.assertNotIn('key', data)
                self.assertEqual(list(data.get('browser_specific_settings', [])),
                                 {'chrome': [], 'firefox': ['gecko'], 'safari': ['safari']}[target])
                self.assertFalse([n for n in names if 'test' in n or n.endswith(('.mjs', '.pem'))])
                self.assertNotIn('dev-reload.json', names)
                self.assertIn('library.html', names)
                self.assertIn('_locales/en/messages.json', names)
                self.assertEqual(len(names), len(set(names)))

    def test_the_same_sources_give_the_same_bytes_and_a_matching_checksum_list(self):
        with tempfile.TemporaryDirectory() as folder:
            first = [package.build(target, Path(folder, 'a')) for target in ('chrome', 'firefox')]
            source = Path(folder, 'extension')
            shutil.copytree(package.SOURCE, source)
            for path in source.rglob('*.js'):
                os.utime(path, (1_000_000_000, 1_000_000_000))
                path.chmod(0o600)
            with mock.patch.object(package, 'SOURCE', source):
                second = [package.build(target, Path(folder, 'b')) for target in ('chrome', 'firefox')]
            self.assertEqual([path.read_bytes() for path in first], [path.read_bytes() for path in second])
            expected = ''.join(f'{hashlib.sha256(path.read_bytes()).hexdigest()}  {path.name}\n' for path in first)
            self.assertEqual(package.checksums(second).read_text(encoding='utf-8'), expected)

    def test_a_failed_build_keeps_the_previous_zip(self):
        with tempfile.TemporaryDirectory() as folder:
            output = package.build('chrome', folder)
            previous = output.read_bytes()
            with mock.patch.object(package, 'add', side_effect=[None, OSError('disk full')]):
                with self.assertRaises(OSError):
                    package.build('chrome', folder)
            self.assertEqual(output.read_bytes(), previous)
            self.assertEqual(list(Path(folder).iterdir()), [output])

    def test_locale_listing_limits(self):
        for path in package.SOURCE.glob('_locales/*/messages.json'):
            messages = json.loads(path.read_text(encoding='utf-8'))
            self.assertLessEqual(len(messages['extName']['message']), 75, path)
            self.assertLessEqual(len(messages['extDescription']['message']), 132, path)

    def test_browser_specific_permissions_and_entry_points(self):
        chrome = package.manifest('chrome')
        firefox = package.manifest('firefox')
        self.assertEqual(firefox['browser_specific_settings']['gecko']['strict_min_version'], '128.0')
        self.assertEqual(firefox['background'], {'scripts': ['background.js'], 'type': 'module'})
        self.assertEqual(firefox['sidebar_action']['default_panel'], 'library.html')
        self.assertNotIn('side_panel', firefox)
        self.assertEqual(chrome['background'], {'service_worker': 'background.js', 'type': 'module'})
        self.assertEqual(chrome['side_panel']['default_path'], 'library.html')
        self.assertNotIn('sidebar_action', chrome)
        self.assertEqual(set(chrome['permissions']) - set(firefox['permissions']),
                         {'sidePanel', 'favicon', 'tabGroups'})
        self.assertEqual(set(chrome['optional_permissions']) - set(firefox['optional_permissions']),
                         {'readingList'})

    def test_safari_package_asks_only_for_what_safari_has(self):
        source = json.loads((package.SOURCE / 'manifest.json').read_text(encoding='utf-8'))
        safari = package.manifest('safari')
        self.assertEqual(safari['background'], {'service_worker': 'background.js', 'type': 'module'})
        for key in ('side_panel', 'sidebar_action', 'omnibox', 'key'):
            self.assertNotIn(key, safari)
        self.assertEqual(safari['permissions'], ['tabs', 'unlimitedStorage', 'storage', 'contextMenus', 'alarms'])
        self.assertEqual(safari['optional_permissions'], ['scripting'])
        self.assertLessEqual(set(safari['permissions']), set(source['permissions']))


if __name__ == '__main__':
    unittest.main()
