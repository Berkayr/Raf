#!/usr/bin/env python3
"""Raf native messaging host. Only standard-library modules are used."""
import argparse
import errno
import hashlib
import json
import logging
import math
import os
import re
import stat
import struct
import sys
import tempfile
import time
import uuid
import zipfile
import zlib
from contextlib import ExitStack, contextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import quote, unquote, urlsplit
from collections import Counter

try:
    from . import messages, legacy, migration, request_validation
except ImportError:
    import messages
    import legacy
    import migration
    import request_validation
t = messages.t
LOGGER = logging.getLogger(__name__)

HOST = 'raf_host'
# Firefox/LibreWolf add-on ID (manifest.json -> browser_specific_settings.gecko.id).
FIREFOX_ID = 'raf@raf.local'
# Native host locations: registry keys on Windows, manifest directories elsewhere.
REGISTRY_KEYS = [('Brave', r'Software\BraveSoftware\Brave-Browser\NativeMessagingHosts'),
                 ('Chrome', r'Software\Google\Chrome\NativeMessagingHosts'),
                 ('Edge', r'Software\Microsoft\Edge\NativeMessagingHosts'),
                 ('Firefox', r'Software\Mozilla\NativeMessagingHosts'),
                 ('LibreWolf', r'Software\LibreWolf\NativeMessagingHosts')]
MANIFEST_DIRS = [('Brave', '.config/BraveSoftware/Brave-Browser/NativeMessagingHosts'),
                 ('Brave Origin', '.config/BraveSoftware/Brave-Origin/NativeMessagingHosts'),
                 ('Chrome', '.config/google-chrome/NativeMessagingHosts'),
                 ('Chromium', '.config/chromium/NativeMessagingHosts'),
                 ('Edge', '.config/microsoft-edge/NativeMessagingHosts'),
                 ('Vivaldi', '.config/vivaldi/NativeMessagingHosts'),
                 ('Firefox', '.mozilla/native-messaging-hosts'),
                 ('LibreWolf', '.librewolf/native-messaging-hosts')]
MACOS_MANIFEST_DIRS = [('Brave', 'Library/Application Support/BraveSoftware/Brave-Browser/NativeMessagingHosts'),
                       ('Chrome', 'Library/Application Support/Google/Chrome/NativeMessagingHosts'),
                       ('Chromium', 'Library/Application Support/Chromium/NativeMessagingHosts'),
                       ('Edge', 'Library/Application Support/Microsoft Edge/NativeMessagingHosts'),
                       ('Vivaldi', 'Library/Application Support/Vivaldi/NativeMessagingHosts'),
                       ('Firefox', 'Library/Application Support/Mozilla/NativeMessagingHosts'),
                       ('LibreWolf', 'Library/Application Support/LibreWolf/NativeMessagingHosts')]
LIMIT = 900_000
BACKUP_FILE_LIMIT = 50_000
BACKUP_ENTRY_LIMIT = 32 * 1024 * 1024
BACKUP_BYTES_LIMIT = 256 * 1024 * 1024
GROUP = re.compile(r'^([0-9A-HJKMNP-TV-Z]{26})--[\w-]+\.md$')
# Titles may contain escaped brackets and backslashes, or an unescaped opening bracket.
# Preserve titles such as "[GitHub] ..." and "n8n[DEV]" when reading links.
LINK = re.compile(r'^- \[((?:\\.|[^\]\\])*)\]\((?:<([^>]*)>|([^)]*))\)(.*)$')
TITLE_UNESCAPE = re.compile(r'\\([\[\]\\])')
COMMENT_FIELDS = ('tags', 'color', 'priority', 'kind', 'duration', 'status', 'ai_note',
                  'cleanup_reason', 'cleanup_source', 'cleanup_rejected')


_last_uid = 0


def uid():
    """ULID-style id: 48-bit millisecond time + 80 random bits, strictly increasing per process.

    Ids created in the same millisecond keep creation order, so tab ids written together
    sort in the order they were saved."""
    global _last_uid
    alphabet = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
    n = (int(time.time() * 1000) << 80) | (uuid.uuid4().int & ((1 << 80) - 1))
    if n <= _last_uid:
        n = _last_uid + 1
    _last_uid = n
    return ''.join(alphabet[(n >> (5 * i)) & 31] for i in range(25, -1, -1))


def now():
    return datetime.now().astimezone().isoformat(timespec='seconds')


def digest(data):
    return hashlib.sha256(data.encode('utf-8')).hexdigest()


def host_locations(platform=os.name, home=None):
    """Return registered native host manifest paths for each supported browser."""
    if platform == 'nt':
        import winreg
        locations = {}
        for browser, key in REGISTRY_KEYS:
            try:
                with winreg.OpenKey(winreg.HKEY_CURRENT_USER, key + '\\' + HOST) as handle:
                    locations[browser] = winreg.QueryValueEx(handle, None)[0]
            except OSError:
                locations[browser] = None
        return locations
    base = Path.home() if home is None else Path(home)
    directories = MACOS_MANIFEST_DIRS if platform == 'darwin' else MANIFEST_DIRS
    return {browser: (str(path) if path.exists() else None)
            for browser, folder in directories
            for path in [base / folder / (HOST + '.json')]}


def val(raw):
    try:
        return json.loads(raw)
    except ValueError:
        return raw.strip().strip('"\'')


def response_page(content, summary, request):
    offset = request.get('offset', 0)
    expected = request.get('expected_summary')
    if type(offset) is not int or not 0 <= offset <= len(content):
        raise ValueError(t('revision_conflict'))
    if (offset or expected is not None) and expected != summary:
        raise ValueError(t('revision_conflict'))
    # JSON may escape one character as six bytes. Keep frame overhead outside the chunk budget.
    end = offset + LIMIT // 6
    return {'chunk': content[offset:end], 'summary': summary,
            'next_offset': end if end < len(content) else None}


def parse(text):
    text = legacy.markdown(text)
    if not text.startswith('---\n'):
        raise ValueError(t('yaml_missing'))
    pos = text.find('\n---\n', 4)
    if pos < 0:
        raise ValueError(t('yaml_unclosed'))
    fields = {}
    for line in text[4:pos].splitlines():
        if line and not line.startswith('#') and not line[0].isspace():
            if ':' not in line:
                raise ValueError(t('header_line_broken'))
            k, v = line.split(':', 1)
            fields[k.strip()] = val(v.strip())
    if fields.get('schema') != 'raf/v2':
        raise ValueError(t('schema_unsupported', schema=fields.get('schema')))
    tabs = []
    for line in text[pos + 5:].splitlines():
        if line.startswith('  - meta: ') and tabs:
            try:
                tabs[-1].update(json.loads(line[len('  - meta: '):]))
            except (ValueError, TypeError):
                pass
            continue
        m = LINK.match(line)
        if m:
            comment = m.group(4)
            ident = re.search(r'\bid=([0-9A-HJKMNP-TV-Z]{26})', comment)
            note = re.search(r'\bnote=("(?:\\.|[^"\\])*")', comment)
            added = re.search(r'\badded=([^\s>]+)', comment)
            item = {'id': ident.group(1) if ident else None, 'title': TITLE_UNESCAPE.sub(r'\1', m.group(1)),
                         'url': m.group(2) if m.group(2) is not None else m.group(3),
                         'note': json.loads(note.group(1)) if note else '',
                         'added': added.group(1) if added else None, 'raw': line}
            for key in COMMENT_FIELDS:
                encoded = re.search(r'\b' + key + r'=([^\s>]+)', comment)
                if not encoded:
                    continue
                raw = encoded.group(1)
                if key == 'tags':
                    item[key] = [unquote(part) for part in raw.split(',')]
                elif key in ('priority', 'duration'):
                    item[key] = int(unquote(raw))
                elif key == 'cleanup_rejected':
                    item[key] = raw == 'true'
                else:
                    item[key] = unquote(raw)
            tabs.append(item)
    return legacy.normalize({'fields': fields, 'tabs': tabs, 'body': text[pos + 5:]})


def update_header(old, updates):
    old = legacy.markdown(old)
    pos = old.find('\n---\n', 4)
    lines = old[4:pos].splitlines()
    result, used, skip = [], set(), False
    for line in lines:
        if line and not line[0].isspace() and not line.startswith('#') and ':' in line:
            key = line.split(':', 1)[0].strip()
            skip = key in updates
            if skip:
                result.append(f'{key}: {scalar(updates[key])}')
                used.add(key)
                continue
        if skip and (not line or line[0].isspace()):
            continue
        skip = False
        result.append(line)
    for key, value in updates.items():
        if key not in used:
            result.append(f'{key}: {scalar(value)}')
    return '---\n' + '\n'.join(result) + '\n---\n'


def scalar(v):
    return json.dumps(v, ensure_ascii=False, separators=(',', ':'))


def render(fields, tabs, body_extra=''):
    lines = ['---'] + [f'{k}: {scalar(v)}' for k, v in fields.items()] + ['---', '', '# ' + str(fields.get('name', t('name_new_group'))), '']
    for tab in tabs:
        title = re.sub(r'([\[\]\\])', r'\\\1', str(tab.get('title') or tab.get('url') or '').replace('\n', ' '))
        url = str(tab.get('url') or '').replace('>', '%3E')
        meta = f"id={tab.get('id') or uid()}"
        if tab.get('note'):
            note = str(tab['note']).replace('\n', ' ')
            meta += ' note=' + json.dumps(note, ensure_ascii=False)
        for key in COMMENT_FIELDS:
            value = tab.get(key)
            if value is None or value == '' or value == []:
                continue
            if key == 'tags':
                encoded = ','.join(quote(str(part), safe='') for part in value)
            elif isinstance(value, bool):
                encoded = 'true' if value else 'false'
            else:
                encoded = quote(str(value), safe='')
            meta += f' {key}={encoded}'
        lines.append(f'- [{title}](<{url}>) <!-- {meta} -->')
        details = {k: tab[k] for k in ('added', 'imported', 'source', 'last_opened',
                  'open_count', 'source_window', 'tab_group', 'system', 'original_url',
                  'snooze_until', 'cleanup_date', 'cleanup_description')
                   if k in tab and tab[k] is not None}
        details.update({k: v for k, v in tab.items() if k not in
                        {'id', 'title', 'url', 'note', 'raw', 'valid', *COMMENT_FIELDS}
                        and k not in details
                        and v is not None})
        if details:
            lines.append('  - meta: ' + scalar(details))
    if body_extra:
        lines += ['', body_extra.rstrip('\n')]
    return '\n'.join(lines) + '\n'


def import_onetab(text):
    groups, group, invalid = [], [], []
    source_order = 0
    for n, raw in enumerate(text.splitlines(), 1):
        if not raw.strip():
            if group:
                groups.append(group)
                group = []
            continue
        address, sep, title = raw.partition(' | ')
        address = address.strip()
        title = title.strip() if sep else address
        try:
            valid = urlsplit(address).scheme in ('https', 'http', 'file', 'chrome', 'chrome-extension')
        except ValueError:
            valid = False
        tab = {'id': uid(), 'title': title, 'url': address, 'valid': valid,
               'source_order': source_order}
        source_order += 1
        group.append(tab)
        if not valid:
            invalid.append({'line': n, 'text': raw})
    if group:
        groups.append(group)
    return {'groups': groups, 'invalid': invalid, 'group_count': len(groups),
            'tab_count': sum(map(len, groups))}


def effective_time(tab, fields):
    """Return a sortable UTC instant, with imported tabs at their import instant."""
    value = tab.get('added') or tab.get('imported') or fields.get('imported')
    if not value:
        return 0.0
    try:
        moment = datetime.fromisoformat(value.replace('Z', '+00:00'))
        return moment.replace(tzinfo=timezone.utc).timestamp() if moment.tzinfo is None else moment.timestamp()
    except (TypeError, ValueError, OverflowError):
        return 0.0


def valid_index_entry(name, entry):
    if (not isinstance(entry, dict) or type(entry.get('mtime')) is not int
            or type(entry.get('size')) is not int or entry['size'] < 0):
        return False
    summary, document = entry.get('summary'), entry.get('document')
    if not isinstance(summary, dict) or not isinstance(document, dict):
        return False
    fields, tabs = document.get('fields'), document.get('tabs')
    if not isinstance(fields, dict) or not isinstance(tabs, list):
        return False
    group = GROUP.fullmatch(name)
    newest = summary.get('newest_tab')
    return (group is not None and fields.get('schema') == 'raf/v2'
            and group[1] == fields.get('id') == summary.get('id')
            and isinstance(summary.get('file'), str) and Path(summary['file']).name == name
            and isinstance(summary.get('summary'), str)
            and re.fullmatch(r'[0-9a-f]{64}', summary['summary']) is not None
            and 'name' in summary and 'revision' in summary
            and (summary.get('name') is None or isinstance(summary['name'], str))
            and (summary.get('revision') is None or type(summary['revision']) is int)
            and type(summary.get('tab_count')) is int and summary['tab_count'] == len(tabs)
            and (type(newest) is int or type(newest) is float and math.isfinite(newest))
            and isinstance(summary.get('last_opened'), str)
            and all(isinstance(tab, dict) and isinstance(tab.get('url'), str)
                    and isinstance(tab.get('title'), str)
                    and (isinstance(tab.get('id'), str) or
                         tab.get('id') is None and isinstance(tab.get('raw'), str)) for tab in tabs))


class Raf:
    def __init__(self, config, auto_migrate=True):
        self.config_path = Path(config).resolve()
        if not self.config_path.exists() and self.config_path.name == 'config.json':
            self.config_path = self.config_path.with_name(next(k for k,v in legacy.PATHS.items() if v == 'config.json'))
        cfg = legacy.normalize(json.loads(self.config_path.read_text(encoding='utf-8')))
        self.root = Path(cfg['data_root']).expanduser().resolve()
        self.language = messages.normalize(cfg.get('language')) or messages.default_language()
        self.undo_path = self.config_path.with_name('last-save.json')
        self.restore_pending = self.config_path.with_name('restore-pending.zip')
        self.settings_pending = self.root / '.raf-settings-pending'
        self._logged_legacy_settings = False
        self._index_dirty = False
        self._operation_writes = None
        with messages.language(self.language):
            if os.path.lexists(self.restore_pending) or os.path.lexists(self.settings_pending):
                with self.lock():
                    pass
            if auto_migrate:
                migration.migrate(self.root, automatic=True)
        self.extension_id = cfg.get('extension_id', '')
        self.manifest_path = cfg.get('manifest_path')
        self.firefox_id = cfg.get('firefox_id', FIREFOX_ID)
        self.firefox_manifest_path = cfg.get('firefox_manifest_path')
        # The request locale overrides the configured message language.
        self.signature_path = self.config_path.with_name('signatures.json')
        self.legacy_undo_path = self.config_path.with_name(next(k for k,v in legacy.PATHS.items() if v == 'last-save.json'))
        self.legacy_signature_path = self.config_path.with_name(next(k for k,v in legacy.PATHS.items() if v == 'signatures.json'))
        try:
            source = self.signature_path if self.signature_path.exists() else self.legacy_signature_path
            self.changes = {legacy.path_name(k): v for k,v in json.loads(source.read_text(encoding='utf-8')).items()}
        except (OSError, ValueError):
            self.changes = {}
        self._group_cache = {}
        self._statistics_cache = None
        self._today_backup = None
        self._file_list_cache = None
        counter_cache = self.root / 'backups' / 'count-cache.json'
        try:
            self._count_cache = legacy.normalize(json.loads(counter_cache.read_text(encoding='utf-8')))
        except (OSError, ValueError):
            self._count_cache = {}
        self._count_cache_dirty = False
        self._index_entries, invalid = self.read_index()
        if invalid or self._index_dirty:
            with self.lock():
                entries, invalid = self.read_index()
                self._index_entries = {} if self._index_dirty else entries
                self._index_dirty |= invalid
                self.rebuild_index()

    def read_index(self):
        try:
            text = self.read_library_text(self.path('backups/index.json'))
        except UnicodeDecodeError:
            return {}, True
        except (OSError, ValueError):
            return {}, False
        try:
            entries = json.loads(text)
        except ValueError:
            return {}, True
        if not isinstance(entries, dict):
            return {}, True
        valid = {name: entry for name, entry in entries.items() if valid_index_entry(name, entry)}
        return valid, valid.keys() != entries.keys()

    @contextmanager
    def staged_json(self, path, value):
        path.parent.mkdir(parents=True, exist_ok=True)
        temp = None
        try:
            with tempfile.NamedTemporaryFile('w', encoding='utf-8', dir=path.parent,
                                             prefix='.raf-', delete=False) as out:
                temp = Path(out.name)
                json.dump(value, out, ensure_ascii=False, indent=2)
                out.flush()
                os.fsync(out.fileno())
            yield temp
        finally:
            if temp is not None:
                temp.unlink(missing_ok=True)

    def write_json(self, path, value):
        with self.staged_json(path, value) as temp, self.track_writes(path, replacement=temp):
            os.replace(temp, path)

    def settings(self, *, for_write=False, snapshot=None, claimed=None, invalid=None, legacy_only=False):
        defaults = {'clean_tracking': False, 'excluded_domains': [], 'duplicates': 'allow',
                    'duplicate_title': 'keep', 'autosave_minutes': 15, 'autosave_count': 50,
                    'autosave_days': 14, 'rules': [], 'open_limit': 100,
                    'show_tab_date': True, 'confirm_open': True,
                    'open_confirmation_threshold': 8, 'open_target': 'current', 'discard_tabs': True,
                    'open_in_background': True,
                    'open_batch_size': 5, 'trash_retention': '30',
                    'open_library_after_save': False, 'show_legacy_marks': False,
                    'color_meanings': {}, 'ai_mode': 'free', 'cleanup_rules': []}
        old = self.root / 'ayarlar.md'
        path = old if legacy_only else self.root / 'settings.md'
        corrupt = claimed is None and os.path.lexists(self.settings_pending)
        values = {}
        data = info = None
        try:
            try:
                if legacy_only:
                    self.checked_path(path)
                info = (claimed or path).lstat()
            except FileNotFoundError:
                if claimed is not None or legacy_only:
                    raise
                path = old
                info = self.checked_path(path).lstat()
            if path != old and not self._logged_legacy_settings and os.path.lexists(old):
                LOGGER.warning('Ignoring %s because settings.md is authoritative', old.name)
                self._logged_legacy_settings = True
            if not stat.S_ISREG(info.st_mode):
                raise ValueError(t('path_invalid'))
            data = self.read_library_bytes(claimed or path)
            if snapshot is not None:
                snapshot[path] = (info.st_mtime_ns, data)
            obj = json.loads(data.decode('utf-8'))
            if not isinstance(obj, dict):
                raise ValueError(t('setting_invalid'))
            known = {key: value for key, value in obj.items()
                     if legacy.KEYS.get(key, key) in request_validation.SETTING_KEYS or key == 'schema'}
            normalized = legacy.normalize(known)
            # Match the extension's migration of the removed opening target.
            if normalized.get('open_target') == 'incognito':
                normalized['open_target'] = 'new'
        except (OSError, ValueError, RecursionError) as error:
            if info is not None or claimed is not None or not isinstance(error, FileNotFoundError):
                if for_write or (invalid is not None and data is None):
                    self.fail_settings_write(path, error, data)
                LOGGER.warning('Skipping %s: %s', path, error)
                corrupt = True
        else:
            values.update((key, value) for key, value in obj.items() if key not in known)
            for key, value in normalized.items():
                try:
                    request_validation.settings({key: value})
                except ValueError as error:
                    if for_write:
                        self.fail_settings_write(path, error, data)
                    LOGGER.warning('Ignoring invalid setting %s in %s', key, path)
                    corrupt = True
                else:
                    values[key] = value
        if corrupt or (claimed is None and os.path.lexists(self.settings_pending)):
            values['ai_mode'] = 'approval'
            if invalid is not None:
                invalid.append(True)
        return {**defaults, **values}

    @staticmethod
    def merge_settings(base, ours, theirs):
        missing = object()
        value = dict(theirs)
        overlap = False
        for key in base.keys() | ours.keys():
            before = base.get(key, missing)
            after = ours.get(key, missing)
            if before == after:
                continue
            if before != theirs.get(key, missing):
                overlap = True
            elif after is missing:
                value.pop(key, None)
            else:
                value[key] = after
        if 'approval' in (base['ai_mode'], ours['ai_mode'], theirs['ai_mode']):
            value['ai_mode'] = 'approval'
        return value, overlap

    @staticmethod
    def archive_settings_edit(path, data, suffix=''):
        stamp = datetime.now().strftime('%Y%m%d-%H%M%S-%f')
        with tempfile.NamedTemporaryFile(dir=path.parent, prefix=f'{path.name}.conflict-{stamp}-',
                                         suffix=suffix, delete=False) as stream:
            conflict = Path(stream.name)
            try:
                stream.write(data)
                stream.flush()
                os.fsync(stream.fileno())
            except OSError:
                stream.close()
                conflict.unlink()
                raise
        LOGGER.warning('Preserved a concurrent settings edit in %s', conflict.name)

    def preserve_settings_edits(self, previous, current, *, requested=None):
        for path, entry in current.items():
            if path not in previous or previous[path][1] != entry[1]:
                self.archive_settings_edit(path, entry[1])
        if requested is not None:
            data = json.dumps(requested, ensure_ascii=False, indent=2).encode('utf-8')
            self.archive_settings_edit(self.root / 'settings.md', data, suffix='-raf')

    @staticmethod
    def publish_settings_file(source, target):
        """Publish a staged path or prepare it at the publication boundary."""
        if callable(source):
            source = source()
        if os.name == 'nt':
            os.rename(source, target)
        else:
            os.link(source, target, follow_symlinks=False)

    def recover_settings(self):
        saved = self.settings_pending
        if not os.path.lexists(saved):
            return
        path = self.root / 'settings.md'
        if not stat.S_ISREG(self.checked_path(saved).lstat().st_mode):
            raise ValueError(t('path_invalid'))
        try:
            self.publish_settings_file(saved, path)
        except FileExistsError:
            conflict = path.with_name(f'settings.sync-conflict-{uuid.uuid4().hex}.md')
            self.publish_settings_file(saved, conflict)
        saved.unlink(missing_ok=True)

    def write_settings(self, base, ours, expected):
        path = self.path('settings.md')
        old = self.root / 'ayarlar.md'
        saved = self.settings_pending
        requested = ours
        for _ in range(3):
            with ExitStack() as staged:
                temp = staged.enter_context(self.staged_json(path, ours))
                current = {}
                published = {}
                claimed = None
                try:
                    source = self.checked_path(path)
                    try:
                        info = source.lstat()
                    except FileNotFoundError:
                        info = None
                    if info is not None:
                        if not stat.S_ISREG(info.st_mode):
                            self.fail_settings_write(path, ValueError(t('path_invalid')))
                        if os.name != 'nt':
                            # Verify hard-link support before moving the existing file.
                            probe = temp.with_name(temp.name + '-link')
                            os.link(temp, probe)
                            probe.unlink()
                        try:
                            os.replace(source, saved)
                        except FileNotFoundError:
                            pass
                        else:
                            claimed = saved
                    value = ours

                    def prepare():
                        nonlocal value
                        theirs = self.settings(for_write=True, snapshot=current, claimed=claimed)
                        if current != expected:
                            value, overlap = self.merge_settings(base, ours, theirs)
                            if overlap:
                                self.preserve_settings_edits(expected, current, requested=requested)
                        candidate = temp if value == ours else staged.enter_context(self.staged_json(path, value))
                        if claimed is not None or old in current:
                            published[path] = (candidate.stat().st_mtime_ns, candidate.read_bytes())
                        return candidate

                    if claimed is None:
                        # The legacy file can still change before the first publication.
                        candidate = prepare
                    else:
                        candidate = prepare()
                    try:
                        self.publish_settings_file(candidate, path)
                    except FileExistsError:
                        self.settings(for_write=True)
                        self.fail_settings_write(path, ValueError(t('conflict_changed')))
                    if claimed is None and old not in current:
                        break
                    late = {}
                    invalid = []
                    for _ in range(1 if claimed is None else 2):
                        latest = self.settings(snapshot=late, claimed=claimed, invalid=invalid,
                                               legacy_only=claimed is None)
                        if late != current:
                            break
                    if claimed is None and not late:
                        break
                    if late == current:
                        if claimed is not None:
                            saved.unlink(missing_ok=True)
                        break
                    overlap = False
                    if invalid:
                        revised = {**value, 'ai_mode': 'approval'}
                    else:
                        revised, overlap = self.merge_settings(base, ours, latest)
                    self.preserve_settings_edits(current, late, requested=requested if overlap else None)
                    if value['ai_mode'] == 'approval':
                        revised['ai_mode'] = 'approval'
                    if claimed is not None:
                        saved.unlink(missing_ok=True)
                    if revised == value:
                        break
                    # Reuse the no-overwrite save path for a correction after publication.
                    base, ours, expected = value, revised, published
                except OSError as error:
                    self.fail_settings_write(path, error)
                finally:
                    self.recover_settings()
        else:
            self.fail_settings_write(path, ValueError(t('conflict_changed')))

    def fail_settings_write(self, path, error, data=None):
        if data is None:
            raise ValueError(t('file_error', file=path.name, error=error)) from error
        stamp = datetime.now()
        flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, 'O_BINARY', 0)
        try:
            while True:
                copy = path.with_name(path.name + stamp.strftime('.corrupt-%Y%m%d-%H%M%S'))
                try:
                    fd = os.open(copy, flags, 0o600)
                    break
                except FileExistsError:
                    stamp += timedelta(seconds=1)
            try:
                with os.fdopen(fd, 'wb') as stream:
                    stream.write(data)
                    stream.flush()
                    os.fsync(stream.fileno())
            except OSError:
                copy.unlink(missing_ok=True)
                raise
        except OSError as copy_error:
            raise ValueError(t('file_error_copy_failed', file=path.name, error=error,
                               copy_error=copy_error)) from copy_error
        raise ValueError(t('file_error_with_copy', file=path.name, copy=copy.name,
                           error=error)) from error

    @staticmethod
    def valid_folder(item):
        return (request_validation.identifier(item.get('id')) and isinstance(item.get('name'), str)
                and (item.get('parent') is None or request_validation.identifier(item['parent']))
                and type(item.get('order', 0)) is int and type(item.get('pinned', False)) is bool)

    @staticmethod
    def valid_suggestion(item):
        plan = item.get('plan')
        return (isinstance(item.get('author'), str) and isinstance(plan, dict)
                and isinstance(plan.get('ops'), list)
                and all(isinstance(operation, dict) for operation in plan['ops']))

    def require_library_record(self, path, valid):
        try:
            item = legacy.normalize(json.loads(self.read_library_text(path)))
            if not isinstance(item, dict) or not valid(item):
                raise ValueError(t('request_invalid'))
            return item
        except (OSError, ValueError, RecursionError) as error:
            raise ValueError(t('file_error', file=path.name, error=error)) from error

    def read_library_records(self, paths, valid):
        for path in paths:
            try:
                yield path, self.require_library_record(path, valid)
            except ValueError as error:
                LOGGER.warning('Skipping %s: %s', path, error)

    def folder_files(self):
        directories = [self.root / name for name in ('folders', next(k for k,v in legacy.PATHS.items() if v == 'folders'))]
        return [p for directory in directories for p in self.library_files(directory, '*')
                if re.fullmatch(r'[0-9A-HJKMNP-TV-Z]{26}\.(md|json)', p.name)]

    @contextmanager
    def lock(self):
        lock_path = self.root / '.raf.lock'

        def open_lock(name, flags):
            return os.open(name, flags | getattr(os, 'O_NOFOLLOW', 0), 0o666)

        with ExitStack() as files:
            try:
                self.root.mkdir(parents=True, exist_ok=True)
                stream = files.enter_context(open(self.checked_path(lock_path), 'a+b', opener=open_lock))
                stream.seek(0, os.SEEK_END)
                if stream.tell() == 0:
                    stream.write(b'0')
                    stream.flush()
                stream.seek(0)
                if os.name == 'nt':
                    import msvcrt
                    msvcrt.locking(stream.fileno(), msvcrt.LK_LOCK, 1)
                else:
                    import fcntl
                    fcntl.flock(stream.fileno(), fcntl.LOCK_EX)
            except PermissionError:
                LOGGER.error('Permission denied while acquiring Raf library lock %s', lock_path)
                raise
            try:
                self.recover_restore()
                self.recover_settings()
                yield
            finally:
                stream.seek(0)
                if os.name == 'nt':
                    msvcrt.locking(stream.fileno(), msvcrt.LK_UNLCK, 1)
                else:
                    fcntl.flock(stream.fileno(), fcntl.LOCK_UN)

    def path(self, relative):
        if not isinstance(relative, str) or not relative or '\\' in relative:
            raise ValueError(t('path_invalid'))
        parts = Path(relative).parts
        if Path(relative).is_absolute() or any(x in ('..', '.') for x in parts):
            raise ValueError(t('path_escape'))
        return self.checked_path(self.root.joinpath(*parts))

    def checked_path(self, path, *, root=None):
        current = self.root if root is None else root
        relative = path.relative_to(current)
        for part in ('', *relative.parts):
            current /= part
            try:
                info = current.lstat()
            except FileNotFoundError:
                break
            if stat.S_ISLNK(info.st_mode) or getattr(info, 'st_file_attributes', 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT:
                raise ValueError(t('symlink_escape'))
        return path

    def library_files(self, directory, pattern, *, recursive=False):
        try:
            self.checked_path(directory)
        except ValueError:
            return
        paths = directory.rglob(pattern) if recursive else directory.glob(pattern)
        for path in paths:
            try:
                if self.checked_path(path).is_file():
                    yield path
            except ValueError:
                continue

    def open_library_file(self, path, mode, **options):
        return self.open_bounded_file(self.root, path, mode, **options)

    def open_bounded_file(self, root, path, mode, **options):
        self.checked_path(path, root=root)
        if os.open not in os.supports_dir_fd or not hasattr(os, 'O_NOFOLLOW'):
            return path.open(mode, **options)
        parts = path.relative_to(root).parts
        directory_flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW

        def open_at_root(_name, flags):
            with ExitStack() as directories:
                parent = os.open(root, directory_flags)
                directories.callback(os.close, parent)
                for part in parts[:-1]:
                    parent = os.open(part, directory_flags, dir_fd=parent)
                    directories.callback(os.close, parent)
                fd = os.open(parts[-1], flags | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=parent)
                try:
                    if not stat.S_ISREG(os.fstat(fd).st_mode):
                        raise ValueError(t('path_invalid'))
                    return fd
                except BaseException:
                    os.close(fd)
                    raise

        return open(path, mode, opener=open_at_root, **options)

    def read_library_bytes(self, path):
        with self.open_library_file(path, 'rb') as stream:
            return stream.read()

    def read_library_text(self, path):
        with self.open_library_file(path, 'r', encoding='utf-8') as stream:
            return stream.read()

    def atomic(self, p, data):
        self.checked_path(p)
        parsed = parse(data)
        # Every emitted tab link must be readable to prevent data loss on rewrite.
        body = data[data.find('\n---\n', 4) + 5:]
        link_lines = sum(1 for line in body.splitlines() if line.startswith('- ['))
        if link_lines != len(parsed['tabs']):
            raise ValueError(t('write_unreadable_lines', lines=link_lines, read=len(parsed['tabs'])))
        p.parent.mkdir(parents=True, exist_ok=True)
        temp = None
        backup = None
        try:
            with tempfile.NamedTemporaryFile('w', encoding='utf-8', newline='\n', dir=p.parent, prefix='.raf-', delete=False) as f:
                temp = Path(f.name)
                f.write(data)
                f.flush()
                os.fsync(f.fileno())
            if p.exists():
                with tempfile.NamedTemporaryFile(dir=p.parent, prefix='.raf-', delete=False) as previous:
                    backup = Path(previous.name)
                    with self.open_library_file(p, 'rb') as source:
                        previous.write(source.read())
                    previous.flush()
                    os.fsync(previous.fileno())
            with self.track_writes(p, replacement=temp, group_tabs=len(parsed['tabs'])):
                os.replace(temp, self.checked_path(p))
            self._file_list_cache = None
            try:
                actual = self.read_library_text(p)
                parse(actual)
                if digest(actual) != digest(data):
                    raise IOError(t('write_verify_failed'))
            except Exception:
                if backup and backup.exists():
                    recovery, backup = backup, None
                    os.replace(recovery, self.checked_path(p))
                else:
                    p.unlink(missing_ok=True)
                raise
            return digest(actual)
        finally:
            if temp and temp.exists():
                temp.unlink()
            if backup and backup.exists():
                backup.unlink()

    def atomic_bytes(self, p, content):
        doc = parse(content.decode('utf-8'))
        self.replace_bytes(p, content, group_tabs=len(doc['tabs']))
        self._file_list_cache = None
        if self.read_library_bytes(p) != content:
            raise IOError(t('write_verify_failed'))

    def replace_bytes(self, p, content, *, group_tabs=0):
        if p != self.undo_path:
            self.checked_path(p)
        p.parent.mkdir(parents=True, exist_ok=True)
        temp = None
        try:
            with tempfile.NamedTemporaryFile(dir=p.parent, prefix='.raf-', delete=False) as stream:
                temp = Path(stream.name)
                stream.write(content)
                stream.flush()
                os.fsync(stream.fileno())
            with self.track_writes(p, replacement=temp, group_tabs=group_tabs):
                os.replace(temp, p if p == self.undo_path else self.checked_path(p))
        finally:
            if temp is not None:
                temp.unlink(missing_ok=True)

    def files(self):
        directories = [self.root / name for name in ('groups', next(k for k,v in legacy.PATHS.items() if v == 'groups'))]
        stamp = tuple(p.lstat().st_mtime_ns if p.exists() else None for p in directories)
        if self._file_list_cache and self._file_list_cache[0] == stamp:
            return self._file_list_cache[1]
        files = sorted(p for folder in directories for p in self.library_files(folder, '*.md')
                       if GROUP.fullmatch(p.name))
        self._file_list_cache = (stamp, files, {p.name[:26]: p for p in files})
        return files

    def group_path(self, ident):
        if not isinstance(ident, str) or not re.fullmatch(r'[0-9A-HJKMNP-TV-Z]{26}', ident):
            raise ValueError(t('group_id_invalid'))
        self.files()
        p = self._file_list_cache[2].get(ident) if self._file_list_cache else None
        if p is None:
            raise FileNotFoundError(ident)
        return self.checked_path(p)

    def backup_files(self):
        if not self.root.exists():
            return []
        return sorted(p for p in self.library_files(self.root, '*', recursive=True)
                      if not self.backup_internal_path(legacy.path_name(p.relative_to(self.root).as_posix())))

    @staticmethod
    def backup_internal_path(normalized):
        return any(part in ('backups', '.raf.lock', '.stversions', '.stfolder') or part.startswith('.raf-')
                   for part in normalized.split('/'))

    @staticmethod
    def check_backup_budget(count, largest, total):
        if count > BACKUP_FILE_LIMIT or largest > BACKUP_ENTRY_LIMIT or total > BACKUP_BYTES_LIMIT:
            raise ValueError(t('backup_too_large'))

    def backup(self, reason='manual'):
        reason = re.sub(r'[^a-zA-Z0-9_-]+', '-', str(reason)).strip('-')[:50] or 'manual'
        dest = self.backup_destination(reason)
        files, groups, tabs = self.write_backup_archive(dest)
        self.prune_backups()
        return {'file': dest.relative_to(self.root).as_posix(),
                'file_count': files, 'size': dest.stat().st_size,
                'date': now(), 'reason': reason, 'group_count': groups, 'tab_count': tabs}

    def backup_destination(self, reason):
        stamp = datetime.now().strftime('%Y-%m/%Y-%m-%dT%H-%M-%S-%f')
        return self.path(f'backups/{stamp}--{reason}.zip')

    def restore_marker_comment(self):
        # Keep the local path out of the backup published to the shared library.
        return hashlib.sha256(os.fsencode(os.path.normcase(self.root))).hexdigest().encode('ascii')

    def write_backup_archive(self, dest):
        pending = dest == self.restore_pending
        root = self.config_path.parent if pending else self.root
        if pending and (root == self.root or self.root in root.parents):
            raise ValueError(t('restore_config_inside_library'))
        self.checked_path(dest, root=root)
        paths = self.backup_files()
        self.check_backup_budget(len(paths), 0, 0)
        fingerprints = {}
        total = 0
        dest.parent.mkdir(parents=True, exist_ok=True)
        temp = None
        try:
            with tempfile.NamedTemporaryFile(dir=dest.parent, prefix='.raf-', delete=False) as stream:
                temp = Path(stream.name)
                with zipfile.ZipFile(stream, 'w', compression=zipfile.ZIP_DEFLATED) as archive:
                    if pending:
                        archive.comment = self.restore_marker_comment()
                    for path in paths:
                        with self.open_library_file(path, 'rb') as source:
                            size = os.fstat(source.fileno()).st_size
                            self.check_backup_budget(len(paths), size, total + size)
                            data = source.read(min(BACKUP_ENTRY_LIMIT, BACKUP_BYTES_LIMIT - total) + 1)
                        total += len(data)
                        self.check_backup_budget(len(paths), len(data), total)
                        archive.writestr(path.relative_to(self.root).as_posix(), data)
                        fingerprints[path] = hashlib.sha256(data).digest()
                stream.flush()
                os.fsync(stream.fileno())
            groups = tabs = verified = 0
            for path, data, count in self.backup_entries(temp, restore=True, pending=pending):
                if hashlib.sha256(data).digest() != fingerprints.get(path):
                    raise IOError(t('backup_digest_mismatch', name=path.name))
                verified += 1
                if count is not None:
                    groups += 1
                    tabs += count
            if verified != len(fingerprints):
                raise IOError(t('backup_count_mismatch'))
            os.replace(temp, self.checked_path(dest, root=root))
            self.sync_directories({dest.parent}, root=root)
        finally:
            if temp is not None:
                temp.unlink(missing_ok=True)
        return len(fingerprints), groups, tabs

    def prune_backups(self):
        folder = self.path('backups')
        cutoff = datetime.now().timestamp() - 30 * 86400
        months = set()
        for p in sorted(self.library_files(folder, '*.zip', recursive=True)):
            if p.name.startswith(('migration-', '.raf-')) or any(part.startswith('v1-') for part in p.relative_to(folder).parts):
                continue
            if p.stat().st_mtime >= cutoff:
                continue
            month = p.parent.name
            if month in months:
                p.unlink()
            else:
                months.add(month)

    def backup_entries(self, archive_path, *, restore=False, pending=False):
        root = self.config_path.parent if pending else self.root
        with self.open_bounded_file(root, archive_path, 'rb') as source, zipfile.ZipFile(source) as archive:
            if pending and archive.comment != self.restore_marker_comment():
                raise ValueError(t('restore_root_mismatch'))
            entries = archive.infolist()
            self.check_backup_budget(len(entries), max((entry.file_size for entry in entries), default=0),
                                     sum(entry.file_size for entry in entries))
            names = {entry.filename for entry in entries}
            if len(names) != len(entries):
                raise ValueError(t('backup_duplicate_entry'))
            seen = set()
            for entry in entries:
                name = entry.filename
                if name.startswith('/') or '\\' in name:
                    raise ValueError(t('backup_entry_invalid'))
                path = self.path(name)
                normalized = legacy.path_name(name)
                # Historical snapshots are retained, never restored over recovery history.
                ignored = self.backup_internal_path(normalized)
                if not ignored and entry.is_dir():
                    raise ValueError(t('backup_dir_entry'))
                if not ignored:
                    if path == self.root or path in seen:
                        raise ValueError(t('backup_duplicate_entry'))
                    seen.add(path)
                group = not ignored and GROUP.fullmatch(path.name)
                shadowed_settings = name == 'ayarlar.md' and 'settings.md' in names
                settings = not ignored and not shadowed_settings and (
                    name.endswith('.json') or normalized == 'settings.md' or normalized.startswith('folders/'))
                with archive.open(entry) as stream:
                    chunks = iter(lambda: stream.read(64 * 1024), b'')
                    if group or settings or (restore and not ignored):
                        content = b''.join(chunks)
                        size = len(content)
                    else:
                        content = None
                        size = sum(map(len, chunks))
                if size != entry.file_size:
                    raise zipfile.BadZipFile('Backup entry size does not match')
                if ignored:
                    continue
                tabs = None
                if group:
                    count = len(parse(content.decode('utf-8'))['tabs'])
                    if normalized.startswith('groups/'):
                        tabs = count
                elif settings:
                    try:
                        json.loads(content.decode('utf-8'))
                    except (ValueError, RecursionError) as error:
                        raise ValueError(t('file_error', file=name, error=error)) from error
                yield path, content, tabs

    def backup_list(self):
        folder = self.path('backups')
        result = []
        for p in sorted(self.library_files(folder, '*.zip', recursive=True), reverse=True) if folder.exists() else []:
            if p.name.startswith('.raf-'):
                continue
            item = {'file': p.relative_to(self.root).as_posix(),
                    'reason': p.stem.split('--', 1)[-1], 'size': 0,
                    'date': None, 'group_count': 0, 'tab_count': 0}
            try:
                stat = p.stat()
                item.update(size=stat.st_size,
                            date=datetime.fromtimestamp(stat.st_mtime).astimezone().isoformat())
                groups = tabs = 0
                for _, _, count in self.backup_entries(p):
                    if count is not None:
                        groups += 1
                        tabs += count
                item.update(group_count=groups, tab_count=tabs)
            except (OSError, ValueError, KeyError, TypeError, zipfile.BadZipFile,
                    zlib.error, EOFError, RuntimeError, NotImplementedError) as error:
                item.update(broken=True, error=type(error).__name__)
            result.append(item)
        return result

    def restore_backup(self, relative):
        if isinstance(relative, str) and Path(relative).is_absolute():
            try:
                relative = Path(relative).resolve().relative_to(self.root).as_posix()
            except ValueError:
                raise ValueError(t('backup_outside_root')) from None
        if not isinstance(relative, str) or not relative.startswith('backups/') or not relative.endswith('.zip'):
            raise ValueError(t('backup_path_invalid'))
        archive_path = self.path(relative)
        if archive_path.name.startswith('.raf-'):
            raise ValueError(t('backup_path_invalid'))
        data = {path: content for path, content, _ in self.backup_entries(archive_path, restore=True)}
        # The pending ZIP is both the rollback copy and the transaction marker.
        self.write_backup_archive(self.restore_pending)
        try:
            self.apply_backup(data)
            self.finish_restore()
        except Exception:
            self.recover_restore()
            raise
        self.prune_backups()
        return {'restored': len(data)}

    def recover_restore(self):
        if os.path.lexists(self.restore_pending):
            before = {path: content for path, content, _ in
                      self.backup_entries(self.restore_pending, restore=True, pending=True)}
            self.apply_backup(before)
            self.finish_restore()

    def apply_backup(self, data):
        removed = set(self.backup_files()) - data.keys()
        for p in sorted(removed):
            self.checked_path(p).unlink()
        for p, content in data.items():
            self.replace_bytes(p, content)
        if (set(self.backup_files()) != data.keys()
                or any(self.read_library_bytes(p) != content for p, content in data.items())):
            raise IOError(t('restore_verify_failed'))
        self.sync_directories({p.parent for p in removed | data.keys()})
        self._file_list_cache = None
        self._statistics_cache = None
        self._group_cache = {}
        self._index_entries = {}
        self._index_dirty = True
        self._count_cache = {}

    def finish_restore(self):
        dest = self.backup_destination('before-restore')
        dest.parent.mkdir(parents=True, exist_ok=True)
        config_dir = self.config_path.parent
        pending = self.checked_path(self.restore_pending, root=config_dir)
        copied = False
        try:
            os.replace(pending, self.checked_path(dest))
        except OSError as error:
            if error.errno != errno.EXDEV:
                raise
            self.copy_restore_backup(pending, dest)
            copied = True
        self.sync_directories({dest.parent})
        if copied:
            self.checked_path(pending, root=config_dir).unlink()
        self.sync_directories({config_dir}, root=config_dir)

    def copy_restore_backup(self, pending, dest):
        temp = None
        try:
            expected = hashlib.sha256()
            with self.open_bounded_file(self.config_path.parent, pending, 'rb') as source, \
                    tempfile.NamedTemporaryFile(dir=dest.parent, prefix='.raf-', delete=False) as stream:
                temp = Path(stream.name)
                for chunk in iter(lambda: source.read(64 * 1024), b''):
                    expected.update(chunk)
                    stream.write(chunk)
                stream.flush()
                os.fsync(stream.fileno())
                stream.seek(0)
                actual = hashlib.sha256()
                for chunk in iter(lambda: stream.read(64 * 1024), b''):
                    actual.update(chunk)
                if actual.digest() != expected.digest():
                    raise IOError(t('backup_digest_mismatch', name=dest.name))
            os.replace(temp, self.checked_path(dest))
        finally:
            if temp is not None:
                temp.unlink(missing_ok=True)

    def sync_directories(self, paths, *, root=None):
        if os.name != 'posix':
            return
        root = self.root if root is None else root
        directories = {parent for path in paths for parent in (path, *path.parents)
                       if parent == root or root in parent.parents}
        for path in sorted(directories, key=lambda p: len(p.parts), reverse=True):
            fd = os.open(self.checked_path(path, root=root), os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
            try:
                os.fsync(fd)
            finally:
                os.close(fd)

    def tab_count(self):
        total = 0
        seen = set()
        for p in self.files():
            stat = p.stat()
            key = str(p.relative_to(self.root))
            seen.add(key)
            cached = self._count_cache.get(key)
            if cached and cached[:2] == [stat.st_mtime_ns, stat.st_size]:
                total += cached[2]
            else:
                count = len(self.group_document(p)['tabs'])
                self._count_cache[key] = [stat.st_mtime_ns, stat.st_size, count]
                self._count_cache_dirty = True
                total += count
        for key in self._count_cache.keys() - seen:
            del self._count_cache[key]
            self._count_cache_dirty = True
        return total

    def group_document(self, p, full=False):
        stat = p.stat()
        key = (stat.st_mtime_ns, stat.st_size)
        cached = self._group_cache.get(p)
        if cached and cached[0] == key and (not full or 'text' in cached[1]):
            return cached[1]
        entry = self._index_entries.get(p.name)
        if not full and entry and entry['mtime'] == key[0] and entry['size'] == key[1]:
            doc = dict(entry['document'], summary=entry['summary']['summary'])
            self._group_cache[p] = (key, doc)
            return doc
        data = self.read_library_text(p)
        doc = parse(data)
        doc['summary'] = digest(data)
        doc['text'] = data
        self._group_cache[p] = (key, doc)
        return doc

    @staticmethod
    def compact_document(doc):
        return {'fields': doc['fields'], 'summary': doc['summary'],
                'tabs': [{k: v for k, v in tab.items() if k != 'raw' or not tab.get('id')}
                         for tab in doc['tabs']]}

    def read_group_page(self, path, request):
        view = request['view']
        doc = self.group_document(path, full=view != 'document')
        if view == 'markdown':
            content = doc['text']
        else:
            content = scalar(self.compact_document(doc) if view == 'document' else doc)
        return response_page(content, doc['summary'], request)

    def rebuild_index(self):
        """Refresh the persistent read model after a write or cache repair."""
        entries = {}
        for p in self.files():
            stat = p.stat()
            old = self._index_entries.get(p.name)
            if old and old['mtime'] == stat.st_mtime_ns and old['size'] == stat.st_size:
                entries[p.name] = old
                continue
            doc = self.group_document(p, full=True)
            entry = {'mtime': stat.st_mtime_ns, 'size': stat.st_size, 'summary': self.summary(p),
                     'document': {'fields': doc['fields'],
                                  'tabs': [{k: v for k, v in tab.items() if k != 'raw' or not tab.get('id')}
                                           for tab in doc['tabs']]}}
            if valid_index_entry(p.name, entry):
                entries[p.name] = entry
        if self._index_dirty or entries != self._index_entries:
            self.write_json(self.path('backups/index.json'), entries)
            self._index_entries = entries
            self._index_dirty = False

    def record_count(self):
        p = self.path('backups/counter.json')
        entries = []
        if p.exists():
            entries = legacy.normalize(json.loads(self.read_library_text(p)))
        count = self.tab_count()
        if entries and entries[-1]['tab'] == count:
            return
        entries.append({'date': now(), 'tab': count})
        self.write_json(p, entries[-100:])
        self.write_json(self.path('backups/count-cache.json'), self._count_cache)
        self._count_cache_dirty = False

    def cleanup_candidates(self):
        roots = set(self.settings().get('cleanup_rules') or [
            'youtube.com/', 'www.youtube.com/', 'google.com/', 'www.google.com/'])
        seen = set()
        result = []
        for p in self.files():
            doc = self.group_document(p)
            f = doc['fields']
            if f.get('ai_locked') or f.get('special') == 'cleanup':
                continue
            for tab in doc['tabs']:
                if tab.get('cleanup_rejected') or not tab.get('id'):
                    continue
                address = tab.get('url', '')
                parsed = urlsplit(address)
                key = (parsed.netloc.lower() + parsed.path).lower().rstrip('/') + '/'
                reason = None
                if address.startswith(('chrome://newtab', 'about:newtab')) or key in roots:
                    reason = 'blank_page'
                elif parsed.hostname in ('google.com', 'www.google.com') and parsed.path == '/search':
                    reason = 'blank_page'
                elif address in seen:
                    reason = 'duplicates'
                seen.add(address)
                if reason:
                    result.append({'group': f['id'], 'tab': tab['id'], 'reason': reason,
                                   'expected_revision': f['revision']})
        return result

    def summary(self, p):
        entry = self._index_entries.get(p.name)
        if entry:
            stat = p.stat()
            if entry['mtime'] == stat.st_mtime_ns and entry['size'] == stat.st_size:
                return entry['summary']
        doc = self.group_document(p)
        f = doc['fields']
        result = {'id': f['id'], 'name': f.get('name'), 'file': p.relative_to(self.root).as_posix(),
                'summary': doc['summary'], 'revision': f.get('revision'), 'tab_count': len(doc['tabs']),
                'folder': f.get('folder'), 'starred': f.get('starred'), 'locked': f.get('locked'),
                'archived': f.get('archived'), 'task': f.get('task'), 'quick_list': f.get('quick_list'),
                'created': f.get('created'), 'updated': f.get('updated'), 'note': f.get('note'),
                'live_window': f.get('live_window'), 'live_session': f.get('live_session'),
                'snooze_until': f.get('snooze_until'), 'imported': f.get('imported')}
        tabs = doc['tabs']
        result['newest_tab'] = max((effective_time(t, f) for t in tabs), default=0)
        result['newest_source_order'] = min((t['source_order'] for t in tabs
            if type(t.get('source_order')) is int), default=None)
        result['newest_source'] = next((t.get('source_order_source') for t in tabs
            if t.get('source_order_source')), None)
        result['last_opened'] = max((t.get('last_opened') or '' for t in tabs), default='')
        result['description'] = f.get('summary')
        for key in ('name_source', 'color', 'priority', 'tags', 'topic', 'part',
                    'status', 'due_date', 'ai', 'ai_locked', 'ai_note', 'special'):
            result[key] = f.get(key)
        if 'trash' in p.relative_to(self.root).parts:
            try:
                result['trashed_at'] = legacy.normalize(json.loads(self.read_library_text(p.with_suffix('.trash.json'))))['trashed_at']
            except (OSError, ValueError, KeyError):
                result['trashed_at'] = None
        return result

    def create(self, a):
        ident = uid()
        name = a.get('name') or t('name_new_group')
        settings = self.settings()
        tabs_in = list(a.get('tabs', []))
        if tabs_in and not a.get('skip_duplicates'):
            known = {tab['url']:tab['title'] for p in self.files()
                     for tab in self.group_document(p)['tabs']}
            if settings.get('duplicates') == 'refuse' and any(tab.get('url') in known for tab in tabs_in):
                raise ValueError(t('duplicate_refused'))
            if settings.get('duplicate_title') == 'keep':
                tabs_in = [{**tab, 'title':known.get(tab.get('url'),tab.get('title'))} for tab in tabs_in]
        folder = a.get('folder')
        if not folder and tabs_in:
            for rule in settings.get('rules', []):
                domain = str(rule.get('domain', '')).lower()
                if domain and any((lambda host: host == domain or host.endswith('.' + domain))(
                        (urlsplit(t.get('url', '')).hostname or '').lower()) for t in tabs_in):
                    folder = rule.get('folder')
                    break
        imported = a.get('source') in ('onetab-import', 'bookmarks', 'readingList')
        imported_at = (a.get('imported') or now()) if imported else None
        if imported:
            try:
                datetime.fromisoformat(imported_at)
            except (TypeError, ValueError):
                raise ValueError(t('import_date_invalid')) from None
        fields = {'schema': 'raf/v2', 'id': ident, 'name': name, 'created': now(), 'updated': now(),
                  'revision': 1, 'author': a.get('author', 'brave'), 'folder': folder,
                  'starred': False, 'locked': False, 'archived': False, 'task': None,
                  'quick_list': False, 'tab_group': {'name': None, 'color': None, 'collapsed': False},
                  'tags': [], 'note': '', 'source': a.get('source', 'raf'), 'merged_from': [],
                  'reopen_history': [], 'system': a.get('system'),
                  'name_source': 'automatic' if name.startswith(legacy.AUTO_NAME_PREFIXES[:1]) else 'user',
                  'summary': '', 'color': None, 'priority': None, 'topic': None, 'part': None,
                  'status': None, 'due_date': None, 'ai': None, 'ai_locked': False,
                  'ai_note': ''}
        if imported:
            fields['imported'] = imported_at
        fields.update(a.get('fields', {}))
        fields.update(id=ident, schema='raf/v2', revision=1)
        slug = re.sub(r'[^a-z0-9]+', '-', name.lower()).strip('-')[:40] or 'group'
        p = self.path(f'groups/{ident}--{slug}.md')
        tabs = [{**tab, 'added': tab.get('added') if 'added' in tab else (None if imported else now()),
                 'imported': tab.get('imported') or imported_at,
                 'source': tab.get('source') or (a.get('source') if imported else None),
                 **({'source_order': tab.get('source_order', a.get('source_order_start', 0) + index),
                     'source_order_source': tab.get('source_order_source') or
                         ('onetab-' + imported_at[:10] if a.get('source') == 'onetab-import'
                          else a.get('source'))} if imported else {}),
                 'open_count': tab.get('open_count', 0),
                 'system': tab.get('system') or fields.get('system')}
                for index, tab in enumerate(tabs_in)]
        data = render(fields, tabs, a.get('extra_body', ''))
        self.atomic(p, data)
        return self.summary(p)

    def prepare_external_import(self, files):
        documents = []
        for file, data in files.items():
            match = GROUP.fullmatch(file.removeprefix('groups/')) if isinstance(file, str) and file.startswith('groups/') else None
            if not match or not isinstance(data, str):
                raise ValueError(t('path_invalid'))
            if len(data.encode('utf-8')) > 10 * 1024 * 1024:
                raise ValueError(t('message_too_large'))
            doc = parse(data)
            fields, tabs = doc['fields'], doc['tabs']
            if fields.get('id') != match[1] or not isinstance(fields.get('name'), str) or not tabs:
                raise ValueError(t('group_id_invalid'))
            documents.append((match[0][26:], data, doc))
        return documents

    def import_external(self, documents):
        occupied = {p.name[:26] for p in self.files()}
        pending = []
        for suffix, data, doc in documents:
            ident = uid()
            while ident in occupied:
                ident = uid()
            occupied.add(ident)
            path = self.path(f'groups/{ident}{suffix}')
            pending.append((path, update_header(data, {'id': ident}) + doc['body'], len(doc['tabs'])))

        created = []
        try:
            for path, data, _ in pending:
                self.atomic(path, data)
                created.append(path)
        except Exception:
            for path in created:
                path.unlink(missing_ok=True)
            self._file_list_cache = None
            raise
        return {'group_count': len(created), 'tab_count': sum(count for _, _, count in pending)}

    def migrate_order(self, a):
        """Legacy, one-off migration: write original source positions (source_order) onto tabs.

        Input maps tab ids to {"order": n}; it was used once to restore OneTab order for tabs
        imported before source_order existed. The source label must be given explicitly
        (the CLI derives it from the file name '<source>-order.json')."""
        order = a.get('order')
        if not isinstance(order, dict) or any(
                not isinstance(item, dict) or type(item.get('order')) is not int or
                item['order'] < 0 for item in order.values()):
            raise ValueError(t('order_file_invalid'))
        source = a.get('source')
        if not isinstance(source, str) or not re.fullmatch(r'[a-zA-Z0-9_-]+', source):
            raise ValueError(t('order_source_invalid'))
        matches, revisions = {}, {}
        found = set()
        for p in self.files():
            doc = self.group_document(p)
            tabs = {tab.get('id') for tab in doc['tabs']}
            selected = {tid: order[tid]['order'] for tid in tabs & order.keys()}
            if selected:
                gid = doc['fields']['id']
                matches[gid] = selected
                revisions[gid] = doc['fields']['revision']
                found.update(selected)
        missing = sorted(order.keys() - found)
        if not matches:
            return {'dry_run': bool(a.get('dry_run')), 'matched': 0, 'unmatched': missing,
                    'changed': 0}
        plan = {'ops': [{'op': 'source_order_migration', 'groups': matches,
                             'source': source, 'expected_revision': revisions}]}
        result = self.run({'op': 'organize', 'plan': plan, 'author': 'user',
                           'dry_run': bool(a.get('dry_run'))})
        return {'dry_run': bool(a.get('dry_run')), 'matched': len(found),
                'unmatched': missing, **result}

    def time_list(self, a):
        direction = a.get('sort', 'newest')
        if direction not in ('newest', 'oldest'):
            raise ValueError(t('sort_invalid'))
        page = a.get('page', 0)
        if type(page) is not int or page < 0:
            raise ValueError(t('page_invalid'))
        filt = a.get('filter') or {}
        if not isinstance(filt, dict):
            raise ValueError(t('filter_invalid'))
        group_ids = filt.get('groups')
        if group_ids is not None and (not isinstance(group_ids, list) or
                                      any(not isinstance(x, str) for x in group_ids)):
            raise ValueError(t('group_filter_invalid'))
        allowed = set(group_ids) if group_ids is not None else None
        query = str(filt.get('query') or '')
        case = bool(filt.get('case_sensitive'))
        needle = query if case else query.casefold()
        site = str(filt.get('site') or '').lower().strip('. ')
        site_subdomains = bool(filt.get('subdomains', False))
        rows = []
        for p in self.files():
            doc = self.group_document(p)
            fields = doc['fields']
            gid = fields['id']
            if allowed is not None and gid not in allowed:
                continue
            for position, tab in enumerate(doc['tabs']):
                if site:
                    hostname = (urlsplit(tab.get('url') or '').hostname or '').lower()
                    if hostname != site and not (site_subdomains and hostname.endswith('.' + site)):
                        continue
                if filt.get('with_notes') and not (fields.get('note') or tab.get('note')):
                    continue
                if needle:
                    values = (fields.get('name'), fields.get('note'), fields.get('folder'),
                              tab.get('title'), tab.get('url'), tab.get('note'))
                    values = [str(value or '') if case else str(value or '').casefold()
                              for value in values]
                    if not any(re.search(r'(?<!\w)' + re.escape(needle) + r'(?!\w)', value)
                               if filt.get('whole_word') else needle in value for value in values):
                        continue
                stamp = effective_time(tab, fields)
                source_order = tab.get('source_order')
                source_order = 0 if tab.get('added') else (
                    source_order if type(source_order) is int else 2**31)
                row = {'id': tab.get('id'), 'group': gid, 'group_name': fields.get('name'),
                       'folder': fields.get('folder'), 'group_color': fields.get('color'),
                       'title': tab.get('title'), 'url': tab.get('url'),
                       'added': tab.get('added'),
                       'imported': tab.get('imported') or fields.get('imported'),
                       'source_order': tab.get('source_order'),
                       'source_order_source': tab.get('source_order_source'),
                       'note': tab.get('note'), 'color': tab.get('color'),
                       'tags': tab.get('tags') or []}
                rows.append((stamp, source_order, gid, position, row))
        # An import can span several seconds; undated tabs from one source share an instant.
        # Otherwise timestamp differences would override the original source order.
        batch = {}
        for stamp, _, _, _, row in rows:
            if not row['added'] and row['source_order_source'] and type(row['source_order']) is int:
                key = row['source_order_source']
                batch[key] = min(batch.get(key, stamp), stamp)
        rows = [(batch.get(row['source_order_source'], stamp)
                 if not row['added'] and type(row['source_order']) is int else stamp,
                 order, gid, position, row) for stamp, order, gid, position, row in rows]
        # Timestamps have one-second resolution, so ties are common (one save writes many tabs,
        # several windows are saved within a second). Ties are broken deterministically:
        # newer group first (group ids are time-ordered), then the tab's position in its file.
        # 'oldest' is the exact reverse of 'newest'. Sorting is stable, so sort by the least
        # significant key first.
        rows.sort(key=lambda item: item[3])
        rows.sort(key=lambda item: item[2], reverse=True)
        rows.sort(key=lambda item: (-item[0], item[1]))
        if direction == 'oldest':
            rows.reverse()
        start = page * 200
        result = {'rows': [item[4] for item in rows[start:start + 200]],
                  'total': len(rows), 'next_page': page + 1 if start + 200 < len(rows) else None}
        if len(json.dumps(result, ensure_ascii=False).encode('utf-8')) > LIMIT:
            raise ValueError(t('time_page_too_large'))
        return result

    @staticmethod
    def write_stamp(path):
        try:
            info = path.lstat()
        except FileNotFoundError:
            return None
        return (info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns)

    @contextmanager
    def track_writes(self, path, *removed, replacement=None, group_tabs=0):
        """Capture the original bytes and identify writes still safe to undo."""
        writes = self._operation_writes
        if writes is None:
            yield
            return
        paths = (path, *removed)
        expected = self.write_stamp(replacement) if replacement is not None else None
        previous = {}
        for target in paths:
            if target not in writes:
                try:
                    previous[target] = self.read_library_bytes(target)
                except FileNotFoundError:
                    previous[target] = None
        yield
        installed = expected
        # Rename can change ctime. Verify the installed file's identity before retaining its stamp.
        if expected is not None:
            actual = self.write_stamp(path)
            if actual is not None and actual[:-1] == expected[:-1]:
                installed = actual
        for target in paths:
            content = writes[target][0] if target in writes else previous[target]
            writes[target] = (content, installed, group_tabs) if target == path else (content, None, 0)
            self._group_cache.pop(target, None)
        self._file_list_cache = None

    def remove_file(self, path, *, missing_ok=False):
        with self.track_writes(path):
            path.unlink(missing_ok=missing_ok)

    def is_group_file(self, path):
        return (path.parent in (self.root / 'groups', self.root / 'gruplar')
                and GROUP.fullmatch(path.name) is not None)

    def operation_tab_counts(self, writes):
        before = after = 0
        for path, (content, _, count) in writes.items():
            if not self.is_group_file(path):
                continue
            if content is not None:
                before += len(parse(content.decode('utf-8'))['tabs'])
            after += count
        return before, after

    def rollback_writes(self, writes):
        for path, (content, stamp, _) in reversed(writes.items()):
            if self.write_stamp(path) != stamp:
                continue
            self.checked_path(path)
            if content is None:
                path.unlink(missing_ok=True)
            else:
                self.replace_bytes(path, content)
            self._group_cache.pop(path, None)
        self._file_list_cache = None
        self._statistics_cache = None

    def is_noop(self, op, a):
        if op == 'delete_empty_groups':
            return not any(not self.group_document(p)['tabs'] for p in self.files())
        if op == 'save_snapshot':
            return not any(w.get('tabs') for w in a.get('windows', []))
        if op == 'empty_trash':
            trash = self.path('trash')
            return not trash.exists() or not next(self.library_files(trash, '*.md', recursive=True), None)
        if op == 'prune_trash':
            if self.settings().get('trash_retention') != '30':
                return True
            trash = self.path('trash')
            cutoff = time.time() - 30 * 86400
            if not trash.exists():
                return True
            for p in self.library_files(trash, '*.trash.json', recursive=True):
                try:
                    timestamp = datetime.fromisoformat(legacy.normalize(json.loads(self.read_library_text(p)))['trashed_at']).timestamp()
                    if timestamp < cutoff:
                        return False
                except (OSError, ValueError, KeyError):
                    pass
            return True
        if op == 'cleanup_by_rules':
            return not self.cleanup_candidates()
        return False

    def has_today_backup(self):
        today = datetime.now().strftime('%Y-%m-%d')
        if self._today_backup == today:
            return True
        folder = self.path('backups/' + today[:7])
        for path in self.library_files(folder, today + '*.zip'):
            try:
                for _ in self.backup_entries(path):
                    pass
            except (OSError, ValueError, KeyError, TypeError, zipfile.BadZipFile,
                    zlib.error, EOFError, RuntimeError, NotImplementedError):
                continue
            self._today_backup = today
            return True
        return False

    def statistics(self):
        if self._statistics_cache and time.monotonic() - self._statistics_cache[2] < 1:
            return self._statistics_cache[1]
        files = self.files()
        signature = tuple((p.name, p.stat().st_mtime_ns, p.stat().st_size) for p in files)
        if self._statistics_cache and self._statistics_cache[0] == signature:
            return self._statistics_cache[1]
        groups = [self.summary(p) for p in files if self.summary(p)['tab_count']]
        sites, opened_sites, addresses, folders = Counter(), Counter(), Counter(), Counter()
        saved_dates, opened_dates, most_opened, recent_opened, upcoming = [], [], [], [], []
        never_opened = stale90 = undated = this_week = reminders = 0
        current = time.time() * 1000
        folder_map = {item['id']: item for item in self._run({'op': 'list_folders'})['folders']}
        def folder_label(ident):
            if not ident:
                return t('no_folder')
            parts, seen = [], set()
            while ident and ident not in seen:
                seen.add(ident)
                item = folder_map.get(ident)
                if not item:
                    parts.append(ident)
                    break
                parts.append(item['name'])
                ident = item.get('parent')
            return ' / '.join(reversed(parts))
        for p in files:
            group = self.summary(p)
            if not group['tab_count']:
                continue
            folders[folder_label(group.get('folder'))] += 1
            if group.get('snooze_until') and datetime.fromisoformat(group['snooze_until']).timestamp() * 1000 > current:
                reminders += 1
                upcoming.append({'title': group['name'], 'when': group['snooze_until']})
            for tab in self.group_document(p)['tabs']:
                address = tab.get('url') or ''
                addresses[address] += 1
                site = urlsplit(address).hostname or (t('local_file') if address.startswith('file:') else t('other_site'))
                sites[site] += 1
                opened_sites[site] += int(tab.get('open_count') or 0)
                try:
                    added = datetime.fromisoformat(tab['added']).timestamp() * 1000 if tab.get('added') else None
                except ValueError:
                    added = None
                if added:
                    saved_dates.append(added)
                    this_week += added >= current - 7 * 86400000
                else:
                    undated += 1
                try:
                    opened = datetime.fromisoformat(tab['last_opened']).timestamp() * 1000 if tab.get('last_opened') else None
                except ValueError:
                    opened = None
                if opened:
                    opened_dates.append(opened)
                    stale90 += opened < current - 90 * 86400000
                    recent_opened.append(tab)
                else:
                    never_opened += 1
                if tab.get('open_count'):
                    most_opened.append(tab)
                if tab.get('snooze_until'):
                    try:
                        if datetime.fromisoformat(tab['snooze_until']).timestamp() * 1000 > current:
                            reminders += 1
                            upcoming.append({'title': tab.get('title') or address, 'when': tab['snooze_until']})
                    except ValueError:
                        pass
        descending = lambda counter: sorted(counter.items(), key=lambda row: (-row[1], row[0]))
        result = {'groups': len(groups), 'tabs': sum(g['tab_count'] for g in groups),
                  'siteCount': len(sites), 'duplicateAddresses': sum(n > 1 for n in addresses.values()),
                  'neverOpened': never_opened, 'stale90': stale90, 'undated': undated,
                  'thisWeek': this_week, 'reminders': reminders,
                  'upcoming': sorted(upcoming, key=lambda x: x['when'])[:5],
                  'sites': descending(sites), 'openedSites': descending(opened_sites),
                  'folders': descending(folders),
                  'folderIds': {folder_label(g.get('folder')): g.get('folder') for g in groups},
                  'mostOpened': sorted(most_opened, key=lambda t: -int(t.get('open_count') or 0))[:10],
                  'recentOpened': sorted(recent_opened, key=lambda t: t.get('last_opened') or '', reverse=True)[:5],
                  'savedDates': saved_dates, 'openedDates': opened_dates,
                  'starred': sum(bool(g['starred']) for g in groups),
                  'tasks': sum(bool(g['task']) for g in groups),
                  'archived': sum(bool(g['archived']) for g in groups)}
        self._statistics_cache = (signature, result, time.monotonic())
        return result

    def run(self, a):
        with messages.language((a.get('_locale') if isinstance(a, dict) else None) or self.language):
            request_validation.validate(a)
            if os.path.lexists(self.restore_pending) or os.path.lexists(self.settings_pending):
                with self.lock():
                    pass
            return self._dispatch(a)

    def conflict_paths(self, relative):
        if '.sync-conflict-' not in relative or not relative.startswith('groups/'):
            raise ValueError(t('conflict_path_invalid'))
        conflict = self.path(relative)
        original = self.checked_path(conflict.with_name(conflict.name.split('.sync-conflict-', 1)[0] + '.md'))
        if not GROUP.fullmatch(original.name) or not original.exists():
            raise ValueError(t('conflict_original_missing'))
        return conflict, original

    def quarantine_conflict(self, request):
        conflict = self.path(request['file'])
        if digest(self.read_library_text(conflict)) != request['right_summary']:
            raise ValueError(t('conflict_changed'))
        quarantine = self.path('conflicts/' + conflict.name)
        quarantine.parent.mkdir(parents=True, exist_ok=True)
        if quarantine.exists():
            quarantine = quarantine.with_name(quarantine.stem + '-' + uid() + '.md')
        os.replace(conflict, quarantine)
        return quarantine.relative_to(self.root).as_posix()

    def _dispatch(self, a):
        op = a.get('op')
        imported_documents = self.prepare_external_import(a['files']) if op == 'import_external' else None
        if op == 'migrate_order':
            return self.migrate_order(a)
        if op == 'organize' and a.get('dry_run'):
            return self._run(a)
        if op in {'create','edit','move_to_trash','empty_trash','restore_trash','prune_trash',
                              'import_onetab','import_external','save_snapshot','resolve_conflict','write_settings',
                              'create_folder','edit_folder','delete_folder','merge',
                              'write_last_save','delete_last_save','organize','undo_organize',
                              'backup','restore_backup','keep_cleanup','cleanup_by_rules',
                              'accept_suggestion','reject_suggestion','delete_empty_groups',
                              'restore_trash_tab'}:
            with self.lock(), ExitStack() as rollback:
                if op == 'backup':
                    return self.backup(a.get('reason', 'manual'))
                if op == 'restore_backup':
                    result = self.restore_backup(a['file'])
                    self.rebuild_index()
                    self.record_count()
                    return result
                if op == 'organize':
                    if (a.get('author') != 'user' and not a.get('approve')
                            and self.settings().get('ai_mode') == 'approval'):
                        return self._run(a)
                    preview = self._run({**a, 'dry_run': True})
                    if not preview['changed_groups']:
                        return {'ops': preview['ops'], 'changed': 0}
                if op == 'write_settings':
                    snapshot = {}
                    base = self.settings(for_write=True, snapshot=snapshot)
                    ours = {**base, **a['settings']}
                    if ours == base:
                        return base
                if self.is_noop(op, a):
                    if op == 'save_snapshot': return {'saved': False}
                    if op in ('empty_trash', 'prune_trash'): return {'deleted': 0}
                    if op == 'cleanup_by_rules': return {'ops': [], 'changed': 0}
                    if op == 'delete_empty_groups': return {'deleted': 0}
                critical = op in {'import_onetab', 'import_external', 'merge', 'empty_trash', 'prune_trash', 'resolve_conflict',
                                  'organize', 'undo_organize', 'cleanup_by_rules', 'accept_suggestion',
                                  'delete_empty_groups', 'restore_trash_tab'}
                if op == 'move_to_trash' and a.get('bulk'):
                    critical = True
                if critical or not self.has_today_backup():
                    self.backup(op if critical else 'daily')
                    self._today_backup = datetime.now().strftime('%Y-%m-%d')
                trash_source = self.group_path(a['id']) if op == 'move_to_trash' else None
                writes = {}
                changes_groups = op in {
                    'create', 'edit', 'move_to_trash', 'restore_trash', 'import_onetab', 'import_external',
                    'merge', 'organize', 'undo_organize', 'resolve_conflict', 'cleanup_by_rules',
                    'keep_cleanup', 'accept_suggestion', 'delete_empty_groups', 'restore_trash_tab',
                }
                if op == 'resolve_conflict':
                    rollback.callback(self.rollback_writes, writes)
                if changes_groups:
                    self._operation_writes = writes
                try:
                    if op == 'write_settings':
                        self.write_settings(base, ours, snapshot)
                    elif op == 'import_external':
                        result = self.import_external(imported_documents)
                    else:
                        result = self._run(a)
                finally:
                    self._operation_writes = None
                if op == 'resolve_conflict':
                    result, allowed_decrease = result
                # The file list is cached by the folder's mtime, which on Windows (NTFS) does not
                # always change in the same tick when a file is moved out. This process just wrote,
                # so drop the cache instead of trusting the timestamp.
                self._file_list_cache = None
                before, after = self.operation_tab_counts(writes)
                allowed = 0
                if trash_source in writes:
                    content = writes[trash_source][0]
                    if content is not None:
                        allowed = len(parse(content.decode('utf-8'))['tabs'])
                elif op == 'edit':
                    allowed = int(a.get('allowed_decrease', 0))
                elif op == 'resolve_conflict':
                    allowed = allowed_decrease
                if before - after > allowed:
                    if op != 'resolve_conflict':
                        self.rollback_writes(writes)
                    raise ValueError(t('tab_count_dropped'))
                if before != after:
                    if op == 'resolve_conflict':
                        self._operation_writes = writes
                    try:
                        self.record_count()
                    finally:
                        self._operation_writes = None
                if self._count_cache_dirty:
                    self.write_json(self.path('backups/count-cache.json'), self._count_cache)
                    self._count_cache_dirty = False
                if changes_groups or op in {'create_folder', 'edit_folder', 'delete_folder'}:
                    self._statistics_cache = None
                    self.rebuild_index()
                    current = {p.relative_to(self.root).as_posix():
                               [p.stat().st_mtime_ns, p.stat().st_size] for p in self.files()}
                    self.write_json(self.signature_path, current)
                if op == 'resolve_conflict':
                    result['quarantine'] = self.quarantine_conflict(a)
                    rollback.pop_all()
                if op == 'write_settings':
                    return self.settings()
                return result
        return self._run(a)

    def _run(self, a):
        op = a.get('op')
        if op == 'time_list':
            return self.time_list(a)
        if op == 'delete_empty_groups':
            candidates = [p for p in self.files() if not self.group_document(p)['tabs']]
            for p in candidates:
                self.remove_file(p)
            log = self.path('backups/empty-group-cleanup.jsonl')
            log.parent.mkdir(parents=True, exist_ok=True)
            with log.open('a', encoding='utf-8') as stream:
                stream.write(json.dumps({'date': now(), 'deleted': len(candidates),
                    'ids': [p.stem.split('--')[0] for p in candidates]}, ensure_ascii=False) + '\n')
            return {'deleted': len(candidates)}
        if op == 'startup':
            groups = [self.summary(p) for p in self.files()]
            trash = self.path('trash')
            backup_dir = self.path('backups')
            backups = sorted(self.library_files(backup_dir, '*/*.zip'), reverse=True)
            counter = self.path('backups/counter.json')
            result = {'settings': self.settings(),
                      'folders': self._run({'op': 'list_folders'})['folders'],
                      'groups': groups,
                      'conflicts': self._run({'op': 'conflicts'})['files'],
                      'total': len(groups),
                      'trash_total': sum(1 for _ in self.library_files(trash, '*.md', recursive=True)) if trash.exists() else 0,
                      'last_backup': datetime.fromtimestamp(backups[0].stat().st_mtime).astimezone().isoformat() if backups else None,
                      'counter': legacy.normalize(json.loads(self.read_library_text(counter))) if counter.exists() else []}
            if len(json.dumps(result, ensure_ascii=False).encode('utf-8')) > LIMIT:
                raise ValueError(t('startup_too_large'))
            return result
        if op == 'statistics':
            return self.statistics()
        if op == 'read_many':
            ids = a.get('ids', [])
            if not isinstance(ids, list) or len(ids) > 30:
                raise ValueError(t('read_max_30'))
            docs = {}
            remaining = []
            paged = a.get('paged')
            # Reserve room for the frame envelope and at most 30 deferred IDs.
            size = 4096
            for ident in ids:
                p = self.group_path(ident)
                if ident in docs or ident in remaining:
                    continue
                doc = self.group_document(p)
                if paged:
                    doc = self.compact_document(doc)
                    cost = len(json.dumps({ident: doc}, ensure_ascii=False).encode('utf-8'))
                    if size + cost > LIMIT:
                        remaining.append(ident)
                        continue
                    size += cost
                    docs[ident] = doc
                else:
                    docs[ident] = {'fields': doc['fields'], 'tabs': doc['tabs'],
                                   'summary': self.summary(p)['summary']}
            if paged:
                return {'documents': docs, 'remaining': remaining}
            if len(json.dumps(docs, ensure_ascii=False).encode('utf-8')) > LIMIT:
                raise ValueError(t('batch_too_large'))
            return {'documents': docs}
        if op == 'status':
            return {'host': HOST, 'data_root': str(self.root), 'extension_id': self.extension_id,
                    'platform': 'windows' if sys.platform.startswith('win') else 'linux'}
        if op == 'read_settings':
            return self.settings()
        if op == 'list_backups':
            backups = self.backup_list()
            return {'backups': backups, 'total_size': sum(item['size'] for item in backups)}
        if op == 'backup_status':
            counter = self.path('backups/counter.json')
            entries = legacy.normalize(json.loads(self.read_library_text(counter))) if counter.exists() else []
            backups = self.backup_list()
            return {'last_backup': backups[0]['date'] if backups else None,
                    'counter': entries[-2000:], 'total_size': sum(x['size'] for x in backups)}
        if op == 'list_suggestions':
            folder = self.path('suggestions')
            paths = sorted(self.library_files(folder, '*.json', recursive=True), reverse=True)
            return {'suggestions': [{**item, 'file': p.relative_to(self.root).as_posix()}
                                    for p, item in self.read_library_records(paths, self.valid_suggestion)]}
        if op in ('accept_suggestion', 'reject_suggestion'):
            relative = a['file']
            if not relative.startswith('suggestions/') or not relative.endswith('.json'):
                raise ValueError(t('suggestion_path_invalid'))
            p = self.path(relative)
            if op == 'reject_suggestion':
                p.unlink()
                return {'rejected': relative}
            item = self.require_library_record(p, self.valid_suggestion)
            result = self._run({'op': 'organize', 'plan': item['plan'],
                                'author': item['author'], 'approve': True})
            self.remove_file(p)
            return result
        if op == 'preview_cleanup':
            candidates = self.cleanup_candidates()
            return {'candidates': candidates, 'blank_page': sum(x['reason'] == 'blank_page' for x in candidates),
                    'duplicates': sum(x['reason'] == 'duplicates' for x in candidates)}
        if op == 'cleanup_by_rules':
            return self._run({'op': 'organize', 'plan': {'ops': [
                {'op': 'cleanup_candidate', **item} for item in self.cleanup_candidates()]},
                'author': 'raf-rules'})
        if op == 'organize' or op == 'undo_organize':
            try:
                from . import organize
            except ImportError:
                import organize
            return organize.apply_plan(self, a) if op == 'organize' else organize.undo_plan(self, a['journal'])
        if op == 'organize_journals':
            folder = self.path('organize-log')
            paths = sorted(self.library_files(folder, '*.json', recursive=True), reverse=True)
            def valid_journal(item):
                return (isinstance(item.get('author'), str) and isinstance(item.get('ops'), list)
                        and all(isinstance(operation, dict) for operation in item['ops'])
                        and all(isinstance(item.get(key), dict) for key in ('before', 'after'))
                        and (item.get('undone') is None or isinstance(item['undone'], str)))
            return {'journals': [{'file': p.relative_to(self.root).as_posix(),
                                  'author': item['author'], 'ops': item['ops'], 'undone': item.get('undone')}
                                 for p, item in self.read_library_records(paths, valid_journal)]}
        if op == 'keep_cleanup':
            source = self.group_path(a['group'])
            doc = parse(source.read_text(encoding='utf-8'))
            if doc['fields'].get('special') != 'cleanup':
                raise ValueError(t('not_cleanup_group'))
            tab = next(t for t in doc['tabs'] if t['id'] == a['tab'])
            target = self.group_path(tab['cleanup_source'])
            target_doc = parse(target.read_text(encoding='utf-8'))
            tab['cleanup_rejected'] = True
            tab.pop('cleanup_reason', None)
            tab.pop('cleanup_source', None)
            target_doc['tabs'].append(tab)
            doc['tabs'].remove(tab)
            source_old, target_old = source.read_bytes(), target.read_bytes()
            try:
                for item in (doc, target_doc):
                    item['fields']['revision'] += 1
                    item['fields']['updated'] = now()
                self.atomic(target, render(target_doc['fields'], target_doc['tabs']))
                self.atomic(source, render(doc['fields'], doc['tabs']))
            except Exception:
                self.replace_bytes(source, source_old)
                self.replace_bytes(target, target_old)
                raise
            return {'kept': a['tab']}
        if op == 'write_last_save':
            groups=a.get('groups',[])
            record = {'groups': groups}
            if 'tabs' in a:
                record['tabs'] = a['tabs']
            self.write_json(self.undo_path, record)
            return {'group_count':len(groups)}
        if op == 'read_last_save':
            source = self.undo_path if self.undo_path.exists() else self.legacy_undo_path
            if not source.exists():return {'groups':[]}
            record = legacy.normalize(json.loads(source.read_text(encoding='utf-8')))
            if source == self.legacy_undo_path:
                for group in record.get('groups', []):
                    current = self.group_path(group['id']).read_text(encoding='utf-8')
                    # Translate a checksum only when the archived original matches it.
                    directory = next(k for k,v in legacy.PATHS.items() if v == 'groups')
                    originals = self.library_files(self.root / 'backups',
                                                   'v1-*/' + directory + '/' + group['id'] + '--*.md')
                    if any(digest(self.read_library_text(p)) == group.get('summary')
                           and legacy.markdown(self.read_library_text(p)) == current for p in originals if GROUP.fullmatch(p.name)):
                        group['summary'] = digest(current)
            if a.get('paged'):
                content = scalar(record)
                return response_page(content, digest(content), a)
            return record
        if op == 'delete_last_save':
            self.undo_path.unlink(missing_ok=True)
            self.legacy_undo_path.unlink(missing_ok=True)
            return {'deleted':True}
        if op == 'list_folders':
            return {'folders': [item for _, item in self.read_library_records(self.folder_files(), self.valid_folder)]}
        if op == 'create_folder':
            ident = uid()
            parent = a.get('parent')
            if parent and (not re.fullmatch(r'[0-9A-HJKMNP-TV-Z]{26}', parent)
                           or not self.path(f'folders/{parent}.md').exists()):
                raise ValueError(t('parent_folder_missing'))
            item = {'schema': 'raf/v2', 'id': ident, 'name': str(a['name']), 'parent': a.get('parent'), 'order': int(a.get('order', 0)), 'pinned': False}
            self.write_json(self.path(f'folders/{ident}.md'), item)
            return item
        if op in ('edit_folder', 'delete_folder'):
            ident = a['id']
            if not re.fullmatch(r'[0-9A-HJKMNP-TV-Z]{26}', ident): raise ValueError(t('folder_invalid'))
            p = self.path(f'folders/{ident}.md')
            item = self.require_library_record(p, self.valid_folder)
            if op == 'delete_folder':
                if any(g.get('folder') == ident for g in (self.summary(x) for x in self.files())) or any(
                        self.require_library_record(x, self.valid_folder).get('parent') == ident for x in self.folder_files()):
                    raise ValueError(t('folder_not_empty'))
                p.unlink(); return {'deleted': ident}
            item.update({k: a[k] for k in ('name', 'parent', 'order', 'pinned') if k in a})
            parent = item.get('parent')
            visited = {ident}
            while parent:
                if parent in visited: raise ValueError(t('folder_cycle'))
                visited.add(parent)
                parent_file = self.path(f'folders/{parent}.md')
                if not parent_file.exists(): raise ValueError(t('parent_folder_missing'))
                parent = self.require_library_record(parent_file, self.valid_folder).get('parent')
            self.write_json(p, item)
            return item
        if op == 'create':
            return self.create(a)
        if op == 'merge':
            ids = a.get('ids', [])
            if len(set(ids)) < 2: raise ValueError(t('merge_needs_two'))
            originals = [(self.group_path(ident), self._run({'op':'read','id':ident})) for ident in ids]
            if any(doc['fields'].get('locked') for _, doc in originals): raise ValueError(t('merge_locked'))
            tabs = [tab for _, doc in originals for tab in doc['tabs']]
            created = self.create({'name':a.get('name') or originals[0][1]['fields']['name'],
                                   'tabs':tabs, 'fields':{'merged_from':ids}, 'skip_duplicates':True})
            moved = []
            try:
                for p, doc in originals:
                    result = self._run({'op':'move_to_trash','id':doc['fields']['id'],'expected_summary':doc['summary']})
                    moved.append((p,self.path(result['file'])))
            except Exception:
                for p, trash in moved: os.replace(trash,p)
                self.group_path(created['id']).unlink(missing_ok=True)
                raise
            return created
        if op == 'list':
            page = max(0, int(a.get('page', 0)))
            size = min(100, max(1, int(a.get('size', 30))))
            fs = self.files()
            items = [self.summary(p) for p in fs[page * size:(page + 1) * size]]
            while len(json.dumps(items, ensure_ascii=False).encode()) > LIMIT and items:
                items.pop()
            return {'groups': items, 'next_page': page + 1 if (page * size + len(items)) < len(fs) else None,
                    'total': len(fs)}
        if op == 'read':
            p = self.group_path(a['id'])
            if a.get('view') in ('document', 'markdown', 'full'):
                return self.read_group_page(p, a)
            doc = self.group_document(p, full=True)
            data = doc['text']
            if len(data.encode()) > LIMIT:
                raise ValueError(t('group_too_large'))
            return {'text': data, **doc}
        if op == 'search':
            query = str(a.get('query', ''))
            if not a.get('case_sensitive'): query = query.casefold()
            hits = []
            for p in self.files():
                doc = self.group_document(p)
                f = doc['fields']
                if a.get('starred') and not f.get('starred'): continue
                if a.get('with_notes') and not (f.get('note') or any(t.get('note') for t in doc['tabs'])): continue
                if a.get('task') and not f.get('task'): continue
                if a.get('archived') and not f.get('archived'): continue
                if a.get('named') and (not f.get('name') or f.get('name_source') == 'automatic'
                                      or f['name'].startswith(legacy.AUTO_NAME_PREFIXES)): continue
                if a.get('folder') and f.get('folder') != a['folder']: continue
                if a.get('startup') and (f.get('created') or '')[:10] < a['startup']: continue
                if a.get('end') and (f.get('created') or '')[:10] > a['end']: continue
                search = [f.get('name'), f.get('note'), f.get('folder')]
                search += [x for tab in doc['tabs'] for x in (tab['title'], tab['url'], tab.get('note'))]
                if not a.get('case_sensitive'): search = [str(v or '').casefold() for v in search]
                if any((re.search(r'(?<!\w)' + re.escape(query) + r'(?!\w)', str(v or '')) if a.get('whole_word') else query in str(v or '')) for v in search):
                    hits.append(f['id'])
            return {'ids': hits[:500], 'limited': len(hits) > 500}
        if op == 'edit':
            p = self.group_path(a['id'])
            old = self.read_library_text(p)
            doc = parse(old)
            if doc['fields']['revision'] != a.get('expected_revision') or digest(old) != a.get('expected_summary'):
                raise ValueError(t('revision_conflict'))
            fields = doc['fields']
            if any(k in a.get('fields', {}) for k in ('id', 'schema', 'revision')):
                raise ValueError(t('fixed_field'))
            fields.update(a.get('fields', {}))
            if 'name' in a.get('fields', {}) and 'name_source' not in a['fields']:
                fields['name_source'] = 'user'
            fields['revision'] += 1
            fields['updated'] = now()
            fields['author'] = a.get('author', 'brave')
            updates = dict(a.get('fields', {}), revision=fields['revision'],
                           updated=fields['updated'], author=fields['author'])
            tabs = a.get('tabs')
            if tabs is None:
                body = doc['body']
                for tab in doc['tabs']:
                    if not tab['id']:
                        body = body.replace(tab['raw'], tab['raw'] + f' <!-- id={uid()} -->', 1)
                data = update_header(old, updates) + body
            else:
                extra = a.get('extra_body')
                if extra is None:
                    extra = '\n'.join(line for line in doc['body'].splitlines()
                                      if line.strip() and not line.startswith('# ')
                                      and not LINK.match(line) and not line.startswith('  - meta: '))
                rendered = render(fields, tabs, extra)
                data = update_header(old, updates) + rendered.split('\n---\n', 1)[1]
                if len(tabs) < len(doc['tabs']):
                    trash = self.path('trash/' + datetime.now().strftime('%Y-%m') + '/' + p.stem + '--previous-' + uid() + '.md')
                    self.atomic(trash, old)
                    self.write_json(trash.with_suffix('.trash.json'), {'trashed_at': now()})
            self.atomic(p, data)
            return self.summary(p)
        if op == 'move_to_trash':
            p = self.group_path(a['id'])
            if a.get('expected_summary') and digest(self.read_library_text(p)) != a['expected_summary']:
                raise ValueError(t('revision_conflict'))
            destination = self.path('trash/' + datetime.now().strftime('%Y-%m') + '/' + p.name)
            destination.parent.mkdir(parents=True, exist_ok=True)
            if destination.exists():
                destination = destination.with_name(destination.stem + '-' + uid() + '.md')
            with self.track_writes(destination, p, replacement=p):
                os.replace(p, destination)
            self._file_list_cache = None
            self.write_json(destination.with_suffix('.trash.json'), {'trashed_at': now()})
            return {'file': destination.relative_to(self.root).as_posix()}
        if op == 'prune_trash':
            if self.settings().get('trash_retention') != '30':
                return {'deleted': 0}
            cutoff = datetime.now(timezone.utc).timestamp() - 30 * 86400
            trash = self.path('trash')
            deleted = 0
            for p in self.library_files(trash, '*.md', recursive=True) if trash.exists() else []:
                marker = p.with_suffix('.trash.json')
                try:
                    timestamp = datetime.fromisoformat(legacy.normalize(json.loads(self.read_library_text(marker)))['trashed_at']).timestamp()
                except (OSError, ValueError, KeyError):
                    continue
                if timestamp < cutoff:
                    p.unlink(); marker.unlink(missing_ok=True); deleted += 1
            return {'deleted': deleted}
        if op == 'empty_trash':
            n = 0
            trash = self.path('trash')
            if trash.exists():
                for p in self.library_files(trash, '*.md', recursive=True):
                    p.unlink(); p.with_suffix('.trash.json').unlink(missing_ok=True); n += 1
            return {'deleted': n}
        if op == 'list_trash':
            trash = self.path('trash')
            files = sorted(self.library_files(trash, '*.md', recursive=True),
                key=lambda p: self.summary(p).get('trashed_at') or '', reverse=True) if trash.exists() else []
            query = str(a.get('query') or '').casefold()
            if query:
                files = [p for p in files if query in str(self.summary(p).get('name') or '').casefold()
                         or any(query in str(t.get('title') or '').casefold()
                                or query in str(t.get('url') or '').casefold()
                                for t in self.group_document(p)['tabs'])]
            page = int(a.get('page') or 0)
            if page < 0:
                raise ValueError(t('page_invalid'))
            return {'groups':[self.summary(p) for p in files[page*100:(page+1)*100]],
                    'total':len(files), 'next_page':page+1 if (page+1)*100<len(files) else None}
        if op == 'read_trash':
            relative = a['file']
            if not relative.startswith('trash/') or not relative.endswith('.md'):
                raise ValueError(t('trash_path_invalid'))
            doc = self.group_document(self.path(relative))
            return {'tabs': [{'id': t.get('id'), 'title': t.get('title'),
                    'url': t.get('url')} for t in doc['tabs']]}
        if op == 'restore_trash_tab':
            relative = a['file']
            if not relative.startswith('trash/') or not relative.endswith('.md'):
                raise ValueError(t('trash_path_invalid'))
            p = self.path(relative)
            doc = self.group_document(p)
            picked = next((t for t in doc['tabs'] if t.get('id') == a['tab']), None)
            if picked is None:
                raise ValueError(t('tab_not_found'))
            fields = {k:v for k,v in doc['fields'].items() if k not in ('id','schema','revision')}
            created = self.create({'name': fields.get('name', t('name_recovered_tab')),
                'fields': fields, 'tabs': [picked], 'skip_duplicates': True})
            remaining = [t for t in doc['tabs'] if t.get('id') != a['tab']]
            if remaining:
                extra = '\n'.join(line for line in doc['body'].splitlines()
                    if not LINK.match(line) and not line.startswith('  - meta:')
                    and line != '# ' + str(doc['fields'].get('name', t('name_new_group')))).strip()
                self.atomic(p, render(doc['fields'], remaining, extra))
            else:
                self.remove_file(p)
                self.remove_file(p.with_suffix('.trash.json'), missing_ok=True)
            return created
        if op == 'restore_trash':
            relative = a['file']
            if not relative.startswith('trash/') or not relative.endswith('.md'):
                raise ValueError(t('trash_path_invalid'))
            p = self.path(relative)
            doc = parse(self.read_library_text(p))
            fields = {k:v for k,v in doc['fields'].items() if k not in ('id','schema','revision')}
            created = self.create({'name':fields.get('name',t('name_recovered_group')),'fields':fields,
                                   'tabs':doc['tabs'],'skip_duplicates':True})
            self.remove_file(p)
            self.remove_file(p.with_suffix('.trash.json'), missing_ok=True)
            return created
        if op == 'preview_onetab' or op == 'import_onetab':
            parsed = import_onetab(a['text'])
            if op == 'preview_onetab':
                return {k: v for k, v in parsed.items() if k != 'groups'}
            created = []
            folder_id = None
            imported_at = now()
            try:
                folder = t('name_onetab_folder', date=datetime.now().strftime('%Y-%m-%d'))
                folder_id = self._run({'op':'create_folder','name':folder})['id']
                for i, tabs in enumerate(parsed['groups'], 1):
                    result = self.create({'name': t('name_onetab_group', n=i), 'source': 'onetab-import',
                                          'folder': folder_id, 'tabs': tabs,
                                          'imported': imported_at})
                    created.append(self.group_path(result['id']))
            except Exception:
                for p in created:
                    p.unlink(missing_ok=True)
                if folder_id:
                    self.path(f'folders/{folder_id}.md').unlink(missing_ok=True)
                raise
            return {'group_count': len(created), 'tab_count': parsed['tab_count']}
        if op == 'save_snapshot':
            windows = a.get('windows', [])
            tabs = [tab for window in windows for tab in window.get('tabs', [])]
            if not tabs:
                return {'saved': False}
            ident = uid()
            fields = {'schema':'raf/v2', 'id':ident, 'name':t('name_autosave', time=now()),
                      'created':now(), 'updated':now(), 'revision':1,
                      'author':'brave-autosave', 'source':'raf',
                      'window_count':len(windows), 'windows': [len(w.get('tabs', [])) for w in windows]}
            p = self.path('autosave/'+datetime.now().strftime('%Y-%m')+'/'+ident+'.md')
            self.atomic(p,render(fields,tabs))
            all_snapshots = sorted(self.library_files(self.path('autosave'), '*.md', recursive=True), key=lambda x:x.stat().st_mtime, reverse=True)
            settings = self.settings()
            cutoff = time.time() - int(settings['autosave_days']) * 86400
            for old in all_snapshots:
                if old not in all_snapshots[:int(settings['autosave_count'])] or old.stat().st_mtime < cutoff:
                    old.unlink()
            return {'saved':True, 'file':p.relative_to(self.root).as_posix(), 'tab_count':len(tabs)}
        if op == 'list_snapshots':
            directory = self.path('autosave')
            files = sorted(self.library_files(directory, '*.md', recursive=True), reverse=True) if directory.exists() else []
            return {'records':[self.summary(p) for p in files[:50]]}
        if op == 'read_snapshot':
            relative = a['file']
            if not relative.startswith('autosave/') or not relative.endswith('.md'):
                raise ValueError(t('snapshot_path_invalid'))
            p = self.path(relative)
            data = self.read_library_text(p)
            return {'text':data, **parse(data)}
        if op == 'conflicts':
            return {'files': [p.relative_to(self.root).as_posix() for p in self.library_files(self.root, '*', recursive=True)
                                 if '.sync-conflict-' in p.name
                                 and p.relative_to(self.root).parts[0] != 'conflicts'] if self.root.exists() else []}
        if op == 'read_conflict' or op == 'resolve_conflict':
            conflict, original = self.conflict_paths(a['file'])
            left = self.read_library_text(original)
            right = self.read_library_text(conflict)
            ldoc, rdoc = parse(left), parse(right)
            if op == 'read_conflict':
                return {'left':left, 'right':right, 'left_summary':digest(left), 'right_summary':digest(right)}
            if digest(left) != a.get('left_summary') or digest(right) != a.get('right_summary'):
                raise ValueError(t('conflict_changed'))
            choice = a.get('choice')
            allowed_decrease = 0
            if choice == 'right':
                allowed_decrease = max(0, len(ldoc['tabs']) - len(rdoc['tabs']))
                self.atomic(original, right)
            elif choice == 'both':
                self.create({
                    'name': t('name_conflict_suffix', name=rdoc['fields'].get('name', t('name_conflict_copy'))),
                    'tabs': rdoc['tabs'], 'skip_duplicates': True,
                    'fields': {k: v for k, v in rdoc['fields'].items() if k not in ('id', 'schema', 'revision')}
                })
            elif choice == 'merge':
                tabs = list(ldoc['tabs'])
                known = {t['id'] for t in tabs if t['id']}
                for tab in rdoc['tabs']:
                    if not tab['id'] or tab['id'] not in known:
                        tabs.append(tab)
                fields = ldoc['fields']
                fields['revision'] = max(fields['revision'], rdoc['fields'].get('revision', 1)) + 1
                fields['updated'] = now()
                self.atomic(original, render(fields, tabs))
            elif choice != 'left':
                raise ValueError(t('conflict_choice_invalid'))
            result = {'choice': choice, 'file': original.relative_to(self.root).as_posix()}
            return result, allowed_decrease
        if op == 'changes':
            changes = []
            current = {}
            for p in self.files():
                relative = p.relative_to(self.root).as_posix()
                current[relative] = (p.stat().st_mtime_ns, p.stat().st_size)
                previous = a.get('signature', {k: list(v) for k, v in self.changes.items()})
                if previous.get(relative) != list(current[relative]):
                    changes.append(relative)
            previous = a.get('signature', self.changes)
            changes += [p for p in previous if p not in current]
            self.changes = current
            return {'files': changes, 'signature': {k: list(v) for k, v in current.items()},
                    'conflicts': self.run({'op': 'conflicts'})['files']}
        if op == 'doctor':
            self.root.mkdir(parents=True, exist_ok=True)
            p = self.path('.raf-doctor-' + uid())
            p.write_text('test', encoding='utf-8')
            read_ok = p.read_text(encoding='utf-8') == 'test'
            p.unlink()
            broken = []
            for file in self.files():
                try:
                    parse(file.read_text(encoding='utf-8'))
                except Exception as e:
                    broken.append({'file': file.name, 'error': str(e)})
            def manifest_matches(path, key, allowed):
                try:
                    manifest = json.loads(Path(path).read_text(encoding='utf-8'))
                except (OSError, ValueError, TypeError):
                    return False
                return manifest.get('name') == HOST and allowed in manifest.get(key, [])
            manifest_ok = bool(self.manifest_path) and manifest_matches(
                self.manifest_path, 'allowed_origins', 'chrome-extension://' + self.extension_id + '/')
            firefox_ok = bool(self.firefox_manifest_path) and manifest_matches(
                self.firefox_manifest_path, 'allowed_extensions', self.firefox_id)
            locations = host_locations(sys.platform if sys.platform == 'darwin' else os.name)
            return {'write_read_delete': read_ok, 'data_root': str(self.root),
                    'extension_id': self.extension_id, 'manifest_path': self.manifest_path,
                    'manifest_matches': manifest_ok, 'firefox_manifest_path': self.firefox_manifest_path,
                    'firefox_manifest_matches': firefox_ok, 'host_locations': locations,
                    'conflicts': self.run({'op': 'conflicts'})['files'],
                    'broken': broken}
        raise ValueError(t('unknown_operation'))


class InvalidFrame(ValueError):
    pass


def receive(stream, *, eof=None):
    head = stream.read(4)
    if not head:
        return eof
    if len(head) != 4:
        raise EOFError(t('frame_incomplete'))
    size = struct.unpack('<I', head)[0]
    if size > 16_000_000:
        raise EOFError(t('message_too_large'))
    data = stream.read(size)
    if len(data) != size:
        raise EOFError(t('frame_incomplete'))
    try:
        return json.loads(data.decode('utf-8'))
    except (ValueError, RecursionError) as error:
        raise InvalidFrame(t('request_invalid')) from error


def send(stream, obj):
    data = json.dumps(obj, ensure_ascii=False).encode('utf-8', errors='backslashreplace')
    if len(data) > 1_000_000:
        error = {'ok': False, 'error': t('response_too_large')}
        if '_raf_id' in obj:
            error['_raf_id'] = obj['_raf_id']
        data = json.dumps(error).encode()
    stream.write(struct.pack('<I', len(data)) + data)
    stream.flush()


def command_line(argv):
    """Drop the arguments a browser adds when it starts the host.

    Chromium passes the caller origin (chrome-extension://<id>/) and, on Windows,
    --parent-window=<handle>. Firefox/LibreWolf pass the absolute path of the host
    manifest (<HOST>*.json) and the add-on id (name@domain)."""
    kept = []
    for value in argv:
        if value.startswith(('chrome-extension://', '--parent-window=')):
            continue
        if value.endswith('.json') and re.split(r'[\\/]', value)[-1].startswith(HOST):
            continue
        if re.fullmatch(r'[\w.+-]+@[\w.-]+', value):
            continue
        kept.append(value)
    return kept


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--config', default=str((Path(os.environ.get('LOCALAPPDATA', '')) / 'Raf' / 'config.json') if os.name == 'nt' else (Path.home() / '.local/share/raf/config.json')))
    parser.add_argument('--doctor', action='store_true')
    parser.add_argument('command', nargs='?')
    parser.add_argument('target', nargs='?')
    parser.add_argument('--plan')
    parser.add_argument('--file')
    parser.add_argument('--dry-run', action='store_true')
    parser.add_argument('--author', default='ai')
    parser.add_argument('--reason', default='manual')
    parser.add_argument('--language', help='message language: ' + ', '.join(messages.LOCALES))
    args, _ = parser.parse_known_args(command_line(sys.argv[1:]))
    raf = Raf(args.config, auto_migrate=args.command != 'migrate')
    raf.language = messages.normalize(args.language) or raf.language
    if args.doctor:
        print(json.dumps(raf.run({'op': 'doctor'}), ensure_ascii=False, indent=2))
        return
    if args.command == 'migrate':
        with messages.language(raf.language):
            result = migration.migrate(raf.root, dry_run=args.dry_run)
        print(json.dumps(result, indent=2))
        return
    if args.command:
        if args.command == 'backup':
            command = {'op': 'backup', 'reason': args.reason}
        elif args.command == 'restore-backup':
            command = {'op': 'restore_backup', 'file': args.target}
        elif args.command == 'organize':
            if not args.plan:
                parser.error(t('cli_plan_required'))
            command = {'op': 'organize', 'plan': json.loads(Path(args.plan).read_text(encoding='utf-8')),
                       'dry_run': args.dry_run, 'author': args.author}
        elif args.command == 'undo-organize':
            command = {'op': 'undo_organize', 'journal': args.target}
        elif args.command == 'migrate-order':
            if not args.file:
                parser.error(t('cli_file_required'))
            source_file = Path(args.file)
            payload = legacy.normalize(json.loads(source_file.read_text(encoding='utf-8')))
            source = re.sub(r'-order$', '', source_file.stem)
            command = {'op': 'migrate_order', 'order': payload.get('order'),
                       'source': source, 'dry_run': args.dry_run}
        else:
            parser.error(t('cli_unknown_command'))
        print(json.dumps(raf.run(command), ensure_ascii=False, indent=2))
        return
    eof = object()
    while True:
        try:
            message = receive(sys.stdin.buffer, eof=eof)
        except (InvalidFrame, EOFError) as error:
            send(sys.stdout.buffer, {'ok': False, 'error': str(error)})
            if isinstance(error, EOFError):
                break
            continue
        if message is eof:
            break
        try:
            result = {'ok': True, 'result': raf.run(message)}
        except Exception as exc:
            result = {'ok': False, 'error': str(exc)}
        if isinstance(message, dict) and type(message.get('_raf_id')) in (int, str):
            result['_raf_id'] = message['_raf_id']
        send(sys.stdout.buffer, result)


if __name__ == '__main__':
    main()
