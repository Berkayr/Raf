# Privacy Policy for Raf

Effective date: 2026-11-30

Raf is a local-first tab and window manager for Chromium-based browsers and Firefox. Raf operates without user accounts, remote servers, analytics, or telemetry.

## 1. Information Raf Reads

Raf reads browser data only to provide local tab management features initiated or enabled by the user:

- **Saved tabs and windows:** When the user saves all windows, a single window, selected tabs, a tab group, or tabs via context menus or keyboard shortcuts, Raf reads each eligible non-incognito tab's URL, title, window identifier, the position and size of its window, the tab it was opened from, in Firefox the number of its container, selection/highlight state, and tab group metadata (such as group membership, title, color, and collapsed state via `tabs` and `tabGroups`). If tracking-parameter cleaning is enabled in settings, Raf strips recognized tracking parameters locally when saving.
- **Open tabs review:** Raf lists tabs in normal windows and uses their positions, group membership, last-access times and active, pinned and audible states to identify duplicates and protect tabs during cleanup. Review and clipboard actions keep temporary tab records in browser session storage so Raf can check a proposed change against the current tabs before applying it. Raf saves notes you write in Open tabs or approve from AI plans in the browser profile's local extension storage with a SHA-256 digest of the exact page address. The note appears whenever that address is open in that profile. Raf omits these notes from AI clipboard copies, library exports and Markdown sync.
- **Context-menu actions:** When the user chooses the context-menu action to save a link, Raf reads the target link URL (`linkUrl`). When the user selects text on a page and chooses **Save selected text as a note**, Raf reads that selected text and the page's URL and title and stores them in the local library. When the user chooses to exclude a domain, Raf reads the current tab's hostname and adds it to the local excluded-domains list.
- **Live-bound windows (user-initiated):** When the user binds a saved group to an open normal browser window, Raf monitors tab creation, URL/title updates, moves, attachments, detachments, and removals in that bound window to keep the saved group synchronized locally, and reads the window's position and size when it is moved or resized.
- **Automatic window snapshots (off by default):** Only if the user explicitly enables automatic window snapshots, Raf tracks eligible tab URLs and titles in open normal windows so it can save local recovery snapshots when a window closes and at the configured autosave interval.
- **User-provided library content:** Raf stores names, folders, tags, colors, priority ratings, statuses, due dates, notes, snooze/reminder timestamps, appearance preferences (including any background image chosen from the local device), and data imported by the user from OneTab text exports or Raf JSON exports.
- **Optional permission data:** Additional data (local native helper messages, browser bookmarks, reading list entries, or YouTube video playback timestamps) is accessed only if the user triggers the corresponding feature and grants the optional browser permission described below.

Apart from text the user selects and saves as a note, Raf does not read web page text. It also does not read form inputs, passwords, cookies, browsing history beyond the open tabs it handles, or network traffic.

## 2. Where Data Is Stored: Browser Storage vs. Local Helper

Raf supports two separate local storage modes. Neither mode transmits data over the network:

- **Browser storage (default for new installations):** Saved groups, tabs, folders, library settings, trash entries, and snapshots are stored locally inside the browser profile using IndexedDB. Consent status, storage mode selection, last export timestamp, language selection, interface preferences, and the last window position and size of up to 500 groups are stored in `chrome.storage.local`. Active live-window bindings for the current browser session, and the numbers of the open tabs with the number of the tab each was opened from, are stored in `chrome.storage.session`. Raf requests persistent browser storage (`navigator.storage.persist()`) where supported and uses `unlimitedStorage` so large libraries are not subject to standard extension storage quotas.
- **Local helper (optional; preserved on upgrades from earlier helper-based installations):** If the user installs the optional local Python helper on the same computer, switches storage mode to the helper, and grants the `nativeMessaging` permission, Raf sends library operations over the browser's local native messaging channel to `raf_host`. The helper writes plain Markdown files, folder metadata, settings, trash files, snapshots, and local ZIP backups inside the local data folder configured by the user.
- **Independent folder backup (optional, Browser storage only):** If the user turns on **Settings > Backups > Also save to a folder**, Raf writes one JSON copy of the library per day (the same format as **Export**) to the folder the user picked, or to `Downloads/Raf` where the browser cannot write to a chosen folder, and keeps the latest 14 files. The folder handle stays in the browser profile. Nothing is sent over the network; if that folder is synchronized by other software, that software may transmit the files.
- **Markdown folder sync (optional, Browser storage only):** In browsers that support the File System Access API, the user can choose a folder. Raf writes the groups, folders, and library settings there and reads changed group and folder files back into the library, so the same folder can be shared between computers. The browser asks for permission; Raf reads only that folder. If that folder is synchronized by other software, that software may transmit the files.

Switching between Browser storage and Local helper does not automatically merge or delete either library; each library remains in its own local store unless exported and imported by the user.

## 3. Consent and Automatic Window Snapshots (Off by Default)

On a fresh installation, Raf opens a local onboarding screen before saving any tabs or monitoring any windows. Automatic window snapshots are **off by default**.

- On the first-run screen, selecting **Save open tabs** grants consent and saves the open tabs locally in one action. Before that action, Raf does not save tabs or record automatic snapshots.
- Automatic window snapshots run only when the user turns on the **Automatic window snapshots** switch under **Settings > Privacy**.
- When upgrading an existing helper installation that predates the onboarding record, Raf preserves existing local operation and shows a dismissible notice in the library so the user can review or change privacy settings at any time.

## 4. Incognito and Private Windows

Raf does not record or monitor incognito or private browsing windows:

- The extension manifest sets `"incognito": "not_allowed"`.
- Background and library handlers explicitly ignore incognito windows and tabs (`window.incognito` and `tab.incognito`) across manual saves, context-menu actions, live-window bindings, automatic window snapshots, and internal extension message checks.
- If the user chooses to open saved tabs from the Raf library into an incognito window, the browser opens those URLs in an incognito window while leaving the saved group unchanged in the library.

## 5. Optional Permissions

Raf requests optional permissions at runtime only when the user chooses the corresponding action:

- **`nativeMessaging`:** Requested only when the user clicks to connect or reconnect the optional local Python helper. Used solely to exchange local library commands with `raf_host` on the user's computer and, if the user turns on **Settings > AI > Let local AI agents suggest changes to open tabs**, the masked open tab list and tab plans described in section 10.
- **`bookmarks`:** Requested only when the user clicks to import browser bookmarks in the Import dialog. Used to read `http:`, `https:`, and `file:` bookmark titles and URLs into the local Raf library.
- **`readingList`:** Requested only when the user clicks to import the browser Reading List in the Import dialog (on browsers that support the Reading List API). Used to copy Reading List titles and URLs into the local Raf library.
- **`scripting` and `https://www.youtube.com/*`:** Requested only when the user clicks the YouTube permission button under **Settings > Privacy**.
- **`downloads`:** Requested only when the user turns on **Settings > Backups > Also save to a folder** in a browser that cannot write to a chosen folder (such as Firefox). Used solely to write a daily backup file (`raf-backup-DATE.json`) into a `Raf` folder inside the user's Downloads folder and to delete the oldest of those files. Raf does not read or list any other download.
- **`sessions`:** Requested only when the user turns on **Settings > AI > Close obvious junk automatically**. Used solely so **Undo** can reopen an automatically closed tab from the browser's recently closed list with its back/forward history, and to close a sleeping duplicate that has been idle for 24 hours. Without it, Undo reopens the tab from its address. Turning the setting off, withdrawing consent, or **Delete all data** releases the permission. The addresses of automatically closed tabs are kept in `chrome.storage.local` (`rafAutoCloseJournal`) for 24 hours so Undo works after a browser restart; nothing leaves the device.

## 6. YouTube Playback Position

If and only if the user grants the optional `scripting` and `https://www.youtube.com/*` permissions, Raf reads the current playback position (`document.querySelector('video')?.currentTime`) when saving or live-syncing a `https://www.youtube.com/watch` tab. Only the numeric playback time in seconds is stored with the saved tab entry. Raf does not read YouTube comments, account details, recommendations, or video streams.

## 7. Local Favicon Cache

On Chromium-based browsers, Raf displays icons for saved tabs and sites through its own extension's `/_favicon/` endpoint, which serves Chromium's local favicon cache. On Firefox, Raf hides saved-tab and site icons. The open-tabs view can display an inline `data:image/` icon already supplied by the browser for an open tab. Raf never fetches favicons from external websites or third-party icon services.

## 8. No Sharing, Sale, Analytics, or Telemetry

- Raf runs entirely on the user's device.
- Raf collects no analytics, crash reports, usage metrics, or telemetry.
- Raf does not sell, rent, license, share, or transfer user data to any third party.
- Raf does not use user data for advertising, profiling, creditworthiness, or lending decisions.
- The clipboard features described below run locally in either storage mode.
- Optional AI organization fields, journals, and suggestions visible in the interface operate solely on local data files when using the local helper; the extension makes no network calls to external AI services.

## 9. Data Retention and Deletion

All data remains on the user's device under the user's control:

- **Removing tabs and groups:** Removing a group moves it to the local Raf Trash. A daily local cleanup alarm (`daily-cleanup`) prunes Trash items older than the configured retention period (`trash_retention`, 30 days by default). Users can restore items or click **Empty trash** at any time to permanently delete trashed groups immediately.
- **Deleting all Browser storage data:** In **Browser storage** mode, **Settings > Storage & sync > Delete all data** permanently erases all groups, folders, settings, trash entries, and snapshots stored in IndexedDB and clears notes for open pages after the user types `DELETE` to confirm.
- **Deleting Local helper data:** In **Local helper** mode, all records live as files inside the user's chosen local data folder and can be deleted from the Raf interface or directly in the operating system file manager. Note that the helper protocol does not expose a single bulk-wipe command for all historical snapshots and ZIP backups; users who want to erase snapshot and backup history in helper mode can delete the corresponding subdirectories directly inside their local data folder.

## 10. Exporting Data

Users can export their data at any time:

- **JSON export (`Settings > Storage & sync > Export library (JSON)`):** Downloads a portable `raf-export-YYYY-MM-DD.json` file containing saved groups, folders, and library settings. Snapshots, trash items, and backup archives remain in their respective local stores and are not included in the JSON export. Raf records the timestamp of the last JSON export locally in `chrome.storage.local` to show a local reminder in Settings if 14 days pass without an export while groups exist.
- **HTML and clipboard export:** Visible groups can be downloaded as a standalone HTML file (`raf-export.html`), and individual groups can be copied to the clipboard as Markdown, plain text, or rich HTML.

### Copying tab information for AI

**Saved group → Copy links → AI context** copies the group name, visible tab count, and tab titles and addresses. Raf removes URL fragments and common tracking parameters (`utm_*`, `fbclid`, `gclid`) from the address field. Titles, URL credentials, paths and other query values can still contain personal information. **Settings → AI → Hide from AI** excludes matching domains and their subdomains. When the filter removes any tab from the group, Raf also omits the group name.

**Open tabs → Copy tab list for AI** copies a prompt and a dated list of visible tabs. It includes titles, addresses, tab/window/group IDs, group names, positions, tab state, duplicate and opener relationships, protection reasons, available last-access times and a hidden-tab count. Raf excludes private tabs and filters hidden domains. It strips URL credentials, masks recognized secret query values and long opaque path segments, and masks email addresses, long numbers and token-like strings in titles. Other text and query values can remain readable. **Copy as AI context** on one open window uses the filtered, masked snapshot to produce a shorter title-and-address list.

Both actions write to your system clipboard. Review the text before sharing. An external AI service receives it only if you paste it there yourself. Its privacy policy then applies. Pasting a reply into Raf opens a local review flow. You choose which plan to apply.

### Sharing open tabs with local AI agents

**Settings → AI → Let local AI agents suggest changes to open tabs** is off by default and available only in **Local helper** mode. While it is on, Raf gives the helper the same filtered, masked list as **Copy tab list for AI** and refreshes it about every 30 seconds. The helper keeps the list in the `agent` folder beside its configuration, outside the library folder. On Linux and macOS, only your user account can read that folder. Any program running under your account can read the list and send a plan. Raf changes no tabs until you approve a plan.

Raf sends the list to no AI service. An agent you connect may send what it reads to its own provider, whose privacy policy then applies. The helper stops offering the list two minutes after the browser closes. The file is deleted the next time a browser shares its tabs, or immediately when you turn the setting off. Turning the setting off, withdrawing consent or switching to **Browser storage** also deletes the plans still waiting for you. Other plans are deleted after 24 hours, when a browser next shares its tabs.

## 11. Withdrawing Consent and Revoking Permissions

- Users can withdraw consent at any time via **Settings > Privacy > Withdraw consent**. Withdrawing consent clears notes for open pages and immediately stops window tracking, live-window synchronization, and automatic snapshot alarms. Existing saved groups remain accessible in the library so the user can still view, export, or delete them, while new tab-saving actions pause until consent is granted again. The Markdown folder copy stops and Raf forgets the folder; files already written stay there. **Close obvious junk automatically** is turned off, its 24-hour Undo record is deleted and the optional `sessions` permission is released. **Let local AI agents suggest changes to open tabs** is turned off and the shared list is deleted.
- Users can toggle **Automatic window snapshots** off independently under **Settings > Privacy** without withdrawing consent for manual tab saving.
- Optional permissions (`nativeMessaging`, `bookmarks`, `readingList`, `scripting`, `downloads`, `sessions`, and `https://www.youtube.com/*`) can be revoked at any time in the browser's extension management settings.

## 12. Uninstalling Raf

Files written by the Markdown folder copy stay in the chosen folder after **Delete all data** or uninstalling; the user can delete them manually.

- **Browser storage mode:** Uninstalling the Raf extension from the browser causes the browser to remove the extension's local IndexedDB database and `chrome.storage` data. Users who want to keep their saved tabs should export their library to JSON or HTML before uninstalling.
- **Local helper mode:** Uninstalling the browser extension or running the helper unregistration script (`uninstall-linux.sh` or `uninstall-windows.ps1`) removes the browser registration files and, for the script, the tab list and plans shared with local agents, but leaves the user's Markdown tab data folder intact on disk until the user deletes that folder manually.

## 13. Google APIs Limited Use Disclosure

The use of information received from Google APIs will adhere to the Chrome Web Store User Data Policy, including the Limited Use requirements.

## 14. Children's Privacy

Raf is a general-audience productivity tool, is not directed at children, and does not knowingly collect or transmit personal information from anyone, including children.

## 15. Changes to This Privacy Policy

Updates to this policy are published in `PRIVACY.md` in the project repository along with the version history. Any change that expands local data handling or permissions will be reflected in the extension manifest or consent flow before taking effect.

## 16. Contact

- For privacy questions, bug reports, or documentation issues, open an issue in the project's GitHub repository Issues tab.
- For security or privacy vulnerabilities, do not open a public issue; report privately through GitHub Security Advisories (**Security > Report a vulnerability** in the project's GitHub repository), as described in `SECURITY.md`.
