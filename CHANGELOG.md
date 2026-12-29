# Changelog

All notable changes are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/). New entries are written by release-please.

## [0.4.0](https://github.com/Berkayr/Raf/compare/raf-v0.3.0...raf-v0.4.0) (2026-12-11)


### Features

* **i18n:** add German, Portuguese (Brazil), Japanese, Russian, Italian, Korean, Indonesian, Dutch, Ukrainian and Vietnamese ([dcc824f](https://github.com/Berkayr/Raf/commit/dcc824f2a0b25e14f44536f8c533f4769fae4a41))
* **i18n:** add Polish ([209437f](https://github.com/Berkayr/Raf/commit/209437fd653800c21690e21cd1735a391dda3689))
* **import:** read Tab Session Manager exports ([8ae67da](https://github.com/Berkayr/Raf/commit/8ae67daf15a22f4b62bf424d7308b2b326448917))
* **onboarding:** save tabs in one step and animate the panel ([413e27c](https://github.com/Berkayr/Raf/commit/413e27cabcc26fc1ed4bb851a2d84df539aab095))
* save pinned tabs, sort tabs in a group and back up to a folder ([bbc4071](https://github.com/Berkayr/Raf/commit/bbc4071bbae5d4738ed835a769d8f906f0dcdf0a))
* **store:** keep listing text per language and update Firefox Add-ons from it ([73b5ff4](https://github.com/Berkayr/Raf/commit/73b5ff41267ee669ea315c30dd717ba5ee09fac6))
* switch a window to another saved group ([142dc2d](https://github.com/Berkayr/Raf/commit/142dc2d1f181308faadd5584659658b73a8a2c9a))


### Bug Fixes

* **background:** restore missing reminder alarms on browser startup ([b281d5c](https://github.com/Berkayr/Raf/commit/b281d5cb5cefe9a052ef549cc1afbdf1177dadd8))
* **backup:** keep Stop from being undone by an in-flight folder backup ([1242d3e](https://github.com/Berkayr/Raf/commit/1242d3e436547086666be08294314a4c5b010e29))
* **library:** keep the list steady when saved tabs open ([8225bf1](https://github.com/Berkayr/Raf/commit/8225bf13fc50984570eb66ceebc02a3335673cb0))
* **library:** undo a sort in browser storage without the helper journal ([1caf153](https://github.com/Berkayr/Raf/commit/1caf15325ce6ae329dc808ca46c3391237235abc))
* **workspace:** undo closes only tabs the switch opened ([5919c33](https://github.com/Berkayr/Raf/commit/5919c33502bdcc8c8a26cfb5a243f10bd8befbbc))

## [0.3.0](https://github.com/Berkayr/Raf/compare/raf-v0.2.0...raf-v0.3.0) (2026-12-06)


### ⚠ BREAKING CHANGES

* English relaunch with redesign, themes and sites view ([#2](https://github.com/Berkayr/Raf/issues/2))

### Features

* background tab opening, i18n, firefox support and ci ([a6c2359](https://github.com/Berkayr/Raf/commit/a6c2359ea74e77326b53b95f2329446636fe935a))
* backup list resilience, resumable undo and user guide ([#5](https://github.com/Berkayr/Raf/issues/5)) ([2631d43](https://github.com/Berkayr/Raf/commit/2631d43456f06bb64913fe69a5e3f9448f39912d))
* **dev:** reload an unpacked copy when dev-reload.json changes ([aa998f1](https://github.com/Berkayr/Raf/commit/aa998f1acf348b1bd0c68aad47032e7323042b0d))
* English relaunch with redesign, themes and sites view ([#2](https://github.com/Berkayr/Raf/issues/2)) ([c6c016c](https://github.com/Berkayr/Raf/commit/c6c016c2944e3c89937fd8b6888782bc8a4a5ab5))
* **extension:** browser storage by default, consent and settings redesign ([1a52137](https://github.com/Berkayr/Raf/commit/1a5213778b101f30276beacf0dca92e6fa3e95de))
* **extension:** close agent tabs and copy groups as AI context ([c7cdb72](https://github.com/Berkayr/Raf/commit/c7cdb723b044bb8d9b5ad6b2e35dee13e87c648c))
* **extension:** merge tab cleanup into Raf with preview, AI plan import and undo ([b7d627d](https://github.com/Berkayr/Raf/commit/b7d627d8c94c87911df2ad8c7cb3d847851fe5f3))
* **extension:** name saved windows after their main sites ([93dd0b1](https://github.com/Berkayr/Raf/commit/93dd0b1db051bf5a60d6b4a04b093c2219b7d9c3))
* **extension:** one-way Markdown folder copy ([8f27d31](https://github.com/Berkayr/Raf/commit/8f27d31a6cacf0c7fde48a0938f55b442e76bc09))
* **extension:** two-way Markdown folder sync ([b8b1b72](https://github.com/Berkayr/Raf/commit/b8b1b7278c08d949af2a414689aaddd94f4d430f))
* import Session Buddy and Toby exports, add library keyboard shortcuts ([85add80](https://github.com/Berkayr/Raf/commit/85add8075cb8ae44ff4c7aca5f6396c0ab570cde))
* initial import of the Raf extension, native host and tests ([5e052e1](https://github.com/Berkayr/Raf/commit/5e052e1cf8885b2a673b2b7b982cb98501d63de7))
* **install:** support Brave Origin on Linux ([8249b9b](https://github.com/Berkayr/Raf/commit/8249b9b227a7c5cb55f68f8376599de0134591af))
* **library:** find saved groups and filter duplicate addresses ([cd4e3d8](https://github.com/Berkayr/Raf/commit/cd4e3d8ba3add195e76f89ec82dc6d3cff3cdf42))
* **library:** show only the matching tabs while searching ([62de7d5](https://github.com/Berkayr/Raf/commit/62de7d569e9067efc333f2ca31cea0136d46a054))
* new shelf logo with a simplified small icon ([5b3cff5](https://github.com/Berkayr/Raf/commit/5b3cff5f227b3b05bdd6b4ddc51bae1bc693909b))
* open tabs view, group export formats and optional support link ([3c017a0](https://github.com/Berkayr/Raf/commit/3c017a0831386ac00a615cb9fe044583fe6fa157))
* **panel:** add a close button inside the side panel ([c30b6a0](https://github.com/Berkayr/Raf/commit/c30b6a03833f260630137eb65f587f959c8bb35e))
* put other tabs to sleep and drag groups onto folders ([#7](https://github.com/Berkayr/Raf/issues/7)) ([6e256ea](https://github.com/Berkayr/Raf/commit/6e256ead61866deb65555d177bd6aa690d40aa94))
* **storage:** add an in-browser library store ([42eab27](https://github.com/Berkayr/Raf/commit/42eab2728bb709c21d049735b30d0f10afe135da))
* **store:** lead the listing with the shelf idea and privacy promise ([f4cab15](https://github.com/Berkayr/Raf/commit/f4cab15d563ff15b156e4803f82a283fcaab763a))
* **tabs:** preview quick cleanup and edit open tab notes ([7534626](https://github.com/Berkayr/Raf/commit/7534626b62a889f5241a2f5d7b17880ed454981b))
* **tabs:** show open tab counts and save approved AI notes ([fdf242f](https://github.com/Berkayr/Raf/commit/fdf242f40a36c3ae8f074a46f074e609da975721))
* **ui:** sidebar cleanup, optional AI tools, faster bulk open ([#4](https://github.com/Berkayr/Raf/issues/4)) ([38a8473](https://github.com/Berkayr/Raf/commit/38a847376a4423c40119d5ff5b1a7357a63d00f2))


### Bug Fixes

* **doctor:** list Edge, Vivaldi and macOS host registrations ([1354c5c](https://github.com/Berkayr/Raf/commit/1354c5c502655974183b8179377724c18a63c633))
* **extension:** accessibility, empty states and clearer helper errors ([444c39e](https://github.com/Berkayr/Raf/commit/444c39efe6958413b5be447c34badfe2be217d0a))
* **extension:** close usability and reliability gaps ([dd8209f](https://github.com/Berkayr/Raf/commit/dd8209f658f416834136bdd1499a4a4fa88ca958))
* **extension:** focus the first tab after a foreground Open all ([42a7d04](https://github.com/Berkayr/Raf/commit/42a7d044e627a957fc76f1151cd965905de7832b))
* **extension:** match synced records by id, not path ([2a96a5e](https://github.com/Berkayr/Raf/commit/2a96a5e3c095c656ac50c555c73007b43c8bee72))
* finish the last tab library round ([59478b3](https://github.com/Berkayr/Raf/commit/59478b3dcbc0da1250d6e3bf696cfe7fbc893018))
* harden helper transfer, conflict resolution and undo ([64576b1](https://github.com/Berkayr/Raf/commit/64576b13af3fb6e696e723081d7a4deb0def1c97))
* **i18n:** avoid a plural mismatch in the agent tab confirmation ([2940ae7](https://github.com/Berkayr/Raf/commit/2940ae7179148bd9ee6acb8e4ae3a9a736160419))
* keep edited notes on conflicts and allow clearing open tab notes ([52acab7](https://github.com/Berkayr/Raf/commit/52acab74b014b299c7cf2cf1a09a03773d35f477))
* **library:** accept shifted slash, keep cached theme and clean fallback titles ([de8e421](https://github.com/Berkayr/Raf/commit/de8e4215cb7cbc478d6695ad04b66ee430d1b702))
* **library:** apply the search to every group in the folder view ([84ed9aa](https://github.com/Berkayr/Raf/commit/84ed9aa66fcfa5bbc9126fecf429219c04c5afda))
* migrate v1 data written with Windows line endings ([#6](https://github.com/Berkayr/Raf/issues/6)) ([94e1ae1](https://github.com/Berkayr/Raf/commit/94e1ae125d2e5dad02bf2721b322fec7b7ed5397))
* open the library when the threshold setting cannot be migrated ([f68e910](https://github.com/Berkayr/Raf/commit/f68e9105e7a25604f8fd91bc8ebd1b1d7b74ce3a))
* **package:** keep the local dev-reload file out of store packages ([88b2cd1](https://github.com/Berkayr/Raf/commit/88b2cd1adeaf7496f1c1e5d5f3c288ffb38b12be))
* preserve saved tabs during edits, removal, and restore ([bd5172f](https://github.com/Berkayr/Raf/commit/bd5172f8945402a1538853f998ac0332f1e72a2c))
* preserve tab copies, concurrent notes, and snooze updates ([3425111](https://github.com/Berkayr/Raf/commit/3425111b9e16bd4330fb6c4693efd1aa98f9d8c0))
* **privacy:** restrict playback reads to the YouTube watch page ([815a5dd](https://github.com/Berkayr/Raf/commit/815a5ddd20601c430183a79850f10f0fd1de512c))
* **tabs:** guard tab closure and undo across windows ([9f4a863](https://github.com/Berkayr/Raf/commit/9f4a863b6dae41d5442f7807f7c6a7a65c7a7af8))
* **tabs:** protect pinned tabs and repair saved-tab drops ([96ebeae](https://github.com/Berkayr/Raf/commit/96ebeae9aa18f2ff351e2e8edf26e220aafb5fcb))
* **ui:** keep collapsed groups in large views from changing the saved compact setting ([#3](https://github.com/Berkayr/Raf/issues/3)) ([7398b92](https://github.com/Berkayr/Raf/commit/7398b92ff12a3313040b94f9b964c2c5dda12b2e))

## [Unreleased]

### Added
- See which tab a saved tab was opened from: such tabs stand indented below it, can be folded, and open as one branch.
- Put tabs you have not looked at for 1 to 72 hours to sleep automatically (**Settings → General**, off by default). Tabs are never closed.
- Save selected page text as a note from the right-click menu. Quotes are collected in a **Page quotes** group and the page stays open.
- Import bookmark HTML files from any browser and CSV link lists (such as a Raindrop export). Folders become groups; titles, dates, tags and notes are kept.
- Narrow a search with `title:`, `url:`, `site:`, `note:`, `group:`, quotes for an exact phrase and `-` to leave results out, in the library, **Open tabs**, **Commands** and the address bar.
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
