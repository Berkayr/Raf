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
mkdir -p -- "$install_dir" "$manifest_dir"
RAF_PROJECT="$project" RAF_DATA="$data_dir" RAF_PYTHON="$(command -v "$python_bin")" \
RAF_KIND="$kind" RAF_MANIFEST="$manifest_dir/raf_host.json" RAF_INSTALL="$install_dir" \
"$python_bin" - <<'PY'
import json, os, shlex, sys
from pathlib import Path

HOST = 'raf_host'
CHROMIUM_ID = 'cmaeobgbijmgkiplaoleppfheiggdkmn'   # Derived from the stable manifest key.
CWS_ID = 'ebaomeoikfoobbmoehibkippljgjieni'       # Chrome Web Store install.
EDGE_ID = 'hhbnalmljdcanahnhdmacgkjngkebkpa'      # Microsoft Edge Add-ons install.
FIREFOX_ID = 'raf@raf.local'                       # browser_specific_settings.gecko.id
env = os.environ
project, install = Path(env['RAF_PROJECT']), Path(env['RAF_INSTALL'])
manifest_path = Path(env['RAF_MANIFEST'])
sys.path.insert(0, str(project))
from host import legacy
config_path = install / 'config.json'
old_config = install / next(k for k,v in legacy.PATHS.items() if v == 'config.json')
try:
    config = legacy.normalize(json.loads((config_path if config_path.exists() else old_config).read_text(encoding='utf-8')))
except (OSError, ValueError):
    config = {}
if env['RAF_DATA'] or 'data_root' not in config:
    config['data_root'] = env['RAF_DATA'] or str(Path.home() / 'Documents' / 'Raf')
config['extension_id'] = CHROMIUM_ID
config['firefox_id'] = FIREFOX_ID
config['manifest_path' if env['RAF_KIND'] == 'chromium' else 'firefox_manifest_path'] = str(manifest_path)
config_path.write_text(json.dumps(config, ensure_ascii=False, indent=2), encoding='utf-8')
launcher = install / 'raf-host.sh'
launcher.write_text('#!/usr/bin/env bash\nexec ' + shlex.quote(env['RAF_PYTHON']) + ' '
                    + shlex.quote(str(project / 'host' / 'raf.py')) + ' --config '
                    + shlex.quote(str(config_path)) + ' "$@"\n', encoding='utf-8')
launcher.chmod(0o755)
manifest = {'name': HOST, 'description': 'Raf Markdown native host', 'path': str(launcher), 'type': 'stdio'}
if env['RAF_KIND'] == 'chromium':
    manifest['allowed_origins'] = [f'chrome-extension://{i}/' for i in (CHROMIUM_ID, CWS_ID, EDGE_ID)]
else:
    manifest['allowed_extensions'] = [FIREFOX_ID]
manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding='utf-8')
for old_manifest in manifest_path.parent.glob(legacy.LEGACY_HOST + '*.json'):
    old_manifest.unlink()
print('Data folder:', config['data_root'])
print('Config:', config_path)
PY
echo "Host manifest: $manifest_dir/raf_host.json"
