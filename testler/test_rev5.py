import json
import subprocess
import sys
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import patch

from host.raf import Raf, uid


PROJECT = Path(__file__).resolve().parent.parent


class RevisionFiveTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(dir=PROJECT)
        self.base = Path(self.temp.name)
        self.config = self.base / 'ayar.json'
        self.config.write_text(json.dumps({'veri_koku': str(self.base / 'data')}), encoding='utf-8')
        self.raf = Raf(self.config)

    def tearDown(self):
        self.temp.cleanup()

    def create(self, name, tabs, fields=None, source='onetab-import'):
        return self.raf.run({'islem': 'olustur', 'ad': name, 'sekmeler': tabs,
                             'kaynak': source, 'alanlar': fields or {}})

    def doc(self, group):
        return self.raf.run({'islem': 'oku', 'id': group['id']})

    def plan(self, operation):
        return self.raf.run({'islem': 'duzen', 'yazar': 'kullanici',
                             'plan': {'islemler': [operation]}})

    def test_imports_write_global_order_and_roundtrip(self):
        sample = 'https://a.test | A\nhttps://b.test | B\n\nhttps://c.test | C'
        result = self.raf.run({'islem': 'onetab_aktar', 'metin': sample})
        self.assertEqual(result['sekme_sayisi'], 3)
        groups = sorted(self.raf.run({'islem': 'listele', 'boyut': 10})['gruplar'],
                        key=lambda g: g['ad'])
        tabs = [tab for group in groups for tab in self.doc(group)['sekmeler']]
        self.assertEqual([tab['kaynak_sira'] for tab in tabs], [0, 1, 2])
        self.assertTrue(all(tab['kaynak_sira_kaynak'].startswith('onetab-') for tab in tabs))
        self.assertTrue(all(tab['eklendi'] is None and tab['ice_aktarma'] for tab in tabs))
        self.assertEqual(len({tab['ice_aktarma'] for tab in tabs}), 1)
        self.assertEqual([tab['kaynak_sira'] for tab in self.raf.run(
            {'islem': 'zaman_listesi'})['satirlar']], [0, 1, 2])
        imported = self.create('Yer imleri', [{'baslik': 'A', 'adres': 'https://d.test'}],
                               source='bookmarks')
        self.assertEqual(self.doc(imported)['sekmeler'][0]['kaynak_sira'], 0)
        later = self.raf.run({'islem': 'olustur', 'ad': 'Yer imleri 2', 'kaynak': 'bookmarks',
                              'ice_aktarma': self.doc(imported)['sekmeler'][0]['ice_aktarma'],
                              'kaynak_sira_baslangic': 100,
                              'sekmeler': [{'baslik': 'B', 'adres': 'https://e.test'}]})
        self.assertEqual(self.doc(later)['sekmeler'][0]['kaynak_sira'], 100)

    def test_migration_cli_dry_real_missing_and_undo(self):
        group = self.create('Kilitli', [{'baslik': 'A', 'adres': 'https://a.test'}],
                            {'ai_kilit': True})
        tab_id = self.doc(group)['sekmeler'][0]['id']
        order_file = self.base / 'onetab-2026-09-30-sira.json'
        order_file.write_text(json.dumps({'sira': {tab_id: {'sira': 12, 'onetab_grup': 7},
                                                   'BULUNMAYAN': {'sira': 99}}}), encoding='utf-8')
        command = [sys.executable, str(PROJECT / 'host' / 'raf.py'), '--config',
                   str(self.config), 'sira-gocu', '--dosya', str(order_file)]
        before = self.raf.group_path(group['id']).read_bytes()
        dry = json.loads(subprocess.check_output(command + ['--kuru'], text=True))
        self.assertEqual(dry['eslesen'], 1)
        self.assertEqual(dry['eslesmeyen'], ['BULUNMAYAN'])
        self.assertEqual(self.raf.group_path(group['id']).read_bytes(), before)
        self.assertFalse((self.raf.root / 'duzen-gunlugu').exists())
        real = json.loads(subprocess.check_output(command, text=True))
        self.assertEqual(real['eslesen'], 1)
        doc = self.doc(group)
        self.assertEqual(doc['sekmeler'][0]['kaynak_sira'], 12)
        self.assertEqual(doc['sekmeler'][0]['kaynak_sira_kaynak'], 'onetab-2026-09-30')
        self.assertEqual(doc['alanlar']['yazar'], 'kullanici')
        self.raf.run({'islem': 'duzen_geri_al', 'gunluk': real['gunluk']})
        self.assertEqual(self.raf.group_path(group['id']).read_bytes(), before)

    def test_move_split_merge_cleanup_preserve_source_order(self):
        source = self.create('Kaynak', [
            {'baslik': 'A', 'adres': 'https://a.test', 'kaynak_sira': 5},
            {'baslik': 'B', 'adres': 'https://b.test', 'kaynak_sira': 8}])
        target = self.create('Hedef', [{'baslik': 'C', 'adres': 'https://c.test',
                                       'kaynak_sira': 11}])
        originals = {tab['id']: (tab['kaynak_sira'], tab['eklendi'])
                     for group in (source, target) for tab in self.doc(group)['sekmeler']}
        source_id = self.doc(source)['sekmeler'][0]['id']
        self.plan({'islem': 'sekme_tasi', 'grup': source['id'], 'hedef': target['id'],
                   'sekme': source_id, 'beklenen_revizyon': {source['id']: 1, target['id']: 1}})
        self.plan({'islem': 'grup_bol', 'grup': target['id'],
                   'beklenen_revizyon': self.doc(target)['alanlar']['revizyon'],
                   'kumeler': [{'sekmeler': [source_id], 'ad': 'Bölüm'}]})
        split = next(g for g in self.raf.run({'islem': 'listele', 'boyut': 10})['gruplar']
                     if g['ad'] == 'Bölüm')
        self.plan({'islem': 'grup_birlestir', 'gruplar': [source['id'], split['id']],
                   'beklenen_revizyon': {source['id']: self.doc(source)['alanlar']['revizyon'],
                                         split['id']: self.doc(split)['alanlar']['revizyon']}})
        candidate = self.doc(source)['sekmeler'][0]['id']
        self.plan({'islem': 'ayiklamaya_aday', 'grup': source['id'], 'sekme': candidate,
                   'neden': 'bayat',
                   'beklenen_revizyon': self.doc(source)['alanlar']['revizyon']})
        after = {tab['id']: (tab['kaynak_sira'], tab['eklendi'])
                 for group in self.raf.run({'islem': 'listele', 'boyut': 10})['gruplar']
                 for tab in self.doc(group)['sekmeler']}
        self.assertEqual(after, originals)

    def test_time_list_paging_filters_and_reads_do_not_write(self):
        tabs = [{'baslik': f'Sekme {n}', 'adres': f'https://a.test/{n}',
                 'kaynak_sira': n} for n in range(230)]
        first = self.create('Bir', tabs, {'renk': 'blue', 'etiketler': ['iş']})
        # A dated tab saved after the import must sort first. The date is relative to now;
        # a fixed calendar date silently became older than the import instant over time.
        later = (datetime.now(timezone.utc) + timedelta(days=1)).isoformat(timespec='seconds')
        second = self.create('İki', [{'baslik': 'Özel', 'adres': 'https://b.test',
                                      'eklendi': later}],
                             {'renk': 'red'})
        root = self.raf.root
        before = {str(p.relative_to(root)): p.stat().st_mtime_ns
                  for p in root.rglob('*') if p.is_file()}
        newest = self.raf.run({'islem': 'zaman_listesi', 'sirala': 'yeni', 'sayfa': 0})
        self.assertEqual(newest['toplam'], 231)
        self.assertEqual(len(newest['satirlar']), 200)
        self.assertEqual(newest['sonraki_sayfa'], 1)
        self.assertEqual(newest['satirlar'][0]['grup'], second['id'])
        rest = self.raf.run({'islem': 'zaman_listesi', 'sayfa': 1})
        self.assertEqual(len(rest['satirlar']), 31)
        self.assertIsNone(rest['sonraki_sayfa'])
        oldest = self.raf.run({'islem': 'zaman_listesi', 'sirala': 'eski',
                               'suzgec': {'gruplar': [first['id']]}})
        self.assertEqual(oldest['toplam'], 230)
        self.assertEqual(oldest['satirlar'][0]['kaynak_sira'], 229)
        filtered = self.raf.run({'islem': 'zaman_listesi', 'suzgec':
                                 {'gruplar': [first['id']], 'sorgu': 'Sekme 12'}})
        self.assertTrue(filtered['satirlar'])
        self.assertTrue(all('Sekme 12' in tab['baslik'] for tab in filtered['satirlar']))
        after = {str(p.relative_to(root)): p.stat().st_mtime_ns
                 for p in root.rglob('*') if p.is_file()}
        self.assertEqual(after, before)

    def test_same_second_saves_have_deterministic_order(self):
        fixed = '2026-10-15T10:00:00+00:00'
        with patch('host.raf.now', return_value=fixed):
            first = self.create('Bir', [{'baslik': f'A{n}', 'adres': f'https://a.test/{n}'}
                                        for n in range(5)], source='raf')
            second = self.create('İki', [{'baslik': f'B{n}', 'adres': f'https://b.test/{n}'}
                                         for n in range(5)], source='raf')
        newest = self.raf.run({'islem': 'zaman_listesi', 'sirala': 'yeni'})['satirlar']
        self.assertEqual([row['baslik'] for row in newest],
                         [f'B{n}' for n in range(5)] + [f'A{n}' for n in range(5)])
        self.assertEqual({row['grup'] for row in newest[:5]}, {second['id']})
        oldest = self.raf.run({'islem': 'zaman_listesi', 'sirala': 'eski'})['satirlar']
        self.assertEqual(oldest, list(reversed(newest)))
        self.assertLess(first['id'], second['id'])

    def test_order_migration_requires_explicit_source(self):
        with self.assertRaises(ValueError):
            self.raf.run({'islem': 'sira_gocu', 'sira': {}, 'kuru': True})

    def test_ids_are_strictly_increasing_within_a_millisecond(self):
        with patch('host.raf.time.time', return_value=1_790_000_000.0):
            ids = [uid() for _ in range(500)]
        self.assertEqual(ids, sorted(ids))
        self.assertEqual(len(set(ids)), 500)
        self.assertTrue(all(len(x) == 26 for x in ids))

    def test_empty_cleanup_deletes_all_empty_groups(self):
        empty = self.create('Boş arşiv', [], {'arsiv': True})
        active = self.create('Etkin', [], {'arsiv': False})
        full = self.create('Dolu arşiv', [{'baslik': 'A', 'adres': 'https://a.test'}],
                           {'arsiv': True})
        self.assertEqual(self.raf.run({'islem': 'bos_gruplari_temizle'}), {'silinen': 2})
        remaining = {g['id'] for g in self.raf.run({'islem': 'listele'})['gruplar']}
        self.assertEqual(remaining, {full['id']})
        self.assertEqual(self.raf.run({'islem': 'copu_listele'})['toplam'], 0)
        self.assertTrue(list((self.raf.root / 'yedek').rglob('*--bos_gruplari_temizle.zip')))
        self.assertEqual(self.raf.run({'islem': 'bos_gruplari_temizle'}), {'silinen': 0})
