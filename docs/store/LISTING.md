# Store Listing Specification for Raf

> **Source moved:** the store text now lives in `docs/store/listing/<locale>/` (`name.txt`, `summary.txt`, `description.md`, one folder per interface language). Edit it there; Firefox Add-ons is updated from it by `scripts/amo-listing.mjs` on release. This file stays as the overview, the English reference and the permission justifications.

This document contains the store metadata, permission justifications, data-usage disclosures, reviewer instructions, and cross-store notes aligned with the extension code in `extension/`.

---

## 1. Name and Descriptions

### Extension Name
`Raf`

### Short Description (taken from `extDescription` in the manifest locales, at most 132 characters)
`Put your tabs on a shelf: save them in one click, find them in seconds, reopen them asleep. No account, no server, no telemetry.`

### Detailed Description
Save your tabs in one click and find them again in seconds.

No account. No server. No telemetry. Your tabs never leave your device.

WHY RAF
- One click, clean browser: save every window, just this window, or only the tabs you pick, and close them.
- Find anything: search titles, addresses and notes across everything you have ever saved.
- Comes back asleep: reopen a whole group without slowing your computer down. Each tab loads only when you click it.
- Yours, not ours: free and open source (MIT). No ads, no sign-up, nothing to pay.
- Plain files if you want them: keep your shelf as Markdown files on your own disk and sync them with any tool you like.

Raf is a local-first tab and window manager for Chromium browsers and Firefox.

PROMINENT BROWSING DATA DISCLOSURE
To function as a tab manager, Raf reads and processes browsing data from open non-incognito tabs: specifically tab URLs, tab titles, and tab group metadata. On first install, Raf explains what it saves locally. Select Save open tabs to consent and save in one step. Automatic window snapshots are turned off by default and only run if you opt in. Incognito windows are never saved or monitored. By default, all data stays on your device inside the browser's local IndexedDB storage. If you optionally install the local Python helper and grant permission, Raf writes plain Markdown files to a folder you choose on your own computer. Raf operates no servers and never transmits your browsing data over the network.

Raf is free and MIT-licensed. All features are included.

KEY FEATURES
- Review open tabs by window or domain, or preview exact duplicates and blank tabs together. Choose Save and close to apply the preview. Raf saves addressed tabs by window. Undo last save reopens those closed tabs. Blank pages close without a saved copy.
- Optionally copy a tab list to your clipboard for AI-assisted organization. Hide selected domains in Settings. Review the text before you paste it into an external service. A saved group copy can include its name, titles and URLs. The open-tab list also includes tab state and masks some sensitive text. Paste a returned plan into Raf to review proposed changes before applying them.
- Save and close tabs: Save all open windows, the current window, selected tabs, a tab group, tabs to the left or right, or a single tab or link from the toolbar button, keyboard shortcuts, or context menus. Undo the last save in one click.
- Reopen on your terms: Restore a single tab, selected tabs, or multiple groups in the background, in a new window, or as tab groups. Restored tabs can start discarded (sleeping) until clicked, with configurable confirmation thresholds and batch opening.
- Organize and search: Group tabs into nested folders, add tags, colors, stars, locks, archives, priorities, statuses, due dates, and notes. Search titles, URLs, and notes, browse by timeline, or use the Sites view to list every saved tab from a domain across all groups. Type raf in the address bar to jump to saved groups.
- Reminders and live windows: Set local snooze reminders on a group or tab, or bind a saved group to an open normal browser window so tab changes stay synchronized locally.
- Safety and portability: Deleted groups go to a local Trash with configurable retention. Export and import your groups, folders, and settings as JSON, export visible groups as standalone HTML, or import from OneTab text exports, browser bookmarks, or the browser Reading List.
- Optional local Markdown files: Use Browser storage out of the box with zero external setup, sync Markdown files with a folder you choose (where the browser supports it), or connect the optional open-source Python helper to store every group as a plain Markdown file on your disk for local backup, Git, or file-level sync tools such as Syncthing.
- Customizable and multilingual: Light, dark, or system theme, accent colors, optional local background image, compact or comfortable density, and 18 interface languages, including Arabic with RTL layout.

---

## 2. Category Recommendation

- **Chrome Web Store:** `Productivity` -> `Workflow & Planning` (primary); `Productivity` -> `Tools` if a secondary classification is needed.
- **Microsoft Edge Add-ons:** `Productivity`.
- **Firefox Add-ons (AMO):** `Tabs` (primary) and `Bookmarks` (secondary).

---

## 3. Single Purpose Statement

**Single purpose:** Local browser tab and window session management — saving, organizing, searching, and reopening the user's browser tabs locally on the user's device.

All features in Raf (folders, tags, notes, search, Sites view, local snooze reminders, optional window recovery snapshots, import/export, and the optional local file helper) directly support managing and restoring saved tabs.

---

## 4. Permission Justifications (Required and Optional)

### Required Permissions (`permissions` in `extension/manifest.json`)

1. **`tabs`**
   Reads the URL, title, window ID, selection state, and group ID of non-incognito tabs when the user opens the tab review, saves tabs, binds a live window, or explicitly enables automatic window snapshots; closes saved tabs (`tabs.remove`); reopens saved tabs (`tabs.create`); discards inactive tabs on user command (`tabs.discard`); and opens or focuses the local `library.html` extension page.

2. **`tabGroups`**
   Reads tab group metadata (such as group title, color, and collapsed state) when saving grouped tabs (`tabGroupMeta`) and creates or renames groups in a user-approved cleanup plan. It also recreates browser tab groups with their name and color when the user chooses to restore a saved group as a tab group (`restoreGroups`).

3. **`storage`**
   Stores local extension state in `chrome.storage.local` (storage mode selection, user consent state, last export timestamp, interface preferences, appearance settings, and UI language) and stores temporary tab lists and previews alongside active live-window session bindings in `chrome.storage.session`.

4. **`unlimitedStorage`**
   Prevents browser storage quota failures and automatic storage eviction in Chromium when users store large tab libraries, trash history, window snapshots, or custom local background images in IndexedDB and `chrome.storage.local`.

5. **`contextMenus`**
   Adds right-click menu items on pages, links, and the extension action icon so users can save the current tab, window, other tabs, tabs to the left/right, selected tabs, tab group, or a clicked link, sleep other tabs, exclude a domain from saving, or open the Raf library in a tab or side panel.

6. **`alarms`**
   Schedules user-created tab and group snooze reminders (`reminder:*`), runs a once-daily local trash retention cleanup (`daily-cleanup`), and runs periodic local window snapshots (`autosave`) only when the user has explicitly enabled automatic window snapshots.

7. **`notifications`**
   Displays local desktop notifications confirming how many tabs were saved (with an Undo button where supported), reporting save errors, confirming domain exclusions and tab sleeping, and alerting the user when a scheduled local tab/group reminder comes due.

8. **`sidePanel`**
   Allows the user to open the local Raf library (`library.html`) inside the browser's side panel via the extension action context menu.

9. **`favicon`**
   Displays icons next to saved tabs and domains in `library.html` using Chromium's built-in local `/_favicon/` cache without making external network requests to websites or third-party favicon services.

### Optional Permissions (`optional_permissions` in `extension/manifest.json`)

1. **`nativeMessaging`**
   Requested only when the user selects Local helper storage mode and clicks to connect the helper. Used to communicate locally with `raf_host` (a user-installed Python script on the same computer) so saved groups can be stored as plain Markdown files in a local folder chosen by the user. If the user also turns on **Settings > AI > Let local AI agents suggest changes to open tabs** (off by default), the helper receives a filtered, masked list of open tabs that programs on the same computer can read, and returns their plans for the user to approve.

2. **`bookmarks`**
   Requested only when the user clicks "Bookmarks" inside the Import dialog. Used to read the browser bookmark tree (`bookmarks.getTree()`) and import `http:`, `https:`, and `file:` bookmarks into local Raf groups.

3. **`readingList`**
   Requested only when the user clicks "Reading list" inside the Import dialog. Used to query `chrome.readingList.query({})` and import Reading List entries into local Raf groups.

4. **`scripting`**
   Requested only together with `https://www.youtube.com/*` when the user clicks the YouTube playback-position permission button in **Settings > Privacy**. Used solely to execute a bundled function (`document.querySelector('video')?.currentTime || 0`) on `https://www.youtube.com/watch` tabs when saving or live-syncing so the user's playback timestamp in seconds is saved locally.

5. **`downloads`**
   Requested only when the user turns on **Settings > Backups > Also save to a folder** in a browser that cannot write to a chosen folder (such as Firefox). Used solely to write a daily `raf-backup-DATE.json` into `Downloads/Raf` and to delete the oldest of those files. Raf does not read or list any other download.

6. **`sessions`**
   Requested only when the user turns on **Settings > AI > Close obvious junk automatically** (off by default). Used solely so **Undo** can restore an automatically closed tab from the browser's recently closed list with its back/forward history, and to recognise a sleeping duplicate tab. Turning the setting off releases the permission.

There are no required host permissions.

### Optional Host Permissions (`optional_host_permissions` in `extension/manifest.json`)

1. **`https://www.youtube.com/*`**
   Paired with the optional `scripting` permission and requested only on explicit user action in **Settings > Privacy**. Chrome grants access to this HTTPS origin. Raf checks for the exact `/watch` path before requesting a playback timestamp. The packaged function checks the current origin and path again before accessing the video element.

---

## 5. Remote Code Declaration

- **Are you using remote code?** `No`
- **Justification:** Every script, stylesheet, HTML document, icon, and locale file executed by Raf is packaged directly inside the extension archive. Raf uses zero runtime third-party libraries, has no build/bundling step that injects external loaders, never calls `eval` or `new Function`, and never fetches remote scripts or WebAssembly. Extension pages enforce `"default-src 'self'; script-src 'self'; object-src 'none'"` in `manifest.json`. The optional `scripting.executeScript` call on YouTube runs the packaged `youtubePlaybackSeconds` function from `core.js`.

---

## 6. Chrome Web Store Data Usage Disclosures

Raf transmits no data off the user's device. Because Chrome Web Store requires disclosing user data processed by the extension for its core functionality, configure the Privacy Practices checkboxes as follows:

| Data Category | Selection | Code-Verified Justification |
|---|---|---|
| Personally identifiable information | **No** | Raf requires no name, email address, account, or identifier. |
| Health information | **No** | Not read or processed. |
| Financial and payment information | **No** | Not read or processed. |
| Authentication information | **No** | Raf never reads passwords, cookies, tokens, or credentials. |
| Personal communications | **No** | Raf never reads emails, messages, or chat content. |
| Location | **No** | Raf never reads geolocation or IP address data. |
| **Web history** | **Yes** | Raf reads and locally stores the URLs and titles of non-incognito tabs and windows that the user reviews for cleanup, copies to the clipboard, saves, binds as a live window, imports from bookmarks/reading list, or opts into snapshotting, solely to organize, search, and reopen them on the user's device. Nothing is sent over the network. |
| **User activity** | **Yes** | Raf processes browser-supplied tab state (such as active, pinned, and audible) during local tab review. The optional open-tab clipboard copy also includes tab last-access times when the browser provides them. |
| **Website content** | **Yes** | Only with the optional `scripting` and `https://www.youtube.com/*` permissions: the playback position in seconds (`video.currentTime`) on `https://www.youtube.com/watch` tabs. Raf defines no content scripts and reads no page text, images, audio or video. |

---

The open-tab clipboard list also includes tab states and last-access times supplied by the browser. Tab titles and addresses can incidentally contain personal information. Raf has no AI endpoint. Users can paste their clipboard into a service they choose, or let programs on their computer read the same masked list through the optional helper (off by default). Such a program may pass it to its own provider.

## 7. Developer Data Usage Certifications

Check all three required Chrome Web Store certification boxes:

- [x] Raf does not sell or transfer user data to third parties, outside of the approved use cases.
- [x] Raf does not use or transfer user data for purposes that are unrelated to the item's single purpose.
- [x] Raf does not use or transfer user data to determine creditworthiness or for lending purposes.

Limited Use compliance statement (also included verbatim in `PRIVACY.md`):
"The use of information received from Google APIs will adhere to the Chrome Web Store User Data Policy, including the Limited Use requirements."

---

## 8. Reviewer Test Instructions

Paste the following instructions into the store dashboard's **Instructions for reviewers** field:

```text
No account, login credentials, API key, or external companion program is required to test Raf.

1. Fresh install & first save (use a fresh test profile with disposable tabs only):
   - Open 2 or 3 normal HTTP/HTTPS tabs. Install Raf and return to the first-run screen it opens.
   - Click "Save open tabs" once. Verify the group is saved to local Browser storage (IndexedDB) and the original tabs close.
   - In Settings -> Privacy, verify that "Automatic window snapshots" is OFF.

2. Restoring tabs:
   - Open the Raf library (Alt+Shift+K, or right-click the Raf toolbar icon -> Open Raf library / Open in side panel).
   - Search for a saved tab, assign a tag or folder, and click a saved tab or "Open all" to restore it.

3. Review a cleanup and undo it:
   - Open two tabs with the same HTTPS address, then return to the Raf library. Choose Open tabs -> Clean up -> Review exact duplicates and blank tabs.
   - Verify the proposed closures, then click Save and close. The retained copy stays open. Choose Undo last save in the library toolbar and verify the closed addressed tab reopens.

4. Clipboard review (a local text editor is sufficient):
   - In Settings -> AI -> Hide from AI, add a test domain. Open one tab on that domain and one on a different site with ?token=demo in its URL.
   - Choose Open tabs -> Copy tab list for AI. Paste into the editor and check that the hidden site is absent and the token value is masked. Copying does not contact an AI service.
   - To test Paste AI plan offline, use one visible tabId and its exact masked URL from the copy in this template:
     {"schema":"sekme-plan/1","source":"manual","actions":[{"type":"keep","tabId":123,"url":"https://example.test/"}]}
     Replace 123 and the sample URL, paste the JSON into Paste AI plan, and choose Review AI plan. Verify the tab appears under Keep. Cancel to leave the tabs as they are.
   - For a saved group, choose More options -> Copy links -> AI context. Inspect the group name, titles and addresses in the editor. Ordinary URL query values can remain visible.

5. Optional permissions & privacy controls:
   - Open Settings (gear icon in the library) -> Privacy:
     * Toggle "Automatic window snapshots" on/off.
     * Click the YouTube playback position button to verify the runtime optional permission prompt for scripting + https://www.youtube.com/*.
     * Click "Withdraw consent" to verify that tracking stops while existing saved groups remain viewable and exportable.
   - Open Import -> "Bookmarks" or "Reading list" to verify runtime optional permission prompts.
   - Open Settings -> Storage & sync:
     * Click "Export library (JSON)" to download a JSON export.
     * Click "Delete all data" and type DELETE to verify permanent local erasure of Browser storage.
     * Note: "Local helper" mode is strictly optional for advanced users who install the open-source Python script locally to store tabs as plain Markdown files; it is not required for normal use or review.
```

---

## 9. Microsoft Edge Add-ons and Firefox Add-ons (AMO) Notes

### Microsoft Edge Add-ons (Partner Center)
- **Manifest compatibility:** The Chromium Manifest V3 package works on Microsoft Edge. Firefox-specific keys present in `extension/manifest.json` (`sidebar_action`, `background.scripts`, and `browser_specific_settings.gecko`) are removed from the Chrome package by `tools/package.py`.
- **Permissions and disclosures:** Reuse the permission justifications, Single Purpose statement, Privacy Policy URL, and Reviewer Test Instructions from this document. Edge Partner Center requires a public Privacy Policy URL whenever browsing/tab permissions are requested.
- **Optional local helper note:** Edge assigns its own 32-character store extension ID. For users who enable the optional local Python helper on Edge, the Edge store extension origin (`chrome-extension://<EDGE_STORE_ID>/`) must be listed in the helper's Chromium `allowed_origins` alongside the Chrome Web Store origin.

### Firefox Add-ons (addons.mozilla.org / AMO)
- **Gecko manifest metadata:** `extension/manifest.json` already declares `browser_specific_settings.gecko` with `"id": "raf@raf.local"`, `"strict_min_version": "128.0"`, and `"data_collection_permissions": { "required": ["none"] }`, plus `background.scripts: ["background.js"]` and `sidebar_action` for Firefox compatibility.
- **Manifest warnings on AMO:** Chromium-specific permissions (`sidePanel`, `favicon`, `readingList`) and the Chromium `"key"` field are not supported by Firefox and are removed from the Firefox package by `tools/package.py`. At runtime, Raf already guards unsupported APIs (`library.js` hides local favicons when `supports.favicon` is false and hides Reading List import when `supports.readingList` is false).
- **Data collection & privacy policy:** To confirm against the current Mozilla policy (it changes on 1 December 2026): `"required": ["none"]` in `data_collection_permissions` matches Raf's behavior because no data is transmitted off the user's device. Still provide the full `PRIVACY.md` text in the AMO Privacy Policy field because Raf stores tab URLs/titles locally and offers optional `nativeMessaging`.
- **Source code submission:** Raf has no transpilation, bundling, or minification step. When AMO asks whether source code is required, select **No** (the files inside the extension archive are the exact human-readable source files), or attach the repository archive if requested by a reviewer.
- **Local helper compatibility:** Firefox identifies native messaging callers by `gecko.id` (`raf@raf.local`) via `allowed_extensions`, so publishing on AMO with the same `raf@raf.local` ID preserves compatibility with existing Firefox/LibreWolf helper registrations (provided `raf@raf.local` is available under the maintainer's AMO account; otherwise update both `manifest.json` and the helper's Firefox manifest template together).
