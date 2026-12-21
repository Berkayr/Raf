# Installing Raf

Requirements: Python **3.9 or newer** for the optional helper, and one of Brave, Chrome, Chromium, Edge, Vivaldi, Firefox (128+)
or LibreWolf. Keep the project folder where it is: the helper is started from it.

Raf works without the helper: load the extension (step 2) and the library is kept in the browser.
To store groups as Markdown files, also **(1)** register the helper program for your browser and
**(3)** check the setup with the *doctor*.

## 1a. Windows

In PowerShell, in the project folder:

```powershell
./install-windows.ps1 -DataRoot "$env:USERPROFILE\Documents\Raf"                 # Brave, Chrome and Edge (default)
./install-windows.ps1 -Browser firefox                                          # Firefox
./install-windows.ps1 -Browser librewolf                                        # LibreWolf
./install-windows.ps1 -Browser all                                            # all of the above
./install-windows.ps1 -WhatIf                                                    # preview, changes nothing
```

The script finds `python.exe` (or pass `-Python C:\path\to\python.exe`) and writes
`raf-host.bat`, `config.json` (configuration) and the host manifests to `%LOCALAPPDATA%\Raf\`. It
registers the helper under `HKCU\Software\…\NativeMessagingHosts\raf_host` for the chosen
browsers. `%LOCALAPPDATA%\Raf` must **not** be synced. Running it again for another browser keeps
the existing configuration; the data folder only changes when you pass `-DataRoot`.
To remove the registrations (your tab data is kept): `./uninstall-windows.ps1` (`-WhatIf` to preview).

## 1b. Linux and macOS

```bash
bash install-linux.sh --browser brave --data-root "$HOME/Documents/Raf"   # brave | brave-origin | chrome | chromium | edge | vivaldi | firefox | librewolf
bash install-linux.sh --browser firefox                                     # add another browser later
```

`config.json` and `raf-host.sh` go to `~/.local/share/raf/`. The host manifest goes to the browser’s
`NativeMessagingHosts/` folder (Chromium family, including Brave Origin) or to `~/.mozilla/native-messaging-hosts/`
(Firefox) / `~/.librewolf/native-messaging-hosts/` (LibreWolf). Options: `--python PATH`,
`--browser-directory DIR` (a non-default browser profile root) and `--manifest-directory DIR` (put the
manifest exactly here). To remove the registrations (tab data is kept): `bash uninstall-linux.sh`.
For custom directories it removes the last one used for each browser family; delete `raf_host.json`
yourself from any earlier ones.

On macOS the same script writes the manifest under `~/Library/Application Support/<browser>/NativeMessagingHosts/`
(macOS support is untested; reports are welcome).

Snap and Flatpak browsers run sandboxed and may not be able to start the helper; this setup is
not tested. Native packages from your distribution or the vendor work.

## 2. Load the extension

**Brave / Chrome / Chromium / Edge / Vivaldi**: open `brave://extensions` (or `chrome://extensions`, `edge://extensions`, `vivaldi:extensions`), enable
*Developer mode*, choose *Load unpacked* and select the `extension/` folder. The extension id is
`cmaeobgbijmgkiplaoleppfheiggdkmn` (it is fixed by the `key` in `manifest.json`). The helper also
accepts the Chrome Web Store install (`ebaomeoikfoobbmoehibkippljgjieni`) and the Microsoft Edge
Add-ons install (`hhbnalmljdcanahnhdmacgkjngkebkpa`), so you can
install Raf from the [Chrome Web Store](https://chromewebstore.google.com/detail/ebaomeoikfoobbmoehibkippljgjieni)
or [Edge Add-ons](https://microsoftedge.microsoft.com/addons/detail/hhbnalmljdcanahnhdmacgkjngkebkpa) instead.

**Firefox / LibreWolf**: open `about:debugging#/runtime/this-firefox`, choose *Load Temporary
Add-on…* and select `extension/manifest.json`. A temporary add-on is removed when the browser
restarts. For a permanent installation, install Raf from [Firefox Add-ons](https://addons.mozilla.org/firefox/addon/raf-tab-shelf/). To run your
own build permanently, Firefox requires a signed add-on: either sign it as an
*unlisted* add-on on addons.mozilla.org (`npx web-ext sign --channel unlisted`), or—in LibreWolf,
Firefox ESR, Developer Edition or Nightly—set `xpinstall.signatures.required` to `false` in
`about:config` and install the package built with `npx web-ext build --source-dir extension`.
The add-on id is `raf@raf.local`.

## 3. Check the setup

```bash
python host/raf.py --config ~/.local/share/raf/config.json --doctor          # Linux
python host\raf.py --config "%LOCALAPPDATA%\Raf\config.json" --doctor        # Windows
```

The doctor checks that the data folder is writable, that the manifests match the extension ids
(`manifest_matches`, `firefox_manifest_matches`), lists where the helper is registered
(`host_locations`) and reports unreadable group files and Syncthing conflicts. To try Raf without
touching your real tabs, install with a separate data folder first.

## Migrating v1 data

The host automatically upgrades v1
layouts using a verified full ZIP backup and a verified sibling tree. Original files remain under
`backups/v1-<timestamp>/`. Preview with `python3 host/raf.py --config /path/to/config.json migrate
--dry-run`; run the same command without `--dry-run` to migrate explicitly. A second run does
nothing unless v1 data has arrived again. Failures retain the original active tree.

## Syncing with Syncthing

Sync the data folder, not `%LOCALAPPDATA%\Raf` or `~/.local/share/raf`. If two devices change the
same group, Syncthing keeps a `*.sync-conflict-*` copy; Raf shows a notice and lets you keep either
side, keep both or merge the two by tab id.

Add these lines to `.stignore` at the root of the synced Raf data folder on each device:

```text
/backups
/.raf.lock
.raf-*
*.tmp
```

Backups stay local, so each device keeps its own recovery history without transferring ZIP archives
or backup indexes. Ignoring lock and temporary files keeps local coordination and in-progress writes
out of sync. Raf excludes Syncthing's `.stversions` and `.stfolder` from new backup archives.
