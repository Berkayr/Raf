"""Validate native operation payloads before dispatch can modify library state."""
import json
import re
from datetime import datetime

try:
    from .messages import t
except ImportError:
    from messages import t


IDENTIFIER = re.compile(r'[0-9A-HJKMNP-TV-Z]{26}')
SETTINGS_CONFLICT = re.compile(r'(?:settings|ayarlar)(?:\.md)?\.sync-conflict-[^/\\:\x00]+\.md')
NUMERIC_SETTINGS = {
    'open_confirmation_threshold': (1, 1000), 'open_batch_size': (1, 100),
    'autosave_minutes': (0, 10080), 'autosave_count': (1, 500),
    'autosave_days': (1, 3650), 'open_limit': (1, 1000),
    'open_tabs_warning_threshold': (0, 2 ** 53 - 1),
}
SETTING_CHOICES = {
    'duplicates': ('allow', 'refuse'), 'duplicate_title': ('keep', 'update'),
    'trash_retention': ('30', 'never'), 'ai_mode': ('free', 'approval'),
    'open_target': ('current', 'new', 'group', 'collapsed', 'pinned'),
    'address_display': ('full', 'short', 'domain', 'none'),
}
SETTING_FLAGS = (
    'clean_tracking', 'show_tab_date', 'confirm_open', 'discard_tabs', 'open_in_background',
    'open_library_after_save', 'show_legacy_marks', 'include_pinned',
)
SETTING_TEXT = ('agent_tab_groups', 'never_close_sites', 'hide_from_ai')
SETTING_LISTS = ('excluded_domains', 'cleanup_rules')
SETTING_KEYS = frozenset((*NUMERIC_SETTINGS, *SETTING_CHOICES, *SETTING_FLAGS, *SETTING_TEXT,
                          *SETTING_LISTS, 'rules', 'color_meanings'))
NO_REQUIRED_FIELDS = {
    'backup_status', 'cleanup_by_rules', 'conflicts', 'delete_empty_groups',
    'delete_last_save', 'doctor', 'empty_trash', 'list_backups', 'list_folders',
    'list_snapshots', 'list_suggestions', 'organize_journals', 'preview_cleanup',
    'prune_trash', 'read_settings', 'startup', 'statistics', 'status',
}


def identifier(value):
    return isinstance(value, str) and bool(IDENTIFIER.fullmatch(value))


def settings_conflict_name(value):
    return isinstance(value, str) and bool(SETTINGS_CONFLICT.fullmatch(value))


def integer(value, minimum=0, maximum=2**53 - 1):
    return type(value) is int and minimum <= value <= maximum


def require(condition, key='request_invalid'):
    if not condition:
        raise ValueError(t(key))


def fields(value, types, error='request_invalid'):
    require(isinstance(value, dict), error)
    for key, expected in types.items():
        if key in value:
            require(type(value[key]) in expected, error)


def settings(value):
    fields(value, {**dict.fromkeys(SETTING_FLAGS, (bool,)), **dict.fromkeys(SETTING_TEXT, (str,))},
           'setting_invalid')
    for key, bounds in NUMERIC_SETTINGS.items():
        if key in value:
            require(integer(value[key], *bounds), 'setting_invalid')
    for key, choices in SETTING_CHOICES.items():
        if key in value:
            require(value[key] in choices, 'setting_invalid')
    for key in SETTING_LISTS:
        if key in value:
            require(isinstance(value[key], list) and all(isinstance(item, str) for item in value[key]),
                    'setting_invalid')
    if 'rules' in value:
        require(isinstance(value['rules'], list), 'setting_invalid')
        for rule in value['rules']:
            require(isinstance(rule, dict) and all(isinstance(rule.get(key), str) and rule[key].strip()
                                                  for key in ('domain', 'folder')), 'setting_invalid')
    if 'color_meanings' in value:
        meanings = value['color_meanings']
        require(isinstance(meanings, dict) and all(isinstance(label, str) for label in meanings.values()),
                'setting_invalid')


def tabs(value):
    require(isinstance(value, list))
    for tab in value:
        fields(tab, {'title': (str, type(None)), 'id': (str, type(None)), 'tags': (list, type(None)),
                     'note': (str, type(None)), 'duration': (int, type(None)), 'priority': (int, type(None))})
        require(isinstance(tab.get('url'), str) and bool(tab['url'].strip()) and
                not any(char in tab['url'] for char in '\r\n'))
        if tab.get('tags') is not None:
            require(all(isinstance(tag, str) for tag in tab['tags']))


def paging(request):
    fields(request, {'paged': (bool,), 'expected_summary': (str, type(None)), 'view': (str,)})
    for key in ('page', 'offset', 'size', 'limit'):
        if key in request:
            require(integer(request[key]), 'page_invalid')


def text_argument(request, key, *, optional=False, error='request_invalid'):
    if optional and key not in request:
        return
    require(isinstance(request.get(key), str), error)


def path_argument(request, prefix, suffix, error):
    value = request.get('file')
    require(isinstance(value, str) and value.startswith(prefix) and value.endswith(suffix) and
            '\\' not in value and all(part not in ('', '.', '..') for part in value.split('/')), error)


def agent_sync(request):
    fields(request, {'snapshot': (dict, type(None)), 'have': (str, type(None)), 'results': (list,)})
    require(integer(request.get('seq')) and isinstance(request.get('label'), str) and len(request['label']) <= 100)
    for result in request.get('results', []):
        fields(result, {'errors': (list,), 'counts': (dict,)})
        require(isinstance(result.get('id'), str) and result.get('status') in
                ('waiting', 'applied', 'rejected', 'invalid'))
        require(all(isinstance(error, str) for error in result.get('errors', [])))
        require(all(integer(count) for count in result.get('counts', {}).values()))


def validate(request):
    require(isinstance(request, dict))
    op = request.get('op')
    require(isinstance(op, str), 'unknown_operation')
    if op in NO_REQUIRED_FIELDS:
        return
    if op in ('read', 'edit', 'move_to_trash', 'edit_folder', 'delete_folder'):
        require(identifier(request.get('id')), 'folder_invalid' if op.endswith('_folder') else 'group_id_invalid')
    if op in ('create', 'edit'):
        if 'tabs' in request and (op != 'edit' or request['tabs'] is not None):
            tabs(request['tabs'])
        fields(request, {'name': (str, type(None)), 'folder': (str, type(None)), 'fields': (dict,),
                         'extra_body': (str, type(None)), 'skip_duplicates': (bool,),
                         'author': (str,), 'source': (str,), 'imported': (str, type(None)),
                         'system': (str, type(None))})
        if op == 'edit':
            require(integer(request.get('expected_revision'), 1), 'revision_conflict')
            text_argument(request, 'expected_summary', error='revision_conflict')
            require(not {'id', 'schema', 'revision'}.intersection(request.get('fields', {})), 'fixed_field')
            require(integer(request.get('allowed_decrease', 0)))
        elif 'source_order_start' in request:
            require(integer(request['source_order_start']))
        if request.get('imported'):
            try:
                datetime.fromisoformat(request['imported'])
            except ValueError:
                raise ValueError(t('import_date_invalid')) from None
    elif op == 'write_settings':
        settings(request.get('settings'))
        fields(request, {'change_ai_mode': (bool,)})
    elif op in ('create_folder', 'edit_folder'):
        fields(request, {'name': (str,), 'parent': (str, type(None)), 'order': (int,), 'pinned': (bool,)})
        require(not request.get('parent') or identifier(request['parent']), 'parent_folder_missing')
        if op == 'create_folder':
            text_argument(request, 'name')
    elif op in ('merge', 'read_many'):
        ids = request.get('ids', [])
        require(isinstance(ids, list) and all(identifier(item) for item in ids), 'group_id_invalid')
        if op == 'merge':
            require(len(set(ids)) >= 2, 'merge_needs_two')
            fields(request, {'name': (str, type(None))})
        else:
            require(len(ids) <= 30, 'read_max_30')
            paging(request)
    elif op in ('read', 'list', 'list_trash', 'read_last_save', 'time_list'):
        paging(request)
        fields(request, {'filter': (dict, type(None)), 'query': (str, type(None)), 'sort': (str,)})
    elif op in ('accept_suggestion', 'reject_suggestion'):
        path_argument(request, 'suggestions/', '.json', 'suggestion_path_invalid')
    elif op in ('read_trash', 'restore_trash', 'restore_trash_tab'):
        path_argument(request, 'trash/', '.md', 'trash_path_invalid')
        if op == 'restore_trash_tab':
            text_argument(request, 'tab')
    elif op in ('read_conflict', 'resolve_conflict'):
        if op == 'read_conflict' and settings_conflict_name(request.get('file')):
            return
        path_argument(request, 'groups/', '.md', 'conflict_path_invalid')
        require('.sync-conflict-' in request['file'], 'conflict_path_invalid')
        if op == 'resolve_conflict':
            for key in ('left_summary', 'right_summary'):
                text_argument(request, key, error='conflict_changed')
            require(request.get('choice') in ('left', 'right', 'both', 'merge'), 'conflict_choice_invalid')
    elif op == 'read_snapshot':
        path_argument(request, 'autosave/', '.md', 'snapshot_path_invalid')
    elif op == 'save_snapshot':
        windows = request.get('windows', [])
        require(isinstance(windows, list))
        for window in windows:
            require(isinstance(window, dict))
            tabs(window.get('tabs', []))
    elif op == 'write_last_save':
        groups = request.get('groups', [])
        require(isinstance(groups, list), 'last_save_invalid')
        for group in groups:
            fields(group, {'trash_file': (str, type(None))}, 'last_save_invalid')
            require(identifier(group.get('id')) and isinstance(group.get('summary'), str) and
                    bool(group['summary']), 'last_save_invalid')
        saved_tabs = request.get('tabs', [])
        require(isinstance(saved_tabs, list), 'last_save_invalid')
        for tab in saved_tabs:
            fields(tab, {'opened': (bool,)}, 'last_save_invalid')
            require(isinstance(tab.get('url'), str), 'last_save_invalid')
    elif op == 'organize':
        fields(request, {'author': (str,), 'dry_run': (bool,), 'approve': (bool,)})
        plan = request.get('plan')
        if isinstance(plan, str):
            plan = json.loads(plan)
        require(isinstance(plan, dict) and isinstance(plan.get('ops'), list) and
                all(isinstance(item, dict) and isinstance(item.get('op'), str) for item in plan['ops']),
                'plan_needs_ops')
    elif op == 'undo_organize':
        text_argument(request, 'journal', error='journal_path_invalid')
    elif op == 'migrate_order':
        fields(request, {'dry_run': (bool,)})
    elif op == 'import_external':
        files = request.get('files')
        require(isinstance(files, dict) and bool(files), 'path_invalid')
    elif op in ('preview_onetab', 'import_onetab'):
        text_argument(request, 'text')
    elif op == 'backup':
        text_argument(request, 'reason', optional=True)
    elif op == 'restore_backup':
        text_argument(request, 'file', error='backup_path_invalid')
    elif op == 'keep_cleanup':
        require(identifier(request.get('group')), 'group_id_invalid')
        text_argument(request, 'tab')
    elif op == 'move_to_trash':
        fields(request, {'bulk': (bool,), 'expected_summary': (str, type(None))})
    elif op == 'changes':
        fields(request, {'signature': (dict,)})
        for signature in request.get('signature', {}).values():
            require(isinstance(signature, (list, tuple)) and len(signature) == 2 and
                    all(type(value) is int and value >= 0 for value in signature))
    elif op == 'search':
        fields(request, {**dict.fromkeys(('query', 'startup', 'end', 'folder'), (str, type(None))),
                         **dict.fromkeys(('case_sensitive', 'whole_word', 'starred', 'with_notes',
                                          'task', 'archived', 'named'), (bool,))})
    elif op in ('agent_sync', 'agent_stop'):
        require(isinstance(request.get('run'), str) and bool(re.fullmatch('[0-9a-f]{32}', request['run'])))
        if op == 'agent_sync':
            agent_sync(request)
    elif op != 'delete_folder':
        raise ValueError(t('unknown_operation'))
