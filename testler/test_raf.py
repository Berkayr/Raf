import io
import json
import os
import subprocess
import struct
import sys
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import patch

from host import mesajlar
from host.raf import Raf, digest, import_onetab, parse, receive, render, send, uid


class RafTests(unittest.TestCase):
    def setUp(self):
        # These tests check Turkish messages; direct parse() calls use the process language.
        self.language = mesajlar.language('tr')
        self.language.__enter__()
        self.addCleanup(self.language.__exit__, None, None, None)
        self.temp = tempfile.TemporaryDirectory(dir=Path(__file__).parent.parent)
        root = Path(self.temp.name)
        config = root / 'ayar.json'
        config.write_text(json.dumps({'veri_koku': str(root / 'data'), 'eklenti_kimligi': 'test',
                                          'dil': 'tr'}), encoding='utf-8')
        self.config = config
        self.raf = Raf(config)

    def tearDown(self):
        self.temp.cleanup()

    def create(self):
        return self.raf.run({'islem': 'olustur', 'ad': 'Deneme', 'sekmeler': [{'baslik':'Bir', 'adres':'https://example.com/a|b) c'}]})

    def test_create_list_read_edit_trash_changes(self):
        item = self.create()
        self.assertEqual(self.raf.run({'islem':'listele'})['toplam'],1)
        doc = self.raf.run({'islem':'oku','id':item['id']})
        self.assertEqual(doc['sekmeler'][0]['adres'],'https://example.com/a|b) c')
        changed = self.raf.run({'islem':'degistir','id':item['id'],'beklenen_revizyon':1,
            'beklenen_ozet':item['ozet'],'alanlar':{'yildiz':True}})
        self.assertTrue(changed['yildiz'])
        self.assertEqual(self.raf.run({'islem':'degisenler'})['dosyalar'],[item['dosya']])
        self.assertEqual(self.raf.run({'islem':'degisenler'})['dosyalar'],[])
        self.raf.run({'islem':'cope_tasi','id':item['id']})
        self.assertEqual(self.raf.run({'islem':'listele'})['toplam'],0)
        self.assertEqual(len(self.raf.run({'islem':'copu_listele'})['gruplar']),1)
        trash=self.raf.run({'islem':'copu_listele'})['gruplar'][0]['dosya']
        self.raf.run({'islem':'copu_geri_al','dosya':trash})
        self.assertEqual(self.raf.run({'islem':'listele'})['toplam'],1)
        restored=self.raf.run({'islem':'listele'})['gruplar'][0]
        self.raf.run({'islem':'cope_tasi','id':restored['id']})
        self.assertEqual(self.raf.run({'islem':'copu_bosalt'})['silinen'],1)

    def test_revision_conflict_and_path_escape(self):
        item=self.create()
        with self.assertRaisesRegex(ValueError,'çakışması'):
            self.raf.run({'islem':'degistir','id':item['id'],'beklenen_revizyon':1,'beklenen_ozet':'bad','alanlar':{'ad':'X'}})
        for path in ('../escape','/tmp/escape','a/../../escape'):
            with self.assertRaises(ValueError): self.raf.path(path)

    def test_atomic_failure_preserves_old_file(self):
        item=self.create()
        path=self.raf.group_path(item['id']); old=path.read_bytes()
        with patch('host.raf.os.replace',side_effect=OSError('disk')):
            with self.assertRaises(OSError): self.raf.atomic(path,render({'schema':'raf/v1','id':uid()},[]))
        self.assertEqual(path.read_bytes(),old)

    def test_unknown_fields_and_manual_link(self):
        item=self.create(); path=self.raf.group_path(item['id'])
        body=path.read_text(encoding='utf-8').replace('---\n\n#','ek_alan: "koru"\ngelecek:\n  ic_alan: "koru"\n---\n\n#')
        body+='\n## Başka bölüm\n\n- [Elle](<https://x.test/a|b) c>)\n'
        path.write_text(body,encoding='utf-8')
        doc=parse(body)
        self.assertEqual(doc['alanlar']['ek_alan'],'koru')
        self.assertIsNone(doc['sekmeler'][-1]['id'])
        self.raf.run({'islem':'degistir','id':item['id'],'beklenen_revizyon':1,
            'beklenen_ozet':digest(body),'alanlar':{'not':'test'}})
        after=path.read_text(encoding='utf-8')
        self.assertIn('ek_alan:',after)
        self.assertIn('  ic_alan: "koru"',after)
        self.assertIn('## Başka bölüm',after)
        self.assertIn('id=',after)

    def test_onetab(self):
        sample=(Path(__file__).parent/'ornek-onetab.txt').read_text(encoding='utf-8')
        preview=import_onetab(sample)
        self.assertEqual((preview['grup_sayisi'],preview['sekme_sayisi']), (2,5))
        self.assertEqual(preview['gruplar'][0][1]['baslik'],'Dosya | Ek')
        self.assertEqual(preview['gruplar'][1][0]['adres'],'chrome://settings')
        self.assertFalse(preview['gruplar'][1][1]['gecerli'])
        self.assertEqual(preview['gruplar'][1][2]['baslik'],'https://example.org/b')
        self.assertEqual(self.raf.run({'islem':'onetab_aktar','metin':sample})['grup_sayisi'],2)

    def test_paging_and_conflict_detection(self):
        for i in range(35): self.raf.run({'islem':'olustur','ad':str(i)})
        page=self.raf.run({'islem':'listele','boyut':10})
        self.assertEqual(len(page['gruplar']),10)
        self.assertEqual(page['sonraki_sayfa'],1)
        conflict=self.raf.path('gruplar/x.sync-conflict-2026.md')
        conflict.write_text('x',encoding='utf-8')
        self.assertEqual(len(self.raf.run({'islem':'cakismalar'})['dosyalar']),1)

    def test_framing(self):
        stream=io.BytesIO(); send(stream,{'ok':True,'metin':'ç'})
        raw=stream.getvalue()
        self.assertEqual(struct.unpack('<I',raw[:4])[0],len(raw)-4)
        stream.seek(0)
        self.assertEqual(receive(stream),{'ok':True,'metin':'ç'})

    def test_native_process_roundtrip(self):
        script=Path(__file__).parent.parent/'host'/'raf.py'
        with subprocess.Popen([sys.executable,str(script),'--config',str(self.config)],
                              stdin=subprocess.PIPE,stdout=subprocess.PIPE) as process:
            def call(message):
                send(process.stdin,message)
                response=receive(process.stdout)
                self.assertTrue(response['ok'],response)
                return response['sonuc']
            created=call({'islem':'olustur','ad':'Süreç','sekmeler':[{'baslik':'A','adres':'https://a.test'}]})
            self.assertEqual(call({'islem':'listele'})['toplam'],1)
            changed=call({'islem':'degistir','id':created['id'],'beklenen_revizyon':1,
                          'beklenen_ozet':created['ozet'],'alanlar':{'yildiz':True}})
            self.assertTrue(changed['yildiz'])
            self.assertEqual(call({'islem':'degisenler'})['dosyalar'],[created['dosya']])
            call({'islem':'cope_tasi','id':created['id']})
            self.assertEqual(call({'islem':'listele'})['toplam'],0)

    def test_native_process_accepts_browser_arguments(self):
        script=Path(__file__).parent.parent/'host'/'raf.py'
        with subprocess.Popen([sys.executable,str(script),'--config',str(self.config),
                               'chrome-extension://test/', '--parent-window=1234'],
                              stdin=subprocess.PIPE,stdout=subprocess.PIPE) as process:
            send(process.stdin,{'islem':'durum'})
            response=receive(process.stdout)
            self.assertTrue(response['ok'],response)
            self.assertEqual(response['sonuc']['host'],'tr.berkay.raf')

    def test_import_dates_remain_unknown_through_merge_and_edit(self):
        sample='https://example.test/a | A\n'
        self.raf.run({'islem':'onetab_aktar','metin':sample})
        imported=self.raf.run({'islem':'listele'})['gruplar'][0]
        source=self.raf.run({'islem':'oku','id':imported['id']})
        tab=source['sekmeler'][0]
        self.assertIsNone(tab['eklendi'])
        self.assertEqual(tab['kaynak'],'onetab-import')
        self.assertTrue(tab['ice_aktarma'])
        self.assertEqual(source['alanlar']['ice_aktarma'],tab['ice_aktarma'])
        changed=self.raf.run({'islem':'degistir','id':imported['id'],
            'beklenen_revizyon':source['alanlar']['revizyon'],'beklenen_ozet':source['ozet'],
            'alanlar':{'not':'koru'},'sekmeler':source['sekmeler']})
        self.assertIsNone(self.raf.run({'islem':'oku','id':changed['id']})['sekmeler'][0]['eklendi'])
        normal=self.create()
        merged=self.raf.run({'islem':'birlestir','kimlikler':[changed['id'],normal['id']]})
        dates=[t['eklendi'] for t in self.raf.run({'islem':'oku','id':merged['id']})['sekmeler']]
        self.assertIsNone(dates[0])
        self.assertIsNotNone(dates[1])

    def test_trash_cleanup_uses_recorded_disposal_time(self):
        item=self.create()
        moved=self.raf.run({'islem':'cope_tasi','id':item['id']})
        path=self.raf.path(moved['dosya'])
        marker=path.with_suffix('.trash.json')
        self.assertTrue(marker.exists())
        old=(datetime.now(timezone.utc)-timedelta(days=31)).isoformat()
        marker.write_text(json.dumps({'cope_atildi':old}),encoding='utf-8')
        os.utime(path,None)
        self.raf.run({'islem':'ayar_yaz','ayarlar':{'cop_saklama':'never'}})
        self.assertEqual(self.raf.run({'islem':'copu_temizle'})['silinen'],0)
        self.assertTrue(path.exists())
        self.raf.run({'islem':'ayar_yaz','ayarlar':{'cop_saklama':'30'}})
        self.assertEqual(self.raf.run({'islem':'copu_temizle'})['silinen'],1)
        self.assertFalse(path.exists())

    def test_future_schema_rejected(self):
        with self.assertRaisesRegex(ValueError,'şema'):
            parse('---\nschema: raf/v2\nid: x\n---\n')

    def test_conflict_merge_preserves_both_tabs(self):
        item=self.create()
        original=self.raf.group_path(item['id'])
        doc=parse(original.read_text(encoding='utf-8'))
        original_date=doc['sekmeler'][0]['eklendi']
        right=render(doc['alanlar'],doc['sekmeler']+[{'baslik':'Yeni','adres':'https://new.test'}])
        conflict=original.with_name(original.stem+'.sync-conflict-test.md')
        conflict.write_text(right,encoding='utf-8')
        relative=conflict.relative_to(self.raf.root).as_posix()
        opened=self.raf.run({'islem':'cakisma_oku','dosya':relative})
        self.raf.run({'islem':'cakisma_coz','dosya':relative,'secim':'birlestir',
            'sol_ozet':opened['sol_ozet'],'sag_ozet':opened['sag_ozet']})
        merged_tabs=parse(original.read_text(encoding='utf-8'))['sekmeler']
        self.assertEqual(len(merged_tabs),2)
        self.assertEqual(merged_tabs[0]['eklendi'],original_date)
        self.assertIsNone(merged_tabs[1]['eklendi'])
        self.assertFalse(conflict.exists())

    def test_tab_metadata_roundtrip_and_old_file(self):
        item=self.raf.run({'islem':'olustur','ad':'Geçmiş','sistem':'windows','sekmeler':[
            {'baslik':'A','adres':'https://a.test','son_acilis':'2026-09-30T10:00:00+02:00',
             'acilma_sayisi':3,'kaynak_pencere':1,
             'sekme_grubu':{'ad':'İş','renk':'blue','daraltilmis':True},
             'ozgun_adres':'https://a.test/?utm_source=x'}]})
        doc=self.raf.run({'islem':'oku','id':item['id']})
        self.assertEqual(doc['sekmeler'][0]['sekme_grubu']['ad'],'İş')
        self.assertEqual(doc['sekmeler'][0]['acilma_sayisi'],3)
        self.assertIn('  - meta:',doc['metin'])
        changed=self.raf.run({'islem':'degistir','id':item['id'],'beklenen_revizyon':1,
            'beklenen_ozet':item['ozet'],'alanlar':{},'sekmeler':doc['sekmeler']})
        after=self.raf.run({'islem':'oku','id':changed['id']})
        self.assertEqual(after['metin'].count('  - meta:'),1)
        self.assertEqual(after['sekmeler'][0]['acilma_sayisi'],3)
        legacy='---\nschema: raf/v1\nid: x\n---\n\n- [Eski](<https://old.test>) <!-- id='+uid()+' -->\n'
        self.assertEqual(parse(legacy)['sekmeler'][0]['adres'],'https://old.test')

    def test_settings_folders_and_persistent_changes(self):
        settings=self.raf.run({'islem':'ayar_yaz','ayarlar':{'anlik_sayi':7}})
        self.assertEqual(settings['anlik_sayi'],7)
        folder=self.raf.run({'islem':'klasor_olustur','ad':'İş'})
        child=self.raf.run({'islem':'klasor_olustur','ad':'Proje','ust':folder['id']})
        self.assertEqual(len(self.raf.run({'islem':'klasor_listele'})['klasorler']),2)
        with self.assertRaisesRegex(ValueError,'boş değil'):
            self.raf.run({'islem':'klasor_sil','id':folder['id']})
        self.raf.run({'islem':'klasor_sil','id':child['id']})
        item=self.create()
        self.assertEqual(self.raf.run({'islem':'degisenler'})['dosyalar'],[item['dosya']])
        self.assertEqual(Raf(self.config).run({'islem':'degisenler'})['dosyalar'],[])

    def test_duplicate_rejection_preserves_all_tabs(self):
        first=self.create()
        self.raf.run({'islem':'ayar_yaz','ayarlar':{'kopya':'reddet'}})
        with self.assertRaisesRegex(ValueError,'hiçbir sekme kapatılmadı'):
            self.raf.run({'islem':'olustur','sekmeler':[
                {'baslik':'A','adres':'https://example.com/a|b) c'},
                {'baslik':'B','adres':'https://new.test'}]})
        self.assertEqual(self.raf.run({'islem':'listele'})['toplam'],1)

    def test_duplicate_title_policy(self):
        self.create()
        kept=self.raf.run({'islem':'olustur','sekmeler':[{'baslik':'Yeni başlık','adres':'https://example.com/a|b) c'}]})
        self.assertEqual(self.raf.run({'islem':'oku','id':kept['id']})['sekmeler'][0]['baslik'],'Bir')
        self.raf.run({'islem':'ayar_yaz','ayarlar':{'kopya_baslik':'guncelle'}})
        updated=self.raf.run({'islem':'olustur','sekmeler':[{'baslik':'Yeni başlık','adres':'https://example.com/a|b) c'}]})
        self.assertEqual(self.raf.run({'islem':'oku','id':updated['id']})['sekmeler'][0]['baslik'],'Yeni başlık')

    def test_merge_moves_sources_to_trash(self):
        a=self.create()
        b=self.raf.run({'islem':'olustur','ad':'İkinci','sekmeler':[{'baslik':'B','adres':'https://b.test'}]})
        merged=self.raf.run({'islem':'birlestir','kimlikler':[a['id'],b['id']],'ad':'Birleşik'})
        doc=self.raf.run({'islem':'oku','id':merged['id']})
        self.assertEqual(len(doc['sekmeler']),2)
        self.assertEqual(doc['alanlar']['birlesen'],[a['id'],b['id']])
        self.assertEqual(len(self.raf.run({'islem':'copu_listele'})['gruplar']),2)

    def test_last_save_record_survives_host_restart(self):
        item=self.create()
        self.raf.run({'islem':'son_kayit_yaz','gruplar':[{'id':item['id'],'ozet':item['ozet']}]})
        record=Raf(self.config).run({'islem':'son_kayit_oku'})
        self.assertEqual(record['gruplar'][0]['id'],item['id'])
        self.raf.run({'islem':'son_kayit_sil'})
        self.assertEqual(self.raf.run({'islem':'son_kayit_oku'})['gruplar'],[])

    def test_domain_rule_selects_real_folder(self):
        folder=self.raf.run({'islem':'klasor_olustur','ad':'Belgeler'})
        self.raf.run({'islem':'ayar_yaz','ayarlar':{'kurallar':[{'alan':'example.com','klasor':folder['id']}]}})
        item=self.raf.run({'islem':'olustur','sekmeler':[{'baslik':'A','adres':'https://docs.example.com/a'}]})
        self.assertEqual(item['klasor'],folder['id'])
        outside=self.raf.run({'islem':'olustur','sekmeler':[{'baslik':'B','adres':'https://badexample.com/b'}]})
        self.assertIsNone(outside['klasor'])

    @unittest.skipUnless(sys.platform.startswith('win'), 'Windows kurulum testi')
    def test_windows_installer_dry_run_uses_local_dir_and_full_python(self):
        script=Path(__file__).parent.parent/'kur-windows.ps1'
        run=subprocess.run(['powershell','-NoProfile','-ExecutionPolicy','Bypass','-File',str(script),
                            '-WhatIf','-Python',sys.executable],capture_output=True,text=True,check=True)
        install=Path(os.environ['LOCALAPPDATA'])/'Raf'
        self.assertIn(str(install/'tr.berkay.raf.json'),run.stdout)
        self.assertIn('Python: '+sys.executable,run.stdout)
        self.assertNotIn(str(script.parent/'tr.berkay.raf.json'),run.stdout)


if __name__=='__main__': unittest.main()
