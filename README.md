# Raf

[![Tests](../../actions/workflows/tests.yml/badge.svg)](../../actions/workflows/tests.yml)

**Raf** (Turkish for *shelf*) is a tab manager in the spirit of OneTab: one click puts all your open
tabs on a shelf and closes them. Unlike OneTab, Raf does **not** keep your tabs inside the browser
profile. Every saved group is a plain **Markdown file on your own disk**, written by a small Python
helper program. You can read, grep, back up or sync these files with any tool; Raf is designed to
work well with [Syncthing](https://syncthing.net/).

It runs in Chromium-based browsers (Brave, Google Chrome, Chromium) and in Firefox and LibreWolf.
It is used daily with a library of roughly 2,300 saved tabs.

> **Screenshots** — placeholders, to be added before publishing:
>
> | File | What it should show |
> |---|---|
> | `docs/screenshots/library.png` | The library page with a few groups, the sidebar and the summary panel |
> | `docs/screenshots/time-view.png` | The “By time” view with tabs grouped by week and month |
> | `docs/screenshots/rtl-arabic.png` | The library in Arabic (right-to-left layout) |
> | `docs/screenshots/settings.png` | The settings dialog (language, background opening) |
>
> <!-- ![Library](docs/screenshots/library.png) -->

## Features

- **Save tabs**: the toolbar button saves the tabs of all windows (pinned and internal pages are
  skipped) and closes them. Context-menu entries save a single tab, the tabs left/right of the
  current one, the selected tabs, a tab group or a link. Shortcuts: `Alt+Shift+J` saves the current
  window, `Alt+Shift+K` opens the library.
- **Undo** the last save: the groups go to the trash and the tabs are reopened.
- **Library page** (also usable in the side panel / sidebar): search with filters, folders, tags,
  colors, stars, archive, notes, reminders (“snooze”), statistics, a time-ordered view, a trash
  with per-tab restore, backups and restore points.
- **Opening tabs keeps you in Raf**: by default tabs opened from the library are created in the
  background, so the focus stays on Raf. Select several tabs (checkboxes) and/or whole groups and
  use **Open selected** to open them in one go, with one confirmation and one target window.
  Turn off *Open tabs in the background* in the settings to bring a clicked tab to the front.
- **Import** OneTab exports (`URL | Title` text), bookmarks and (Chromium only) the reading list.
- **Automatic snapshots** of all open windows every few minutes (configurable) as a safety net.
- **Syncthing-aware**: conflict copies are detected and can be merged tab by tab.
- **Seven UI languages**: English (default), Türkçe, 中文（简体）, हिन्दी, Español, Français and
  العربية (right-to-left). The browser language is used unless you choose one in the settings.
- **Optional AI workflow**: an AI assistant (or any script) can propose reorganisation *plans*
  (`raf.py duzen --plan plan.json`) that are validated, journaled and can be undone. Groups can be
  locked against AI changes. Nothing is sent anywhere by Raf itself.

## How it works

```
 Browser extension (MV3)  ──native messaging (stdin/stdout JSON)──▶  host/raf.py (Python 3.9+, stdlib only)
   library page, background                                           reads/writes Markdown files
                                                                      under your data folder ("veri kökü")
```

The extension never stores your tabs itself; it only keeps UI preferences (theme, language,
layout) in the browser’s extension storage. All tab data lives in the data folder.

## Installation

Requirements: Python **3.9 or newer** and one of Brave, Chrome, Chromium, Firefox (128+) or
LibreWolf. Keep the project folder where it is: the helper is started from it.

The steps are: **(1)** register the helper program for your browser, **(2)** load the extension,
**(3)** check the setup with the *doctor*.

### 1a. Windows

In PowerShell, in the project folder:

```powershell
./kur-windows.ps1 -VeriKoku "$env:USERPROFILE\Documents\Raf"                 # Brave and Chrome (default)
./kur-windows.ps1 -Tarayici firefox                                          # Firefox
./kur-windows.ps1 -Tarayici librewolf                                        # LibreWolf
./kur-windows.ps1 -Tarayici hepsi                                            # all of the above
./kur-windows.ps1 -WhatIf                                                    # preview, changes nothing
```

The script finds `python.exe` (or pass `-Python C:\path\to\python.exe`) and writes
`raf-host.bat`, `ayar.json` (configuration) and the host manifests to `%LOCALAPPDATA%\Raf\`. It
registers the helper under `HKCU\Software\…\NativeMessagingHosts\tr.berkay.raf` for the chosen
browsers. `%LOCALAPPDATA%\Raf` must **not** be synced. Running it again for another browser keeps
the existing configuration; the data folder only changes when you pass `-VeriKoku`.
To remove the registrations (your tab data is kept): `./kaldir-windows.ps1` (`-WhatIf` to preview).

### 1b. Linux

```bash
bash kur-linux.sh --tarayici brave --veri-koku "$HOME/Documents/Raf"   # brave | chrome | chromium | firefox | librewolf
bash kur-linux.sh --tarayici firefox                                     # add another browser later
```

`ayar.json` and `raf-host.sh` go to `~/.local/share/raf/`. The host manifest goes to the browser’s
`NativeMessagingHosts/` folder (Chromium family) or to `~/.mozilla/native-messaging-hosts/`
(Firefox) / `~/.librewolf/native-messaging-hosts/` (LibreWolf). Options: `--python PATH`,
`--tarayici-dizini DIR` (a non-default browser profile root) and `--manifest-dizini DIR` (put the
manifest exactly here). To remove the registrations (tab data is kept): `bash kaldir-linux.sh`.

Snap and Flatpak browsers run sandboxed and may not be able to start the helper; this setup is
not tested. Native packages from your distribution or the vendor work.

### 2. Load the extension

**Brave / Chrome / Chromium**: open `brave://extensions` (or `chrome://extensions`), enable
*Developer mode*, choose *Load unpacked* and select the `extension/` folder. The extension id must
be `cmaeobgbijmgkiplaoleppfheiggdkmn` (it is fixed by the `key` in `manifest.json`).

**Firefox / LibreWolf**: open `about:debugging#/runtime/this-firefox`, choose *Load Temporary
Add-on…* and select `extension/manifest.json`. A temporary add-on is removed when the browser
restarts. For a permanent installation Firefox requires a signed add-on: either sign it as an
*unlisted* add-on on addons.mozilla.org (`npx web-ext sign --channel unlisted`), or—in LibreWolf,
Firefox ESR, Developer Edition or Nightly—set `xpinstall.signatures.required` to `false` in
`about:config` and install the package built with `npx web-ext build --source-dir extension`.
The add-on id is `raf@raf.local`.

### 3. Check the setup

```bash
python host/raf.py --config ~/.local/share/raf/ayar.json --doktor          # Linux
python host\raf.py --config "%LOCALAPPDATA%\Raf\ayar.json" --doktor        # Windows
```

The doctor checks that the data folder is writable, that the manifests match the extension ids
(`manifest_uyumlu`, `firefox_manifest_uyumlu`), lists where the helper is registered
(`host_kayitlari`) and reports unreadable group files and Syncthing conflicts. To try Raf without
touching your real tabs, install with a separate data folder first.

## Using Raf

- Toolbar button: save all windows. Right-click the button: open the library or the side panel.
- In the library, the title of a group folds/unfolds its tabs; **Open all** opens the group.
  A click on a tab opens it (in the background by default) and removes it from the list, like
  OneTab; Ctrl/⌘-click or middle-click opens it and keeps it; locked groups always keep their tabs.
- `Ctrl+K` / `⌘K` opens the command palette, `/` focuses the search, `site:example.com` filters by
  site in the time view.
- **Settings → Language** switches the UI language for this browser.

## Data format

Everything lives in the data folder. Field and folder names are Turkish; they are part of the
format and are **not** translated, so existing libraries keep working.

```
<data folder>/
├── gruplar/<ULID>--<slug>.md     one Markdown file per saved group (the important part)
├── klasorler/<ULID>.md           folders (JSON despite the extension)
├── ayarlar.md                    settings (JSON despite the extension)
├── trash/YYYY-MM/                deleted groups + .trash.json markers (emptied after 30 days by default)
├── autosave/YYYY-MM/             automatic snapshots of open windows
├── yedek/YYYY-MM/*.zip           backups (daily and before risky operations; older than 30 days: one per month)
├── yedek/indeks.json …           caches that can be deleted at any time
├── conflicts/                    resolved Syncthing conflict copies
├── duzen-gunlugu/                journals of applied plans (used for undo)
└── oneriler/                     plans waiting for approval
```

A group file:

```markdown
---
schema: "raf/v1"
id: "01M6ADGEHY81FVPC4GBM6X762W"
ad: "Rust async"
olusturma: "2026-11-01T02:02:41+00:00"
revizyon: 1
etiketler: ["rust"]
renk: "blue"
… more fields …
---

# Rust async

- [Async book](<https://rust-lang.github.io/async-book/>) <!-- id=01M6ADGEHZ9VRTK9XM2T7FCKC9 not="read chapter 3" etiketler=rust,async -->
  - meta: {"eklendi":"2026-11-01T02:02:41+00:00","acilma_sayisi":0}
- [Tokio \[tutorial\]](<https://tokio.rs/tokio/tutorial>) <!-- id=01M6ADGEHZ9VRTK9XM2T7FCKCA -->
```

- **Header**: between `---` lines, one `key: value` per line; every value is JSON. `schema` must be
  `raf/v1`; files with another schema are refused rather than misread. Unknown keys are kept.
- **Tabs**: each tab is one Markdown link line `- [title](<url>)`. `[`, `]` and `\` in titles are
  escaped with `\`. The HTML comment holds the tab id and short fields (`not` as a JSON string,
  `etiketler` comma-separated, other values URL-encoded). An optional indented `- meta:` line
  holds a JSON object with the remaining fields.
- **Ids** are 26-character ULIDs (time-ordered). Text outside the tab lines is preserved.
- Every write goes to a temporary file, is fsynced, read back and verified before it replaces the
  original; a write that would lose a tab line is refused.

Main fields (group header / tab):

| Field | Meaning |
|---|---|
| `ad` | name |
| `olusturma`, `guncelleme`, `revizyon` | created, updated, revision counter (used for conflict detection) |
| `klasor` | folder id |
| `yildiz`, `kilit`, `arsiv` | starred, locked, archived |
| `etiketler`, `renk`, `onem`, `not` | tags, color, importance 1–5, note |
| `ad_kaynak` | where the name came from: `kullanici` (user), `otomatik` (automatic), `ai` |
| `ai_kilit` | AI plans may not change this group |
| `eklendi` (tab) | when the tab was saved (empty for imports without a date) |
| `ice_aktarma`, `kaynak_sira` (tab) | import time and original position in the imported list |
| `son_acilis`, `acilma_sayisi` (tab) | last opened from Raf, how many times |
| `ozgun_adres` (tab) | original address before tracking parameters were removed |
| `sekme_grubu` (tab) | browser tab group (name, color, collapsed) the tab came from |

`ayar.json` (next to the helper, not synced) contains `veri_koku` (data folder), the extension ids,
the manifest paths and optionally `dil` (language of messages written by the helper and of its
command-line output; the extension sends its UI language with each request).

### Syncing with Syncthing

Sync the data folder, not `%LOCALAPPDATA%\Raf` or `~/.local/share/raf`. If two devices change the
same group, Syncthing keeps a `*.sync-conflict-*` copy; Raf shows a notice and lets you keep either
side, keep both or merge the two by tab id. `.raf.lock` and `.raf-*` temporary files can be ignored
in Syncthing.

## Privacy

Raf has no server, no account, no analytics and no telemetry.

- Your saved tabs, notes and settings stay in files on your own computer (and wherever *you* sync
  them). The extension does not send them anywhere; the only connection it makes is to the local
  helper program over the browser’s native messaging channel.
- Favicons are taken from the browser’s local favicon cache (Chromium); Raf does not download
  icons. On Firefox no icons are shown for this reason.
- Optional permissions are requested only when you use the feature: bookmarks/reading list for
  imports, and access to `youtube.com` to store the playback position of YouTube tabs.
- The Firefox manifest declares that no data is collected (`data_collection_permissions: none`).

## Languages

UI texts live in `extension/_locales/<lang>/messages.json` (standard `chrome.i18n` format) and the
helper’s messages in `host/locales/<lang>.json`. To add a language, copy `en`, translate, add the
code to `LOCALES` in `extension/i18n.js` and `host/mesajlar.py`, and run the tests: they check that
every key and placeholder exists in every language. The non-English translations were written
without native-speaker review; corrections are welcome.

## Development

No build step and no runtime dependencies. Tests:

```bash
python -m unittest discover -s testler -t . -v     # host, catalogs, installers (Python 3.9+)
cd extension && npm test                            # extension logic (Node 20+; no packages needed)
npx web-ext lint --source-dir extension --ignore-files "*.test.js" locale-setup.mjs package.json
```

GitHub Actions runs the Python and JavaScript tests on Ubuntu and Windows and lints the Firefox
manifest. `testler/perf.py` is a benchmark with a generated 10,000-tab library.

Legacy command: `raf.py sira-gocu --dosya <source>-sira.json [--kuru]` was a one-off migration
that wrote original OneTab positions (`kaynak_sira`) onto already imported tabs. It is kept for
old libraries; new imports record these positions automatically.

### Verifying Firefox / LibreWolf by hand

Automated checks cover the manifest (web-ext lint), the Firefox code paths (mocked `browser`
API), the installers and the helper started with Firefox’s launch arguments. A real Firefox could
not be run in CI. To verify on a machine:

1. Install the helper: `bash kur-linux.sh --tarayici firefox` or `./kur-windows.ps1 -Tarayici firefox`.
2. Run the doctor: `firefox_manifest_uyumlu` must be `true` and `host_kayitlari.Firefox` must point
   to the manifest (Windows: `HKCU\Software\Mozilla\NativeMessagingHosts\tr.berkay.raf`).
3. Load `extension/manifest.json` in `about:debugging`. *Inspect* the add-on: the console of the
   background page must have no errors.
4. Open a few web pages and click the Raf toolbar button: the pages close and a new file appears in
   `<data folder>/gruplar/`. If you see “Native application not found”, check step 2 and the
   Browser Console (`Ctrl+Shift+J`).
5. Open the library (right-click the button → *Open Raf library*; *Open in side panel* opens the
   sidebar). Click a saved tab: it opens in the background and Raf stays focused. Select two tabs
   and a group, click *Open selected*: all open, without switching tabs.
6. Settings → Language → العربية: the page switches to right-to-left.
7. LibreWolf: repeat with `--tarayici librewolf` / `-Tarayici librewolf`.

## Open decisions before publishing

- **Native host name `tr.berkay.raf` and the extension `key`/id** are kept for now because
  existing installations depend on them. Changing them later means re-registering the helper and
  reloading the extension (Chromium keeps the data; the files are not affected). A neutral name
  (e.g. `org.raf.host`) is easier before the first public release than after.
- **Publishing the manifest `key`** pins the Chromium extension id for everyone who loads the
  unpacked folder. That is convenient (the helper manifest can list one id) but it also means
  anyone can build an extension with the same id. Alternative: remove `key`, let each user get
  their own id and have the installer ask for it.
- **Firefox add-on id `raf@raf.local`** is new; changing it after users install would break their
  helper registration.
- **License**: no license file has been chosen yet; without one the code is not open source.
- The git history contains the original commit with personal notes in comments; consider
  squashing the history before making the repository public.
