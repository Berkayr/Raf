#!/usr/bin/env bash
# Raf yerel yardımcı kayıtlarını ve kurulum dosyalarını kaldırır. Sekme verileri (veri kökü) korunur.
set -euo pipefail
for dir in "$HOME/.config/BraveSoftware/Brave-Browser/NativeMessagingHosts" \
           "$HOME/.config/google-chrome/NativeMessagingHosts" "$HOME/.config/chromium/NativeMessagingHosts" \
           "$HOME/.mozilla/native-messaging-hosts" "$HOME/.librewolf/native-messaging-hosts"; do
  if [[ -f "$dir/tr.berkay.raf.json" ]]; then rm -f -- "$dir/tr.berkay.raf.json"; echo "Silindi / removed: $dir/tr.berkay.raf.json"; fi
done
for file in raf-host.sh ayar.json imzalar.json son-kayit.json; do
  rm -f -- "$HOME/.local/share/raf/$file"
done
echo "Raf host kayıtları kaldırıldı; sekme verileri korunur. / Host registrations removed; your tab data is kept."
