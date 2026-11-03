import json
import tempfile
import unittest
from pathlib import Path

from host.raf import Raf


PROJECT = Path(__file__).resolve().parent.parent


class RevisionSixTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(dir=PROJECT)
        self.base = Path(self.temp.name)
        config = self.base / 'ayar.json'
        config.write_text(json.dumps({'veri_koku': str(self.base / 'data'), 'dil': 'tr'}), encoding='utf-8')
        self.raf = Raf(config)

    def tearDown(self):
        self.temp.cleanup()

    def create(self, name, tabs, fields=None, source='raf'):
        return self.raf.run({'islem': 'olustur', 'ad': name, 'sekmeler': tabs,
                             'alanlar': fields or {}, 'kaynak': source})

    def test_empty_groups_permanent_delete_with_backup_and_log(self):
        empty = self.create('Boş', [], {'arsiv': True, 'konu': 'Konu'})
        full = self.create('Dolu', [{'baslik': 'A', 'adres': 'https://a.test'}])
        result = self.raf.run({'islem': 'bos_gruplari_temizle'})
        self.assertEqual(result['silinen'], 1)
        ids = {g['id'] for g in self.raf.run({'islem': 'listele'})['gruplar']}
        self.assertEqual(ids, {full['id']})
        self.assertNotIn(empty['id'], ids)
        self.assertEqual(self.raf.run({'islem': 'copu_listele'})['toplam'], 0)
        self.assertTrue(list((self.raf.root / 'yedek').rglob('*--bos_gruplari_temizle.zip')))
        log = (self.raf.root / 'yedek/bos-grup-temizleme.jsonl').read_text(encoding='utf-8')
        self.assertIn(empty['id'], log)

    def test_old_index_entry_without_new_summary_fields_still_starts(self):
        # Gerileme testi: eski sürümün yazdığı dizin kaydı (en_yeni_sekme yok) KeyError('ozet') verdiriyordu.
        self.create('Eski dizin', [{'baslik': 'A', 'adres': 'https://a.test'}])
        index = json.loads((self.raf.root / 'yedek/indeks.json').read_text(encoding='utf-8'))
        for entry in index.values():
            entry['summary'].pop('en_yeni_sekme', None)
        (self.raf.root / 'yedek/indeks.json').write_text(json.dumps(index), encoding='utf-8')
        fresh = Raf(self.base / 'ayar.json')
        groups = fresh.run({'islem': 'baslangic'})['gruplar']
        self.assertEqual(len(groups), 1)
        self.assertTrue(groups[0]['ozet'])
        docs = fresh.run({'islem': 'oku_coklu', 'idler': [groups[0]['id']]})['belgeler']
        self.assertEqual(docs[groups[0]['id']]['ozet'], groups[0]['ozet'])

    def test_site_filter_exact_and_subdomains(self):
        self.create('Sites', [
            {'baslik': 'A', 'adres': 'https://youtube.com/a'},
            {'baslik': 'B', 'adres': 'https://music.youtube.com/b'},
            {'baslik': 'C', 'adres': 'https://notyoutube.com/c'}])
        def query(subdomains):
            return self.raf.run({'islem': 'zaman_listesi', 'suzgec':
                {'site': 'youtube.com', 'alt_alanlar': subdomains}})['toplam']
        self.assertEqual(query(False), 1)
        self.assertEqual(query(True), 2)
        self.assertEqual(self.raf.run({'islem': 'zaman_listesi', 'suzgec':
            {'site': 'music.youtube.com'}})['toplam'], 1)

    def test_folder_names_and_empty_statistics(self):
        parent = self.raf.run({'islem': 'klasor_olustur', 'ad': 'Eğlence'})
        child = self.raf.run({'islem': 'klasor_olustur', 'ad': 'Anime', 'ust': parent['id']})
        self.create('A', [{'baslik': 'A', 'adres': 'https://a.test'}], {'klasor': child['id']})
        self.create('B', [{'baslik': 'B', 'adres': 'https://b.test'}])
        self.create('Boş', [], {'klasor': child['id']})
        stats = self.raf.run({'islem': 'istatistik'})
        self.assertEqual(stats['groups'], 2)
        self.assertIn(('Eğlence / Anime', 1), stats['folders'])
        self.assertIn(('Klasörsüz', 1), stats['folders'])
        self.assertEqual(stats['folderIds']['Eğlence / Anime'], child['id'])

    def test_import_batch_source_order_survives_different_instants(self):
        self.create('Older import second', [{'baslik': 'B', 'adres': 'https://b.test',
            'kaynak_sira': 1, 'kaynak_sira_kaynak': 'onetab-same',
            'ice_aktarma': '2026-09-30T12:00:00+00:00'}], source='onetab-import')
        self.create('Newer import first', [{'baslik': 'A', 'adres': 'https://a.test',
            'kaynak_sira': 0, 'kaynak_sira_kaynak': 'onetab-same',
            'ice_aktarma': '2026-09-30T12:00:03+00:00'}], source='onetab-import')
        rows = self.raf.run({'islem': 'zaman_listesi'})['satirlar']
        self.assertEqual([r['baslik'] for r in rows], ['A', 'B'])

    def test_trash_search_order_and_single_tab_restore(self):
        group = self.create('İki sekme', [
            {'baslik': 'Bir', 'adres': 'https://a.test/one'},
            {'baslik': 'İki', 'adres': 'https://b.test/two'}])
        moved = self.raf.run({'islem': 'cope_tasi', 'id': group['id'],
                              'beklenen_ozet': group['ozet']})
        path = moved['dosya']
        self.assertEqual(self.raf.run({'islem': 'copu_listele', 'sorgu': 'b.test'})['toplam'], 1)
        tabs = self.raf.run({'islem': 'copu_oku', 'dosya': path})['sekmeler']
        self.raf.run({'islem': 'copten_sekme_geri_al', 'dosya': path, 'sekme': tabs[0]['id']})
        remaining = self.raf.run({'islem': 'copu_oku', 'dosya': path})['sekmeler']
        self.assertEqual([t['baslik'] for t in remaining], ['İki'])
        self.assertEqual(self.raf.run({'islem': 'listele'})['toplam'], 1)


if __name__ == '__main__':
    unittest.main()
