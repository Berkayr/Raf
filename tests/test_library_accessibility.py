"""Check the shared library/sidebar markup and its toolbar popup."""
import re
import unittest
from html.parser import HTMLParser
from pathlib import Path
from xml.etree.ElementTree import Element, SubElement

EXTENSION = Path(__file__).resolve().parents[1] / 'extension'


class Markup(HTMLParser):
    def __init__(self):
        super().__init__()
        self.root = Element('document')
        self.stack = [self.root]

    def handle_starttag(self, tag, attrs):
        node = SubElement(self.stack[-1], tag, {k: v or '' for k, v in attrs})
        if tag not in {'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link',
                       'meta', 'param', 'source', 'track', 'wbr'}:
            self.stack.append(node)

    def handle_endtag(self, tag):
        if self.stack[-1].tag == tag:
            self.stack.pop()

    def handle_data(self, data):
        node = self.stack[-1]
        node.text = (node.text or '') + data


class LibraryAccessibilityTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        markup = Markup()
        markup.feed((EXTENSION / 'library.html').read_text(encoding='utf-8'))
        cls.root = markup.root
        cls.ids = {n.get('id'): n for n in cls.root.iter() if n.get('id')}

    def test_controls_have_names_and_aria_references_resolve(self):
        labels = set()
        for label in self.root.iter('label'):
            if ''.join(label.itertext()).strip():
                labels.add(label.get('for'))
                labels.update(n.get('id') for n in label.iter() if n.get('id'))
        labels.discard(None)
        # These buttons receive their current action/count in the review controller.
        controller = (EXTENSION / 'open-tabs-review.js').read_text(encoding='utf-8')
        for name, var in [('openTabsCleanupReview', 'cleanupReview'), ('openTabsReviewApply', 'apply')]:
            self.assertIn(f"const {var} = $('{name}')", controller)
            self.assertRegex(controller, rf'\b{var}\.textContent\s*=\s*tp?\(')
            labels.add(name)
        for node in self.root.iter():
            with self.subTest(tag=node.tag, id=node.get('id')):
                for attr in ('aria-labelledby', 'aria-describedby', 'aria-controls'):
                    for ref in node.get(attr, '').split():
                        self.assertIn(ref, self.ids)
                if node.tag in ('button', 'select', 'textarea', 'input', 'dialog'):
                    self.assertTrue(node.get('aria-label') or node.get('data-i18n-aria-label')
                                    or node.get('aria-labelledby') or node.get('id') in labels
                                    or (node.tag == 'button' and ''.join(node.itertext()).strip()))

    def test_controls_follow_dom_order_and_menu_items_support_keyboard_activation(self):
        for node in self.root.iter():
            tabindex = int(node.get('tabindex', '0'))
            self.assertLessEqual(tabindex, 0, node.attrib)
            if node.tag in ('input', 'textarea', 'button', 'select') or node.get('role') in ('button', 'menuitem'):
                self.assertEqual(tabindex, 0, node.attrib)
            if node.get('role') in ('button', 'menuitem') or 'onclick' in node.attrib:
                self.assertTrue(node.tag == 'button' or (node.tag == 'a' and node.get('href')), node.attrib)
        toggle = self.ids['moreButton']
        self.assertEqual(toggle.get('aria-haspopup'), 'menu')
        self.assertEqual(toggle.get('aria-expanded'), 'false')
        menu = self.ids[toggle.attrib['aria-controls']]
        self.assertEqual(menu.get('aria-labelledby'), 'moreButton')
        self.assertEqual(menu.get('role'), 'menu')
        self.assertTrue(list(menu))
        self.assertTrue(all(n.get('role') == 'menuitem' for n in menu))

    def test_normal_text_contrast_on_library_surfaces(self):
        css = (EXTENSION / 'style.css').read_text(encoding='utf-8')
        palettes = re.findall(r':root[^{}]*\{([^{}]*--muted:[^{}]+)\}', css)
        self.assertGreaterEqual(len(palettes), 3)
        for block in palettes:
            colors = dict(re.findall(r'--([\w-]+):\s*#([a-fA-F0-9]{6})\b', block))
            for fg in ('text', 'muted'):
                for bg in ('surface', 'surface-2', 'bg'):
                    bright, dark = sorted((luminance(colors[fg]), luminance(colors[bg])), reverse=True)
                    self.assertGreaterEqual((bright + 0.05) / (dark + 0.05), 4.5, (fg, bg, colors))


def luminance(rgb):
    channels = [int(rgb[i:i+2], 16) / 255 for i in (0, 2, 4)]
    linear = [c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4 for c in channels]
    return sum(c * weight for c, weight in zip(linear, (0.2126, 0.7152, 0.0722)))
