"""User-facing texts of the native host (error messages, default group names).

Catalogs live in host/locales/<language>.json; every language has the same keys and the
same {placeholder} names (tests/test_i18n.py checks this). The active language is chosen
per request: the request's _locale field (sent by the extension in its UI language), then
"language" in config.json, then the RAF_LANGUAGE environment variable, then English.
Only the standard library is used.
"""
import json
import os
from contextlib import contextmanager
from pathlib import Path

LOCALES = ('en', 'tr', 'zh_CN', 'hi', 'es', 'fr', 'ar', 'pl',
           'de', 'pt_BR', 'ja', 'ru', 'it', 'ko', 'id', 'nl', 'uk', 'vi')
DEFAULT = 'en'
DIRECTORY = Path(__file__).with_name('locales')
_catalogs = {}
_stack = []


def normalize(tag):
    """'tr-TR' -> 'tr', 'zh-Hans-CN' / 'zh' -> 'zh_CN'; unknown -> None."""
    if not tag or not isinstance(tag, str):
        return None
    lower = tag.replace('-', '_').lower()
    for code in LOCALES:
        if code.lower() == lower:
            return code
    base = lower.split('_')[0]
    if base == 'zh':
        return 'zh_CN'
    if base == 'pt':
        return 'pt_BR'
    return base if base in LOCALES else None


def catalog(code):
    if code not in _catalogs:
        try:
            _catalogs[code] = json.loads((DIRECTORY / f'{code}.json').read_text(encoding='utf-8'))
        except (OSError, ValueError):
            _catalogs[code] = {}
    return _catalogs[code]


def default_language():
    return normalize(os.environ.get('RAF_LANGUAGE')) or DEFAULT


def current():
    return _stack[-1] if _stack else default_language()


@contextmanager
def language(tag):
    _stack.append(normalize(tag) or current())
    try:
        yield _stack[-1]
    finally:
        _stack.pop()


def t(key, **params):
    text = catalog(current()).get(key) or catalog(DEFAULT).get(key) or key
    return text.format(**params) if params else text
