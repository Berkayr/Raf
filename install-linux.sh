#!/usr/bin/env bash
#
#   bash install-linux.sh [--browser brave|brave-origin|chrome|chromium|edge|vivaldi|firefox|librewolf]
#   Linux and macOS.
#
set -euo pipefail
project="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
browser="brave"
browser_dir=""
manifest_dir=""
data_dir=""
python_bin="python3"
while (($#)); do
  case "$1" in
    --browser) browser="$2"; shift 2 ;;
    --browser-directory) browser_dir="$2"; shift 2 ;;
    --manifest-directory) manifest_dir="$2"; shift 2 ;;
    --data-root) data_dir="$2"; shift 2 ;;
    --python) python_bin="$2"; shift 2 ;;
    *) echo "Unknown option: $1" >&2; exit 2 ;;
  esac
done
# RAF_OS lets the tests exercise the macOS paths on Linux.
if [[ "${RAF_OS:-$(uname -s)}" == Darwin ]]; then
  app="${HOME}/Library/Application Support"
  case "$browser" in
    brave) kind=chromium; default_dir="$app/BraveSoftware/Brave-Browser" ;;
    brave-origin) browser_error=1 ;;
    chrome) kind=chromium; default_dir="$app/Google/Chrome" ;;
    chromium) kind=chromium; default_dir="$app/Chromium" ;;
    edge) kind=chromium; default_dir="$app/Microsoft Edge" ;;
    vivaldi) kind=chromium; default_dir="$app/Vivaldi" ;;
    firefox) kind=firefox; default_dir="$app/Mozilla" ;;
    librewolf) kind=firefox; default_dir="$app/LibreWolf" ;;
    *) browser_error=1 ;;
  esac
  hosts_folder="NativeMessagingHosts"
else
  case "$browser" in
    brave) kind=chromium; default_dir="${HOME}/.config/BraveSoftware/Brave-Browser" ;;
    brave-origin) kind=chromium; default_dir="${HOME}/.config/BraveSoftware/Brave-Origin" ;;
    chrome) kind=chromium; default_dir="${HOME}/.config/google-chrome" ;;
    chromium) kind=chromium; default_dir="${HOME}/.config/chromium" ;;
    edge) kind=chromium; default_dir="${HOME}/.config/microsoft-edge" ;;
    vivaldi) kind=chromium; default_dir="${HOME}/.config/vivaldi" ;;
    firefox) kind=firefox; default_dir="${HOME}/.mozilla" ;;
    librewolf) kind=firefox; default_dir="${HOME}/.librewolf" ;;
    *) browser_error=1 ;;
  esac
  hosts_folder="native-messaging-hosts"
fi
if [[ -n "${browser_error:-}" ]]; then
  echo "Browser must be brave, brave-origin, chrome, chromium, edge, vivaldi, firefox or librewolf" >&2; exit 2
fi
if [[ -z "$manifest_dir" ]]; then
  if [[ "$kind" == chromium ]]; then manifest_dir="${browser_dir:-$default_dir}/NativeMessagingHosts"
  else manifest_dir="${browser_dir:-$default_dir}/$hosts_folder"; fi
fi
install_dir="${HOME}/.local/share/raf"
RAF_PROJECT="$project" RAF_DATA="$data_dir" \
RAF_KIND="$kind" RAF_MANIFEST="$manifest_dir/raf_host.json" RAF_INSTALL="$install_dir" \
"$python_bin" - <<'PY'
import json, os, shlex, stat, sys, tempfile
from pathlib import Path

HOST = 'raf_host'
CHROMIUM_ID = 'cmaeobgbijmgkiplaoleppfheiggdkmn'   # Derived from the stable manifest key.
CWS_ID = 'ebaomeoikfoobbmoehibkippljgjieni'       # Chrome Web Store install.
EDGE_ID = 'hhbnalmljdcanahnhdmacgkjngkebkpa'      # Microsoft Edge Add-ons install.
FIREFOX_ID = 'raf@raf.local'                       # browser_specific_settings.gecko.id
env = os.environ
project = Path(env['RAF_PROJECT'])
install = Path(os.path.abspath(env['RAF_INSTALL']))
manifest_path = Path(os.path.abspath(env['RAF_MANIFEST']))

def private_directory(path):
    for directory in (*reversed(path.parents), path):
        try:
            info = directory.lstat()
        except FileNotFoundError:
            directory.mkdir(mode=0o700)
            info = directory.lstat()
        readonly = os.statvfs(directory).f_flag & os.ST_RDONLY if stat.S_ISDIR(info.st_mode) else False
        trusted = info.st_uid in (0, os.geteuid()) or readonly
        shared = info.st_mode & 0o022
        sticky_ancestor = directory != path and info.st_uid == 0 and info.st_mode & stat.S_ISVTX
        if (not stat.S_ISDIR(info.st_mode) or not trusted or (shared and not sticky_ancestor)
                or (directory == path and info.st_uid != os.geteuid())):
            raise SystemExit(f'Unsafe Raf install directory: {directory}')

def atomic_write(path, content, mode=0o600):
    temporary = None
    try:
        with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as stream:
            temporary = Path(stream.name)
            stream.write(content)
            os.fchmod(stream.fileno(), mode)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary, path)
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)

def atomic_json(path, value):
    atomic_write(path, json.dumps(value, ensure_ascii=False, indent=2).encode('utf-8'))

private_directory(install)
private_directory(manifest_path.parent)
helper = install / 'host'
private_directory(helper)
private_directory(helper / 'locales')
for source in sorted((project / 'host').glob('*.py')) + sorted((project / 'host' / 'locales').glob('*.json')):
    atomic_write(install / source.relative_to(project), source.read_bytes())
sys.path.insert(0, str(project))
from host import legacy
config_path = install / 'config.json'
old_config = install / next(k for k,v in legacy.PATHS.items() if v == 'config.json')
for existing in (config_path, old_config):
    if existing.is_symlink():
        raise SystemExit(f'Unsafe Raf configuration: {existing}')
try:
    config = legacy.normalize(json.loads((config_path if config_path.exists() else old_config).read_text(encoding='utf-8')))
except FileNotFoundError:
    config = {}
except (OSError, ValueError):
    # Replacing an unreadable file would silently move a custom library back to the default folder.
    if not env['RAF_DATA']:
        raise SystemExit(f'Cannot read the Raf configuration in {install}. Fix or move it, or pass --data-root.')
    config = {}
if env['RAF_DATA']:
    # The browser starts the host from another directory, so a relative path must be anchored now.
    config['data_root'] = os.path.abspath(os.path.expanduser(env['RAF_DATA']))
elif 'data_root' not in config:
    config['data_root'] = str(Path.home() / 'Documents' / 'Raf')
config['extension_id'] = CHROMIUM_ID
config['firefox_id'] = FIREFOX_ID
config['manifest_path' if env['RAF_KIND'] == 'chromium' else 'firefox_manifest_path'] = str(manifest_path)
atomic_json(config_path, config)
launcher = install / 'raf-host.sh'
command = ['exec', shlex.quote(os.path.abspath(sys.executable)), '-Es', shlex.quote(str(helper / 'raf.py')),
           '--config', shlex.quote(str(config_path)), '"$@"']
atomic_write(launcher, ('#!/bin/bash\n' + ' '.join(command) + '\n').encode('utf-8'), mode=0o755)
manifest = {'name': HOST, 'description': 'Raf Markdown native host', 'path': str(launcher), 'type': 'stdio'}
if env['RAF_KIND'] == 'chromium':
    manifest['allowed_origins'] = [f'chrome-extension://{i}/' for i in (CHROMIUM_ID, CWS_ID, EDGE_ID)]
else:
    manifest['allowed_extensions'] = [FIREFOX_ID]
atomic_json(manifest_path, manifest)
for old_manifest in manifest_path.parent.glob(legacy.LEGACY_HOST + '*.json'):
    old_manifest.unlink()
print('Data folder:', config['data_root'])
print('Config:', config_path)
PY
echo "Host manifest: $manifest_dir/raf_host.json"
