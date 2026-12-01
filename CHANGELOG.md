# Changelog

All notable changes are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/). New entries are written by release-please.

## [Unreleased]

### Added
- Open **Commands** from the library's **More** menu to jump to a saved group by name or folder, or switch to **Open tabs**, **Sites**, or **Statistics**.
- Find saved tabs with the same full address in **All → By time → Search filters → Duplicate addresses**.
- Select **Agent tabs** in **Open tabs**, with optional search and **With notes**.
- Write, edit, or clear a page note with the pencil beside a tab in **Open tabs**. Search and **With notes** work with both your notes and notes approved from AI plans.
- Review exact duplicates and blank tabs across all normal windows in one step from **Open tabs → Clean up**.
- Approved notes from pasted AI plans appear under matching addresses in **Open tabs**, including after reopening the page in a later browser session.
- Live open tab count across normal windows, with an adjustable warning in **Open tabs**.
- Light, dark and system themes, nine accent colours plus a custom colour, and tinted, coloured or
  picture backgrounds (Settings → Appearance).
- Sites view: every saved site with its tab count; choosing one lists all of its tabs across groups.
- Raf logo and extension icons.
- Installers for Microsoft Edge and Vivaldi, and macOS paths in `install-linux.sh` (untested).

### Changed
- Library exports include the **Open tab warning threshold** setting. **Delete all data** resets it in browser storage.
- **Breaking:** code, native messaging protocol and data format are now in English (`raf/v2`).
  Existing v1 libraries are migrated automatically after a verified backup; v1 files stay in
  `backups/v1-<timestamp>/`.
- **Breaking:** the native host is now called `raf_host`; installers were renamed to
  `install-linux.sh` / `install-windows.ps1`. Run the installer again after updating.
- Redesigned library page: simpler header, sidebar icons, lighter group cards.

### Fixed
- Library buttons, sidebar labels, and **Open tabs** titles update their colours immediately when the theme changes. Selected labels in the sidebar and **Settings** have stronger contrast.
- **Group details**, **Group note**, and saved-tab editors retry after unrelated changes. When an edited field changes elsewhere, the dialog keeps the draft and displays a conflict message.
- **Merge** preserves separately editable tabs and their notes when a group restored from **Trash** is merged with a group containing its copies.
- Rescheduling **Snooze** to a later time preserves the new reminder when the previous alarm is already queued.
- Editing or removing a saved tab in **By folder** or **By time** affects only the selected row when older copies share a tab ID.
- **Restore tab** in **Trash** keeps the other copies in Markdown groups with older shared tab IDs.
- **Trash** keeps the edited Markdown title and extra text when you restore a group or its last tab.
- Removing an outdated saved-tab row in **By folder** or **By time** keeps the tabs that remain in its group.
- Ctrl-dragging the same saved tab into a group multiple times creates separately editable copies.
- Dropping a saved tab on a tab in another group now moves it to that group. Hold Ctrl to copy.
- **Save open tabs** leaves tabs pinned during the save open and leaves them out of **Undo last save**.
- The close button in **Open tabs** checks the listed address before closing a tab that may have navigated.
- **Undo last save** restores the addressed tabs closed by one **Close agent tabs** action across all windows.
- **Close agent tabs** leaves loading tabs open and rechecks blank tabs before closing them without saving.
- Group links in **Commands**, **By time**, and the address bar can reveal groups beyond the first page of saved groups.

## [0.2.0]

### Added
- Background tab opening, seven UI languages, Firefox and LibreWolf support, CI.
