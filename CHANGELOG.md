# Changelog

All notable changes are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/). New entries are written by release-please.

## [Unreleased]

### Added
- Open **Commands** from the library's **More** menu to jump to a saved group by name or folder, or switch to **Open tabs**, **Sites**, or **Statistics**.
- Find saved tabs with the same full address in **All → By time → Search filters → Duplicate addresses**.
- Filter **Open tabs** to the tabs marked **Agent**, with optional search and **With notes**.
- Write or edit a page note with the pencil beside a tab in **Open tabs**. Search and **With notes** work with both your notes and notes approved from AI plans.
- Review exact duplicates and blank tabs across all normal windows in one step from **Open tabs → Clean up**.
- Approved notes from pasted AI plans appear under matching addresses in **Open tabs**, including after reopening the page in a later browser session.
- Live open tab count across normal windows, with an adjustable warning in **Open tabs**.
- Light, dark and system themes, nine accent colours plus a custom colour, and tinted, coloured or
  picture backgrounds (Settings → Appearance).
- Sites view: every saved site with its tab count; choosing one lists all of its tabs across groups.
- Raf logo and extension icons.
- Installers for Microsoft Edge and Vivaldi, and macOS paths in `install-linux.sh` (untested).

### Changed
- **Breaking:** code, native messaging protocol and data format are now in English (`raf/v2`).
  Existing v1 libraries are migrated automatically after a verified backup; v1 files stay in
  `backups/v1-<timestamp>/`.
- **Breaking:** the native host is now called `raf_host`; installers were renamed to
  `install-linux.sh` / `install-windows.ps1`. Run the installer again after updating.
- Redesigned library page: simpler header, sidebar icons, lighter group cards.

### Fixed
- **Group details** preserves newer changes to the summary, status and due date while its editor is open.
- **Group note** preserves newer changes made while its editor is open in another library page.
- **Merge** preserves separately editable tabs and their notes when a group restored from **Trash** is merged with a group containing its copies.
- Rescheduling **Snooze** to a later time preserves the new reminder when the previous alarm is already queued.
- Editing a saved tab's **Note** preserves newer changes made while the note dialog is open in another library page.
- Saved-tab edits in **By folder** and **By time** preserve changes made to the same group while an earlier edit is in progress.
- **Restore tab** in **Trash** keeps the other copies in Markdown groups with older shared tab IDs.
- **Trash** keeps extra Markdown text when you restore a group or its last tab.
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
