# Data format

Everything lives in the data folder. The `raf/v2` format uses English field and folder names.
The helper still reads v1 files and safely migrates them on startup.

```
<data folder>/
├── groups/<ULID>--<slug>.md     one Markdown file per saved group (the important part)
├── folders/<ULID>.md           folders (JSON despite the extension)
├── settings.d/<device_id>.json    settings entries, one writer per device
├── settings.md                    compatibility mirror and external input (JSON)
├── ayarlar.md                     optional v1 external input (JSON)
├── trash/YYYY-MM/                deleted groups + .trash.json markers (emptied after 30 days by default)
├── autosave/YYYY-MM/             automatic snapshots of open windows
├── backups/YYYY-MM/*.zip           backups (daily and before risky operations; older than 30 days: one per month)
├── backups/index.json …           caches that can be deleted at any time
├── imports/                      retained import source files
├── conflicts/                    resolved Syncthing conflict copies
├── organize-log/                journals of applied plans (used for undo)
└── suggestions/                     plans waiting for approval
```

A group file:

```markdown
---
schema: "raf/v2"
id: "01M6ADGEHY81FVPC4GBM6X762W"
name: "Rust async"
created: "2026-11-01T02:02:41+00:00"
revision: 1
tags: ["rust"]
color: "blue"
… more fields …
---

# Rust async

- [Async book](<https://rust-lang.github.io/async-book/>) <!-- id=01M6ADGEHZ9VRTK9XM2T7FCKC9 note="read chapter 3" tags=rust,async -->
  - meta: {"added":"2026-11-01T02:02:41+00:00","open_count":0}
- [Tokio \[tutorial\]](<https://tokio.rs/tokio/tutorial>) <!-- id=01M6ADGEHZ9VRTK9XM2T7FCKCA -->
```

- **Header**: between `---` lines, one `key: value` per line; every value is JSON. `schema` must be
  `raf/v2`; v1 keys remain readable and are migrated on startup. Unsupported future schemas are refused. Unknown keys are kept.
- **Tabs**: each tab is one Markdown link line `- [title](<url>)`. `[`, `]` and `\` in titles are
  escaped with `\`. The HTML comment holds the tab id and short fields (`note` as a JSON string,
  `tags` comma-separated, other values URL-encoded). An optional indented `- meta:` line
  holds a JSON object with the remaining fields.
- **Ids** are 26-character ULIDs (time-ordered). Text outside the tab lines is preserved.
- Every write goes to a temporary file, is fsynced, read back and verified before it replaces the
  original; a write that would lose a tab line is refused.

Main fields (group header / tab):

| Field | Meaning |
|---|---|
| `name` | name |
| `created`, `updated`, `revision` | created, updated, revision counter (used for conflict detection) |
| `folder` | folder id |
| `starred`, `locked`, `archived` | starred, locked, archived |
| `tags`, `color`, `priority`, `note` | tags, color, importance 1–5, note |
| `name_source` | where the name came from: `user` (user), `automatic` (automatic), `ai` |
| `ai_locked` | AI plans may not change this group |
| `snooze_until`, `snooze_repeat` (group and tab) | next reminder; `daily`, `weekly`, `monthly`, or `monthly-29` to `monthly-31` when the day is missing from shorter months. Empty when it does not repeat |
| `added` (tab) | when the tab was saved (empty for imports without a date) |
| `pinned` (tab) | `true` when the tab was pinned at save time (only recorded with **Include pinned tabs when saving**); reopened pinned. Older files without it read as not pinned |
| `imported`, `source_order` (tab) | import time and original position in the imported list |
| `last_opened`, `open_count` (tab) | last opened from Raf, how many times |
| `original_url` (tab) | original address before tracking parameters were removed |
| `tab_group` (tab) | browser tab group (name, color, collapsed) the tab came from |
| `opener` (tab) | id of the tab in the same file it was opened from; written only when both were saved. An id that is missing from the file, or a loop, is ignored: the tab then stands on the first level. The order of the lines stays as it is |
| `container` (tab) | Firefox container the tab was in, as Firefox numbers it (`firefox-container-2`). The number belongs to one Firefox profile. The tab opens there again while Raf holds the `cookies` permission, or outside containers when that container is gone. Other browsers ignore the field and keep it |

`config.json` (next to the helper, not synced) contains `data_root` (data folder), the extension ids,
the manifest paths and optionally `language` (language of messages written by the helper and of its
command-line output; the extension sends its UI language with each request).

## Synced settings

Each helper writes one file, `settings.d/<device_id>.json`, under the library lock. The helper
creates a UUID in its local `config.json` and tracks the last counter in `settings-state.json`
beside it. Keep both files outside the synced library. A copied configuration with missing or
mismatched local state gets a new device ID and leaves the earlier device file in place.

A device file has this structure.

```json
{
  "schema": "raf/settings-device/1",
  "device": "3602ba60-44af-4d97-9239-a21d35503342",
  "entries": {
    "open_limit": {"v": 73, "c": 2, "seen": {}},
    "future_setting": {"v": {"$deleted": true}, "c": 3, "seen": {}}
  },
  "absorbed": {},
  "mirror_sha256": "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
}
```

The entry with the greatest pair `(c, device)` wins for each ordinary key. The Lamport counter
`c` advances past the highest observed counter. Device wall clocks do not order edits. A
`{"$deleted":true}` value resets a recognized key to its default and removes an unknown key.
The helper preserves unknown keys and their JSON values. Concurrent losing entries are recorded
in `conflicts/settings-*.json`.

For AI mode, a device can release an `approval` only by writing `free` with a greater counter
and a `seen` vector that covers that approval. Unseen approvals, unprocessed invalid input and
Syncthing conflicts in device replicas force `approval`. A valid compatibility mirror in a
Syncthing conflict copy contributes no AI setting. External files can request `approval`. Select
**Free** in the updated helper-connected extension to relax the mode.

`settings.md` is a JSON mirror for older helpers and also accepts edits from those helpers and
text editors. Its `_raf_mirror` member contains `device`, `sha256_body`, `vector` and the original
`body`, which lets receivers calculate the changed keys even when an editor started on an older
mirror. The hash is SHA-256 of the body excluding `_raf_mirror`, using compact JSON with sorted
keys and ASCII escapes. A valid mirror contributes no independent edits. When the body changes,
Raf uses the marker's vector for the edit counter. For files without a marker it uses the
current device vector. `absorbed` records imported snapshots by filename with their SHA-256,
values and the counter at which they were absorbed. `mirror_sha256` records the last published
mirror's byte hash.

Raf also reads the v1 `ayarlar.md` as external input. Before the first settings migration,
the helper backs up the original settings files and combines their keys in modification-time
order, subject to the AI approval rule. Raf claims a previous mirror before publishing the
replacement and retains the claimed file under `conflicts/settings-replaced/`. The next
locked operation checks for edits through an open file handle. Processed claims expire after
31 days. If an external writer recreates the mirror path during publication, its file becomes
input for the next read.

Backup ZIPs retain the settings files, including device replicas and the compatibility mirror.
The `backup.file_count` and `restore_backup.restored` response fields count a settings snapshot
once. Restoring one reapplies its effective settings while preserving any live AI approval requirement.
