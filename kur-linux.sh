#!/usr/bin/env bash
set -euo pipefail
project="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
browser_dir="${HOME}/.config/BraveSoftware/Brave-Browser"
data_dir="${HOME}/Documents/Raf"
python_bin="python3"
while (($#)); do
  case "$1" in
    --tarayici-dizini) browser_dir="$2"; shift 2 ;;
    --tarayici)
      case "$2" in
        brave) browser_dir="${HOME}/.config/BraveSoftware/Brave-Browser" ;;
        chrome) browser_dir="${HOME}/.config/google-chrome" ;;
        chromium) browser_dir="${HOME}/.config/chromium" ;;
        *) echo "Tarayıcı brave, chrome veya chromium olmalı" >&2; exit 2 ;;
      esac
      shift 2 ;;
    --veri-koku) data_dir="$2"; shift 2 ;;
    --python) python_bin="$2"; shift 2 ;;
    *) echo "Bilinmeyen seçenek: $1" >&2; exit 2 ;;
  esac
done
manifest_dir="$browser_dir/NativeMessagingHosts"
install_dir="${HOME}/.local/share/raf"
mkdir -p -- "$install_dir" "$manifest_dir"
export RAF_PROJECT="$project" RAF_DATA="$data_dir" RAF_PYTHON="$(command -v "$python_bin")" RAF_MANIFEST="$manifest_dir/tr.berkay.raf.json" RAF_INSTALL="$install_dir"
"$python_bin" - <<'PY'
import json, os, shlex
from pathlib import Path
p = Path(os.environ['RAF_PROJECT'])
install = Path(os.environ['RAF_INSTALL'])
config = install / 'ayar.json'
config.write_text(json.dumps({'veri_koku': os.environ['RAF_DATA'], 'eklenti_kimligi': 'cmaeobgbijmgkiplaoleppfheiggdkmn', 'manifest_yolu': os.environ['RAF_MANIFEST']}, ensure_ascii=False), encoding='utf-8')
launcher = install / 'raf-host.sh'
launcher.write_text('#!/usr/bin/env bash\nexec ' + shlex.quote(os.environ['RAF_PYTHON']) + ' ' + shlex.quote(str(p / 'host' / 'raf.py')) + ' --config ' + shlex.quote(str(config)) + ' "$@"\n', encoding='utf-8')
launcher.chmod(0o755)
PY
export RAF_LAUNCHER="$install_dir/raf-host.sh" RAF_MANIFEST="$manifest_dir/tr.berkay.raf.json"
"$python_bin" - <<'PY'
import json, os
from pathlib import Path
Path(os.environ['RAF_MANIFEST']).write_text(json.dumps({'name':'tr.berkay.raf', 'description':'Raf Markdown native host', 'path':os.environ['RAF_LAUNCHER'], 'type':'stdio', 'allowed_origins':['chrome-extension://cmaeobgbijmgkiplaoleppfheiggdkmn/']}, ensure_ascii=False), encoding='utf-8')
PY
echo "Host manifesti: $RAF_MANIFEST"
