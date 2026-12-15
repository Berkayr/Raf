#!/usr/bin/env python3
"""Build store packages: python3 tools/package.py [chrome|firefox] -> dist/raf-<target>-<version>.zip"""
import json
import sys
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SOURCE = ROOT / 'extension'
# dev-reload.json is an untracked local development file and must never ship.
SKIP = {'package.json', 'locale-setup.mjs', 'manifest.json', 'dev-reload.json'}
KEEP = {'.js', '.html', '.css', '.json', '.png', '.svg'}


def manifest(target):
    data = json.loads((SOURCE / 'manifest.json').read_text(encoding='utf-8'))
    version = (ROOT / 'version.txt').read_text(encoding='utf-8').strip()
    if data['version'] != version:
        raise SystemExit(f"manifest version {data['version']} differs from version.txt {version}")
    # The development key only pins the unpacked extension ID.
    data.pop('key', None)
    if target == 'chrome':
        data.pop('browser_specific_settings', None)
        data.pop('sidebar_action', None)
        data['background'].pop('scripts', None)
    else:
        data.pop('side_panel', None)
        data['background'].pop('service_worker', None)
        for key in ('permissions', 'optional_permissions'):
            # Firefox 128 predates the tabGroups permission.
            data[key] = [name for name in data[key] if name not in ('sidePanel', 'favicon', 'readingList', 'tabGroups')]
    return data


def build(target, folder=None):
    data = manifest(target)
    folder = Path(folder or ROOT / 'dist')
    folder.mkdir(parents=True, exist_ok=True)
    output = folder / f"raf-{target}-{data['version']}.zip"
    with zipfile.ZipFile(output, 'w', zipfile.ZIP_DEFLATED) as archive:
        archive.writestr('manifest.json', json.dumps(data, indent=2) + '\n')
        for path in sorted(SOURCE.rglob('*')):
            if (path.is_file() and path.suffix in KEEP and path.name not in SKIP
                    and not path.name.endswith('.test.js')):
                archive.write(path, path.relative_to(SOURCE).as_posix())
    return output


if __name__ == '__main__':
    for name in sys.argv[1:] or ('chrome', 'firefox'):
        if name not in ('chrome', 'firefox'):
            raise SystemExit(__doc__)
        print(build(name))
