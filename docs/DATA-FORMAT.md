# Data format

Everything lives in the data folder. The `raf/v2` format uses English field and folder names.
The helper still reads v1 files and safely migrates them on startup.

```
<data folder>/
├── groups/<ULID>--<slug>.md     one Markdown file per saved group (the important part)
├── folders/<ULID>.md           folders (JSON despite the extension)
├── settings.md                    settings (JSON despite the extension)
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
| `added` (tab) | when the tab was saved (empty for imports without a date) |
| `pinned` (tab) | `true` when the tab was pinned at save time (only recorded with **Include pinned tabs when saving**); reopened pinned. Older files without it read as not pinned |
| `imported`, `source_order` (tab) | import time and original position in the imported list |
| `last_opened`, `open_count` (tab) | last opened from Raf, how many times |
| `original_url` (tab) | original address before tracking parameters were removed |
| `tab_group` (tab) | browser tab group (name, color, collapsed) the tab came from |

`config.json` (next to the helper, not synced) contains `data_root` (data folder), the extension ids,
the manifest paths and optionally `language` (language of messages written by the helper and of its
command-line output; the extension sends its UI language with each request).
