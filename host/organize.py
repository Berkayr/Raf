"""Raf plan executor. Plans are validated in memory before files are replaced."""
import copy
import json
import os
import re
from collections import Counter
from datetime import date, datetime, timezone
from pathlib import Path

PALETTE = {'grey', 'blue', 'red', 'yellow', 'green', 'pink', 'purple', 'cyan', 'orange'}
try:
    from .raf import LINK, digest, now, parse, render, uid
    from .messages import t
except ImportError:
    from raf import LINK, digest, now, parse, render, uid
    from messages import t
TAB_FIELDS = {'title', 'url', 'tags', 'color', 'priority', 'kind', 'duration',
              'status', 'ai_note', 'cleanup_reason', 'cleanup_source'}
GROUP_FIELDS = {'name', 'summary', 'color', 'priority', 'topic', 'part', 'status',
                'due_date', 'ai', 'tags', 'add_tags', 'remove_tags'}
REASONS = {'blank_page', 'duplicates', 'dead_link', 'stale', 'other'}


def validate_fields(fields, allowed):
    if not isinstance(fields, dict) or set(fields) - allowed:
        raise ValueError(t('unsupported_field'))
    if 'color' in fields and fields['color'] not in PALETTE | {None}:
        raise ValueError(t('color_invalid'))
    if 'priority' in fields and fields['priority'] is not None and (
            type(fields['priority']) is not int or fields['priority'] not in range(1, 6)):
        raise ValueError(t('importance_invalid'))
    for key in ('tags', 'add_tags', 'remove_tags'):
        if key not in fields:
            continue
        labels = fields[key]
        if not isinstance(labels, list) or any(x != x.lower() or not re.fullmatch(r'[^\W_]+(?:-[^\W_]+)*(?:/[^\W_]+(?:-[^\W_]+)*)*', x, re.UNICODE) for x in labels):
            raise ValueError(t('tag_invalid'))
    if 'kind' in fields and fields['kind'] not in (
            None, 'video', 'article', 'document', 'tool', 'shopping', 'social', 'other'):
        raise ValueError(t('kind_invalid'))
    if 'status' in fields and fields['status'] not in (None, 'to_read', 'in_progress', 'done'):
        raise ValueError(t('status_invalid'))
    if 'duration' in fields and fields['duration'] is not None and (
            type(fields['duration']) is not int or fields['duration'] < 0):
        raise ValueError(t('duration_invalid'))
    if 'due_date' in fields and fields['due_date'] is not None:
        date.fromisoformat(fields['due_date'])
    if 'part' in fields and fields['part'] is not None:
        part = fields['part']
        if not isinstance(part, dict) or type(part.get('order')) is not int or (
                type(part.get('total')) is not int or
                not 1 <= part['order'] <= part['total']):
            raise ValueError(t('part_invalid'))
    if 'ai' in fields and fields['ai'] is not None:
        meta = fields['ai']
        if not isinstance(meta, dict) or not isinstance(meta.get('model'), str) or (
                not isinstance(meta.get('confidence'), (int, float)) or
                not 0 <= meta['confidence'] <= 1):
            raise ValueError(t('ai_meta_invalid'))


def apply_plan(raf, request):
    plan = request.get('plan')
    if isinstance(plan, str):
        plan = json.loads(plan)
    if not isinstance(plan, dict) or not isinstance(plan.get('ops'), list):
        raise ValueError(t('plan_needs_ops'))
    writer = re.sub(r'[^a-zA-Z0-9_-]', '-', request.get('author', 'ai'))[:50]
    originals = {}
    for path in raf.files():
        content = raf.read_library_bytes(path).decode('utf-8')
        originals[parse(content)['fields']['id']] = (path, content)
    docs = {gid: parse(content) for gid, (_, content) in originals.items()}
    staged = copy.deepcopy(docs)
    removed = set()
    changes = set()
    report = []

    def group(gid):
        if gid not in staged or gid in removed:
            raise ValueError(t('group_not_found', id=gid))
        if writer != 'user' and staged[gid]['fields'].get('ai_locked'):
            raise ValueError(t('ai_locked'))
        return staged[gid]

    def tab(doc, tid):
        match = next((t for t in doc['tabs'] if t['id'] == tid), None)
        if match is None:
            raise ValueError(t('tab_not_found_id', id=tid))
        return match

    def new_group(name, fields=None, ident=None):
        ident = ident or uid()
        if ident in staged:
            raise ValueError(t('group_id_exists'))
        f = {'schema': 'raf/v2', 'id': ident, 'name': name,
             'name_source': 'user' if writer == 'user' else 'ai',
             'created': now(), 'updated': now(), 'revision': 1,
             'author': writer, 'source': writer, 'tags': [], 'ai_locked': False,
             'ai_note': '', 'merged_from': [], 'locked': False, 'archived': False}
        f.update(fields or {})
        staged[ident] = {'fields': f, 'tabs': [], 'body': ''}
        changes.add(ident)
        return staged[ident]

    def move(source, target, tid, position=None):
        if source['fields'].get('locked'):
            raise ValueError(t('locked_no_move'))
        item = tab(source, tid)
        source['tabs'].remove(item)
        destination = target['tabs']
        index = len(destination) if position is None else max(0, min(len(destination), int(position)))
        destination.insert(index, item)

    for index, operation in enumerate(plan['ops']):
        snapshot = copy.deepcopy(staged)
        old_removed, old_changes = removed.copy(), changes.copy()
        try:
            kind = operation['op']
            gid = operation.get('group')
            ids = [gid] if gid else []
            ids += operation.get('groups', [])
            if operation.get('target') and isinstance(operation['target'], str):
                ids.append(operation['target'])
            for ident in set(ids):
                if ident in originals:
                    revisions = operation.get('expected_revision')
                    expected = revisions.get(ident) if isinstance(revisions, dict) else revisions
                    if expected != docs[ident]['fields']['revision']:
                        raise ValueError(t('revision_conflict'))
            if kind == 'new_group':
                validate_fields(operation.get('fields', {}), GROUP_FIELDS)
                new_group(operation['name'], operation.get('fields'), operation.get('id'))
            elif kind == 'source_order_migration':
                if writer != 'user':
                    raise ValueError(t('order_migration_user_only'))
                source = operation['source']
                if not isinstance(source, str) or not re.fullmatch(r'[a-zA-Z0-9_-]+', source):
                    raise ValueError(t('order_source_invalid'))
                for group_id, tab_orders in operation['groups'].items():
                    d = group(group_id)
                    for tab_id, order in tab_orders.items():
                        if type(order) is not int or order < 0:
                            raise ValueError(t('source_order_invalid'))
                        item = tab(d, tab_id)
                        item['source_order'] = order
                        item['source_order_source'] = source
                    changes.add(group_id)
            elif kind == 'update_group':
                d = group(gid)
                fields = operation['fields']
                validate_fields(fields, GROUP_FIELDS)
                for key in ('add_tags', 'remove_tags'):
                    if key in fields:
                        labels = set(d['fields'].get('tags') or [])
                        labels = labels | set(fields[key]) if key.endswith('add') else labels - set(fields[key])
                        d['fields']['tags'] = sorted(labels)
                d['fields'].update({k: v for k, v in fields.items() if not k.startswith('tags_')})
                if 'name' in fields:
                    d['fields']['name_source'] = 'user' if writer == 'user' else 'ai'
                changes.add(gid)
            elif kind == 'update_tab':
                d = group(gid)
                fields = operation['fields']
                validate_fields(fields, TAB_FIELDS)
                tab(d, operation['tab']).update(fields)
                changes.add(gid)
            elif kind in {'move_tab', 'cleanup_candidate'}:
                source = group(gid)
                item = tab(source, operation['tab'])
                if kind == 'cleanup_candidate':
                    if item.get('cleanup_rejected'):
                        raise ValueError(t('cleanup_rejected'))
                    reason = operation.get('reason', 'other')
                    if reason not in REASONS:
                        raise ValueError(t('cleanup_reason_invalid'))
                    target_id = next((i for i, d in staged.items() if i not in removed and
                                      d['fields'].get('special') == 'cleanup'), None)
                    target = group(target_id) if target_id else new_group(t('name_cleanup_group'), {'special': 'cleanup'})
                    item['cleanup_reason'] = reason
                    item['cleanup_description'] = operation.get('description', '')
                    item['cleanup_source'] = gid
                    item['cleanup_date'] = now()
                else:
                    target_id = operation.get('target')
                    target = group(target_id) if target_id else new_group(
                        operation.get('new_group', t('name_new_group')))
                move(source, target, item['id'], operation.get('order'))
                changes.update((gid, target['fields']['id']))
            elif kind == 'sort_tabs':
                d = group(gid)
                if d['fields'].get('locked'):
                    raise ValueError(t('locked_no_move'))
                order = operation['order']
                if Counter(order) != Counter(t['id'] for t in d['tabs']):
                    raise ValueError(t('tab_order_mismatch'))
                # Old records can share a tab id; take each occurrence once, in its saved order,
                # so a duplicate id never replaces the second tab with a copy of the first.
                pending = {}
                for item in d['tabs']:
                    pending.setdefault(item['id'], []).append(item)
                d['tabs'] = [pending[tid].pop(0) for tid in order]
                changes.add(gid)
            elif kind == 'split_group':
                source = group(gid)
                for part in operation['clusters']:
                    if part.get('existing'):
                        source['fields']['topic'] = operation.get('topic')
                        source['fields']['part'] = part.get('part')
                        continue
                    target = new_group(part.get('name', source['fields']['name']),
                                       {'topic': operation.get('topic'), 'part': part.get('part')})
                    for tid in part['tabs']:
                        move(source, target, tid)
                    changes.add(target['fields']['id'])
                changes.add(gid)
            elif kind == 'merge_groups':
                ids = operation['groups']
                if len(ids) < 2:
                    raise ValueError(t('merge_min_two'))
                target = group(ids[0])
                for other_id in ids[1:]:
                    source = group(other_id)
                    for item in list(source['tabs']):
                        move(source, target, item['id'])
                    removed.add(other_id)
                    changes.add(other_id)
                target['fields']['merged_from'] = list(dict.fromkeys(
                    (target['fields'].get('merged_from') or []) + ids[1:]))
                changes.add(ids[0])
            elif kind == 'move_to_folder':
                group(gid)['fields']['folder'] = operation.get('folder')
                changes.add(gid)
            elif kind == 'archive':
                group(gid)['fields']['archived'] = True
                changes.add(gid)
            else:
                raise ValueError(t('unknown_plan_op'))
            report.append({'order': index, 'status': 'applied', 'op': kind})
        except (ValueError, KeyError, TypeError) as exc:
            staged, removed, changes = snapshot, old_removed, old_changes
            report.append({'order': index, 'status': 'rejected', 'error': str(exc),
                           'op': operation.get('op')})

    def identities(collection, excluded=()):
        return Counter(t['id'] for gid, d in collection.items() if gid not in excluded
                       for t in d['tabs'])
    if identities(docs) != identities(staged, removed):
        raise ValueError(t('plan_tab_loss'))
    if request.get('dry_run'):
        return {'dry_run': True, 'ops': report, 'changed_groups': sorted(changes)}
    if writer != 'user' and raf.settings().get('ai_mode') == 'approval' and not request.get('approve'):
        path = raf.path('suggestions/' + datetime.now().strftime('%Y-%m/') + uid() + '.json')
        raf.write_json(path, {'plan': plan, 'author': writer, 'report': report})
        return {'suggestion': path.relative_to(raf.root).as_posix(), 'ops': report}
    if not changes:
        return {'ops': report, 'changed': 0}

    previous = {gid: originals[gid][1] if gid in originals else None for gid in changes}
    journal = raf.path('organize-log/' + datetime.now().strftime('%Y-%m/') +
                       datetime.now().strftime('%Y-%m-%dT%H-%M-%S-%f') + '--' + writer + '.json')
    written = []
    try:
        for gid in changes:
            if gid in removed:
                p = originals[gid][0]
                raf.remove_file(p)
                written.append(p)
                continue
            d = staged[gid]
            f = d['fields']
            if gid in originals:
                p = originals[gid][0]
                f['revision'] = docs[gid]['fields']['revision'] + 1
            else:
                slug = re.sub(r'[^a-z0-9]+', '-', f['name'].lower()).strip('-')[:40] or 'group'
                p = raf.path(f'groups/{gid}--{slug}.md')
            f['updated'] = now()
            f['author'] = writer
            extra = ''
            if gid in originals:
                extra = '\n'.join(line for line in docs[gid]['body'].splitlines()
                                  if line.strip() and not line.startswith('# ')
                                  and not LINK.match(line) and not line.startswith('  - meta: '))
            raf.atomic(p, render(f, d['tabs'], extra))
            written.append(p)
        raf.write_json(journal, {'plan': plan, 'author': writer, 'ops': report,
                                 'before': {gid: {'file': originals[gid][0].relative_to(raf.root).as_posix(),
                                                 'text': text} if gid in originals else None
                                          for gid, text in previous.items()},
                                 'after': {gid: digest(raf.read_library_text(raf.group_path(gid)))
                                           for gid in changes if gid not in removed}})
    except Exception:
        for p in written:
            p.unlink(missing_ok=True)
        for gid, old in previous.items():
            if old is not None:
                p = originals[gid][0]
                p.parent.mkdir(parents=True, exist_ok=True)
                raf.atomic_bytes(p, old.encode('utf-8'))
        raise
    cutoff = datetime.now(timezone.utc).timestamp() - 90 * 86400
    for old in raf.library_files(raf.path('organize-log'), '*.json', recursive=True):
        if old.stat().st_mtime < cutoff:
            old.unlink()
    return {'ops': report, 'changed': len(changes),
            'journal': journal.relative_to(raf.root).as_posix()}


def undo_plan(raf, relative):
    if isinstance(relative, str) and Path(relative).is_absolute():
        try:
            relative = Path(relative).resolve().relative_to(raf.root).as_posix()
        except ValueError:
            raise ValueError(t('journal_outside_root')) from None
    if not isinstance(relative, str) or not relative.startswith('organize-log/') or not relative.endswith('.json'):
        raise ValueError(t('journal_path_invalid'))
    entry = json.loads(raf.read_library_text(raf.path(relative)))
    if entry.get('undone'):
        raise ValueError(t('plan_already_undone'))
    for gid, expected in entry['after'].items():
        if digest(raf.read_library_text(raf.group_path(gid))) != expected:
            raise ValueError(t('undo_conflict'))
    current = {}
    for gid in entry['before']:
        try:
            path = raf.group_path(gid)
            current[path] = raf.read_library_bytes(path)
        except FileNotFoundError:
            continue
    try:
        for gid, old in entry['before'].items():
            if old is None:
                raf.remove_file(raf.group_path(gid), missing_ok=True)
            else:
                path = raf.path(old['file'])
                raf.atomic_bytes(path, old['text'].encode('utf-8'))
        entry['undone'] = now()
        raf.write_json(raf.path(relative), entry)
    except Exception:
        for gid in entry['before']:
            try:
                path = raf.group_path(gid)
                if path not in current:
                    path.unlink(missing_ok=True)
            except FileNotFoundError:
                pass
        for path, content in current.items():
            raf.atomic_bytes(path, content)
        raise
    return {'undone': len(entry['before'])}
