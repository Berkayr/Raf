#!/usr/bin/env python3
"""Build store packages: python3 tools/package.py [chrome|firefox|safari] -> dist/raf-<target>-<version>.zip

Without arguments it builds the Chrome and Firefox packages. The Safari one is untested in Safari.

The same sources always give the same bytes; dist/SHA256SUMS lists what was built.
"""
import hashlib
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
    elif target == 'safari':
        for key in ('side_panel', 'sidebar_action', 'omnibox'):
            data.pop(key, None)
        data['background'].pop('scripts', None)
        # storage.session and module workers need Safari 16.4.
        data['browser_specific_settings'] = {'safari': {'strict_min_version': '16.4'}}
        missing = {'sidePanel', 'favicon', 'tabGroups', 'notifications', 'nativeMessaging', 'bookmarks',
                   'readingList', 'downloads', 'sessions'}
        for key in ('permissions', 'optional_permissions'):
            data[key] = [name for name in data[key] if name not in missing]
    else:
        data.pop('side_panel', None)
        data['background'].pop('service_worker', None)
        for key in ('permissions', 'optional_permissions'):
            # Firefox 128 predates the tabGroups permission.
            data[key] = [name for name in data[key] if name not in ('sidePanel', 'favicon', 'readingList', 'tabGroups')]
    return data


def add(archive, name, data):
    # File times and modes differ between checkouts and would change the archive bytes.
    info = zipfile.ZipInfo(name)
    info.create_system = 3
    info.external_attr = 0o644 << 16
    info.compress_type = zipfile.ZIP_DEFLATED
    archive.writestr(info, data)


def build(target, folder=None):
    data = manifest(target)
    folder = Path(folder or ROOT / 'dist')
    folder.mkdir(parents=True, exist_ok=True)
    output = folder / f"raf-{target}-{data['version']}.zip"
    # A build that stops halfway must not leave a partial ZIP under the upload name.
    staged = output.with_name(output.name + '.part')
    try:
        with zipfile.ZipFile(staged, 'w') as archive:
            add(archive, 'manifest.json', json.dumps(data, indent=2) + '\n')
            for path in sorted(SOURCE.rglob('*')):
                if (path.is_file() and path.suffix in KEEP and path.name not in SKIP
                        and not path.name.endswith('.test.js')):
                    add(archive, path.relative_to(SOURCE).as_posix(), path.read_bytes())
        staged.replace(output)
    finally:
        staged.unlink(missing_ok=True)
    return output


def checksums(outputs):
    lines = [f'{hashlib.sha256(path.read_bytes()).hexdigest()}  {path.name}\n' for path in outputs]
    listing = outputs[0].parent / 'SHA256SUMS'
    listing.write_bytes(''.join(lines).encode('utf-8'))
    return listing


if __name__ == '__main__':
    names = sys.argv[1:] or ('chrome', 'firefox')
    if any(name not in ('chrome', 'firefox', 'safari') for name in names):
        raise SystemExit(__doc__)
    built = [build(name) for name in names]
    print(*built, checksums(built), sep='\n')
