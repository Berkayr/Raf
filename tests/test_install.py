"""Install scripts for Chromium and Firefox-based browsers, and host start-up as a browser does it."""
import json
import os
import shutil
import struct
import subprocess
import sys
import tempfile
import unittest
from contextlib import nullcontext
from pathlib import Path
from unittest.mock import patch

from host.raf import FIREFOX_ID, HOST, REGISTRY_KEYS, command_line, host_locations
from host import legacy

PROJECT = Path(__file__).resolve().parent.parent
CHROMIUM_ID = 'cmaeobgbijmgkiplaoleppfheiggdkmn'
CWS_ID = 'ebaomeoikfoobbmoehibkippljgjieni'
EDGE_ID = 'hhbnalmljdcanahnhdmacgkjngkebkpa'


class DoctorHostLocationTests(unittest.TestCase):
    def test_windows_registry_locations_include_every_installer_browser(self):
        registry_values = {
            key + '\\' + HOST: f'C:\\Raf\\{browser}.json'
            for browser, key in REGISTRY_KEYS
        }
        fake_winreg = type('Winreg', (), {
            'HKEY_CURRENT_USER': object(),
            'OpenKey': staticmethod(lambda _root, key: nullcontext(key)),
            'QueryValueEx': staticmethod(lambda key, _name: (registry_values[key], 1)),
        })
        with patch.dict(sys.modules, {'winreg': fake_winreg}):
            locations = host_locations('nt')
        self.assertEqual(set(locations), {'Brave', 'Chrome', 'Edge', 'Firefox', 'LibreWolf'})
        self.assertEqual(locations['Edge'], r'C:\Raf\Edge.json')

    def test_linux_and_macos_locations_include_installer_browser_folders(self):
        with tempfile.TemporaryDirectory(dir=PROJECT) as tmp:
            home = Path(tmp)
            linux = host_locations('posix', home)
            macos = host_locations('darwin', home)
            self.assertEqual(set(linux), {'Brave', 'Brave Origin', 'Chrome', 'Chromium', 'Edge', 'Vivaldi', 'Firefox', 'LibreWolf'})
            self.assertEqual(linux['Edge'], None)
            self.assertEqual(macos['Vivaldi'], None)
            self.assertEqual(set(macos), set(linux) - {'Brave Origin'})


def frame(message):
    data = json.dumps(message).encode('utf-8')
    return struct.pack('<I', len(data)) + data


def unframe(raw):
    size = struct.unpack('<I', raw[:4])[0]
    return json.loads(raw[4:4 + size].decode('utf-8'))


class BrowserArgumentTests(unittest.TestCase):
    def test_browser_launch_arguments_are_ignored(self):
        self.assertEqual(command_line([f'chrome-extension://{CHROMIUM_ID}/']), [])
        self.assertEqual(command_line([f'chrome-extension://{CHROMIUM_ID}/', '--parent-window=0']), [])
        self.assertEqual(command_line(['/opt/sample/.mozilla/native-messaging-hosts/raf_host.json', FIREFOX_ID]), [])
        self.assertEqual(command_line([r'C:\Raf\raf_host.firefox.json', FIREFOX_ID]), [])
        self.assertEqual(command_line(['organize', '--plan', 'plan.json', '--dry-run']), ['organize', '--plan', 'plan.json', '--dry-run'])
        self.assertEqual(command_line(['restore-backup', 'backups/2026-11/x--manual.zip']), ['restore-backup', 'backups/2026-11/x--manual.zip'])

    def test_extension_ids_match_the_manifest(self):
        manifest = json.loads((PROJECT / 'extension' / 'manifest.json').read_text(encoding='utf-8'))
        self.assertEqual(manifest['browser_specific_settings']['gecko']['id'], FIREFOX_ID)
        for script in ('install-linux.sh', 'install-windows.ps1'):
            text = (PROJECT / script).read_text(encoding='utf-8')
            self.assertIn(FIREFOX_ID, text)
            self.assertIn(CHROMIUM_ID, text)
            self.assertIn(CWS_ID, text)
            self.assertIn(EDGE_ID, text)
            self.assertIn(HOST, text)


@unittest.skipUnless(os.name == 'posix' and shutil.which('bash'), 'Linux installer test')
class LinuxInstallerTests(unittest.TestCase):
    def setUp(self):
        # The checkout may be on a bind mount owned by a different user.
        temp = tempfile.TemporaryDirectory(prefix='raf-install-')
        self.addCleanup(temp.cleanup)
        self.home = Path(temp.name).resolve()
        self.env = {**os.environ, 'HOME': str(self.home)}

    def install(self, *args, check=True, source=PROJECT):
        result = subprocess.run(['bash', str(source / 'install-linux.sh'), '--python', sys.executable, *args],
                                env=self.env, capture_output=True, text=True)
        if check:
            self.assertEqual(result.returncode, 0, f'{result.args}: {result.stderr}')
        return result

    def config(self):
        return json.loads((self.home / '.local/share/raf/config.json').read_text(encoding='utf-8'))

    def start_host(self, *browser_args):
        launcher = self.home / '.local/share/raf/raf-host.sh'
        request = frame({'op': 'status', '_locale': 'fr'})
        run = subprocess.run([str(launcher), *browser_args], input=request, env=self.env,
                             capture_output=True, check=True, timeout=60)
        return unframe(run.stdout)

    def test_host_starts_after_the_source_is_moved(self):
        source = self.home / 'source'
        source.mkdir()
        shutil.copy2(PROJECT / 'install-linux.sh', source)
        shutil.copytree(PROJECT / 'host', source / 'host', ignore=shutil.ignore_patterns('__pycache__'))
        self.install(source=source)
        source.rename(self.home / 'moved-source')
        installed = self.home / '.local/share/raf/host'
        self.assertTrue((installed / 'raf.py').is_file())
        self.assertEqual((installed / 'settings_store.py').read_bytes(),
                         (PROJECT / 'host/settings_store.py').read_bytes())
        self.assertTrue(self.start_host()['ok'])

    def test_rejects_group_writable_manifest_directory(self):
        manifest_dir = self.home / 'shared'
        manifest_dir.mkdir()
        manifest_dir.chmod(0o770)
        result = self.install('--manifest-directory', str(manifest_dir), check=False)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('Unsafe Raf install directory', result.stderr)
        self.assertFalse((manifest_dir / (HOST + '.json')).exists())

    def test_firefox_then_brave_share_one_config_and_keep_the_data_folder(self):
        data = self.home / 'Raf-data'
        self.install('--browser', 'firefox', '--data-root', str(data))
        firefox = self.home / '.mozilla/native-messaging-hosts' / f'{HOST}.json'
        manifest = json.loads(firefox.read_text(encoding='utf-8'))
        self.assertEqual(manifest['allowed_extensions'], [FIREFOX_ID])
        self.assertNotIn('allowed_origins', manifest)
        self.assertEqual(manifest['path'], str(self.home / '.local/share/raf/raf-host.sh'))
        self.assertEqual(manifest['type'], 'stdio')
        # Second browser without --data-root must not move the data folder.
        self.install('--browser', 'brave')
        brave = self.home / '.config/BraveSoftware/Brave-Browser/NativeMessagingHosts' / f'{HOST}.json'
        self.assertEqual(json.loads(brave.read_text(encoding='utf-8'))['allowed_origins'],
                         [f'chrome-extension://{CHROMIUM_ID}/', f'chrome-extension://{CWS_ID}/', f'chrome-extension://{EDGE_ID}/'])
        config = self.config()
        self.assertEqual(config['data_root'], str(data))
        self.assertEqual(config['manifest_path'], str(brave))
        self.assertEqual(config['firefox_manifest_path'], str(firefox))
        doctor = json.loads(subprocess.run([str(self.home / '.local/share/raf/raf-host.sh'), '--doctor'],
                                           env=self.env, capture_output=True, text=True, check=True).stdout)
        self.assertTrue(doctor['manifest_matches'])
        self.assertTrue(doctor['firefox_manifest_matches'])
        self.assertEqual(doctor['host_locations']['Firefox'], str(firefox))
        self.assertEqual(doctor['host_locations']['Brave'], str(brave))
        self.assertIsNone(doctor['host_locations']['LibreWolf'])
        self.assertIsNone(doctor['host_locations']['Edge'])

    def test_host_starts_with_firefox_and_chromium_launch_arguments(self):
        self.install('--browser', 'firefox', '--data-root', str(self.home / 'data'))
        manifest = self.home / '.mozilla/native-messaging-hosts' / f'{HOST}.json'
        for args in ([str(manifest), FIREFOX_ID], [f'chrome-extension://{CHROMIUM_ID}/']):
            with self.subTest(args=args):
                response = self.start_host(*args)
                self.assertTrue(response['ok'], response)
                self.assertEqual(response['result']['host'], HOST)

    def test_librewolf_custom_dirs_and_invalid_browser(self):
        self.install('--browser', 'librewolf', '--data-root', str(self.home / 'data'))
        self.assertTrue((self.home / '.librewolf/native-messaging-hosts' / f'{HOST}.json').exists())
        custom = self.home / 'profile'
        self.install('--browser', 'chromium', '--browser-directory', str(custom))
        self.assertTrue((custom / 'NativeMessagingHosts' / f'{HOST}.json').exists())
        target = self.home / 'flatpak-hosts'
        self.install('--browser', 'firefox', '--manifest-directory', str(target))
        self.assertTrue((target / f'{HOST}.json').exists())
        failed = self.install('--browser', 'opera', check=False)
        self.assertEqual(failed.returncode, 2)

    def test_edge_vivaldi_and_macos_locations(self):
        self.install('--browser', 'edge')
        self.assertTrue((self.home / '.config/microsoft-edge/NativeMessagingHosts' / f'{HOST}.json').exists())
        self.install('--browser', 'vivaldi')
        self.assertTrue((self.home / '.config/vivaldi/NativeMessagingHosts' / f'{HOST}.json').exists())
        doctor = json.loads(subprocess.run([str(self.home / '.local/share/raf/raf-host.sh'), '--doctor'],
                                           env=self.env, capture_output=True, text=True, check=True).stdout)
        self.assertEqual(doctor['host_locations']['Edge'], str(self.home / '.config/microsoft-edge/NativeMessagingHosts' / f'{HOST}.json'))
        self.assertEqual(doctor['host_locations']['Vivaldi'], str(self.home / '.config/vivaldi/NativeMessagingHosts' / f'{HOST}.json'))
        self.env['RAF_OS'] = 'Darwin'
        try:
            self.install('--browser', 'chrome')
            self.install('--browser', 'firefox')
        finally:
            del self.env['RAF_OS']
        app = self.home / 'Library/Application Support'
        self.assertTrue((app / 'Google/Chrome/NativeMessagingHosts' / f'{HOST}.json').exists())
        self.assertTrue((app / 'Mozilla/NativeMessagingHosts' / f'{HOST}.json').exists())
        subprocess.run(['bash', str(PROJECT / 'uninstall-linux.sh')], env=self.env, capture_output=True, check=True)
        self.assertFalse((app / 'Google/Chrome/NativeMessagingHosts' / f'{HOST}.json').exists())
        self.assertFalse((self.home / '.config/vivaldi/NativeMessagingHosts' / f'{HOST}.json').exists())

    def test_brave_origin_install_doctor_and_uninstall(self):
        self.install('--browser', 'brave-origin')
        manifest = self.home / '.config/BraveSoftware/Brave-Origin/NativeMessagingHosts' / f'{HOST}.json'
        self.assertTrue(manifest.exists())
        doctor = json.loads(subprocess.run([str(self.home / '.local/share/raf/raf-host.sh'), '--doctor'],
                                           env=self.env, capture_output=True, text=True, check=True).stdout)
        self.assertEqual(doctor['host_locations']['Brave Origin'], str(manifest))
        subprocess.run(['bash', str(PROJECT / 'uninstall-linux.sh')], env=self.env, capture_output=True, check=True)
        self.assertFalse(manifest.exists())

    def test_upgrade_preserves_legacy_config_and_cleans_old_manifest(self):
        install = self.home/'.local/share/raf'
        install.mkdir(parents=True)
        old_config = install/next(k for k,v in legacy.PATHS.items() if v == 'config.json')
        data = self.home/'existing-data'
        old_key = next(k for k,v in legacy.KEYS.items() if v == 'data_root')
        old_config.write_text(json.dumps({old_key:str(data),'custom':'kept'}),encoding='utf-8')
        manifests = self.home/'.mozilla/native-messaging-hosts'
        manifests.mkdir(parents=True)
        old_manifest = manifests/(legacy.LEGACY_HOST+'.json')
        old_manifest.write_text('{}')
        self.install('--browser','firefox')
        self.assertEqual(self.config()['data_root'],str(data))
        self.assertEqual(self.config()['custom'],'kept')
        self.assertFalse(old_manifest.exists())
        self.assertTrue((manifests/(HOST+'.json')).exists())
        old_manifest.write_text('{}')
        subprocess.run(['bash',str(PROJECT/'uninstall-linux.sh')],env=self.env,capture_output=True,check=True)
        self.assertFalse(old_manifest.exists())
        self.assertFalse(old_config.exists())

    def test_uninstall_removes_only_its_own_custom_manifests(self):
        chromium, firefox = self.home / 'custom profile', self.home / 'custom hosts'
        self.install('--browser', 'chromium', '--browser-directory', str(chromium))
        self.install('--browser', 'firefox', '--manifest-directory', str(firefox))
        manifests = [chromium / 'NativeMessagingHosts' / f'{HOST}.json', firefox / f'{HOST}.json']
        other = firefox / 'unrelated_host.json'
        other.write_text('{}', encoding='utf-8')
        changed = json.loads(manifests[1].read_text(encoding='utf-8')) | {'path': '/another/helper'}
        manifests[1].write_text(json.dumps(changed), encoding='utf-8')
        subprocess.run(['bash', str(PROJECT / 'uninstall-linux.sh')], env=self.env, capture_output=True, check=True)
        self.assertEqual([path.exists() for path in (*manifests, other)], [False, True, True])

    def test_a_relative_data_root_is_stored_as_an_absolute_path(self):
        self.install('--data-root', os.path.relpath(self.home / 'data'))
        self.assertEqual(self.config()['data_root'], str(self.home / 'data'))

    def test_an_unreadable_config_is_not_replaced_without_a_data_root(self):
        self.install('--data-root', str(self.home / 'custom'))
        config = self.home / '.local/share/raf/config.json'
        broken = config.read_text(encoding='utf-8')[:-2]
        config.write_text(broken, encoding='utf-8')
        result = self.install(check=False)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('Cannot read the Raf configuration', result.stderr)
        self.assertEqual(config.read_text(encoding='utf-8'), broken)
        self.install('--data-root', str(self.home / 'custom'))
        self.assertEqual(self.config()['data_root'], str(self.home / 'custom'))

    def test_uninstall_keeps_tab_data(self):
        data = self.home / 'data'
        self.install('--browser', 'firefox', '--data-root', str(data))
        self.install('--browser', 'brave')
        data.mkdir(parents=True, exist_ok=True)
        (data / 'groups').mkdir(exist_ok=True)
        keep = data / 'groups' / 'not-deleted.md'
        keep.write_text('x', encoding='utf-8')
        shared = self.home / '.local/share/raf/agent'
        shared.mkdir()
        (shared / f"tabs-{'a' * 32}.json").write_text('{}', encoding='utf-8')
        subprocess.run(['bash', str(PROJECT / 'uninstall-linux.sh')], env=self.env, capture_output=True, check=True)
        self.assertFalse(shared.exists())
        self.assertFalse((self.home / '.mozilla/native-messaging-hosts' / f'{HOST}.json').exists())
        self.assertFalse((self.home / '.config/BraveSoftware/Brave-Browser/NativeMessagingHosts' / f'{HOST}.json').exists())
        self.assertFalse((self.home / '.local/share/raf/raf-host.sh').exists())
        self.assertTrue(keep.exists())


@unittest.skipUnless(sys.platform.startswith('win'), 'Windows installer test')
class WindowsInstallerTests(unittest.TestCase):
    def run_script(self, *args, local=None):
        env = dict(os.environ)
        if local:
            env['LOCALAPPDATA'] = str(local)
        return subprocess.run(['powershell', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File',
                               str(PROJECT / 'install-windows.ps1'), '-WhatIf', '-Python', sys.executable, *args],
                              capture_output=True, text=True, check=True, env=env)

    def test_firefox_dry_run_uses_mozilla_key_and_separate_manifest(self):
        run = self.run_script('-Browser', 'firefox')
        install = Path(os.environ['LOCALAPPDATA']) / 'Raf'
        self.assertIn(str(install / 'raf_host.firefox.json'), run.stdout)
        self.assertIn(r'HKCU:\Software\Mozilla\NativeMessagingHosts\raf_host', run.stdout)
        self.assertNotIn('BraveSoftware', run.stdout)

    def test_existing_data_folder_is_kept_without_data_root(self):
        with tempfile.TemporaryDirectory(dir=PROJECT) as tmp:
            raf = Path(tmp) / 'Raf'
            raf.mkdir()
            (raf / 'config.json').write_text(json.dumps({'data_root': r'D:\Sync\Raf', 'language': 'en'}), encoding='utf-8')
            run = self.run_script('-Browser', 'all', local=tmp)
            # Windows PowerShell 5.1 writes non-ASCII to pipes in the OEM code page; check ASCII only.
            self.assertIn(r'D:\Sync\Raf', run.stdout)
            self.assertIn(r'HKCU:\Software\LibreWolf\NativeMessagingHosts\raf_host', run.stdout)


if __name__ == '__main__':
    unittest.main()
