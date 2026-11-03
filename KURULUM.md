# Raf kurulumu

Python 3.9+ ve şu tarayıcılardan biri gerekir: Brave, Google Chrome, Chromium, Firefox (128+) veya LibreWolf. Proje klasörünü kalıcı yerinde tutun; yerel yardımcı program (native host) bu klasörden çalışır. İngilizce ayrıntılı belge: [README.md](README.md).

## Windows

PowerShell'de proje klasöründen `./kur-windows.ps1 -VeriKoku "$env:USERPROFILE\Documents\Raf"` çalıştırın. Betik Python'un tam yolunu bulur ve `%LOCALAPPDATA%\Raf\raf-host.bat` içine yazar; bulamazsa `-Python 'C:\...\python.exe'` verin. `ayar.json` ve host manifestleri de `%LOCALAPPDATA%\Raf\` altına yazılır. Bu dizin Syncthing ile senkronlanmamalıdır.

Tarayıcı `-Tarayici` ile seçilir:

- `chromium` (varsayılan): Brave ve Google Chrome kayıt anahtarları (`tr.berkay.raf.json`).
- `firefox`: `HKCU\Software\Mozilla\NativeMessagingHosts` anahtarı (`tr.berkay.raf.firefox.json`).
- `librewolf`: Mozilla ve LibreWolf anahtarları.
- `hepsi`: tümü.

Betik farklı tarayıcılar için tekrar çalıştırılabilir; `ayar.json` birleştirilir ve veri kökü yalnız `-VeriKoku` verilirse değişir. Önizleme için `./kur-windows.ps1 -WhatIf` kullanın. Kaldırma betiği `./kaldir-windows.ps1` tüm kayıt anahtarlarını ve host kurulum dosyalarını siler, sekme verilerini korur; `-WhatIf` ile önizlenebilir.

## Linux

`bash kur-linux.sh --tarayici brave --veri-koku "$HOME/Documents/Raf"` çalıştırın. `--tarayici` değeri `brave`, `chrome`, `chromium`, `firefox` veya `librewolf` olabilir. `ayar.json` ve `raf-host.sh`, `~/.local/share/raf/` altına yazılır; manifest Chromium ailesinde tarayıcının `NativeMessagingHosts/` dizinine, Firefox'ta `~/.mozilla/native-messaging-hosts/`, LibreWolf'ta `~/.librewolf/native-messaging-hosts/` dizinine yazılır. Farklı profil dizini için `--tarayici-dizini`, manifesti tam olarak belirli bir dizine koymak için `--manifest-dizini`, Python konumu için `--python` kullanılabilir. Betik başka tarayıcılar için tekrar çalıştırılabilir; veri kökü yalnız `--veri-koku` verilirse değişir. Kaldırma: `bash kaldir-linux.sh` (sekme verileri korunur). Snap/Flatpak ile kurulan tarayıcılar korumalı alanda çalıştığı için yardımcıyı başlatamayabilir; bu kurulum denenmedi.

## Eklentiyi yükleme

**Brave / Chrome / Chromium:** `brave://extensions` (veya `chrome://extensions`) açın, **Geliştirici modu**nu etkinleştirin, **Paketlenmemiş öğe yükle** ile `extension/` klasörünü seçin. Eklenti kimliği `cmaeobgbijmgkiplaoleppfheiggdkmn` olmalıdır.

**Firefox / LibreWolf:** `about:debugging#/runtime/this-firefox` açın, **Geçici Eklenti Yükle…** ile `extension/manifest.json` dosyasını seçin. Geçici eklenti tarayıcı kapanınca kalkar. Kalıcı kurulum için eklentinin imzalanması (addons.mozilla.org'da "unlisted") ya da LibreWolf / Firefox ESR / Developer Edition / Nightly'de `about:config` içinde `xpinstall.signatures.required` değerinin `false` yapılıp `npx web-ext build --source-dir extension` ile üretilen paketin kurulması gerekir. Eklenti kimliği `raf@raf.local`'dir.

Ardından kurulum dizinindeki `ayar.json` yolunu vererek `python host/raf.py --config <ayar.json tam yolu> --doktor` komutunu çalıştırın. Chromium için `manifest_uyumlu`, Firefox/LibreWolf için `firefox_manifest_uyumlu` değeri `true` olmalı; `host_kayitlari` yardımcının hangi tarayıcılar için kayıtlı olduğunu gösterir. Testten önce gerçek sekmelerle deneme yapmak istemiyorsanız ayrı bir veri kökü verin.

## Kullanım

Araç çubuğu simgesine tıklama, sabitlenmişler hariç tüm pencerelerdeki açılabilir sekmeleri kaydeder ve Raf kütüphanesini açık bırakır. Kütüphane simgeye sağ tık menüsünden, yan panel menüsünden (Firefox'ta kenar çubuğu) veya `Alt+Shift+K` ile açılır. Bu kısayolu `brave://extensions/shortcuts` sayfasından değiştirebilirsiniz. Pencereyi kaydetme kısayolu `Alt+Shift+J`'dir.

Kütüphaneden açılan sekmeler varsayılan olarak **arka planda** açılır; odak Raf'ta kalır. Sekmelerin yanındaki kutularla birden çok sekme ve/veya grup seçip **Seçilileri aç** ile tek onayla açabilirsiniz. Tıklanan sekmenin öne gelmesini istiyorsanız Ayarlar'da *Sekmeleri arka planda aç* seçeneğini kapatın.

Arayüz dili tarayıcı dilini izler (İngilizce, Türkçe, Çince, Hintçe, İspanyolca, Fransızca, Arapça); Ayarlar → **Dil** ile değiştirilebilir. Yardımcı programın komut satırı çıktısının dili `ayar.json` içindeki `"dil": "tr"` alanı, `RAF_DIL` ortam değişkeni veya `--dil tr` seçeneğiyle ayarlanır (varsayılan İngilizce).

Eklenti kendi sakladığı sekme verisini tarayıcı profilinde tutmaz; `chrome.storage` tema, dil, görünüm ve canlı koleksiyon oturumu için kullanılır. Kullanıcı ayarları veri kökündeki `ayarlar.md` dosyasındadır; değişim imzaları ve son kayıt geri alma işaretçisi kurulum dizinindeki `imzalar.json` ve `son-kayit.json` dosyalarındadır.

## Testler

```bash
python -m unittest discover -s testler -t . -v
cd extension && npm test
```
