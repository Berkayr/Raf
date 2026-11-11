"""Bracketed titles must survive writing and reading without loss."""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from host.raf import parse, render  # noqa: E402

FIELDS = {'schema': 'raf/v2', 'id': '01M3S2CZ3R98HAQDEB8ZD8AHEP', 'name': 'Deneme', 'revision': 1}
TITLES = ['[GitHub] Sudo email verification code', 'Workflows - n8n[DEV]', 'a ] b [ c',
          r'C:\Example\path\file', r'back \] slash', '[[double]]', 'end \\', 'Updated [October 2025]']


class TitleEscapingTests(unittest.TestCase):
    def test_complex_titles_roundtrip(self):
        tabs = [{'id': f'01M3S2CZ31{i:02d}TR59NF2HS9KG94'[:26], 'title': t,
                 'url': f'https://sample.test/{i}?a[0]=1'} for i, t in enumerate(TITLES)]
        back = parse(render(FIELDS, tabs))['tabs']
        self.assertEqual([t['title'] for t in back], TITLES)
        self.assertEqual([t['url'] for t in back], [t['url'] for t in tabs])

    def test_legacy_unescaped_opening_bracket(self):
        text = render(FIELDS, []) + '- [[GitHub\\] Sudo](<https://a.test/>) <!-- id=01M3S2CZ3186TR59NF2HS9KG94 -->\n'
        self.assertEqual(parse(text)['tabs'][0]['title'], '[GitHub] Sudo')

    def test_onetab_sample_roundtrip(self):
        from host.raf import import_onetab
        sample = Path(__file__).with_name('sample-onetab.txt').read_text(encoding='utf-8')
        sample += '\n\nhttps://a.test/x | [GitHub] kod\nhttps://a.test/y | n8n[DEV]\n'
        groups = import_onetab(sample)['groups']
        for tabs in groups:
            self.assertEqual(len(parse(render(FIELDS, tabs))['tabs']), len(tabs))


    def test_unreadable_line_blocks_write(self):
        import tempfile
        from host.raf import Raf
        with tempfile.TemporaryDirectory() as tmp:
            cfg = Path(tmp) / 'config.json'
            cfg.write_text('{"data_root": "%s"}' % (Path(tmp) / 'data').as_posix(), encoding='utf-8')
            raf = Raf(cfg)
            bad = render(FIELDS, []) + '- [broken title] (https://a.test/)\n'
            with self.assertRaises(ValueError):
                raf.atomic(Path(tmp) / 'data' / 'x.md', bad)
            self.assertFalse((Path(tmp) / 'data' / 'x.md').exists())


if __name__ == '__main__':
    unittest.main()
