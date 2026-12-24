"""Search query operators. extension/search-matching.js implements the same rules."""
import re
from urllib.parse import urlsplit

TOKEN = re.compile(r'(?<!\S)(-(?!-))?(?:(title|url|site|note|group):)?(?:"([^"]+)"|(\S+))(?!\S)', re.I)


def search_terms(query):
    """The query's (exclude, field, text) terms, or None when it is one plain phrase."""
    found = TOKEN.findall(query)
    if not any(minus or field or phrase for minus, field, phrase, _ in found):
        return None
    return [(bool(minus), field.lower(), phrase or word) for minus, field, phrase, word in found]


def text_test(needle, options):
    case = bool(options.get('case_sensitive'))
    needle = needle if case else needle.casefold()
    word = re.compile(r'(?<!\w)' + re.escape(needle) + r'(?!\w)') if options.get('whole_word') else None

    def test(values):
        texts = (str(value or '') if case else str(value or '').casefold() for value in values)
        return any(word.search(text) if word else needle in text for text in texts)
    return test


def site_test(site):
    site = site.lower().strip('. ')

    def test(values):
        try:
            host = (urlsplit(values[0] or '').hostname or '').lower()
        except ValueError:
            return False
        return host == site or host.endswith('.' + site)
    return test


def term_values(field, tab, fields, folder_name):
    if field == 'title':
        return (tab.get('title'),)
    if field in ('url', 'site'):
        return (tab.get('url'),)
    if field == 'note':
        return (tab.get('note'), fields.get('note'))
    if field == 'group':
        return (fields.get('name'), folder_name)
    return (tab.get('title'), tab.get('url'), tab.get('note'),
            fields.get('name'), fields.get('note'), fields.get('folder'), folder_name)


def record_matcher(query, options):
    """A test for one tab ({} for an empty group) together with its group's fields."""
    terms = search_terms(query)
    if terms is None:
        terms = [(False, '', query)] if query else []
    checks = [(exclude, field, site_test(text) if field == 'site' else text_test(text, options))
              for exclude, field, text in terms]

    def matches(tab, fields, folder_name=None):
        return all(test(term_values(field, tab, fields, folder_name)) != exclude
                   for exclude, field, test in checks)
    return matches
