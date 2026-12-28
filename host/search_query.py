"""Search query operators. extension/search-matching.js implements the same rules."""
import re
import unicodedata
from urllib.parse import urlsplit

TOKEN = re.compile(r'(?<!\S)(-(?!-))?(?:(title|url|site|note|group):)?(?:"([^"]+)"|(\S+))(?!\S)', re.I)

# Characters that browsers leave out of site names.
INVISIBLE = re.compile('[\u00ad\u034f\u115f\u1160\u17b4\u17b5\u180b-\u180f\u200b\u2060-\u2064\u206a-\u206f\u3164\ufe00-\ufe0f\ufeff\uffa0\U000e0100-\U000e01ef]')

# Letters that Unicode does not split into a base letter and an accent.
PLAIN_LETTERS = str.maketrans('ıłøđ', 'ilod')


def fold(value):
    """Text as searches compare it: "Ayakkabı" and "ayakkabi" are equal."""
    if value.isascii():
        return value.lower()
    # Only the accents of European letters are dropped; other scripts use combining marks as letters.
    text = re.sub('[\u0300-\u036f]', '', unicodedata.normalize('NFD', value.casefold()))
    return unicodedata.normalize('NFC', text).translate(PLAIN_LETTERS)


def search_terms(query):
    """The query's (exclude, field, text) terms, or None when it is one plain word."""
    found = TOKEN.findall(query)
    if len(found) < 2 and not any(minus or field or phrase for minus, field, phrase, _ in found):
        return None
    return [(bool(minus), field.lower(), phrase or word) for minus, field, phrase, word in found]


def text_test(needle, options):
    case = bool(options.get('case_sensitive'))
    needle = needle if case else fold(needle)
    word = re.compile(r'(?<!\w)' + re.escape(needle) + r'(?!\w)') if options.get('whole_word') else None

    def test(values):
        texts = (str(value or '') if case else fold(str(value or '')) for value in values)
        return any(word.search(text) if word else needle in text for text in texts)
    return test


def site_name(value):
    """A site as addresses hold it: "münchen.de" is saved as "xn--mnchen-3ya.de"."""
    site = str(value or '').lower().strip('. ')
    if site.isascii() or re.search(r'[/?#@:\\]', site):
        return site
    # The standard library's IDNA codec turns "ß" into "ss" and "ς" into "σ"; browsers keep both.
    name = ''.join(char if char in 'ßς' else unicodedata.normalize('NFKC', char).casefold()
                   for char in INVISIBLE.sub('', site))
    name = unicodedata.normalize('NFKC', name).replace('。', '.')
    try:
        return '.'.join(label if label.isascii() else 'xn--' + label.encode('punycode').decode('ascii')
                        for label in name.split('.'))
    except UnicodeError:
        return site


def site_test(site):
    site = site_name(site)

    def test(values):
        try:
            host = site_name(urlsplit(values[0] or '').hostname)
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
        terms = [(False, '', query.strip())] if query.strip() else []
    checks = [(exclude, field, site_test(text) if field == 'site' else text_test(text, options))
              for exclude, field, text in terms]

    def matches(tab, fields, folder_name=None):
        return all(test(term_values(field, tab, fields, folder_name)) != exclude
                   for exclude, field, test in checks)
    return matches
