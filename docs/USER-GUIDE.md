# Raf User Guide

## 1. What Raf is

Raf is a local-first tab manager for Chromium browsers and Firefox. New installations keep the library inside the browser and need nothing else. With the optional Python helper, Raf saves groups as readable Markdown files in a data folder you choose. Raf has no account, server, analytics, or telemetry, and the extension has no runtime dependencies.

Saved tabs can be edited, searched, backed up, and synced as files. Raf closes tabs when it saves them. When reopened, tabs start as sleeping tabs by default and load their pages when selected. Raf also includes folders, tags, notes, reminders, themes, snapshots, backups, trash, and optional tools for local AI agents. See [INSTALL.md](INSTALL.md) and [DATA-FORMAT.md](DATA-FORMAT.md).

## 2. Install

Raf needs Brave, Chrome, Chromium, Edge, Vivaldi, Firefox 128+, or LibreWolf. Load the extension (step 2), read the first-run page, and choose **Agree and start**. The helper is optional: it needs Python 3.9+ and the project folder must stay in place because the helper runs from it. To use it, do steps 1 and 3, then change the storage in **Settings > Storage & sync**. Switching storage does not move groups; export first and import afterwards. Snap and Flatpak browser packages may not be able to start the helper; this setup is not tested. Safari is unsupported.

### Step 1: Register the helper (optional)

In a terminal or PowerShell opened in the project folder, use the installer and choose the browser(s) and data folder. For example:

```bash
bash install-linux.sh --browser brave --data-root "$HOME/Documents/Raf"
```

```powershell
./install-windows.ps1 -DataRoot "$env:USERPROFILE\Documents\Raf"
```

See [INSTALL.md](INSTALL.md) for browser options, registering additional browsers, macOS status, and uninstalling.

### Step 2: Load the extension

- **Brave / Chrome / Chromium / Edge / Vivaldi:** open the browser's extensions page, enable **Developer mode**, choose **Load unpacked**, and select the `extension/` folder.
- **Firefox / LibreWolf:** open `about:debugging#/runtime/this-firefox`, choose **Load Temporary Add-on…**, and select `extension/manifest.json`. A temporary add-on is removed when Firefox restarts. Permanent installation options are in [INSTALL.md](INSTALL.md).

### Step 3: Check the helper setup (optional)

Run the doctor command from [INSTALL.md](INSTALL.md), using the config path for your operating system. It checks whether the data folder is writable, whether native messaging manifests match, where the helper is registered, and whether unreadable groups or Syncthing conflicts exist.

## 3. Saving tabs

### Toolbar button

Click **Save tabs to Raf** in the browser toolbar. Raf saves eligible tabs from all open windows into group files and closes those tabs. The toolbar badge briefly shows the number saved. A notification offers an Undo button.

Tabs pinned before the save starts are skipped, unless you turn on **Settings → General → Include pinned tabs when saving**: then they are saved as pinned, stay open, and reopen pinned. A tab pinned during the save stays open, even if its address was already included in a saved group. **Undo last save** reopens only the tabs Raf closed.

**Settings → General → Duplicates** decides what happens to a tab whose address is already in the library. **Allow** (the default) saves another copy, **Refuse** stops the whole save, and **Skip** closes the tab without a second copy and tells you how many were already there; **Undo last save** reopens those too. Skip also keeps only one copy of the same address within a save. It does not count copies in the trash or in a group linked live to a window. It applies to this browser only, and to saving tabs; **Add to a saved group**, **Clean up** and switching a window to a group save every tab.

### Keyboard shortcuts

The default shortcuts are **Alt+Shift+J** for **Save this window** and **Alt+Shift+K** for **Open the Raf library**. Browser shortcut settings may let you change them.

Two more commands have no key until you give them one on the browser's shortcut page (`chrome://extensions/shortcuts`, or **Manage Extension Shortcuts** in Firefox's add-ons manager): **Save selected tabs** saves and closes the highlighted tabs, or just the current tab when nothing else is highlighted, and **Undo last save** reopens the tabs of the last save.

In the Raf library, choose **More → Commands** or press **Ctrl+K** (**⌘K** on macOS). Type a command, group name, or folder name. Press **Enter** in the search box to run the first result, or use **Tab** to reach another result. Choosing a group switches to its folder, **All**, or **Archive** and focuses the group heading. It clears the current library search and filters so the group can appear.

### Context menu

Right-click a page, link, or the Raf toolbar action to see the available Raf actions. Depending on where you clicked, these include **Save this window**, **Save this tab**, **Save all but this tab**, **Save tabs to the left**, **Save tabs to the right**, **Save selected tabs**, **Save this tab group**, **Add link to Raf**, **Exclude this site from Raf**, **Open Raf library**, and **Open in side panel**. Browsers that support it also offer **Put other tabs to sleep** on the toolbar menu; it discards inactive tabs in the current window and reports the number put to sleep.

**Settings → General → Put untouched tabs to sleep after** does the same on its own, and is **Off** by default. Choose 1, 3, 12, 24 or 72 hours; Raf then checks every 10 minutes and unloads tabs you have not looked at for that long, in every normal window. They stay in the tab bar and reload when you select them. Active, pinned, audible and loading tabs, Raf pages and sites in **Never close these sites** stay awake. The browser reloads a sleeping page from its address, so text you typed but did not send can be lost; add such sites to **Never close these sites**. The choice applies to this browser only.

Select text on a page and right-click it to use **Save selected text as a note**. Raf saves the page in a group called **Page quotes** with the text as its note, and leaves the page open. More text from the same page is added to the same note. You can rename or move the group; if you delete or archive it, the next quote starts a new one.

**Add to a saved group** puts the current tab, or all highlighted tabs, at the end of a group you already have and then closes them. On a link it adds the link and leaves the page open. The submenu offers up to ten groups: starred ones first, then the most recently changed. Archived groups and groups linked live to a window are left out. Raf does not open the library afterwards. **Undo last save** reopens the tabs and removes the added rows; a row you have edited since stays in the group. The menu appears once Raf has access to your tabs and holds at least one saved group. It is rebuilt about a second after the library changes in Raf; a file edited outside Raf shows up there after the next change.

### Library and address bar

In the library, click **Save open tabs** to save tabs. To search from the address bar, type `raf`, then Space or Tab, and enter a name or search term. Raf suggests up to three open tabs, three groups and three saved tabs whose title or address matches. Choose an open tab to switch to it, a group to show it in the library, or a saved tab to open it in a new tab; the saved copy stays in its group. Press Enter on your own text to search the library. A 26-character group ID can also be entered to jump directly to it. Open tabs appear only after you have given Raf access to your tabs.

### YouTube playback position

Click **Allow saving the YouTube playback position** in Settings to grant the optional permission. When granted, Raf records the current playback position for YouTube tabs that are saved; reopening such a tab resumes at that position.

## 4. The library

The library is the place to find and manage saved groups and tabs.

### Sidebar views

- **All** shows active groups; **Starred** shows starred groups; **Sites** groups saved tabs by site; **Archive** shows archived groups.
- **Open tabs** lists current tabs by browser window after you give Raf access. Search by title, address or note. Select **With notes** to show only tabs that have a note, with or without a search term. Click a tab to switch to it or use its close button. **Save window** runs the usual save and close action for that window. **Copy links…** copies the tabs listed for that window as Markdown, CSV or plain text and leaves them open; search or filter first to copy only some of them. Tabs with the same address in different windows are marked **Duplicate**. A tab whose address is already in the library shows **Saved in** and the group's name; click it to go to that group. Select **Not saved yet** to list only the tabs you would lose by closing them. Groups linked live to a window do not count, because closing a tab there also removes it from the group. Private windows are excluded.
  The total covers every normal window, even while you search. The view warns when the total exceeds 30. To change it, open **Settings → General → Open tab warning threshold (0 = off)** and select **Save**. Raf keeps this preference in the current browser profile. With the warning off, the total still updates.
  If a tab navigates before you click its close button in a stale list, Raf reports **Tab address changed** and leaves the tab open. Check the refreshed row before trying again.
  Select **Agent tabs** to show only tabs with the **Agent** badge. Raf marks tabs in groups named under **Settings → General → Agent tab groups**, along with eligible blank tabs. Pinned tabs, tabs playing audio, and tabs loading a page are excluded. You can combine this filter with search and **With notes**. **Save window** still acts on the whole window, and **Close agent tabs** uses its own count across all windows. A blank tab that starts loading or changes address before Raf closes it stays open.
  **Close agent tabs** saves one group per window for tabs with addresses. Choose **Undo last save** in the library toolbar to reopen those tabs from all the windows processed by that action. Blank tabs close without a saved copy.
- **Ready to delete** lists cleanup candidates, and **Empty groups** lists groups without tabs.
- **Statistics** summarizes groups, tabs, sites, duplicates, unopened or stale tabs, imports without dates, and activity.
- **Snapshots** shows saved snapshots of open browser windows. **Trash** contains deleted groups and tabs that can be restored or permanently removed.
- **Quick list** and **Tasks** appear when **Show legacy marks (quick list, task)** is enabled.
- **Topics** is available for groups with topic metadata.

### Review open tabs

In **Open tabs**, turn on **Clean up**. Search by title or address, then select individual tabs or a group of duplicates, blank pages or tabs from one domain. Choose **Review** to see which tabs can close and why others will stay open. **Save and close** saves addressed tabs in one library group per window. **Undo last save** in the library toolbar reopens the addressed tabs Raf closed. Blank pages close without a saved copy.

Choose **Review exact duplicates and blank tabs** to preview eligible tabs from all normal windows in one step, even while the list is filtered by search. Raf compares complete addresses, including query parameters and fragments, and checks that another exact copy is still open before closing a duplicate. Select **Save and close** to apply the preview.

Set **Settings → General → Never close these sites** to protect a domain and its subdomains during cleanup. Active, pinned and audible tabs and Raf pages are also protected.

To ask an AI for a plan, first set **Settings → AI → Hide from AI** for any domains you want to omit. In **Open tabs**, choose **Copy tab list for AI**, check the list Raf shows, choose **Copy** and paste it into the AI service of your choice. In the same Raf view, choose **Paste AI plan**, paste the reply and select **Review AI plan**. Check the proposed closures, groups, ordering and notes, then choose **Apply plan**.

**Settings → AI → Close obvious junk automatically** is off by default. When it is on, previewing a pasted AI plan closes only obvious junk right away: blank or new tabs that were never used, and an exact duplicate, loaded or sleeping, untouched for 24 hours while a more recently used copy stays open. Active, pinned and audible tabs, sites in **Never close these sites**, sign-in and payment pages, Raf pages and the last tab of a window are never closed this way. **Open tabs** then shows **Closed automatically (N)** with **Undo**, which works for 24 hours, also after a browser restart. Turning the setting on asks for the optional `sessions` permission so Undo can bring tabs back with their history; without it, Undo reopens them by address.

### Notes on open tabs

In the regular **Open tabs** list, choose the pencil (**Add / edit note**) next to a page. Write why you kept it in **Tab note** (up to 300 characters) and choose **Save**. You can also ask for a `note` action with the tab's `tabId`, `url` and a short `reason`, then apply a plan containing only that note. Explanations attached to other actions stay in the preview.

Raf shows one note per exact page address, including when you reopen the page after restarting the browser. Edit the note or approve a new one for that address to replace its text. Notes stay in this browser profile and are omitted from copied AI tab lists and library exports. **Settings → Privacy → Withdraw consent** clears these notes and pauses access to open tabs.

### Folders and tags

Folders appear in the sidebar. Use **New folder** to create one; folders can be nested, reordered, collapsed, renamed, deleted, and searched with **Search folders**. Move a group with **Move to folder**, or drag its title to a folder or **All** to move it to the folder or remove its folder assignment. Tags can be added to groups or tabs; choose a tag or use **Search tags** to filter.

In **All → By folder**, drag a saved tab onto another group's header or any of its visible tab rows to move it to the end of that group. Hold **Ctrl** while dropping to copy it, including its note. You can edit each new copy's title and note independently. Drop on a tab in the same group to reorder it. While you drag, a frame marks the group that will take the tab, and a line marks its new place in the same group.

When a tab was opened from another tab of the same group, it stands indented below that tab. The arrow in front of the upper tab folds or unfolds the tabs below it, and **Open this tab and the tabs opened from it** (the bent arrow among the row's buttons) opens only that branch. A tab you drag takes the tabs below it along; dropped beside a tab on another level, it moves to that level. When you remove the upper tab, the tabs below it move up one level. Raf knows the relation of tabs opened or restored since the browser started; tabs you open with **Ctrl+T** stand on their own.

Drag a link from a web page onto a group to add it to the end of that group. This is easiest with Raf open in the side panel. Groups linked live to a window do not take links.

### Search and filters

Search the library with **Search titles, addresses, notes or folders…**. Sort by **Newest**, **Oldest**, **A–Z**, or **Recently changed**. Switch layout between **By folder** and **By time**. The fold control uses **Collapse all** and **Expand all**. Expand **Search filters** to filter **Starred**, **With notes**, **Task**, **Archive**, or **Named only**, and to enable **Match case**, **Whole word**, or a **From** / **To** date range.

Words can be in any order: `recipe soup` finds a tab called *Soup recipe*, and a word may be in the title, address, note, group or folder. Accents do not matter, so `lozko` finds *Łóżko* and `ayakkabi` finds *Ayakkabı*; select **Match case** to compare letters exactly. Put a phrase in quotes to find that exact text. Operators narrow a search and can be combined; every part must match:

| Type | Finds tabs |
|---|---|
| `title:recipe` | with the word in the title |
| `url:/docs/` | with the text in the address |
| `site:example.com` | on that site or its subdomains |
| `note:oven` | with the text in the tab note or group note |
| `group:kitchen` | in groups whose name or folder contains the text |
| `"soup recipe"`, `title:"soup recipe"` | with the exact phrase |
| `-soup`, `-site:example.com` | without the match |

For example, `recipe -site:example.com note:oven`. Operators also work in **Commands**, in the address bar and in the **Open tabs** search, where `group:` means the browser tab group. In the library search box, `site:` switches to **By time** and shows a site filter. With the optional Markdown helper, use a helper version that supports operators; Raf tells you if it needs an update.

In **All**, set **View** to **By time**, then open **Search filters** and select **Duplicate addresses**. Raf compares complete saved addresses across the library, including query parameters and fragments. Search or add another filter to narrow the results. Each copy shows its saved group. With the optional Markdown helper, use a helper version that supports this filter.

Press **/** to focus search and **Esc** to clear it and leave the search box. In the group view, **j** or **↓** moves focus to the next group and **k** or **↑** moves to the previous one. Press **Enter** to expand or collapse the focused group, or **o** to open its tabs with the usual bulk-opening confirmation.

### Import saved tabs

Choose **Import** from the library menu, select a file or paste the export, and choose **Preview** and then **Import**. Raf recognizes Raf JSON, OneTab text, Session Buddy v3 and v4 JSON, Tab Session Manager JSON, Toby JSON, and Arc's sidebar file by their contents. The dialog also offers **Bookmarks** and **Reading list**.

To bring links from another browser or service, choose its bookmark file (HTML) or a CSV file. Every browser can export bookmarks as HTML, and services such as Raindrop and Pinboard export HTML or CSV. Each bookmark folder becomes a group named after its path, for example `Bookmarks bar / Work`; folders with more than 500 links are split. Raf keeps titles, dates added, tags and descriptions (as tab notes). Links that are not web or file addresses, such as bookmarklets, are left out and counted in the preview. A CSV file needs a header row with a `url` (or `link`) column; `title`, `folder`, `tags`, `note` and `created` columns are used when present. Raf's own HTML and CSV exports can be imported the same way.

Session Buddy sessions and collections become Raf groups. Tabs from multiple windows stay in source order in the same group. Each Tab Session Manager session becomes a group named after the session, with its windows and tabs in source order, pinned tabs marked pinned, and browser tab groups kept as each tab's group name and color; tab history, favicons, window size and position, and session tags are not imported, and the preview says so. Each Toby list becomes a group, with custom card titles taking precedence when present. Both browser storage and the local helper support these imports.

To move from Arc, choose its `StorableSidebar.json` file. It stays on your computer after Arc stops working:

- macOS: `~/Library/Application Support/Arc/StorableSidebar.json` (press **Cmd+Shift+G** in the file dialog and paste the path)
- Windows: `%LOCALAPPDATA%\Packages\TheBrowserCompany.Arc_…\LocalCache\Local\Arc\StorableSidebar.json`

Favorites, each space, each folder and each space's **Today** tabs become groups, named like `Work / Reading` or `Work / Today`, in the order Arc showed them. Raf keeps the names you gave tabs and the dates they were added. Archived tabs, profiles, and space icons and colors are not imported.

Press **Ctrl+K** or **Cmd+K** to open **Commands** and search commands, groups or tabs. After you type two or more characters, open tabs (**Open tab:**) and saved tabs (**Saved tab:**) whose title, address or note matches appear below the commands. Choose an open tab to switch to it, or a saved tab to open it as if you had clicked it in the library. A saved tab that is already open is listed once, as an open tab. Use **↓** and **↑** to move through the results. Press **/** outside a text field to focus the search box.

### Export a group

Open a group’s **More options** menu and choose **Copy as…** or **Download as…**. Markdown creates a list of titled links, CSV contains `title` and `url` columns, and plain text contains one address per line. **Copy links** and **Download as HTML** are also available in the group menu.

## 5. Opening tabs again

Click a tab title to open one tab, **Open all** to open a group's tabs, or select groups/tabs and choose **Open selected**. Raf opens new tabs in the background by default. In **This window** mode, clicking a saved tab that's already open brings it into focus. **Open as sleeping tabs** is enabled by default.

When opening multiple tabs above the **Confirmation threshold** (default 8), Raf asks for confirmation and offers **Open many tabs** options: **This window**, **New window**, **Tab group**, **Collapsed tab group**, or **Pinned**. You can choose **Open as sleeping tabs (load when clicked)**, set **Batch size** (default 5), and set **Pause between batches (ms)** (default 300). The maximum tabs opened at once is configurable in Settings (default 100).

**⋯ → Open in new window** (or **Open all** when **New window** is the chosen target) opens a group where its window stood when you saved it: the same screen, place and size, and maximized if it was. A group linked live to a window follows that window as you move it (in Firefox, with the next tab change). If that screen is no longer connected, the window keeps its size and opens where the browser puts it. Raf remembers this per browser, for the latest 500 groups, and not in the library files, because screens differ between computers. Two limits: Linux on Wayland does not let programs choose a position, so only the size comes back there, and in Firefox the position comes back only on the screen where Raf is open.

If a bulk open does not go fully as asked, Raf shows a short receipt instead of a plain error, for example `2 new · 1 already open · 1 skipped`. **Skipped** rows have an address Raf cannot reopen, **could not be confirmed** means the browser did not return a tab, and **not tried** rows belong to groups Raf did not reach after the problem. Tabs that already opened stay open and are not opened again. **Show in Raf** selects the rows that are still in the library, matched by row, not by address. If the tabs opened but the library could not be saved, the receipt says so and Raf does not retry or move the group to Trash. If only the move to Trash failed, the receipt says that the group is still in the library, and **Move to trash** finishes the move without opening the tabs again.

If some selected tabs have left the library since you selected them, the confirmation shows how many, and you can cancel or open the rest.

You can attach a group to a browser window with **Link live to a window**. Changes to that window's tabs are reflected in the linked group. Choose **Stop live link** to unlink it. A link ends when you close its window. When the whole browser restarts and restores its windows, Raf brings the link back only if a restored window holds exactly the group's tabs in the same order and nothing else matches; otherwise the group stays as it was and you can link it again.

### Switch this window to a group

Open a group's **More options** menu and choose **Switch this window to this group** (also in the command palette, `Ctrl+K`, as **Switch this window to: …**). Raf first saves the current window's tabs: back into the group the window is linked to, or into a new group if the window isn't linked or that group is **Locked**. It then opens the chosen group's tabs as sleeping tabs in the same window (tabs that were saved inside a browser tab group go back into a tab group with the same name and color), closes the old tabs, and links the window live to the chosen group. Pinned tabs and browser pages (for example Settings) stay where they are, whatever **Include pinned tabs when saving** is set to. A locked group can be opened this way, but is never written to. The switch isn't available in private windows. Use **Undo last save** to bring the closed tabs back and drop the link; the sleeping tabs it opened are closed if you haven't touched them. If the chosen group is already live in another window, Raf brings that window to the front instead and changes nothing here. The link ends when you close the window, and comes back after a browser restart as described above.

## 6. Organising

Select two or more saved groups and choose **Merge**. Raf keeps each tab in the merged group, including copies from a source group restored from **Trash**. Each copy keeps its own note and can be edited separately.

### Folders and rules

Organize groups into folders. In Settings, **Automatic folder rules (domain | folder id)** can assign groups saved from specified domains to folders. The folder IDs are shown in Settings.

### Tags, colours, stars, and importance

Add tags to groups and tabs; existing tags are suggested as you type. Assign a group or tab a colour. The palette includes **Blue**, **Cyan**, **Green**, **Grey**, **Orange**, **Pink**, **Purple**, **Red**, **Yellow**, and **No color**. When a saved tab group is restored to a browser that supports tab groups, Raf restores its group colour. Settings includes **Color meanings (color: meaning, one per line)** for adding labels to colours.

Use **Star** or **Remove star** to mark priority groups. **Importance** can be set from 1 to 5.

### Notes and reminders

Add Markdown notes to a group with **Group note**, or to a tab with **Tab note** / **Add / edit note**. Use **Snooze** to set a reminder: **In 1 hour**, **Tomorrow 09:00**, **Monday 09:00**, or **Custom date**, with a date and time picker. Set **Repeat** to **Every day**, **Every week** or **Every month** to be reminded again at the same local time; a monthly reminder set for the 31st uses the last day of shorter months. Raf shows a browser notification when it is due. A reminder that came due while the browser was closed is shown at the next start, unless it is a one-time reminder more than a week old.

The date of a waiting reminder is shown on the group or tab. Select it, or choose **Snooze** again, to change it or to pick **Remove reminder**.

Choose **Snooze** again on the same saved tab or group to postpone its reminder. If the previous alarm is still waiting to run, Raf keeps the new time and shows the notification when the postponed reminder is due.

In **By folder**, open the group's **More options (⋯) → Add / edit note** to edit its current **Group note**. In **By folder** or **By time**, use a saved tab's **Note** button to edit its current **Tab note**. If the group changes while either editor is open, Raf reports a conflict. Reopen the editor to see the latest text and apply your edit again.

Open the group's **More options (⋯) → Details…** to edit its **Summary**, **Status** and **Due date**. If Raf reports a revision conflict on save, reopen **Details…** to load the latest values before applying your edit again.

If the group changes while you edit a saved tab, Raf can report a revision conflict. The newer changes stay in the group. Reopen the tab's edit dialog from the updated list and apply your edit again.

### Merge, split, and locks

To add a page you have not opened, choose **Add link…** in a group's menu and enter its address; the title is optional. Raf does not open or contact the page. A group linked to an open window cannot take links by hand.

Select tabs with their checkboxes, in one or several groups, and choose **Move tabs to group** to put them in a new group or an existing one. Notes and reminders move with them. Nothing moves if one of the tabs is in a locked group. **Move to trash** removes the selected tabs from their groups, together with any selected groups.

Hold **Shift** while clicking a second checkbox to select, or clear, everything listed between the two.

After you remove a saved tab with **✕**, or tabs and groups with **Move to trash**, a notice at the bottom of the library offers **Undo** for 15 seconds. It puts tabs back in their places and keeps changes made since. Later, use **Trash**: it keeps the group as it was before the tabs were removed.

Select groups and choose **Merge**, then enter the merged group's name. Use **Split** on a group to divide it by **Topic**, **Tabs per part (default 12)**, or **Only these positions (comma-separated; empty = fixed-size parts)**. **Lock** prevents accidental removal, movement, or automatic modification; **Unlock** removes that protection. **AI lock** is separate and prevents external AI plans from changing the group.

To reorder the tabs of one group, open its **⋯** menu and choose **Sort tabs: title**, **address** or **date added** (oldest first; tabs without a date go last). A notice with **Undo** appears afterwards and restores the previous order in one step. Locked groups cannot be sorted.

## 7. Safety

### Verified writes

The helper writes to a temporary file, flushes it, reads it back for verification, and then replaces the target. A write that would lose tab lines is refused. See [DATA-FORMAT.md](DATA-FORMAT.md).

### Backups

Raf creates daily backups and backups before risky operations. Open **Backups** from Settings to click **Back up now**, or use **Restore this backup**. Before restoring, Raf backs up the current state. Backups older than 30 days are thinned to one per month.

With the Markdown helper, a backup holds at most 256 MB and 32 MB per file. If the library folder is larger, Raf keeps saving without the daily backup, shows a warning, and refuses to remove tabs or make other risky changes until the folder fits again.

The native helper keeps its pending recovery ZIP (`restore-pending.zip`) next to its configuration file. Keep this configuration folder local to each device and outside the synced library. After an interrupted restore, the helper uses this file to recover the library it was created for. If the configured library has changed, Raf reports an error and keeps the recovery file in place. Once recovery or restoration completes, the ZIP appears in **Backups** as a **before-restore** backup.

**Also save to a folder** (Settings → Backups, Browser storage only) writes a separate daily copy of the whole library as `raf-backup-YYYY-MM-DD.json` and keeps the latest 14. Chromium browsers write into the folder you choose; Firefox writes into `Downloads/Raf` after you allow the optional downloads permission. Restore a file with **Import a file**. Raf shows the date of the last folder backup and warns when it is more than 7 days old.

### Trash

Deleted groups and tabs go to **Trash**. Restore a group with **Restore**, or an individual tab with **Restore tab**. **Empty trash** asks for confirmation. **Keep items in the trash** can be set to **Delete permanently after 30 days** or **Never delete**.

Extra text in a group's Markdown file comes back with **Restore**. When you use **Restore tab**, that text stays with the group in **Trash** until you restore its last tab.

If an older Markdown group contains copies with a shared tab ID, **Restore tab** recovers the first remaining copy with that ID. The other copies stay in **Trash** and can be restored in turn.

If the tab you chose to remove has already moved out of its group, Raf refreshes the list and leaves the remaining tabs in that group.

### Snapshots

Raf periodically saves snapshots of open windows (default 15 minutes; set **Automatic snapshot (minutes; 0 = off)** in Settings). It also snapshots a window when it closes, except when it was closed as part of a Raf save. Retention is configurable by count and days.

### Undo last save

Use **Undo** in the save notification or the library's **Undo last save** button. Raf reopens the saved tabs and moves the saved group to Trash. Tabs return to the window, position and browser tab group they came from; a window that closed is opened again where it stood. After a browser restart, Undo reopens the tabs in the current window without their tab groups.

## 8. Appearance

Open **Settings** and expand **Appearance**.

### Theme and density

Choose **Automatic**, **Light**, or **Dark** for the theme. Choose **Rose** or **Midnight** under **Theme presets** to set the theme, accent and background together. You can still change each setting individually. Choose **Comfortable** or **Compact** density.

### Accent colour and background

Choose one of nine built-in accent colours—Indigo, Blue, Teal, Green, Amber, Rose, Pink, Violet, or Graphite—or use **Custom colour**. The background can be **None**, **Tint**, **Colour**, or **Image**. For an image, use **Choose image…** and adjust **Dim image** to keep text readable.

## 9. Sync between computers (Syncthing)

Sync only the chosen data folder, which contains the groups, folders, and settings. Do not sync the machine-specific helper configuration folder. In Syncthing, you may ignore `.raf.lock` and `.raf-*` temporary files.

When both computers change the same group while disconnected, Syncthing creates a conflict copy. Raf displays a **Syncthing conflict** notice and lets you compare **Original file** with **Conflict copy**, then choose **Merge by tabs**, **Keep left**, **Keep right**, or **Keep both**. Resolved conflict copies are kept under `conflicts/`.

## 10. AI agent tools (optional; Raf connects to no AI service)

Raf does not connect to an AI service. Its Markdown data can be read and edited by local scripts or agents. Enable **AI agent tools** in Settings to show AI-related features. External tools can propose organization plans; Raf applies plans locally.

- **AI lock** (**AI may not change this group**) protects a group from AI plans. **Instructions for AI** can record guidance on groups or tabs.
- **AI mode** **Free** applies eligible plans directly. **Needs approval** stores plans as suggestions until you review and click **Accept** or **Reject**.
- Applied plans are recorded in **AI edits**. Use **Undo** on an edit to revert it.

### Let a local agent suggest changes to open tabs

In **Local helper** mode, an agent on your computer can read your open tab list and suggest closing, grouping, ordering or annotating tabs, so you don't have to copy and paste. Set **Settings → AI → Hide from AI** first for any domains you want to omit, then turn on **Settings → AI → Let local AI agents suggest changes to open tabs**. It is off by default.

Agents that support MCP start the helper themselves. For Claude Code on Linux:

```bash
claude mcp add raf -- ~/.local/share/raf/raf-host.sh agent-mcp
```

Other agents can use the same program from the command line:

```bash
~/.local/share/raf/raf-host.sh agent-tabs
~/.local/share/raf/raf-host.sh agent-propose --snapshot SNAPSHOT_ID --plan plan.json
~/.local/share/raf/raf-host.sh agent-status PLAN_ID
```

On Windows, use `%LOCALAPPDATA%\Raf\raf-host.bat` instead.

Raf collects plans every 30 seconds. When one arrives, choose **Review AI plan** at the top of the library, check the changes and choose **Apply plan**, or choose **Reject**. Every plan from a local agent waits for you, even when **Close obvious junk automatically** is on. Raf skips a tab that moved to another page after the agent read the list. The agent can then ask whether you applied or rejected its plan.

If Raf says the helper is out of date, run the installer again.

## 11. Troubleshooting

### Native helper not found or disconnected

Check that Python 3.9+ is installed and that the browser package can start native messaging helpers. Snap and Flatpak builds may be sandboxed; the setup is not tested with them. Rerun the relevant installer from the project folder and consult [INSTALL.md](INSTALL.md). Browser background errors can be inspected in the browser's developer tools.

### Doctor check

Run the doctor command shown in [INSTALL.md](INSTALL.md). Check that `writable`, `manifest_matches` (Chromium), and `firefox_manifest_matches` (Firefox) report true, that `host_locations` lists expected registrations, and that unreadable groups and conflicts are resolved.

### Invalid settings in the local helper library

If `settings.md` contains invalid settings, Raf shows a warning at the top of the library. It ignores invalid values, keeps valid settings and requires approval for AI plans. Saving in **Settings** replaces a damaged file the helper can read and keeps the original bytes under `conflicts/settings-replaced/` for 31 days. To allow eligible AI plans to run automatically again, select **Settings → AI → Free** and click **Save**. If the helper cannot read the file, check its permissions or replace it with a known-good copy.

If Syncthing creates a `settings.sync-conflict-*.md` copy, click its filename in the library’s **Syncthing conflict** warning to compare it with the current file. This preview is read-only. A copy of a valid settings mirror is informational and you can leave it in place when choosing **Free**. On Linux, saving settings requires a filesystem that supports hard links.

If a library migration is interrupted or rolled back, the staged copy may remain in a hidden `.<library>-v2-*` folder beside the library. It can contain Markdown files synced while the new library was active.

## 12. FAQ

**How is Raf different from OneTab?**  
Raf stores groups as Markdown files on your disk and can import a OneTab text export.

**Does Raf reduce memory use?**  
Raf closes tabs when saving and opens tabs in a discarded sleeping state by default. They load when selected. The amount of memory freed depends on the sites and browser.

**Can I use Raf across computers?**  
Yes. Sync the data folder with a file synchronization tool such as Syncthing. Raf detects conflict copies and offers ways to resolve them.

**Where is the file format specified?**  
See [DATA-FORMAT.md](DATA-FORMAT.md) for the `raf/v2` format.

**Which languages does Raf support?**  
English, Turkish, Spanish, French, Arabic, Hindi, Simplified Chinese, Polish, German, Brazilian Portuguese, Japanese, Russian, Italian, Korean, Indonesian, Dutch, Ukrainian, and Vietnamese are included. The README notes that translations other than English and Turkish have not been reviewed by native speakers.

**Is telemetry or tracking included?**  
No. Raf has no account, server, analytics, or telemetry. The README describes the browser data Raf reads and confirms that it stays in the browser or goes only to the local helper. See [PRIVACY.md](../PRIVACY.md).
