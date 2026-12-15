"""Exercise the installed add-on with a fresh headless Firefox-family profile."""
import json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import os
import re
from pathlib import Path
import shutil
import signal
import subprocess
import tempfile
from threading import Thread
import time
import unittest
from urllib.parse import parse_qs, urlsplit
from zipfile import ZipFile

from tools import package

TESTS = Path(__file__).resolve().parent
WEB_EXT = os.environ.get('WEB_EXT') or shutil.which('web-ext')
FIREFOX = shutil.which('firefox') or shutil.which('librewolf')


class FirefoxCompatibilityTests(unittest.TestCase):
    def test_firefox_manifest_entry_points(self):
        manifest = package.manifest('firefox')
        self.assertEqual(manifest['background'], {'scripts': ['background.js'], 'type': 'module'})
        self.assertTrue((package.SOURCE / manifest['background']['scripts'][0]).is_file())
        self.assertEqual(manifest['sidebar_action']['default_panel'], manifest['options_ui']['page'])
        self.assertTrue((package.SOURCE / manifest['sidebar_action']['default_panel']).is_file())
        permissions = manifest['permissions'] + manifest['optional_permissions']
        self.assertFalse({'sidePanel', 'readingList', 'favicon'}.intersection(permissions))
        self.assertNotIn('side_panel', manifest)

    def test_chromium_only_api_calls_stay_in_reviewed_fallbacks(self):
        # Each exception has a Firefox alternative or a hidden Chromium-only control.
        reviewed = {('platform.js', 'sidePanel.open'), ('platform.js', 'runtime.getContexts'),
                    ('browser-import.js', 'readingList.query')}
        calls = re.compile(r'\b(?:chrome|api)(?:\.|\?\.)(sidePanel|readingList|offscreen|'
                           r'system|tabCapture|runtime)(?:\.|\?\.)(\w+)(?:\?\.)?\s*\(')
        found = set()
        for path in package.SOURCE.glob('*.js'):
            if path.name.endswith('.test.js'):
                continue
            for namespace, method in calls.findall(path.read_text(encoding='utf-8')):
                if namespace != 'runtime' or method == 'getContexts':
                    found.add((path.name, namespace + '.' + method))
        self.assertFalse(found - reviewed, sorted(found - reviewed))


@unittest.skipUnless(os.name == 'posix' and WEB_EXT and FIREFOX, 'needs Firefox/LibreWolf and local web-ext on POSIX')
class FirefoxFlowTests(unittest.TestCase):
    def test_save_reopen_library_and_restore(self):
        with tempfile.TemporaryDirectory(dir='/tmp') as tmp:
            root = Path(tmp)
            profile = root / 'profile'
            profile.mkdir()
            source = root / 'extension'
            with ZipFile(package.build('firefox', root)) as archive:
                archive.extractall(source)

            results = []

            class Fixture(BaseHTTPRequestHandler):
                def do_GET(self):
                    url = urlsplit(self.path)
                    if url.path == '/result':
                        results.extend(parse_qs(url.query).get('status', []))
                    self.send_response(200)
                    self.send_header('Content-Type', 'text/html')
                    self.end_headers()
                    self.wfile.write(b'<title>Raf test tab</title>')

                def log_message(self, *args):
                    pass

            server = ThreadingHTTPServer(('127.0.0.1', 0), Fixture)
            self.addCleanup(server.server_close)
            Thread(target=server.serve_forever, daemon=True).start()
            self.addCleanup(server.shutdown)
            fixture = f'http://127.0.0.1:{server.server_port}/fixture'
            driver = (TESTS / 'firefox-flow.js').read_text(encoding='utf-8')
            (source / 'flow.js').write_text(driver.replace('RAF_FIXTURE_URL', json.dumps(fixture)), encoding='utf-8')
            page = source / 'library.html'
            page.write_text(page.read_text(encoding='utf-8').replace(
                '</body>', '<script type="module" src="flow.js"></script></body>'), encoding='utf-8')
            log = root / 'browser.log'
            with log.open('w') as output:
                process = subprocess.Popen([
                    WEB_EXT, 'run', '--verbose', '--no-input', '--no-reload', '--firefox', FIREFOX,
                    '--firefox-profile', str(profile), '--keep-profile-changes', '--args=-headless',
                    '--pref=media.volume_scale=0.0',
                    '--pref=network.proxy.type=1', '--pref=network.proxy.http=127.0.0.1',
                    '--pref=network.proxy.http_port=1', '--pref=network.proxy.share_proxy_settings=true',
                    '--start-url', fixture, '--source-dir', str(source)
                ], cwd=root, env={**os.environ, 'HOME': tmp, 'NO_UPDATE_NOTIFIER': '1',
                                  'MOZ_NO_REMOTE': '1'}, stdout=output, stderr=subprocess.STDOUT,
                    start_new_session=True)
                try:
                    deadline = time.monotonic() + 60
                    while time.monotonic() < deadline:
                        trace = log.read_text(errors='replace')
                        if results == ['pass']:
                            return
                        if results or process.poll() is not None:
                            break
                        time.sleep(0.2)
                    self.fail(f'{results}: {trace[-4000:]}')
                finally:
                    try:
                        os.killpg(process.pid, signal.SIGTERM)
                        process.wait(timeout=5)
                    except ProcessLookupError:
                        pass
                    except subprocess.TimeoutExpired:
                        os.killpg(process.pid, signal.SIGKILL)
                        process.wait()
