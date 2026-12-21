#!/usr/bin/env bash
set -euo pipefail
legacy_host=$(python3 -c "import base64; print(base64.b64decode('dHIuYmVya2F5LnJhZg==').decode())")
app="$HOME/Library/Application Support"
for dir in "$HOME/.config/BraveSoftware/Brave-Browser/NativeMessagingHosts" \
           "$HOME/.config/BraveSoftware/Brave-Origin/NativeMessagingHosts" \
           "$HOME/.config/google-chrome/NativeMessagingHosts" "$HOME/.config/chromium/NativeMessagingHosts" \
           "$HOME/.config/microsoft-edge/NativeMessagingHosts" "$HOME/.config/vivaldi/NativeMessagingHosts" \
           "$HOME/.mozilla/native-messaging-hosts" "$HOME/.librewolf/native-messaging-hosts" \
           "$app/BraveSoftware/Brave-Browser/NativeMessagingHosts" "$app/Google/Chrome/NativeMessagingHosts" \
           "$app/Chromium/NativeMessagingHosts" "$app/Microsoft Edge/NativeMessagingHosts" \
           "$app/Vivaldi/NativeMessagingHosts" "$app/Mozilla/NativeMessagingHosts" "$app/LibreWolf/NativeMessagingHosts"; do
  for file in "$dir/raf_host"*.json "$dir/$legacy_host"*.json; do
    if [[ -f "$file" ]]; then rm -f -- "$file"; echo "Removed: $file"; fi
  done
done
# Custom manifest directories: remove only the files this helper's config names and still owns.
python3 - "$HOME/.local/share/raf" <<'PY'
import json, sys
from pathlib import Path

install = Path(sys.argv[1])
def read(path):
    try:
        value = json.loads(path.read_text(encoding='utf-8'))
    except (OSError, ValueError):
        return {}
    return value if isinstance(value, dict) else {}
config = read(install / 'config.json')
for key in ('manifest_path', 'firefox_manifest_path'):
    manifest = Path(str(config.get(key) or ''))
    if manifest.name == 'raf_host.json' and read(manifest).get('path') == str(install / 'raf-host.sh'):
        manifest.unlink()
        print(f'Removed: {manifest}')
PY
# v1 and v2 local helper filenames; the data root is never removed.
for file in raf-host.sh config.json signatures.json last-save.json ayar.json imzalar.json son-kayit.json; do
  rm -f -- "$HOME/.local/share/raf/$file"
done
rm -rf -- "$HOME/.local/share/raf/host"
# The tab list and plans shared with local agents.
if [[ -d "$HOME/.local/share/raf/agent" ]]; then
  rm -f -- "$HOME/.local/share/raf/agent/"{tabs,plan}-*.json
  rmdir -- "$HOME/.local/share/raf/agent" 2>/dev/null || true
fi
echo "Host registrations removed; your tab data is kept."
