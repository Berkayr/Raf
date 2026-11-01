# Raf kurulumu

Python 3.9+ ve Brave gerekir. Proje klasörünü kalıcı yerinde tutun; native host bu klasörden çalışır.

## Windows

PowerShell'de proje klasöründen `./kur-windows.ps1 -VeriKoku 'C:\Users\User\Documents\Raf'` çalıştırın. Betik Python'un tam yolunu bulur ve `%LOCALAPPDATA%\Raf\raf-host.bat` içine yazar; bulamazsa `-Python 'C:\...\python.exe'` verin. `ayar.json` ve `tr.berkay.raf.json` da `%LOCALAPPDATA%\Raf\` altına yazılır. Bu dizin Syncthing ile senkronlanmamalıdır. Betik kullanıcıya ait Brave ve Google Chrome Native Messaging Host kayıt anahtarlarını yazar; doktor ikisini de raporlar. Önizleme için `./kur-windows.ps1 -WhatIf` kullanın. Kaldırma betiği `./kaldir-windows.ps1` iki kayıt anahtarını ve host kurulum dosyalarını siler, sekme verilerini korur; `-WhatIf` ile önizlenebilir.

## Linux / Brave Origin

`bash kur-linux.sh --tarayici brave --veri-koku "$HOME/Documents/Raf"` çalıştırın. `ayar.json` ve `raf-host.sh`, `~/.local/share/raf/` altına; manifest, tarayıcının `NativeMessagingHosts/` dizinine yazılır. `--tarayici chrome` veya `--tarayici chromium` ile ilgili dizine kurabilirsiniz. Brave Origin farklı profil dizini kullanıyorsa `--tarayici-dizini` değerini verin. Python konumu için `--python` kullanılabilir. Doktor Brave, Chrome ve Chromium manifest konumlarının hangisinin mevcut olduğunu raporlar.

## Eklentiyi yükleme

Brave'de `brave://extensions` açın, **Geliştirici modu**nu etkinleştirin, **Paketlenmemiş öğe yükle** ile `extension/` klasörünü seçin. Eklenti kimliği `cmaeobgbijmgkiplaoleppfheiggdkmn` olmalıdır. Ardından kurulum dizinindeki `ayar.json` yolunu vererek `python host/raf.py --config <ayar.json tam yolu> --doktor` komutunu çalıştırın. Testten önce gerçek sekmelerle deneme yapmak istemiyorsanız ayrı bir veri kökü verin.

Araç çubuğu simgesine tıklama, sabitlenmişler hariç tüm pencerelerdeki açılabilir sekmeleri kaydeder ve Raf kütüphanesini açık bırakır. Kütüphane simgeye sağ tık menüsünden, yan panel menüsünden veya `Alt+Shift+K` ile açılır. Bu kısayolu `brave://extensions/shortcuts` sayfasından değiştirebilirsiniz. Pencereyi kaydetme kısayolu `Alt+Shift+J`'dir. Eklenti kendi sakladığı sekme verisini Brave profilinde tutmaz; `chrome.storage` tema ve canlı koleksiyon oturumu için kullanılır. Kullanıcı ayarları veri kökündeki `ayarlar.md` dosyasındadır; değişim imzaları ve son kayıt geri alma işaretçisi kurulum dizinindeki `imzalar.json` ve `son-kayit.json` dosyalarındadır.
