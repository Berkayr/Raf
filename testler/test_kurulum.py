"""Install scripts for Chromium and Firefox-based browsers, and host start-up as a browser does it."""
import json
import os
import shutil
import struct
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from host.raf import FIREFOX_ID, HOST, command_line

PROJECT = Path(__file__).resolve().parent.parent
CHROMIUM_ID = 'cmaeobgbijmgkiplaoleppfheiggdkmn'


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
        self.assertEqual(command_line(['/opt/ornek/.mozilla/native-messaging-hosts/tr.berkay.raf.json', FIREFOX_ID]), [])
        self.assertEqual(command_line([r'C:\Raf\tr.berkay.raf.firefox.json', FIREFOX_ID]), [])
        self.assertEqual(command_line(['duzen', '--plan', 'plan.json', '--kuru']), ['duzen', '--plan', 'plan.json', '--kuru'])
        self.assertEqual(command_line(['yedekten-don', 'yedek/2026-11/x--elle.zip']), ['yedekten-don', 'yedek/2026-11/x--elle.zip'])

    def test_extension_ids_match_the_manifest(self):
        manifest = json.loads((PROJECT / 'extension' / 'manifest.json').read_text(encoding='utf-8'))
        self.assertEqual(manifest['browser_specific_settings']['gecko']['id'], FIREFOX_ID)
        for script in ('kur-linux.sh', 'kur-windows.ps1'):
            text = (PROJECT / script).read_text(encoding='utf-8')
            self.assertIn(FIREFOX_ID, text)
            self.assertIn(CHROMIUM_ID, text)
            self.assertIn(HOST, text)


@unittest.skipUnless(os.name == 'posix' and shutil.which('bash'), 'Linux kurulum betiği')
class LinuxInstallerTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(dir=PROJECT)
        self.home = Path(self.temp.name)
        self.env = {**os.environ, 'HOME': str(self.home)}

    def tearDown(self):
        self.temp.cleanup()

    def install(self, *args, check=True):
        return subprocess.run(['bash', str(PROJECT / 'kur-linux.sh'), '--python', sys.executable, *args],
                              env=self.env, capture_output=True, text=True, check=check)

    def config(self):
        return json.loads((self.home / '.local/share/raf/ayar.json').read_text(encoding='utf-8'))

    def start_host(self, *browser_args):
        launcher = self.home / '.local/share/raf/raf-host.sh'
        request = frame({'islem': 'durum', '_dil': 'fr'})
        run = subprocess.run([str(launcher), *browser_args], input=request, env=self.env,
                             capture_output=True, check=True, timeout=60)
        return unframe(run.stdout)

    def test_firefox_then_brave_share_one_config_and_keep_the_data_folder(self):
        data = self.home / 'Raf-veri'
        self.install('--tarayici', 'firefox', '--veri-koku', str(data))
        firefox = self.home / '.mozilla/native-messaging-hosts' / f'{HOST}.json'
        manifest = json.loads(firefox.read_text(encoding='utf-8'))
        self.assertEqual(manifest['allowed_extensions'], [FIREFOX_ID])
        self.assertNotIn('allowed_origins', manifest)
        self.assertEqual(manifest['path'], str(self.home / '.local/share/raf/raf-host.sh'))
        self.assertEqual(manifest['type'], 'stdio')
        # Second browser without --veri-koku must not move the data folder.
        self.install('--tarayici', 'brave')
        brave = self.home / '.config/BraveSoftware/Brave-Browser/NativeMessagingHosts' / f'{HOST}.json'
        self.assertEqual(json.loads(brave.read_text(encoding='utf-8'))['allowed_origins'],
                         [f'chrome-extension://{CHROMIUM_ID}/'])
        config = self.config()
        self.assertEqual(config['veri_koku'], str(data))
        self.assertEqual(config['manifest_yolu'], str(brave))
        self.assertEqual(config['firefox_manifest_yolu'], str(firefox))
        doctor = json.loads(subprocess.run([str(self.home / '.local/share/raf/raf-host.sh'), '--doktor'],
                                           env=self.env, capture_output=True, text=True, check=True).stdout)
        self.assertTrue(doctor['manifest_uyumlu'])
        self.assertTrue(doctor['firefox_manifest_uyumlu'])
        self.assertEqual(doctor['host_kayitlari']['Firefox'], str(firefox))
        self.assertEqual(doctor['host_kayitlari']['Brave'], str(brave))
        self.assertIsNone(doctor['host_kayitlari']['LibreWolf'])

    def test_host_starts_with_firefox_and_chromium_launch_arguments(self):
        self.install('--tarayici', 'firefox', '--veri-koku', str(self.home / 'veri'))
        manifest = self.home / '.mozilla/native-messaging-hosts' / f'{HOST}.json'
        for args in ([str(manifest), FIREFOX_ID], [f'chrome-extension://{CHROMIUM_ID}/']):
            with self.subTest(args=args):
                response = self.start_host(*args)
                self.assertTrue(response['ok'], response)
                self.assertEqual(response['sonuc']['host'], HOST)

    def test_librewolf_custom_dirs_and_invalid_browser(self):
        self.install('--tarayici', 'librewolf', '--veri-koku', str(self.home / 'veri'))
        self.assertTrue((self.home / '.librewolf/native-messaging-hosts' / f'{HOST}.json').exists())
        custom = self.home / 'profil'
        self.install('--tarayici', 'chromium', '--tarayici-dizini', str(custom))
        self.assertTrue((custom / 'NativeMessagingHosts' / f'{HOST}.json').exists())
        target = self.home / 'flatpak-hosts'
        self.install('--tarayici', 'firefox', '--manifest-dizini', str(target))
        self.assertTrue((target / f'{HOST}.json').exists())
        failed = self.install('--tarayici', 'opera', check=False)
        self.assertEqual(failed.returncode, 2)

    def test_uninstall_keeps_tab_data(self):
        data = self.home / 'veri'
        self.install('--tarayici', 'firefox', '--veri-koku', str(data))
        self.install('--tarayici', 'brave')
        data.mkdir(parents=True, exist_ok=True)
        (data / 'gruplar').mkdir(exist_ok=True)
        keep = data / 'gruplar' / 'not-deleted.md'
        keep.write_text('x', encoding='utf-8')
        subprocess.run(['bash', str(PROJECT / 'kaldir-linux.sh')], env=self.env, capture_output=True, check=True)
        self.assertFalse((self.home / '.mozilla/native-messaging-hosts' / f'{HOST}.json').exists())
        self.assertFalse((self.home / '.config/BraveSoftware/Brave-Browser/NativeMessagingHosts' / f'{HOST}.json').exists())
        self.assertFalse((self.home / '.local/share/raf/raf-host.sh').exists())
        self.assertTrue(keep.exists())


@unittest.skipUnless(sys.platform.startswith('win'), 'Windows kurulum testi')
class WindowsInstallerTests(unittest.TestCase):
    def run_script(self, *args, local=None):
        env = dict(os.environ)
        if local:
            env['LOCALAPPDATA'] = str(local)
        return subprocess.run(['powershell', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File',
                               str(PROJECT / 'kur-windows.ps1'), '-WhatIf', '-Python', sys.executable, *args],
                              capture_output=True, text=True, check=True, env=env)

    def test_firefox_dry_run_uses_mozilla_key_and_separate_manifest(self):
        run = self.run_script('-Tarayici', 'firefox')
        install = Path(os.environ['LOCALAPPDATA']) / 'Raf'
        self.assertIn(str(install / 'tr.berkay.raf.firefox.json'), run.stdout)
        self.assertIn(r'HKCU:\Software\Mozilla\NativeMessagingHosts\tr.berkay.raf', run.stdout)
        self.assertNotIn('BraveSoftware', run.stdout)

    def test_existing_data_folder_is_kept_without_veri_koku(self):
        with tempfile.TemporaryDirectory(dir=PROJECT) as tmp:
            raf = Path(tmp) / 'Raf'
            raf.mkdir()
            (raf / 'ayar.json').write_text(json.dumps({'veri_koku': r'D:\Senkron\Raf', 'dil': 'tr'}), encoding='utf-8')
            run = self.run_script('-Tarayici', 'hepsi', local=tmp)
            # Windows PowerShell 5.1 writes non-ASCII to pipes in the OEM code page; check ASCII only.
            self.assertIn(r'D:\Senkron\Raf', run.stdout)
            self.assertIn(r'HKCU:\Software\LibreWolf\NativeMessagingHosts\tr.berkay.raf', run.stdout)


if __name__ == '__main__':
    unittest.main()
