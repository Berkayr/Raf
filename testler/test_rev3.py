import json
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch

from host.raf import Raf, parse, render


class RevisionThreeTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(dir=Path(__file__).parent.parent)
        base = Path(self.temp.name)
        config = base / 'ayar.json'
        config.write_text(json.dumps({'veri_koku': str(base / 'data'), 'dil': 'tr'}), encoding='utf-8')
        self.raf = Raf(config)

    def tearDown(self):
        self.temp.cleanup()

    def create(self, name='Grup', count=2, fields=None):
        return self.raf.run({'islem': 'olustur', 'ad': name,
            'alanlar': fields or {}, 'sekmeler': [
                {'baslik': f'Sekme {i}', 'adres': f'https://example.org/{name}/{i}'}
                for i in range(count)]})

    def document(self, group):
        return self.raf.run({'islem': 'oku', 'id': group['id']})

    def plan(self, *ops, **extra):
        return self.raf.run({'islem': 'duzen', 'plan': {'islemler': list(ops)},
                             'yazar': 'hermes-am4', **extra})

    def op(self, kind, group, **kwargs):
        return {'islem': kind, 'grup': group['id'],
                'beklenen_revizyon': self.document(group)['alanlar']['revizyon'], **kwargs}

    def test_backup_restore_and_corruption(self):
        group = self.create()
        before = {p.relative_to(self.raf.root): p.read_bytes() for p in self.raf.backup_files()}
        backup = self.raf.run({'islem': 'yedek', 'neden': 'test'})
        p = self.raf.group_path(group['id'])
        p.write_text(p.read_text(encoding='utf-8').replace('Grup', 'Değişti'), encoding='utf-8')
        self.raf.run({'islem': 'yedekten_don', 'dosya': backup['dosya']})
        self.raf.run({'islem': 'yedekten_don',
                      'dosya': str(self.raf.path(backup['dosya']))})
        after = {p.relative_to(self.raf.root): p.read_bytes() for p in self.raf.backup_files()}
        self.assertEqual(before, after)
        broken = self.raf.path('yedek/2026-01/broken.zip')
        broken.parent.mkdir(parents=True, exist_ok=True)
        broken.write_bytes(b'bad')
        with self.assertRaises(zipfile.BadZipFile):
            self.raf.run({'islem': 'yedekten_don', 'dosya': 'yedek/2026-01/broken.zip'})

    def test_backup_failure_stops_import_and_counter_guard(self):
        self.create()
        before = self.raf.tab_count()
        with patch.object(self.raf, 'backup', side_effect=OSError('disk')):
            with self.assertRaises(OSError):
                self.raf.run({'islem': 'onetab_aktar', 'metin': 'https://a.test | A'})
        self.assertEqual(self.raf.tab_count(), before)
        group = self.raf.run({'islem': 'listele'})['gruplar'][0]
        original = self.raf.group_path(group['id']).read_bytes()
        with self.assertRaisesRegex(ValueError, 'Sekme sayısı'):
            self.raf.run({'islem': 'degistir', 'id': group['id'],
                'beklenen_revizyon': group['revizyon'], 'beklenen_ozet': group['ozet'],
                'sekmeler': []})
        self.assertEqual(self.raf.group_path(group['id']).read_bytes(), original)

    def test_new_fields_and_unknown_roundtrip(self):
        group = self.create(fields={'renk': 'red', 'onem': 5, 'konu': 'Kubernetes',
            'bolum': {'sira': 2, 'toplam': 3}, 'ai_notu': 'Bunu oku',
            'bilinmeyen': {'x': 1}})
        doc = self.document(group)
        tab = doc['sekmeler'][0]
        tab.update({'etiketler': ['okul/ag-guvenligi'], 'ai_not': 'virgül, boşluk -->',
                    'renk': 'cyan', 'sure': 25})
        result = self.raf.run({'islem': 'degistir', 'id': group['id'],
            'beklenen_revizyon': 1, 'beklenen_ozet': group['ozet'],
            'alanlar': {'ozet': 'Açıklama'}, 'sekmeler': doc['sekmeler']})
        reread = self.document(result)
        self.assertEqual(reread['alanlar']['bilinmeyen'], {'x': 1})
        self.assertEqual(reread['sekmeler'][0]['ai_not'], 'virgül, boşluk -->')
        self.assertEqual(reread['sekmeler'][0]['sure'], 25)
        content = self.raf.group_path(group['id']).read_text(encoding='utf-8')
        self.assertIn('ai_not=virg%C3%BCl%2C%20bo%C5%9Fluk%20--%3E', content)
        self.assertIn('etiketler=okul%2Fag-guvenligi', content)

    def test_plan_operations_dry_run_undo_and_revision(self):
        first = self.create('Bir')
        second = self.create('İki')
        one = self.document(first)
        two = self.document(second)
        tab_id = one['sekmeler'][0]['id']
        target_id = two['sekmeler'][0]['id']
        ops = [
            self.op('grup_guncelle', first, alanlar={'ad': 'Yeni ad', 'renk': 'blue',
                'etiketler': ['okul']}),
            self.op('sekme_guncelle', first, sekme=tab_id, alanlar={'tur': 'makale'}),
            self.op('sekme_tasi', first, sekme=tab_id, hedef=second['id']),
            self.op('sekme_sirala', second, sira=[target_id, two['sekmeler'][1]['id']]),
            self.op('klasore_tasi', first, klasor='klasor'),
            self.op('arsivle', first),
            {'islem': 'yeni_grup', 'ad': 'Boş'},
        ]
        before = {p: p.read_bytes() for p in self.raf.backup_files()}
        dry = self.plan(*ops, kuru=True)
        self.assertTrue(dry['kuru'])
        self.assertEqual(before, {p: p.read_bytes() for p in self.raf.backup_files()})
        result = self.plan(*ops)
        self.assertEqual(result['islemler'][3]['durum'], 'reddedildi')
        self.assertEqual(self.raf.tab_count(), 4)
        self.assertEqual(self.document(first)['alanlar']['ad'], 'Yeni ad')
        self.raf.run({'islem': 'duzen_geri_al', 'gunluk': result['gunluk']})
        self.assertEqual(self.raf.group_path(first['id']).read_bytes(), before[self.raf.group_path(first['id'])])
        self.assertEqual(self.raf.tab_count(), 4)
        stale = self.plan({'islem': 'grup_guncelle', 'grup': first['id'],
            'beklenen_revizyon': 0, 'alanlar': {'ad': 'Hatalı'}},
            self.op('grup_guncelle', second, alanlar={'ad': 'Geçerli'}))
        self.assertEqual([x['durum'] for x in stale['islemler']], ['reddedildi', 'uygulandi'])

    def test_lock_rejection_ai_note_and_approved_mode(self):
        locked = self.create('Kilit', fields={'ai_kilit': True})
        other = self.create('Diğer')
        tid = self.document(locked)['sekmeler'][0]['id']
        for op in [self.op('grup_guncelle', locked, alanlar={'ad': 'X'}),
                   self.op('sekme_guncelle', locked, sekme=tid, alanlar={'tur': 'makale'}),
                   self.op('sekme_tasi', locked, sekme=tid, hedef=other['id']),
                   self.op('arsivle', locked),
                   self.op('klasore_tasi', locked, klasor='x'),
                   self.op('grup_bol', locked, kumeler=[]),
                   self.op('sekme_sirala', locked, sira=[t['id'] for t in self.document(locked)['sekmeler']])]:
            self.assertIn('AI kilidi', self.plan(op)['islemler'][0]['hata'])
        incoming = self.op('sekme_tasi', other, sekme=self.document(other)['sekmeler'][0]['id'],
                           hedef=locked['id'])
        self.assertIn('AI kilidi', self.plan(incoming)['islemler'][0]['hata'])
        forbidden = self.op('grup_guncelle', other, alanlar={'ai_notu': 'Yaz'})
        self.assertEqual(self.plan(forbidden)['islemler'][0]['durum'], 'reddedildi')
        self.raf.run({'islem': 'ayar_yaz', 'ayarlar': {'ai_modu': 'onayli'}})
        before = self.raf.group_path(other['id']).read_bytes()
        backups_before = [item['dosya'] for item in self.raf.backup_list()]
        proposal = self.plan(self.op('grup_guncelle', other, alanlar={'ad': 'Öneri'}))
        self.assertIn('oneri', proposal)
        self.assertEqual(self.raf.group_path(other['id']).read_bytes(), before)
        self.assertEqual([item['dosya'] for item in self.raf.backup_list()], backups_before)
        user_change = self.raf.run({'islem': 'duzen', 'yazar': 'kullanici',
            'plan': {'islemler': [self.op('grup_guncelle', other,
                alanlar={'ad': 'Kullanıcı adı'})]}})
        self.assertIn('gunluk', user_change)
        self.assertEqual(self.document(other)['alanlar']['ad'], 'Kullanıcı adı')

    def test_cleanup_candidate_keep_and_reject_repeat(self):
        group = self.raf.run({'islem': 'olustur', 'ad': 'Linkler', 'sekmeler': [
            {'baslik': 'Ana', 'adres': 'https://www.youtube.com/'},
            {'baslik': 'Video', 'adres': 'https://www.youtube.com/watch?v=abc'}]})
        candidates = self.raf.run({'islem': 'ayiklama_onizle'})['adaylar']
        self.assertEqual(len(candidates), 1)
        self.assertEqual(candidates[0]['neden'], 'bos_sayfa')
        self.raf.run({'islem': 'kuralla_ayikla'})
        cleanup = next(g for g in self.raf.run({'islem': 'listele'})['gruplar']
                       if g['ozel'] == 'ayiklama')
        tab = self.document(cleanup)['sekmeler'][0]
        self.assertEqual(tab['ayiklama_kaynak'], group['id'])
        self.raf.run({'islem': 'ayiklama_tut', 'grup': cleanup['id'], 'sekme': tab['id']})
        self.assertTrue(next(t for t in self.document(group)['sekmeler'] if t['id'] == tab['id'])['ayiklama_red'])
        self.assertEqual(self.raf.run({'islem': 'ayiklama_onizle'})['adaylar'], [])

    def test_sort_split_merge_and_locked_source(self):
        first = self.create('A', 3)
        second = self.create('B', 1)
        tabs = self.document(first)['sekmeler']
        dates = {t['id']: t['eklendi'] for t in tabs}
        sorted_ids = [t['id'] for t in reversed(tabs)]
        result = self.plan(self.op('sekme_sirala', first, sira=sorted_ids))
        self.assertEqual(result['islemler'][0]['durum'], 'uygulandi')
        self.assertEqual([t['id'] for t in self.document(first)['sekmeler']], sorted_ids)
        split = self.plan(self.op('grup_bol', first, konu='Konu', kumeler=[
            {'mevcut': True, 'bolum': {'sira': 1, 'toplam': 2}},
            {'ad': 'Konu 2', 'bolum': {'sira': 2, 'toplam': 2}, 'sekmeler': sorted_ids[1:]}]))
        self.assertEqual(split['islemler'][0]['durum'], 'uygulandi')
        new = next(g for g in self.raf.run({'islem': 'listele'})['gruplar'] if g['ad'] == 'Konu 2')
        self.assertEqual(new['bolum'], {'sira': 2, 'toplam': 2})
        for group in (first, new):
            for tab in self.document(group)['sekmeler']:
                self.assertEqual(tab['eklendi'], dates[tab['id']])
        merge = self.plan({'islem': 'grup_birlestir', 'gruplar': [second['id'], new['id']],
                           'beklenen_revizyon': self.document(second)['alanlar']['revizyon']})
        self.assertEqual(merge['islemler'][0]['durum'], 'uygulandi')
        self.assertIn(new['id'], self.document(second)['alanlar']['birlesen'])
        self.assertEqual(self.raf.tab_count(), 4)
        self.raf.run({'islem': 'degistir', 'id': first['id'],
            'beklenen_revizyon': self.document(first)['alanlar']['revizyon'],
            'beklenen_ozet': self.document(first)['ozet'], 'alanlar': {'kilit': True}})
        blocked = self.plan(self.op('sekme_tasi', first,
            sekme=self.document(first)['sekmeler'][0]['id'], hedef=second['id'],
            beklenen_revizyon={first['id']: self.document(first)['alanlar']['revizyon'],
                               second['id']: self.document(second)['alanlar']['revizyon']}))
        self.assertIn('Kilitli', blocked['islemler'][0]['hata'])

    def test_example_plan_has_all_operation_types(self):
        example = json.loads((Path(__file__).parent / 'ornek-plan.json').read_text(encoding='utf-8'))
        self.assertGreaterEqual(len(example['islemler']), 20)
        self.assertEqual({item['islem'] for item in example['islemler']},
            {'grup_guncelle', 'sekme_guncelle', 'sekme_tasi', 'sekme_sirala',
             'grup_bol', 'grup_birlestir', 'yeni_grup', 'klasore_tasi',
             'arsivle', 'ayiklamaya_aday'})


if __name__ == '__main__':
    unittest.main()
