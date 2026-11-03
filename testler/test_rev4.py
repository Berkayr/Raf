import json
import tempfile
import unittest
from pathlib import Path

from host.raf import Raf


class RevisionFourTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(dir=Path(__file__).parent.parent)
        base = Path(self.temp.name)
        config = base / 'ayar.json'
        config.write_text(json.dumps({'veri_koku': str(base / 'data'), 'dil': 'tr'}), encoding='utf-8')
        self.raf = Raf(config)

    def tearDown(self):
        self.temp.cleanup()

    def create(self, name='Grup', fields=None, url='https://example.org/a'):
        return self.raf.run({'islem': 'olustur', 'ad': name, 'alanlar': fields or {},
                             'sekmeler': [{'baslik': name, 'adres': url}]})

    def test_reads_never_write_and_counter_is_bounded(self):
        item = self.create()
        root = self.raf.root
        before = {str(p.relative_to(root)): p.stat().st_mtime_ns
                  for p in root.rglob('*') if p.is_file()}
        requests = [{'islem': 'baslangic'}, {'islem': 'listele'},
                    {'islem': 'oku', 'id': item['id']},
                    {'islem': 'oku_coklu', 'idler': [item['id']]},
                    {'islem': 'ara', 'sorgu': 'example'},
                    {'islem': 'durum'}, {'islem': 'istatistik'},
                    {'islem': 'cakismalar'}, {'islem': 'degisenler'}]
        for index in range(100):
            self.raf.run(requests[index % len(requests)])
        after = {str(p.relative_to(root)): p.stat().st_mtime_ns
                 for p in root.rglob('*') if p.is_file()}
        self.assertEqual(before, after)
        counter = root / 'yedek' / 'sayac.json'
        initial = counter.read_bytes()
        self.assertEqual(self.raf.run({'islem': 'copu_temizle'}), {'silinen': 0})
        self.assertEqual(self.raf.run({'islem': 'copu_bosalt'}), {'silinen': 0})
        self.assertEqual(counter.read_bytes(), initial)
        self.assertEqual(before, {str(p.relative_to(root)): p.stat().st_mtime_ns
                                  for p in root.rglob('*') if p.is_file()})
        self.assertLessEqual(len(json.loads(initial)), 100)

    def test_small_write_avoids_full_snapshot(self):
        from unittest.mock import patch
        self.create()
        with patch.object(self.raf, 'backup_files', side_effect=AssertionError('tam okuma')):
            self.raf.run({'islem': 'ayar_yaz', 'ayarlar': {'anlik_sayi': 7}})
        self.assertEqual(self.raf.settings()['anlik_sayi'], 7)

    def test_host_statistics_cache_and_startup(self):
        self.create(fields={'renk': 'blue'})
        initial = self.raf.run({'islem': 'baslangic'})
        self.assertEqual(initial['toplam'], 1)
        first = self.raf.run({'islem': 'istatistik'})
        second = self.raf.run({'islem': 'istatistik'})
        self.assertIs(first, second)
        self.assertEqual(first['tabs'], 1)
        self.create('Başka', url='https://example.org/b')
        self.assertEqual(self.raf.run({'islem': 'istatistik'})['tabs'], 2)

    def test_locked_target_ai_note_and_cleanup_rule(self):
        source = self.create('Kaynak', url='https://youtube.com/')
        target = self.create('Hedef', {'ai_kilit': True}, 'https://youtube.com/watch?v=abc')
        tab_id = self.raf.run({'islem': 'oku', 'id': source['id']})['sekmeler'][0]['id']
        result = self.raf.run({'islem': 'duzen', 'kuru': True, 'yazar': 'hermes-am4',
            'plan': {'islemler': [
                {'islem': 'sekme_tasi', 'grup': source['id'], 'hedef': target['id'],
                 'sekme': tab_id, 'beklenen_revizyon': {source['id']: 1, target['id']: 1}},
                {'islem': 'grup_guncelle', 'grup': source['id'], 'beklenen_revizyon': 1,
                 'alanlar': {'ai_notu': 'sil'}}]}})
        self.assertEqual([entry['durum'] for entry in result['islemler']],
                         ['reddedildi', 'reddedildi'])
        self.assertIn('AI kilidi', result['islemler'][0]['hata'])
        self.assertIn('Desteklenmeyen alan', result['islemler'][1]['hata'])
        candidates = self.raf.run({'islem': 'ayiklama_onizle'})['adaylar']
        self.assertEqual([(c['grup'], c['neden']) for c in candidates],
                         [(source['id'], 'bos_sayfa')])


if __name__ == '__main__':
    unittest.main()
