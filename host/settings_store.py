"""Merge per-device settings and publish the backwards-compatible mirror."""
import hashlib
import json
import logging
import os
import re
import stat
import time
import uuid
from contextlib import ExitStack
from dataclasses import dataclass, field
from pathlib import Path

try:
    from . import legacy, request_validation
    from .messages import t
except ImportError:
    import legacy
    import request_validation
    from messages import t


LOGGER = logging.getLogger(__name__)
SCHEMA = 'raf/settings-device/1'
EXTERNAL = ('settings.md', 'ayarlar.md')
PENDING = '.raf-settings-pending'
CLAIMED = '.raf-mirror-claimed-'
REPLACED = 'conflicts/settings-replaced'
DEVICE = re.compile(r'[a-zA-Z0-9_-]{1,64}')
HASH = re.compile(r'[0-9a-f]{64}')
DELETED = {'$deleted': True}
MIRROR = '_raf_mirror'
DEFAULTS = {'clean_tracking': False, 'excluded_domains': [], 'duplicates': 'allow',
            'duplicate_title': 'keep', 'autosave_minutes': 15, 'autosave_count': 50,
            'autosave_days': 14, 'rules': [], 'open_limit': 100,
            'show_tab_date': True, 'confirm_open': True,
            'open_confirmation_threshold': 8, 'open_target': 'current', 'discard_tabs': True,
            'open_in_background': True,
            'open_batch_size': 5, 'trash_retention': '30',
            'open_library_after_save': False, 'show_legacy_marks': False,
            'color_meanings': {}, 'ai_mode': 'free', 'cleanup_rules': [],
            'include_pinned': False}


def checked_path(root, path):
    current = root
    relative = path.relative_to(root)
    for part in ('', *relative.parts):
        current /= part
        try:
            info = current.lstat()
        except FileNotFoundError:
            break
        if stat.S_ISLNK(info.st_mode) or getattr(info, 'st_file_attributes', 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT:
            raise ValueError(t('symlink_escape'))
    return path


def open_bounded_file(root, path, mode, **options):
    checked_path(root, path)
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


def encode(value):
    return json.dumps(value, sort_keys=True, ensure_ascii=True, allow_nan=False,
                      separators=(',', ':')).encode('utf-8')


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def checksum(value):
    return sha256(encode(value))


def matching(value, pattern):
    return isinstance(value, str) and bool(pattern.fullmatch(value))


def counter(value, minimum=0):
    return type(value) is int and value >= minimum


def valid_vector(vector):
    return isinstance(vector, dict) and all(matching(device, DEVICE) and counter(c)
                                            for device, c in vector.items())


def valid_hash(value):
    return matching(value, HASH)


def is_deleted(value):
    return isinstance(value, dict) and value.keys() == DELETED.keys() and value['$deleted'] is True


def file_version(info):
    # On Windows, fstat and lstat can report different st_ctime values for the same file.
    changed = None if os.name == 'nt' else info.st_ctime_ns
    return info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, changed


def read_record(root, path):
    for _ in range(3):
        before = checked_path(root, path).lstat()
        if not stat.S_ISREG(before.st_mode):
            raise ValueError(t('path_invalid'))
        with open_bounded_file(root, path, 'rb') as stream:
            raw = stream.read()
            opened = os.fstat(stream.fileno())
        after = checked_path(root, path).lstat()
        if file_version(before) == file_version(opened) == file_version(after):
            return raw, opened.st_mtime_ns
    raise ValueError(t('conflict_changed'))


def parse_object(raw):
    obj = json.loads(raw.decode('utf-8'))
    if not isinstance(obj, dict):
        raise ValueError(t('setting_invalid'))
    encode(obj)
    return obj


def mirror_metadata(marker):
    return (isinstance(marker, dict) and matching(marker.get('device'), DEVICE)
            and valid_hash(marker.get('sha256_body')) and valid_vector(marker.get('vector')))


@dataclass
class External:
    name: str
    digest: str = ''
    values: dict = field(default_factory=dict)
    invalid: bool = False
    mtime: int = 0
    mirror: bool = False
    marker: dict = field(default_factory=dict)


def parse_external(name, raw, mtime=0):
    record = External(name, sha256(raw), mtime=mtime)
    try:
        body = parse_object(raw)
        marker = body.pop(MIRROR, None)
        if mirror_metadata(marker):
            record.marker = marker
            record.mirror = marker['sha256_body'] == checksum(body)
        elif marker is not None:
            record.invalid = True
        known = {key: value for key, value in body.items()
                 if legacy.KEYS.get(key, key) in request_validation.SETTING_KEYS or key == 'schema'}
        record.values.update((key, value) for key, value in body.items() if key not in known)
        normalized = legacy.normalize(known)
        if normalized.get('ai_mode') == 'onay':
            normalized['ai_mode'] = 'approval'
        if normalized.get('open_target') == 'incognito':
            normalized['open_target'] = 'new'
        for key, value in normalized.items():
            try:
                request_validation.settings({key: value})
            except ValueError:
                LOGGER.warning('Ignoring invalid setting %s in %s', key, name)
                record.invalid = True
            else:
                record.values[key] = value
    except (ValueError, RecursionError, OverflowError) as error:
        LOGGER.warning('Skipping %s: %s', name, error)
        record.invalid = True
    if record.invalid:
        record.mirror = False
    return record


def validate_document(doc, device):
    if doc.get('schema') != SCHEMA or doc.get('device') != device:
        raise ValueError(t('setting_invalid'))
    entries = doc.get('entries')
    absorbed = doc.get('absorbed', {})
    if (not isinstance(entries, dict) or MIRROR in entries or not isinstance(absorbed, dict)
            or ('mirror_sha256' in doc and not valid_hash(doc['mirror_sha256']))):
        raise ValueError(t('setting_invalid'))
    for key, entry in entries.items():
        if (not isinstance(entry, dict) or 'v' not in entry or not counter(entry.get('c'), 1)
                or not valid_vector(entry.get('seen', {}))
                or any(c >= entry['c'] for c in entry.get('seen', {}).values())):
            raise ValueError(t('setting_invalid'))
        if not is_deleted(entry['v']) or key == 'ai_mode':
            request_validation.settings({key: entry['v']})
    for record in absorbed.values():
        if (not isinstance(record, dict) or not valid_hash(record.get('sha256'))
                or not isinstance(record.get('values'), dict) or not counter(record.get('c', 0))):
            raise ValueError(t('setting_invalid'))
    return doc


@dataclass
class Inputs:
    documents: list = field(default_factory=list)
    external: list = field(default_factory=list)
    invalid: bool = False
    initialized: bool = False


def directory_files(root, path, pattern):
    if not checked_path(root, path).exists():
        return []
    if not path.is_dir():
        raise ValueError(t('path_invalid'))
    return sorted(path.glob(pattern))


def external_name(name):
    return name in EXTERNAL or name.startswith(('settings.sync-conflict-', 'ayarlar.sync-conflict-',
                                                'settings.md.sync-conflict-', 'ayarlar.md.sync-conflict-'))


def load_inputs(root):
    """Read a snapshot without modifying the library or local state."""
    root = Path(root)
    inputs = Inputs()
    try:
        for path in directory_files(root, root / 'settings.d', '*.json'):
            device, sep, _ = path.stem.partition('.sync-conflict-')
            inputs.invalid |= bool(sep)
            try:
                if not matching(device, DEVICE):
                    raise ValueError(t('setting_invalid'))
                raw, _ = read_record(root, path)
                inputs.documents.append((path.name, validate_document(parse_object(raw), device)))
            except (OSError, ValueError, RecursionError, OverflowError) as error:
                LOGGER.warning('Skipping %s: %s', path.name, error)
                inputs.invalid = True
        inputs.initialized = (root / 'settings.d').is_dir()
    except (OSError, ValueError) as error:
        LOGGER.warning('Skipping settings.d: %s', error)
        inputs.invalid = True
        inputs.initialized = True

    paths = [root / name for name in (*EXTERNAL, PENDING)]
    try:
        paths += [path for path in directory_files(root, root, '*sync-conflict*') if external_name(path.name)]
        paths += directory_files(root, root, CLAIMED + '*')
        paths += directory_files(root, root / REPLACED, CLAIMED + '*')
    except (OSError, ValueError) as error:
        LOGGER.warning('Skipping a settings history directory: %s', error)
        inputs.invalid = True
    for path in paths:
        existed = path not in paths[:3]
        try:
            raw, mtime = read_record(root, path)
        except FileNotFoundError:
            # A claim can move into its archive while another process reads.
            if existed and not path.name.startswith(CLAIMED):
                inputs.invalid = True
            continue
        except (OSError, ValueError) as error:
            LOGGER.warning('Skipping %s: %s', path.name, error)
            inputs.external.append(External(path.name, invalid=True))
            continue
        inputs.external.append(parse_external(path.name, raw, mtime))
    return inputs


def device_vector(inputs):
    vector = {}
    for _, doc in inputs.documents:
        device = doc['device']
        max_c = max((entry['c'] for entry in doc['entries'].values()), default=0)
        vector[device] = max(vector.get(device, 0), max_c)
    return vector


def versions(inputs):
    result = {}
    for filename, doc in inputs.documents:
        for key, entry in doc['entries'].items():
            result.setdefault(key, []).append((doc['device'], filename, entry))
    return result


def rank(candidate):
    device, filename, entry = candidate
    return entry['c'], device, filename


def absorbed_state(inputs):
    snapshots = {}
    for filename, doc in inputs.documents:
        for name, record in doc.get('absorbed', {}).items():
            order = (record.get('c', 0), doc['device'], filename)
            if name not in snapshots or order > snapshots[name][0]:
                snapshots[name] = order, record
    return {name: record for name, (_, record) in snapshots.items()}


def same_value(left, right):
    return encode(left) == encode(right)


def initial_values(inputs):
    values = {}
    for record in sorted((item for item in inputs.external if item.name in EXTERNAL and not item.mirror),
                         key=lambda item: (item.mtime, item.name)):
        values.update({key: value for key, value in record.values.items() if key != 'ai_mode'})
        if 'ai_mode' in record.values:
            if record.values['ai_mode'] == 'free':
                LOGGER.warning('Ignoring external AI free mode in %s', record.name)
            values['ai_mode'] = 'approval'
    return values


def pending_external(state, inputs):
    """Return external differences and the input snapshots that produced them."""
    external = {}
    absorbed = {}
    vector = device_vector(inputs)
    for record in inputs.external:
        if not record.digest or record.mirror:
            continue
        if not inputs.initialized and record.name in EXTERNAL:
            continue
        previous = state.get(record.name)
        if previous and record.digest == previous['sha256']:
            continue
        if record.name.startswith(CLAIMED) and previous is None:
            previous = state.get('settings.md')
            if previous and record.digest == previous['sha256']:
                absorbed[record.name] = previous
                continue
        baseline = (previous or {}).get('values', {})
        if record.marker:
            marker_hash = record.marker['sha256_body']
            seed = record.marker.get('body')
            if isinstance(seed, dict) and checksum(seed) == marker_hash:
                baseline = seed
            else:
                # Older mirrors may still be present in this device's claim archive.
                known = next((item.values for item in inputs.external
                              if item.mirror and item.marker['sha256_body'] == marker_hash), None)
                if known is not None:
                    baseline = known
        observed = record.marker.get('vector', vector)
        c = max(observed.values(), default=0) + 1
        absorbed[record.name] = {'sha256': record.digest, 'values': record.values}
        if record.name.startswith(CLAIMED) and not previous and not record.marker:
            absorbed.setdefault('settings.md', absorbed[record.name])
        keys = record.values.keys() | (baseline.keys() if not record.invalid else set())
        for key in keys:
            value = record.values.get(key, DELETED)
            if key == 'ai_mode':
                if value == 'free' and (key not in baseline or baseline[key] != value):
                    LOGGER.warning('Ignoring external AI free mode in %s', record.name)
                if value != 'approval' or (key in baseline and baseline[key] == value):
                    continue
            elif key in baseline and same_value(value, baseline[key]):
                continue
            external.setdefault(key, []).append(('~external', record.name, {'v': value, 'c': c}))
    return external, absorbed


def merge_versions(base, external):
    return {key: base.get(key, []) + external.get(key, []) for key in base.keys() | external.keys()}


def ai_mode(candidates, invalid, *, default='free'):
    if invalid:
        return 'approval'
    releases = [entry for _, _, entry in candidates if entry['v'] == 'free']
    approvals = [(device, entry['c']) for device, _, entry in candidates if entry['v'] == 'approval']
    if any(not any(free['c'] > c and free.get('seen', {}).get(device, 0) >= c
                   for free in releases) for device, c in approvals):
        return 'approval'
    return 'free' if releases else default


def processed_snapshot(record, snapshots):
    if not record.digest:
        return False
    previous = snapshots.get(record.name)
    if previous is None and record.name.startswith(CLAIMED):
        previous = snapshots.get('settings.md')
    return previous is not None and previous['sha256'] == record.digest


def unsafe(inputs, snapshots, *, acknowledged=()):
    return inputs.invalid or any(
        record.invalid
        and (record.name, record.digest) not in acknowledged
        and not ((record.name.startswith(CLAIMED) or request_validation.settings_conflict_name(record.name))
                 and processed_snapshot(record, snapshots))
        for record in inputs.external
    )


def effective(inputs):
    """Return the effective settings, including defaults and the AI safety guard."""
    values = dict(DEFAULTS) if inputs.initialized else {**DEFAULTS, **initial_values(inputs)}
    snapshots = absorbed_state(inputs)
    pending, _ = pending_external(snapshots, inputs)
    candidates = merge_versions(versions(inputs), pending)
    for key, entries in candidates.items():
        if key != 'ai_mode':
            value = max(entries, key=rank)[2]['v']
            if is_deleted(value):
                if key in DEFAULTS:
                    values[key] = DEFAULTS[key]
                else:
                    values.pop(key, None)
            else:
                values[key] = value
    values['ai_mode'] = ai_mode(candidates.get('ai_mode', []), unsafe(inputs, snapshots),
                                default=values['ai_mode'])
    return values


def approval_sources(inputs):
    sources = {(device, entry['c']) for device, _, entry in versions(inputs).get('ai_mode', [])
               if entry['v'] == 'approval'}
    sources.update((item.name, item.digest) for item in inputs.external
                   if not item.mirror and item.values.get('ai_mode') == 'approval')
    return sources


def next_counter(vector, pending=()):
    return max((*vector.values(), *(entry['c'] for _, _, entry in pending)), default=0) + 1


def publish_without_replacing(source, target):
    if os.name == 'nt':
        os.rename(source, target)
    else:
        os.link(source, target)


def claim_name():
    return CLAIMED + str(time.time_ns()) + '-' + uuid.uuid4().hex


def publish_mirror(root, value, *, device_id, vector, refresh, stage):
    """Claim the previous name, integrate its last bytes, and publish without replacing."""
    path = checked_path(root, root / 'settings.md')
    claim = root / claim_name()
    archive = checked_path(root, root / REPLACED / claim.name)
    try:
        os.replace(path, claim)
    except FileNotFoundError:
        claim = None
    try:
        if claim is not None:
            value, vector = refresh()
        marker = {'device': device_id, 'sha256_body': checksum(value), 'vector': vector,
                  'body': value}
        with stage(path, {**value, MIRROR: marker}) as candidate:
            legacy_file = root / 'ayarlar.md'
            try:
                legacy_mtime = checked_path(root, legacy_file).stat().st_mtime_ns
            except FileNotFoundError:
                legacy_mtime = 0
            except (OSError, ValueError):
                legacy_mtime = 0
            if legacy_mtime >= candidate.stat().st_mtime_ns:
                stamp = legacy_mtime + 2_000_000_000
                os.utime(candidate, ns=(stamp, stamp))
            try:
                raw = candidate.read_bytes()
                publish_without_replacing(candidate, path)
                return sha256(raw)
            except FileExistsError:
                return None
    finally:
        if claim is not None:
            archive.parent.mkdir(parents=True, exist_ok=True)
            os.replace(claim, archive)


def new_device_id():
    return str(uuid.uuid4())


class Store:
    """The caller holds the library lock for every operation that writes."""

    def __init__(self, library):
        self.library = library
        self.root = library.root
        self.config = library.config_path
        self.state = self.config.with_name('settings-state.json')

    def local_object(self, path):
        try:
            raw, _ = read_record(self.config.parent, path)
            return parse_object(raw)
        except (OSError, ValueError, RecursionError):
            return {}

    def own_document(self, inputs, device):
        local = self.local_object(self.state)
        if matching(device, DEVICE) and local.get('device') == device and counter(local.get('last_c')):
            own = next((doc for name, doc in inputs.documents if name == device + '.json'), None)
            if own is not None and local['last_c'] == max((e['c'] for e in own['entries'].values()), default=0):
                return own
        return None

    def owner(self, inputs):
        cfg = self.local_object(self.config)
        if 'data_root' not in legacy.normalize(cfg):
            raise ValueError(t('file_error', file=self.config.name, error=t('setting_invalid')))
        device = cfg.get('device_id')
        own = self.own_document(inputs, device)
        if own is not None:
            return device, own
        device = new_device_id()
        self.library.write_json(checked_path(self.config.parent, self.config), {**cfg, 'device_id': device})
        return device, {'schema': SCHEMA, 'device': device, 'entries': {}, 'absorbed': {}}

    def stage(self, path, value):
        return self.library.staged_json(path, value, ensure_ascii=True)

    def write_own(self, device, doc):
        path = checked_path(self.root, self.root / 'settings.d' / (device + '.json'))
        self.library.write_json(path, doc, ensure_ascii=True)
        self.library.sync_directories({path.parent})
        last_c = max((entry['c'] for entry in doc['entries'].values()), default=0)
        self.library.write_json(checked_path(self.config.parent, self.state),
                                {'device': device, 'last_c': last_c})
        self.library.sync_directories({self.config.parent}, root=self.config.parent)

    def archive(self, key, loser, winner):
        if same_value(loser[2]['v'], winner[2]['v']):
            return
        record = {key: loser[2]['v'], 'key': key, 'loser': loser, 'winner': winner}
        # Both replicas can keep the same evidence without racing on mutable content.
        path = self.library.path('conflicts/settings-' + str(winner[2]['c']) + '-' + checksum(record) + '.json')
        if not path.exists():
            self.library.write_json(path, record, ensure_ascii=True)

    def archive_concurrent(self, entries):
        for key, candidates in entries.items():
            winner = max(candidates, key=rank)
            for loser in candidates:
                device, _, entry = loser
                if loser != winner and entry.get('seen', {}).get(winner[0], 0) < winner[2]['c'] and (
                        winner[2].get('seen', {}).get(device, 0) < entry['c']):
                    self.archive(key, loser, winner)

    def bootstrap(self, inputs, doc):
        vector = device_vector(inputs)
        c = next_counter(vector)
        values = initial_values(inputs)
        if unsafe(inputs, absorbed_state(inputs)):
            values['ai_mode'] = 'approval'
        doc['entries'].update({key: {'v': value, 'c': c, 'seen': vector} for key, value in values.items()})
        for record in inputs.external:
            if record.name in EXTERNAL and record.digest and not record.mirror:
                doc['absorbed'][record.name] = {'sha256': record.digest, 'values': record.values, 'c': c}
        inputs = Inputs(inputs.documents + [(doc['device'] + '.json', doc)],
                        inputs.external, inputs.invalid, initialized=True)
        return inputs

    def commit(self, inputs, device, doc, changes, *, requested=(), force=False, acknowledged=()):
        history = absorbed_state(inputs)
        edits, snapshots = pending_external(history, inputs)
        base = versions(inputs)
        vector = device_vector(inputs)
        c = next_counter(vector, (candidate for entries in edits.values() for candidate in entries))
        additions = {}
        for key, candidates in edits.items():
            if key == 'ai_mode':
                # Every pending AI edit is a new restriction, even with a stale mirror vector.
                additions[key] = {'v': 'approval', 'c': c, 'seen': vector}
                continue
            winner = max(base.get(key, []) + candidates, key=rank)
            if winner in candidates:
                additions[key] = {'v': winner[2]['v'], 'c': c, 'seen': vector}
            for loser in candidates:
                if loser != winner:
                    self.archive(key, loser, winner)
            if key in requested and winner in candidates:
                self.archive(key, max(base[key], key=rank), winner)
        if unsafe(inputs, history) and ai_mode(base.get('ai_mode', []), False) != 'approval':
            additions['ai_mode'] = {'v': 'approval', 'c': c, 'seen': vector}
        entries = {**doc['entries'], **additions}
        if additions:
            vector = {**vector, device: c}
        updated = c + 1 if additions else c
        blocked_release = changes.get('ai_mode') == 'free' and unsafe(inputs, history, acknowledged=acknowledged)
        for key, value in changes.items():
            if key == MIRROR or (key == 'ai_mode' and blocked_release):
                continue
            old = additions.get(key)
            entry = {'v': value, 'c': updated, 'seen': vector}
            if old is not None:
                self.archive(key, (device, device + '.json', old), (device, device + '.json', entry))
            entries[key] = entry
        absorbed = {**doc['absorbed'], **{name: {**record, 'c': c} for name, record in snapshots.items()}}
        next_doc = {**doc, 'entries': entries, 'absorbed': absorbed}
        if force or next_doc != doc or not any(name == device + '.json' for name, _ in inputs.documents):
            self.write_own(device, next_doc)
        return next_doc

    def maintenance_needed(self, inputs):
        _, snapshots = pending_external(absorbed_state(inputs), inputs)
        if snapshots or any(record.digest and record.name == PENDING for record in inputs.external):
            return True
        if not inputs.initialized:
            return False
        mirror = next((record for record in inputs.external if record.name == 'settings.md'), None)
        return mirror is None or (mirror.mirror and mirror.marker['sha256_body'] != checksum(effective(inputs)))

    @staticmethod
    def expired_claim(name):
        stamp = name.removeprefix(CLAIMED).partition('-')[0]
        cutoff = time.time_ns() - 31 * 86400 * 10**9
        return name.startswith(CLAIMED) and stamp.isascii() and stamp.isdigit() and int(stamp) <= cutoff

    def prune_if_due(self, inputs):
        if not any(self.expired_claim(record.name) for record in inputs.external):
            return False
        doc = self.own_document(inputs, self.local_object(self.config).get('device_id'))
        return self.prune_claims(doc, absorbed_state(inputs))

    def prune_claims(self, doc, history):
        archived = self.library.path(REPLACED)
        absorbed = doc['absorbed'].copy() if doc is not None else {}
        removed = False
        for path in directory_files(self.root, archived, CLAIMED + '*'):
            if self.expired_claim(path.name):
                try:
                    raw, _ = read_record(self.root, path)
                except (OSError, ValueError):
                    continue
                record = parse_external(path.name, raw)
                if record.mirror or processed_snapshot(record, history):
                    path.unlink(missing_ok=True)
                    absorbed.pop(path.name, None)
                    removed = True
        if doc is not None and absorbed != doc['absorbed']:
            self.write_own(doc['device'], {**doc, 'absorbed': absorbed})
        return removed

    def save(self, changes, *, initialize=False, inputs=None):
        if changes is not None:
            try:
                encode(changes)
            except (ValueError, TypeError, RecursionError) as error:
                raise ValueError(t('setting_invalid')) from error
        inputs = load_inputs(self.root) if inputs is None else inputs
        if changes is None and not initialize and self.prune_if_due(inputs):
            inputs = load_inputs(self.root)
        self.archive_concurrent(versions(inputs))
        if changes is None and not initialize and not self.maintenance_needed(inputs):
            return
        observed_approvals = approval_sources(inputs) if changes and changes.get('ai_mode') == 'free' else None
        prior_mode = effective(inputs)['ai_mode']
        # A release can cover readable corruption this save will replace or record.
        acknowledged = {(record.name, record.digest) for record in inputs.external if record.invalid
                        and record.digest and (record.name == 'settings.md'
                                               or request_validation.settings_conflict_name(record.name))}
        prior_invalid = unsafe(inputs, absorbed_state(inputs), acknowledged=acknowledged)
        if not inputs.initialized:
            paths = [self.root / record.name for record in inputs.external
                     if record.name in (*EXTERNAL, PENDING) and record.digest]
            if paths:
                self.library.backup('settings-migration', raw_settings=True, paths=paths)
            elif changes is not None and not self.library.has_today_backup():
                self.library.backup('daily', raw_settings=True)
            inputs = load_inputs(self.root)
        elif changes is not None and not self.library.has_today_backup():
            self.library.backup('daily', raw_settings=True)
            inputs = load_inputs(self.root)
        if observed_approvals is not None and (prior_invalid or approval_sources(inputs) - observed_approvals):
            changes = {key: value for key, value in changes.items() if key != 'ai_mode'}
        if (prior_mode == 'approval' and effective(inputs)['ai_mode'] != 'approval'
                and (changes or {}).get('ai_mode') != 'free'):
            changes = {**(changes or {}), 'ai_mode': 'approval'}
        device, doc = self.owner(inputs)
        first = not inputs.initialized
        if first:
            inputs = self.bootstrap(inputs, doc)
        changes = changes or {}
        doc = self.commit(inputs, device, doc, changes, force=first, acknowledged=acknowledged)

        def refresh():
            nonlocal doc
            current = load_inputs(self.root)
            doc = self.commit(current, device, doc, {}, requested=changes)
            merged = load_inputs(self.root)
            return effective(merged), device_vector(merged)

        current = load_inputs(self.root)
        pending = next((record for record in current.external if record.name == PENDING), None)
        if pending is not None and pending.digest:
            claim = claim_name()
            path = self.library.path(REPLACED + '/' + claim)
            path.parent.mkdir(parents=True, exist_ok=True)
            old = doc['absorbed'].get(PENDING)
            if old is not None:
                doc = {**doc, 'absorbed': {**doc['absorbed'], claim: old}}
                self.write_own(device, doc)
            os.replace(self.root / PENDING, path)
            current = load_inputs(self.root)
        selected = next((record for record in current.external if record.name == 'settings.md'), None)
        if selected is None or selected.digest:
            try:
                digest = publish_mirror(self.root, effective(current), device_id=device, vector=device_vector(current),
                                        refresh=refresh, stage=self.stage)
            except OSError as error:
                raise ValueError(t('file_error', file='settings.md', error=error)) from error
            if digest is not None and doc.get('mirror_sha256') != digest:
                doc = {**doc, 'mirror_sha256': digest}
                self.write_own(device, doc)
        for claim in directory_files(self.root, self.root, CLAIMED + '*'):
            archive = self.library.path(REPLACED + '/' + claim.name)
            archive.parent.mkdir(parents=True, exist_ok=True)
            os.replace(claim, archive)
        if any(self.expired_claim(record.name) for record in current.external):
            self.prune_if_due(load_inputs(self.root))
        self.library.sync_directories({self.root / REPLACED} if (self.root / REPLACED).is_dir() else {self.root})

    def restore(self, data):
        inputs = snapshot_inputs(data, self.root)
        previous = effective(inputs)
        live = load_inputs(self.root)
        changes = {key: previous.get(key, DELETED) for key in effective(live).keys() | previous.keys()
                   if key != 'ai_mode'}
        if previous['ai_mode'] == 'approval':
            changes['ai_mode'] = 'approval'
        self.save(changes, inputs=live)

    def maintain(self, *, initialize=False):
        inputs = load_inputs(self.root)
        initialize = initialize and not inputs.initialized and any(
            record.digest and (record.name == PENDING or record.name in EXTERNAL and not record.invalid)
            for record in inputs.external)
        return self.save(None, initialize=initialize, inputs=inputs)



def settings_path(relative):
    first = relative.split('/', 1)[0]
    return (external_name(first) or first == 'settings.d' or first == PENDING
            or first.startswith(CLAIMED) or relative.startswith('conflicts/settings-'))


def has_snapshot(data, root):
    return any(path.parent == root and path.name in EXTERNAL or path.parent == root / 'settings.d'
               for path in data)


def snapshot_inputs(data, root):
    inputs = Inputs()
    for path, raw in data.items():
        if path.parent == root and external_name(path.name):
            inputs.external.append(parse_external(path.name, raw))
        elif path.parent == root / 'settings.d' and path.suffix == '.json':
            inputs.initialized = True
            device, sep, _ = path.stem.partition('.sync-conflict-')
            try:
                inputs.documents.append((path.name, validate_document(parse_object(raw), device)))
            except (ValueError, RecursionError):
                inputs.invalid = True
            inputs.invalid |= bool(sep)
    return inputs
