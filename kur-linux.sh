#!/usr/bin/env bash
# Raf yerel yardımcı programını (native messaging host) bir tarayıcı için kurar.
#
#   bash kur-linux.sh [--tarayici brave|chrome|chromium|firefox|librewolf]
#                     [--veri-koku DİZİN] [--python YOL]
#                     [--tarayici-dizini DİZİN] [--manifest-dizini DİZİN]
#
# Farklı tarayıcılar için ayrı ayrı çalıştırılabilir; ayar.json birleştirilir ve var olan
# veri kökü, --veri-koku verilmedikçe korunur. Sekme verilerine dokunulmaz.
set -euo pipefail
project="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
browser="brave"
browser_dir=""
manifest_dir=""
data_dir=""
python_bin="python3"
while (($#)); do
  case "$1" in
    --tarayici) browser="$2"; shift 2 ;;
    --tarayici-dizini) browser_dir="$2"; shift 2 ;;
    --manifest-dizini) manifest_dir="$2"; shift 2 ;;
    --veri-koku) data_dir="$2"; shift 2 ;;
    --python) python_bin="$2"; shift 2 ;;
    *) echo "Bilinmeyen seçenek / unknown option: $1" >&2; exit 2 ;;
  esac
done
case "$browser" in
  brave) kind=chromium; default_dir="${HOME}/.config/BraveSoftware/Brave-Browser" ;;
  chrome) kind=chromium; default_dir="${HOME}/.config/google-chrome" ;;
  chromium) kind=chromium; default_dir="${HOME}/.config/chromium" ;;
  # Firefox ve LibreWolf yardımcı kaydını profil dizininden değil, bu sabit dizinden okur.
  firefox) kind=firefox; default_dir="${HOME}/.mozilla" ;;
  librewolf) kind=firefox; default_dir="${HOME}/.librewolf" ;;
  *) echo "Tarayıcı brave, chrome, chromium, firefox veya librewolf olmalı" >&2; exit 2 ;;
esac
if [[ -z "$manifest_dir" ]]; then
  if [[ "$kind" == chromium ]]; then manifest_dir="${browser_dir:-$default_dir}/NativeMessagingHosts"
  else manifest_dir="${browser_dir:-$default_dir}/native-messaging-hosts"; fi
fi
install_dir="${HOME}/.local/share/raf"
mkdir -p -- "$install_dir" "$manifest_dir"
RAF_PROJECT="$project" RAF_DATA="$data_dir" RAF_PYTHON="$(command -v "$python_bin")" \
RAF_KIND="$kind" RAF_MANIFEST="$manifest_dir/tr.berkay.raf.json" RAF_INSTALL="$install_dir" \
"$python_bin" - <<'PY'
import json, os, shlex
from pathlib import Path

HOST = 'tr.berkay.raf'
CHROMIUM_ID = 'cmaeobgbijmgkiplaoleppfheiggdkmn'   # manifest.json "key" alanından türetilir
FIREFOX_ID = 'raf@raf.local'                       # browser_specific_settings.gecko.id
env = os.environ
project, install = Path(env['RAF_PROJECT']), Path(env['RAF_INSTALL'])
manifest_path = Path(env['RAF_MANIFEST'])
config_path = install / 'ayar.json'
try:
    config = json.loads(config_path.read_text(encoding='utf-8'))
except (OSError, ValueError):
    config = {}
if env['RAF_DATA'] or 'veri_koku' not in config:
    config['veri_koku'] = env['RAF_DATA'] or str(Path.home() / 'Documents' / 'Raf')
config['eklenti_kimligi'] = CHROMIUM_ID
config['firefox_kimligi'] = FIREFOX_ID
config['manifest_yolu' if env['RAF_KIND'] == 'chromium' else 'firefox_manifest_yolu'] = str(manifest_path)
config_path.write_text(json.dumps(config, ensure_ascii=False, indent=2), encoding='utf-8')
launcher = install / 'raf-host.sh'
launcher.write_text('#!/usr/bin/env bash\nexec ' + shlex.quote(env['RAF_PYTHON']) + ' '
                    + shlex.quote(str(project / 'host' / 'raf.py')) + ' --config '
                    + shlex.quote(str(config_path)) + ' "$@"\n', encoding='utf-8')
launcher.chmod(0o755)
manifest = {'name': HOST, 'description': 'Raf Markdown native host', 'path': str(launcher), 'type': 'stdio'}
if env['RAF_KIND'] == 'chromium':
    manifest['allowed_origins'] = [f'chrome-extension://{CHROMIUM_ID}/']
else:
    manifest['allowed_extensions'] = [FIREFOX_ID]
manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding='utf-8')
print('Veri kökü / data folder:', config['veri_koku'])
print('Ayar / config:', config_path)
PY
echo "Host manifesti / host manifest: $manifest_dir/tr.berkay.raf.json"
