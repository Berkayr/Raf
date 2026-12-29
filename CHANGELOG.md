# Changelog

All notable changes are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/). New entries are written by release-please.

## [0.5.0](https://github.com/Berkayr/Raf/compare/raf-v0.4.0...raf-v0.5.0) (2026-12-29)


### Features

* **agents:** let local agents suggest tab changes for approval ([20f2df7](https://github.com/Berkayr/Raf/commit/20f2df7b47d85a0def9b12c0efc7f6c5f18eeff1))
* **firefox:** keep the container of a saved tab ([a3410f7](https://github.com/Berkayr/Raf/commit/a3410f7f72c0399a6b6ff47e900136f09c39c2a7))
* **i18n:** translate the settings store messages into the newer languages ([7b4df69](https://github.com/Berkayr/Raf/commit/7b4df69560d6b6b99e59b2c0bf8caf3c9d3e5aff))
* **import:** read bookmark html files and csv link lists ([53b5a37](https://github.com/Berkayr/Raf/commit/53b5a37e535b9b4f12afa61067c3785af5f2bb64))
* **import:** read the Arc browser sidebar file ([476d879](https://github.com/Berkayr/Raf/commit/476d879e02d32300f5da856c10453ee119d0fbae))
* **library:** add a link to a saved group by typing its address ([0f3573a](https://github.com/Berkayr/Raf/commit/0f3573ab9450600971b9abce097070663fe95ed6))
* **library:** copy an open window's links without closing it ([fd74a96](https://github.com/Berkayr/Raf/commit/fd74a96a3b7ad0ab97d918cdb4e21597ac6b3677))
* **library:** hide controls the browser cannot provide ([f334046](https://github.com/Berkayr/Raf/commit/f334046593b9cffa5d75feabcc073b4c45f8ff0e))
* **library:** mark drop places and add links dropped on a group ([ef1d095](https://github.com/Berkayr/Raf/commit/ef1d0954810a2c5206477041aed30f619ecfcb19))
* **library:** move selected tabs to a new or existing group ([88adcea](https://github.com/Berkayr/Raf/commit/88adcea9cfc7f0c279f911d49fea2bc0baa77c5a))
* **library:** offer undo after trashing a whole group ([751170b](https://github.com/Berkayr/Raf/commit/751170b40cfc2c19d6d196f03f65860db5381f5c))
* **library:** show saved tabs below the tab that opened them ([65f177a](https://github.com/Berkayr/Raf/commit/65f177aba24eb044feb1aa53c06b62fa91546739))
* **library:** trash selected tabs together and undo removals ([055189f](https://github.com/Berkayr/Raf/commit/055189fe11ce3c1d69b50bee173d6e597fb90b52))
* **menu:** add the current tab or a link to a saved group ([264bc95](https://github.com/Berkayr/Raf/commit/264bc95b41e3d77cbda3b46642ee6a8dcb742289))
* **open:** show a receipt when a bulk open does not fully succeed ([3d85e3f](https://github.com/Berkayr/Raf/commit/3d85e3f096130b2fbed68ddf862b4f67401d8cfb))
* **platform:** start without browser APIs that Safari does not have ([5ec7ed0](https://github.com/Berkayr/Raf/commit/5ec7ed0d06a5a6619165fe753a3c8d09c29610b6))
* **quotes:** save selected page text as a note ([94e14f5](https://github.com/Berkayr/Raf/commit/94e14f558fd314d5759fc967a4acbd780b9b0a66))
* **reminders:** show, change, remove and repeat reminders ([7675cfc](https://github.com/Berkayr/Raf/commit/7675cfc4f7632d28beb107c319c754677f5ecaab))
* **save:** skip tabs that are already in the library ([f501622](https://github.com/Berkayr/Raf/commit/f5016228f6dce4eb0af0e5c8875a29f5da3cfa47))
* **search:** accept search operators in open tabs ([2389cce](https://github.com/Berkayr/Raf/commit/2389cce4ac7a29f6f627953eedf5eaf410ab0acc))
* **search:** find open and saved tabs from Commands and the address bar ([507f355](https://github.com/Berkayr/Raf/commit/507f355c867bc1f23b61fcb7d8baf6ce6134ba31))
* **search:** match words in any order and ignore accents ([9adf067](https://github.com/Berkayr/Raf/commit/9adf06709d0ea5b274c8185841f4c05255ce1f53))
* **search:** narrow searches with fields, phrases and exclusions ([b1091ab](https://github.com/Berkayr/Raf/commit/b1091ab971cc5cbea05e0cdcd969ec6ef8f36163))
* **shortcuts:** add commands for saving selected tabs and undo ([641d486](https://github.com/Berkayr/Raf/commit/641d486598c1b187881661f3f3337dff34ce0544))
* **store:** check the listing and build a page to paste it from ([e8e1819](https://github.com/Berkayr/Raf/commit/e8e1819d984c8c97b3e16e449f5d310ee1db1173))
* **tabs:** put long untouched tabs to sleep when enabled ([3ba9aca](https://github.com/Berkayr/Raf/commit/3ba9aca3f42b02d30fad0b40e0efdf63f3874b88))
* **tabs:** show which open tabs are already saved ([3623230](https://github.com/Berkayr/Raf/commit/362323096baa007ad4ecd6829b5d0c515faec181))
* **windows:** open a saved group where its window stood ([a3d2a5a](https://github.com/Berkayr/Raf/commit/a3d2a5a4fe916e64305bbec93b5ffffc06124449))
* **workspace:** put switched tabs back into their saved tab groups ([262ddf8](https://github.com/Berkayr/Raf/commit/262ddf84b43fd20320ba82c3d44f6003a6868ae0))
* **workspaces:** bring live window links back after a browser restart ([6003226](https://github.com/Berkayr/Raf/commit/6003226f60928f253bc1097fd2a2944d4cf9b847))
* **workspaces:** show a group that is already open in another window ([6389b9c](https://github.com/Berkayr/Raf/commit/6389b9c7d1e9b821a0b4f6cf6f2fc91ebea9643c))


### Bug Fixes

* **agent:** keep plans in the order they were sent ([69c6abe](https://github.com/Berkayr/Raf/commit/69c6abe423f325de8b7d0986c6db89157da71b1c))
* **auto-close:** never treat a tab reopened by Undo as an untouched blank ([38cb1c3](https://github.com/Berkayr/Raf/commit/38cb1c30722f427f60d7857a8a21914e19c26932))
* **auto-close:** turn off fully on withdrawn consent and document sessions ([dff0269](https://github.com/Berkayr/Raf/commit/dff0269c61bba9113c26238ce6a04ab2093829e5))
* **auto-close:** wait a full day before closing a sleeping duplicate ([eee3410](https://github.com/Berkayr/Raf/commit/eee34104ee3de398a7a5940f004cf12c3b113125))
* **backup:** keep saving when the daily backup is over its size limit ([0c81b07](https://github.com/Berkayr/Raf/commit/0c81b07b554f17c31ff03ddab07176bdcfe5235f))
* **backup:** stop a slow backup from replacing a newer copy ([2c5688e](https://github.com/Berkayr/Raf/commit/2c5688ebeb26acf0af44f52f1416e37d2d96a374))
* **cleanup:** pass settings to duplicate grouping and keep keepers out of the page ([c281f1f](https://github.com/Berkayr/Raf/commit/c281f1f49bca3d260ecd97b5565601bf99f70e32))
* **helper:** keep CRLF files editable and late writes safe after a timeout ([0672c41](https://github.com/Berkayr/Raf/commit/0672c41b216bf3ee85c4e93d4bde825aa64325d9))
* **helper:** time out requests a stuck helper never answers ([b775b30](https://github.com/Berkayr/Raf/commit/b775b3007045b255fb523f0d894bc65068f8f3f4))
* **host:** follow folder renames in statistics and remove custom manifests on uninstall ([d8e0293](https://github.com/Berkayr/Raf/commit/d8e0293eb628d69277b1569c299de8bbb6f5a1dc))
* **host:** keep both tabs when sorting a group with a shared tab id ([3456ea4](https://github.com/Berkayr/Raf/commit/3456ea4cc77a5e016f7689bfd25af126278e2b59))
* **host:** refuse a manual backup that restore would reject ([4ed8e2e](https://github.com/Berkayr/Raf/commit/4ed8e2ec43062916285794d5ff04ff2edca20ad7))
* **host:** report a conflict when a group file changes during an edit ([de43fe7](https://github.com/Berkayr/Raf/commit/de43fe712352e32448766f21f66dbce0a8029a30))
* **host:** save tabs whose title contains a unicode line break ([21c7e79](https://github.com/Berkayr/Raf/commit/21c7e79856b1c13620312e4efff0ce2ef486943c))
* **i18n:** correct wrong meanings in Arabic, Hindi, Japanese, Korean and Vietnamese ([795a22a](https://github.com/Berkayr/Raf/commit/795a22aa8e7e6eb0bfae88ea2a9ee33e4bbe4407))
* **i18n:** state the agent tab confirmation and AI plan fields precisely ([31127b0](https://github.com/Berkayr/Raf/commit/31127b0dca9077a1224b5b8ed9005ed488644c93))
* **i18n:** tell AI assistants to set the action type in plans ([9baf8c9](https://github.com/Berkayr/Raf/commit/9baf8c9d91aff685c39ee9aeff1b499c3df0f324))
* **i18n:** use one term for tabs and the library in Dutch, Turkish and Chinese ([1acc0c6](https://github.com/Berkayr/Raf/commit/1acc0c66f555b20259db4035584e50e08508612b))
* **import:** keep bookmark folders with the same shown name apart ([7223ee2](https://github.com/Berkayr/Raf/commit/7223ee2b752b050b6d925738c69c72df1c589fdb))
* **import:** read broken bookmark markup in linear time ([be401e6](https://github.com/Berkayr/Raf/commit/be401e6feceda3507f94f4d8aecc2afac606a3a0))
* keep hidden blocked addresses out of AI context and accept a byte-order mark ([a128350](https://github.com/Berkayr/Raf/commit/a128350fc93e19d5c51cfb9ee66c4d396911e618))
* keep library drafts, counts and group data current during slow operations ([c97e355](https://github.com/Berkayr/Raf/commit/c97e3554429ecbad9b17d4865cc924c0ab09b034))
* keep library selection order, failed opens and Trash paging consistent ([9e18647](https://github.com/Berkayr/Raf/commit/9e18647454b909b72a8766f9a371c856254a3ae6))
* keep saved and live tabs recoverable in the background worker ([fec6938](https://github.com/Berkayr/Raf/commit/fec69385b84376f6dde92bcd724bd00344ebc3e4))
* keep the library folder setting safe across Linux reinstalls ([36bfc7e](https://github.com/Berkayr/Raf/commit/36bfc7ee4f01605b9fb184dc00df1503d3cace30))
* keep the previous store ZIP when a package build fails ([24807e5](https://github.com/Berkayr/Raf/commit/24807e5ce365785bd1814366180cbe7718b4303d))
* keep the tests on Node 20 and the package tool on Python 3.9 working ([681a9cb](https://github.com/Berkayr/Raf/commit/681a9cbffe30dc45a6861998ad330af425110386))
* **library:** accept a tab dropped while the pointer changes element ([30b8c23](https://github.com/Berkayr/Raf/commit/30b8c231c73d2118809928b828a55c0cb89768d5))
* **library:** close the gap above search in narrow windows ([3a0e8af](https://github.com/Berkayr/Raf/commit/3a0e8af9781870599fcd4433b4b8843a8a541738))
* **library:** do not add a second row when an unfinished tab move is repeated ([1b5d9b1](https://github.com/Berkayr/Raf/commit/1b5d9b1d610dc445585f03c59aa2af231c92b64b))
* **library:** do not add a tab twice when undo is repeated ([664bad7](https://github.com/Berkayr/Raf/commit/664bad7b9c3d501ea40a6839ea43b9767d713d78))
* **library:** drop an import that the merged module no longer exports ([5cc8801](https://github.com/Berkayr/Raf/commit/5cc880125fbeda6a9b7801a6eb782b6c9b6b43c5))
* **library:** drop stale Statistics redraws so nodes and listeners do not pile up ([e16fba5](https://github.com/Berkayr/Raf/commit/e16fba5551b4332ea11d11d7eb89d83667ae421a))
* **library:** keep an error that appears while the list refreshes ([6065d5d](https://github.com/Berkayr/Raf/commit/6065d5dfce4aff5f38d5e04fe732111849488cd1))
* **library:** keep saved tabs on two lines in the side panel ([c7141c7](https://github.com/Berkayr/Raf/commit/c7141c749125b8b55fadf96ebb9167a865a8dd05))
* **library:** keep the next group in place after Open all ([cc9e3da](https://github.com/Berkayr/Raf/commit/cc9e3da87f5546fa774926824f66be81a6c308d5))
* **library:** keep the undo notice open while undo runs ([02b274e](https://github.com/Berkayr/Raf/commit/02b274eb4b0aa6657245a13da29d64cf9459f039))
* **library:** keep undo working when a group or refresh fails ([98e2e35](https://github.com/Berkayr/Raf/commit/98e2e354239e2d22a06e1fe0394786a6f435a026))
* **library:** make checkboxes easier to hit ([065c696](https://github.com/Berkayr/Raf/commit/065c696793930691a4ea6f8948bb2fa22fd8e992))
* **library:** offer undo when the list cannot refresh after trashing ([4021557](https://github.com/Berkayr/Raf/commit/402155777079e207142da7c628ae35eea745093b))
* **library:** recognise an unfinished tab move after a page reload ([916ad66](https://github.com/Berkayr/Raf/commit/916ad66a42cfcfdb48b414d4c86b7846ee6b23c0))
* **library:** redraw groups a superseded refresh saw change ([6352df2](https://github.com/Berkayr/Raf/commit/6352df22499ac9cb113a46fcbb5138a0fbd3e14a))
* **library:** refuse moves that a live window link would undo ([f9cc497](https://github.com/Berkayr/Raf/commit/f9cc497452b71669666631040999d5be43241bc9))
* **library:** show first-save errors and correct link, site and chart labels ([4d9b731](https://github.com/Berkayr/Raf/commit/4d9b7315e52f6d79519fe0fc251b273028f55b95))
* **library:** stop the list scrolling when a saved tab opens ([97df84e](https://github.com/Berkayr/Raf/commit/97df84efefa4310b4531ff5ba36f51e92aef632c))
* **library:** undo beside a tab that just got its id ([153294b](https://github.com/Berkayr/Raf/commit/153294bfbc383415ff99197b0c752dce4b9a8a2e))
* **live:** match open tabs to saved rows by exact address first ([be0a963](https://github.com/Berkayr/Raf/commit/be0a963312c80b1ad10afe2826eb13c5dd51c91d))
* **notifications:** name groups in reminders the way the library shows them ([51f7bf6](https://github.com/Berkayr/Raf/commit/51f7bf64c0a2aa8e8fb4a0af1e257697c060fad2))
* **open:** open the rest of a stale selection and name a group left on the shelf ([ea23952](https://github.com/Berkayr/Raf/commit/ea239527b48d13379f79eb9946318c10dbaf1780))
* **palette:** run a command only after it is picked with the arrow keys ([0f94157](https://github.com/Berkayr/Raf/commit/0f94157b925f07f0e6e21b429320508c7a6d66cf))
* refuse to write the demo library into a used folder ([82dce66](https://github.com/Berkayr/Raf/commit/82dce66dea44553f52c2be866299dea00360f3d3))
* **reminders:** keep a delivered reminder when its date cannot be cleared ([480486b](https://github.com/Berkayr/Raf/commit/480486b762295ca13580dd91673d4facc5d12479))
* **reminders:** schedule reminders again for a group restored from trash ([6f5b7e2](https://github.com/Berkayr/Raf/commit/6f5b7e274bd5408872140dae49c0852bb5969432))
* **search:** find site names written outside ascii ([a234c76](https://github.com/Berkayr/Raf/commit/a234c76874b9e37809d4f259488e1f3969fa65ed))
* **search:** read quoted and repeated site terms correctly ([4a26516](https://github.com/Berkayr/Raf/commit/4a2651658b4e298b3025c6f0e8fb6a510f2674c9))
* **settings:** keep include_pinned in the helper settings store ([b22a984](https://github.com/Berkayr/Raf/commit/b22a9848e01c3919167441fc5351787419b4f660))
* **settings:** read settings files on Windows with newer Python versions ([24bccd8](https://github.com/Berkayr/Raf/commit/24bccd8d92730a60aad7cc150e4572001ebccb03))
* **settings:** say that open-tab notes are not exported ([acebdda](https://github.com/Berkayr/Raf/commit/acebdda7c285a33e467f7e7dda6c714f9c282ae7))
* **settings:** validate the open tabs warning threshold in the helper ([bfe04aa](https://github.com/Berkayr/Raf/commit/bfe04aa2d9b8dad02b083db194641e17b737fab0))
* **snapshots:** keep a window whose tabs did not all close ([77589b9](https://github.com/Berkayr/Raf/commit/77589b9ab4cf919fc9676c516644b3b3666e65ab))
* start the library when the side panel check fails ([a85df8a](https://github.com/Berkayr/Raf/commit/a85df8adc2e76e74f9169536d96325e40db567ee))
* stop folder sync before applying and remember files written before a failure ([1412427](https://github.com/Berkayr/Raf/commit/14124277c3d37cbc940d81d81e4d74e4540c3ffd))
* **storage:** load large libraries by paging startup groups ([e5254a1](https://github.com/Berkayr/Raf/commit/e5254a1cac256a2532cece5c9c23cb4840dd4d65))
* **storage:** resume group listing by offset so trimmed pages skip nothing ([e854365](https://github.com/Berkayr/Raf/commit/e854365168998563be67fca6692fbc8bda632521))
* **tabs:** keep restored tab groups in their own window ([28ad9d0](https://github.com/Berkayr/Raf/commit/28ad9d02d4e2755709aba7bf448ffc336a1c921b))
* **tabs:** leave blank agent tabs open when saving the others fails ([12ebac8](https://github.com/Berkayr/Raf/commit/12ebac8bfa6b50ede223d34952c3ad7197e88203))
* **trash:** keep a group reminder with the tabs still in the trash ([9f49806](https://github.com/Berkayr/Raf/commit/9f49806b7fb5f71471032efab78c0c3b03881237))
* **undo:** return tabs to their windows, places and tab groups ([ced7b57](https://github.com/Berkayr/Raf/commit/ced7b57b4622ea33ac384e77ec57d16109301f2d))
* **undo:** reuse the reopened window when undo is tried again ([8998097](https://github.com/Berkayr/Raf/commit/8998097425f8c7058aa33f1ce5c871b85f678e63))
* **workspaces:** keep a tab open when it moves to another window during a switch ([935c75a](https://github.com/Berkayr/Raf/commit/935c75af02bfeee602265d62e5437c8017827bd6))


### Reverts

* keep Enter in the command box opening the first result ([751e1d2](https://github.com/Berkayr/Raf/commit/751e1d248938416de2aa1d4aa0a388c1b4b12cdd))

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
