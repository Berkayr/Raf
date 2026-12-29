<p align="center">
  <img src="docs/assets/logo.svg" width="96" height="96" alt="Raf logo">
</p>

<h1 align="center">Raf</h1>

<p align="center">
  <strong>Save your tabs in one click and find them again in seconds.</strong><br>
  A local-first tab manager for Chromium browsers and Firefox. No account, no server, no telemetry.
</p>

<p align="center">
  <a href="https://chromewebstore.google.com/detail/ebaomeoikfoobbmoehibkippljgjieni"><img src="https://img.shields.io/chrome-web-store/v/ebaomeoikfoobbmoehibkippljgjieni?style=for-the-badge&logo=googlechrome&logoColor=white&label=Chrome%20Web%20Store&color=4285F4" alt="Get Raf on the Chrome Web Store"></a>
  <a href="https://addons.mozilla.org/firefox/addon/raf-tab-shelf/"><img src="https://img.shields.io/amo/v/raf-tab-shelf?style=for-the-badge&logo=firefoxbrowser&logoColor=white&label=Firefox%20Add--ons&color=FF7139" alt="Get Raf on Firefox Add-ons"></a>
  <a href="https://microsoftedge.microsoft.com/addons/detail/hhbnalmljdcanahnhdmacgkjngkebkpa"><img src="https://img.shields.io/badge/Edge%20Add--ons-get%20it-0078D7?style=for-the-badge&logo=microsoftedge&logoColor=white" alt="Get Raf on Microsoft Edge Add-ons"></a>
</p>

<p align="center">
  <a href="../../actions/workflows/tests.yml"><img src="../../actions/workflows/tests.yml/badge.svg" alt="Tests"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="MIT license"></a>
  <img src="https://img.shields.io/badge/browsers-Chromium%20%7C%20Firefox-5b5bd6" alt="Chromium and Firefox">
  <img src="https://img.shields.io/badge/telemetry-none-16a34a" alt="No telemetry">
  <img src="https://img.shields.io/badge/languages-18-d97706" alt="Eighteen languages">
</p>

<p align="center">
  <a href="https://youtu.be/oFbXh-52SfY"><img src="docs/assets/promo/demo.gif" width="960" alt="Demo: one click saves every open tab into a group on the shelf, search finds them again and they come back asleep"></a>
</p>

<p align="center"><a href="https://berkayr.github.io/Raf/">Website</a> · <a href="https://youtu.be/oFbXh-52SfY">Demo with sound</a> · <a href="../../releases/latest">Download</a></p>

## Install

- **Chrome, Brave, Vivaldi, Opera and other Chromium browsers:** install Raf from the
  [Chrome Web Store](https://chromewebstore.google.com/detail/ebaomeoikfoobbmoehibkippljgjieni).
- **Microsoft Edge:** install Raf from [Edge Add-ons](https://microsoftedge.microsoft.com/addons/detail/hhbnalmljdcanahnhdmacgkjngkebkpa).
- **Firefox 128+:** install Raf from [Firefox Add-ons](https://addons.mozilla.org/firefox/addon/raf-tab-shelf/).
- **Download:** every [release](../../releases/latest) has `raf-chrome-<version>.zip` and
  `raf-firefox-<version>.zip`. Unzip and load the folder as below.
- **From source:** load the `extension/` folder (*Load unpacked* in Chromium browsers, *Load
  Temporary Add-on* in Firefox). See [docs/INSTALL.md](docs/INSTALL.md).

The library is kept in the browser and works right away.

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
  Tabs pinned before the save are skipped, and tabs pinned while it is running stay open. Turn on **Settings → General → Include pinned tabs when saving** to save them too (they are remembered as pinned and stay open).
  Set **Settings → General → Duplicates** to **Skip** to close tabs that are already in the library without a second copy.
  **Open tabs** shows the total across normal browser windows and warns above 30 tabs by default.
  Change the threshold or disable the warning in **Settings → General → Open tab warning threshold (0 = off)**. Library exports include this setting.
  The close button checks the displayed page address before closing an open tab.
  In **Open tabs → Clean up**, review exact duplicates and blank tabs across all windows in one step.
  Select **Agent tabs** in the regular **Open tabs** list to show only tabs marked **Agent**. **Close agent tabs** skips tabs that are loading.
  Use **Undo last save** to reopen the addressed agent tabs closed in that action across all windows.
  Use the pencil beside an open tab to write why you kept it, or approve a note from an AI plan. Raf shows the note when you reopen the same address, even after restarting the browser. Search the note text or choose **With notes** to find those tabs. Clear the note and click **Save** to remove it from that address.
  Open tab notes are stored in the browser and are not included in library backups or **Export library**.
- **Find things again.** Folders, tags, colours, stars, notes and reminders; a search across
  titles, addresses and notes; a timeline; and a **Sites** view that lists every site you saved —
  for example every YouTube video, whichever group it is in.
  In **All → By time → Search filters**, choose **Duplicate addresses** to find saved copies of the same address.
  Choose **More → Commands** to jump to a saved group by name or folder.
  Drag a saved tab onto another group to move it, or hold Ctrl while dropping to make an independently editable copy.
  Drag a link from a web page onto a group to add it.
  Tabs you opened from another tab stay indented below it; fold them, or open just that branch.
  **⋯ → Open in new window** puts a group back on the screen, in the place and size its window had.
  Select many tabs with Shift+click to open, move or trash them together. **Undo** puts removed tabs back in their places.
  **Merge** keeps each saved copy independently editable, even when a source group was restored from **Trash**.
  When a group changes during an edit, Raf saves your changes alongside updates to other fields. If someone changed the field you edited, Raf keeps your draft in the editor and shows a conflict message.
  If a saved tab has already moved out of its group, removing its old row refreshes the list and keeps the remaining tabs.
  Use **Snooze** again to postpone a saved tab or group reminder, even if the previous alarm has already been queued.
- **Hard to lose data.** Writes are verified before they replace a file, every risky step makes a
  backup first, and **Trash** lets you restore a whole group or one tab at a time. Extra Markdown
  comes back with the group or its last tab. Optional snapshots record open windows, and the last
  save can be undone.
- **Make it yours.** Light, dark or system theme, nine accent colours or your own, and a tinted,
  coloured or picture background. Controls update immediately when you switch themes, and
  selected navigation labels use the theme's text colour on a tinted highlight.

<p>
  <img src="docs/screenshots/sites.png" width="49%" alt="Sites view: every saved site with its tab count, across all groups">
  <img src="docs/screenshots/appearance.png" width="49%" alt="Appearance settings with a pink accent and background">
</p>

## How Raf compares

| | Raf | OneTab | Session Buddy | Tab Session Manager |
|---|---|---|---|---|
| Public source code | ✅ MIT | ❌ | ❌ | ✅ MPL-2.0 |
| No account needed | ✅ | ✅ | ✅ | ✅ |
| Chromium browsers and Firefox | ✅ | ✅ | Chromium only | ✅ |
| Saved tabs as plain Markdown files on your disk | ✅ (optional helper) | ❌ | ❌ | ❌ |

Checked in December 2026 from each project's website and repository. If something here is out of date,
[open an issue](../../issues).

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

Snap and Flatpak browsers are sandboxed and usually cannot start the helper.
Safari is not supported: Raf has never been run in it. What is prepared so far is listed in [DEVELOPMENT.md](docs/DEVELOPMENT.md#preparing-for-safari).

## Privacy and security

Raf has no server, no account, no analytics, and no telemetry.

- **Consent first, snapshots off by default:** On first install, Raf explains what it saves locally. Select **Save open tabs** to consent and save in one step. Automatic window snapshots are off by default and can be turned on in **Settings > Privacy**. You can withdraw consent at any time in **Settings > Privacy**.
- **What Raf reads:** The URL, title, and tab group metadata of non-incognito tabs you choose to save (or windows you bind live or opt into snapshotting), plus Chromium's local favicon cache (`/_favicon/`) to display icons without network requests. Incognito windows are never saved or monitored.
- **Where data stays:** By default, inside your browser profile's local storage (IndexedDB and `chrome.storage`). If you switch to the optional local helper, data goes over the browser's native messaging channel only to the helper on your own computer, which writes Markdown files in the local folder you chose. Nothing is sent over the network.
- **Copying tabs for AI.** A saved group’s **Copy links → AI context** copies its name, tab titles and URLs. It removes URL fragments and common tracking parameters from addresses. Titles, paths and other query values can still reveal private details. **Open tabs → Copy tab list for AI** also includes window and group IDs, tab order, state and last-access times. It strips URL credentials and masks recognized secrets and some identifying text. Set **Settings → AI → Hide from AI** to omit domains from both copies. Review the clipboard text before sharing. An external AI service receives it only when you paste it there yourself.
- **Local AI agents (off by default).** With the helper, **Settings → AI → Let local AI agents suggest changes to open tabs** lets programs on your computer read the same masked list and suggest changes. You approve every plan. A connected agent may send the list to its own AI provider. [Set it up](docs/USER-GUIDE.md#let-a-local-agent-suggest-changes-to-open-tabs).
- **Export, deletion, and uninstall:** Export groups, folders, and settings as JSON (or visible groups as HTML) at any time. In Browser storage mode, permanently erase all stored data via **Settings > Storage & sync > Delete all data**, and export before uninstalling if you want to keep your library. In Local helper mode, your Markdown files remain in your folder even if you uninstall the extension.
- **Optional permissions** are requested only when you use the feature: `nativeMessaging` (connecting the local file helper), `bookmarks` and `readingList` (imports), and `scripting` + `https://www.youtube.com/*` (saving the playback timestamp of a YouTube video), and `downloads` (only for **Settings → Backups → Also save to a folder** in browsers that cannot write to a chosen folder, such as Firefox: a daily backup goes to `Downloads/Raf`), and `sessions` (only for **Settings → AI → Close obvious junk automatically**: Undo reopens a closed tab with its history).
- The optional helper uses only the Python standard library. The extension has no runtime dependencies and no build step, so what runs in your browser is the exact source code in this repository.

Full details: **[PRIVACY.md](PRIVACY.md)**. Found a security problem? See **[SECURITY.md](SECURITY.md)**.

**Known settings sync limits**

- If devices edit the same setting concurrently, Raf uses one value and keeps the other in the library's `conflicts/` folder. Restoring a losing value takes a new edit.
- External files can require AI approval. To switch to **Free**, use **Settings > AI** in the updated extension while connected to the local helper.
- v1 helpers read `ayarlar.md` and cannot see changes from newer helpers. A newer helper imports changed keys from external files. Older helpers that read the mirror can still apply an entire legacy file according to its modification time.
- Raf retains displaced mirrors for 31 days. An editor saving via an older open file handle can lose the edit after that period. On Linux, publishing the compatibility mirror requires hard link support in the library filesystem. Raf reports a publication error and retains the saved device settings if the link fails.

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
English, Türkçe, Español, Français, العربية (right-to-left), हिन्दी, 中文（简体）, Polski, Deutsch, Português (Brasil), 日本語, Русский, Italiano, 한국어,
Bahasa Indonesia, Nederlands, Українська and Tiếng Việt.
Translations other than English and Turkish have not been reviewed by native speakers yet —
corrections are welcome.

## Contributing

Bug reports, translations and pull requests are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md)
and [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) (tests, translations, manual Firefox checks).

## License

[MIT](LICENSE)
