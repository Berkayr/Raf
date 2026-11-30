<p align="center">
  <img src="docs/assets/logo.svg" width="96" height="96" alt="Raf logo">
</p>

<h1 align="center">Raf</h1>

<p align="center">
  <strong>Put all your tabs on a shelf — in your browser, or as plain Markdown files on your own disk.</strong><br>
  A local-first tab manager for Chromium browsers and Firefox. No account, no server, no telemetry.
</p>

<p align="center">
  <a href="../../actions/workflows/tests.yml"><img src="../../actions/workflows/tests.yml/badge.svg" alt="Tests"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="MIT license"></a>
  <img src="https://img.shields.io/badge/browsers-Chromium%20%7C%20Firefox-5b5bd6" alt="Chromium and Firefox">
  <img src="https://img.shields.io/badge/telemetry-none-16a34a" alt="No telemetry">
  <img src="https://img.shields.io/badge/languages-7-d97706" alt="Seven languages">
</p>

<p align="center">
  <img src="docs/assets/promo/hero.png" alt="Your tabs, on a shelf. Save every open tab to plain Markdown files you own and reopen them anytime.">
</p>

## Install

Raf is not in the extension stores yet. Load the `extension/` folder from source (*Load unpacked*
in Chromium browsers, *Load Temporary Add-on* in Firefox 128+). The library is kept in the browser
and works right away.

### Optional: Markdown files on your disk

To store every group as a plain Markdown file, register the local helper (**Python 3.9+**):

| System | One command (run in the project folder) |
|---|---|
| Linux | `bash install-linux.sh --browser brave` &nbsp;(`brave-origin`, `chrome`, `chromium`, `edge`, `vivaldi`, `firefox`, `librewolf`) |
| macOS | `bash install-linux.sh --browser chrome` &nbsp;(same options; untested) |
| Windows | `./install-windows.ps1` &nbsp;(`-Browser chromium`, `firefox`, `librewolf` or `all`) |

Then change the storage in **Settings > Storage & sync** and approve the permission prompt.
Step-by-step setup, the health check and uninstalling: **[docs/INSTALL.md](docs/INSTALL.md)**.

How to use every feature: **[docs/USER-GUIDE.md](docs/USER-GUIDE.md)**.

## Why Raf

<p>
  <img src="docs/assets/promo/benefit-memory.svg" width="49%" alt="Free up your browser: saved tabs are closed, and reopened tabs start asleep">
  <img src="docs/assets/promo/benefit-focus.svg" width="49%" alt="Get back to your work: one click clears the tab bar">
  <img src="docs/assets/promo/benefit-files.svg" width="49%" alt="Your tabs are files you own: plain Markdown in your own folder">
  <img src="docs/assets/promo/benefit-themes.svg" width="49%" alt="Make it yours: light, dark, nine accent colours and your own background">
</p>

- **Your tabs can be files you own.** With the optional helper, every saved group is a readable
  Markdown file. Search it with `grep`, keep it in git, back it up, or sync it with
  [Syncthing](https://syncthing.net/). Without the helper, Chrome and Edge can
  sync Markdown files with a folder you choose (share it between computers with any file sync tool), and every browser can export to JSON.
- **Fewer open tabs.** One click saves the tabs of every window and closes them. Bring back one
  tab, a whole group or a selection later, as sleeping tabs that load only when you click them.
- **Find things again.** Folders, tags, colours, stars, notes and reminders; a search across
  titles, addresses and notes; a timeline; and a **Sites** view that lists every site you saved —
  for example every YouTube video, whichever group it is in.
- **Hard to lose data.** Writes are verified before they replace a file, every risky step makes a
  backup first, deleted groups go to a trash, optional snapshots record open windows, and the last
  save can be undone.
- **Make it yours.** Light, dark or system theme, nine accent colours or your own, and a tinted,
  coloured or picture background.

<p>
  <img src="docs/screenshots/sites.png" width="49%" alt="Sites view: every saved site with its tab count, across all groups">
  <img src="docs/screenshots/appearance.png" width="49%" alt="Appearance settings with a pink accent and background">
</p>

## Supported browsers

| Browser | Linux | Windows | macOS |
|---|---|---|---|
| Brave | ✅ used daily | ✅ used daily | untested |
| Brave Origin | ✅ used daily | untested | untested |
| Google Chrome / Chromium | ✅ automated checks | ✅ automated checks | untested |
| Microsoft Edge | untested | untested | untested |
| Vivaldi | untested | untested | untested |
| Firefox 128+ | ✅ automated checks, manual steps in [DEVELOPMENT.md](docs/DEVELOPMENT.md) | ✅ automated checks | untested |
| LibreWolf | ✅ automated checks | ✅ automated checks | untested |

Snap and Flatpak browsers are sandboxed and usually cannot start the helper. Safari is not supported.

## Privacy and security

Raf has no server, no account, no analytics, and no telemetry.

- **Consent first, snapshots off by default:** On first install, Raf shows a local onboarding screen before saving any tabs. Automatic window snapshots are off by default and only run if you turn them on. You can withdraw consent at any time in **Settings > Privacy**.
- **What Raf reads:** The URL, title, and tab group metadata of non-incognito tabs you choose to save (or windows you bind live or opt into snapshotting), plus Chromium's local favicon cache (`/_favicon/`) to display icons without network requests. Incognito windows are never saved or monitored.
- **Where data stays:** By default, inside your browser profile's local storage (IndexedDB and `chrome.storage`). If you switch to the optional local helper, data goes over the browser's native messaging channel only to the helper on your own computer, which writes Markdown files in the local folder you chose. Nothing is sent over the network.
- **Copying tabs for AI.** A saved group’s **Copy links → AI context** copies its name, tab titles and URLs. It removes URL fragments and common tracking parameters from addresses. Titles, paths and other query values can still reveal private details. **Open tabs → Copy tab list for AI** also includes window and group IDs, tab order, state and last-access times. It strips URL credentials and masks recognized secrets and some identifying text. Set **Settings → AI → Hide from AI** to omit domains from both copies. Review the clipboard text before sharing. An external AI service receives it only when you paste it there yourself.
- **Export, deletion, and uninstall:** Export groups, folders, and settings as JSON (or visible groups as HTML) at any time. In Browser storage mode, permanently erase all stored data via **Settings > Storage & sync > Delete all data**, and export before uninstalling if you want to keep your library. In Local helper mode, your Markdown files remain in your folder even if you uninstall the extension.
- **Optional permissions** are requested only when you use the feature: `nativeMessaging` (connecting the local file helper), `bookmarks` and `readingList` (imports), and `scripting` + `https://www.youtube.com/*` (saving the playback timestamp of a YouTube video).
- The optional helper uses only the Python standard library. The extension has no runtime dependencies and no build step, so what runs in your browser is the exact source code in this repository.

Full details: **[PRIVACY.md](PRIVACY.md)**. Found a security problem? See **[SECURITY.md](SECURITY.md)**.

When the local helper saves `settings.md`, it merges concurrent file edits with the settings Raf changed. If both sides change the same key, Raf keeps the external file in a `.conflict-<timestamp>` copy and Raf's requested version in a `settings.md.conflict-<timestamp>-…-raf` copy beside it. The external value takes precedence for that key, and AI approval stays enabled if either side requires it during the merge.

**Known Linux limit.** Raf checks the displaced settings file again after publishing. An editor holding the old file descriptor can still complete a write after the final read. If Raf has already removed the old filename, that write can be lost when the editor closes the file.

- **Known settings-save limit.** If an external writer writes malformed content to the active `settings.md` after Raf publishes it and before the save returns, there may be no recovery copy of what Raf just saved. Syncthing writes complete files using an atomic rename, so its writes do not create this partial-write scenario.

Raf rereads the active settings file before returning a save result, and edits to the active path after the save returns take effect in write order, with the last write winning.

## Gallery

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/library-dark.png">
  <img src="docs/screenshots/library-light.png" alt="The Raf library with saved groups, folders and the sidebar">
</picture>

<sub>Screenshots use a generated demo library (`tools/demo_library.py`), not real browsing data.</sub>

<p>
  <img src="docs/screenshots/custom-background.png" width="49%" alt="Library with a pink background">
  <img src="docs/screenshots/rtl-arabic.png" width="49%" alt="Library in Arabic, right-to-left">
</p>

## FAQ

**How is this different from OneTab?**
Both can keep tabs in the browser. Raf can also keep them in Markdown files that any program can
read, sync and back up, and it can import your OneTab export.

**Does Raf reduce memory use?**
Closed tabs use no memory, and tabs restored by Raf start asleep until you open them. How much
you save depends on the sites and the browser, so we do not quote a number.

**Can I use it on two computers?**
Yes. Sync the data folder (for example with Syncthing). If both computers change the same group,
Raf detects the conflict copy and lets you merge it tab by tab.

**Where is the file format described?**
In [docs/DATA-FORMAT.md](docs/DATA-FORMAT.md). It is the public interface of Raf: the
`raf/v2` group files, folder files and settings.

**Which languages are included?**
English, Türkçe, Español, Français, العربية (right-to-left), हिन्दी and 中文（简体）.
Translations other than English and Turkish have not been reviewed by native speakers yet —
corrections are welcome.

## Contributing

Bug reports, translations and pull requests are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md)
and [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) (tests, translations, manual Firefox checks).

## License

[MIT](LICENSE)
