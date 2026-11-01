"""Köşeli parantezli başlıklar kaybolmamalı (Claude, 30.09.2026).

OneTab aktarımında "[GitHub] ..." ve "n8n[DEV]" başlıklı 10 sekme dosyaya yazıldı ama okunamadı.
"""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from host.raf import parse, render  # noqa: E402

FIELDS = {'schema': 'raf/v1', 'id': '01M3S2CZ3R98HAQDEB8ZD8AHEP', 'ad': 'Deneme', 'revizyon': 1}
TITLES = ['[GitHub] Sudo email verification code', 'Workflows - n8n[DEV]', 'a ] b [ c',
          r'C:\Users\yol\dosya', r'ters \] kaçış', '[[çift]]', 'sonu \\', 'Updated [October 2025]']


class BaslikKacisTests(unittest.TestCase):
    def test_zor_basliklar_gidis_donus(self):
        tabs = [{'id': f'01M3S2CZ31{i:02d}TR59NF2HS9KG94'[:26], 'baslik': t,
                 'adres': f'https://ornek.test/{i}?a[0]=1'} for i, t in enumerate(TITLES)]
        back = parse(render(FIELDS, tabs))['sekmeler']
        self.assertEqual([t['baslik'] for t in back], TITLES)
        self.assertEqual([t['adres'] for t in back], [t['adres'] for t in tabs])

    def test_eski_bicim_kacissiz_koseli_parantez_okunur(self):
        text = render(FIELDS, []) + '- [[GitHub\\] Sudo](<https://a.test/>) <!-- id=01M3S2CZ3186TR59NF2HS9KG94 -->\n'
        self.assertEqual(parse(text)['sekmeler'][0]['baslik'], '[GitHub] Sudo')

    def test_onetab_ornegi_tam_okunur(self):
        from host.raf import import_onetab
        sample = Path(__file__).with_name('ornek-onetab.txt').read_text(encoding='utf-8')
        sample += '\n\nhttps://a.test/x | [GitHub] kod\nhttps://a.test/y | n8n[DEV]\n'
        groups = import_onetab(sample)['gruplar']
        for tabs in groups:
            self.assertEqual(len(parse(render(FIELDS, tabs))['sekmeler']), len(tabs))


    def test_okunamayan_satir_yazmayi_durdurur(self):
        import tempfile
        from host.raf import Raf
        with tempfile.TemporaryDirectory() as tmp:
            cfg = Path(tmp) / 'ayar.json'
            cfg.write_text('{"veri_koku": "%s"}' % (Path(tmp) / 'veri').as_posix(), encoding='utf-8')
            raf = Raf(cfg)
            bad = render(FIELDS, []) + '- [kırık başlık] (https://a.test/)\n'
            with self.assertRaises(ValueError):
                raf.atomic(Path(tmp) / 'veri' / 'x.md', bad)
            self.assertFalse((Path(tmp) / 'veri' / 'x.md').exists())


if __name__ == '__main__':
    unittest.main()
