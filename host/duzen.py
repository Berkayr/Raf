"""Raf plan executor. Plans are validated in memory before files are replaced."""
import copy
import json
import os
import re
from collections import Counter
from datetime import date, datetime, timezone
from pathlib import Path

PALETTE = {'grey', 'blue', 'red', 'yellow', 'green', 'pink', 'purple', 'cyan', 'orange'}
try:
    from .raf import LINK, digest, now, parse, render, uid
except ImportError:
    from raf import LINK, digest, now, parse, render, uid
TAB_FIELDS = {'baslik', 'adres', 'etiketler', 'renk', 'onem', 'tur', 'sure',
              'durum', 'ai_not', 'ayiklama_nedeni', 'ayiklama_kaynak'}
GROUP_FIELDS = {'ad', 'ozet', 'renk', 'onem', 'konu', 'bolum', 'durum',
                'son_tarih', 'ai', 'etiketler', 'etiketler_ekle', 'etiketler_cikar'}
REASONS = {'bos_sayfa', 'kopya', 'olu_baglanti', 'bayat', 'diger'}


def validate_fields(fields, allowed):
    if not isinstance(fields, dict) or set(fields) - allowed:
        raise ValueError('Desteklenmeyen alan')
    if 'renk' in fields and fields['renk'] not in PALETTE | {None}:
        raise ValueError('Geçersiz renk')
    if 'onem' in fields and fields['onem'] is not None and (
            type(fields['onem']) is not int or fields['onem'] not in range(1, 6)):
        raise ValueError('Geçersiz önem')
    for key in ('etiketler', 'etiketler_ekle', 'etiketler_cikar'):
        if key not in fields:
            continue
        labels = fields[key]
        if not isinstance(labels, list) or any(not re.fullmatch(r'[a-z0-9çğıöşü-]+(?:/[a-z0-9çğıöşü-]+)*', x) for x in labels):
            raise ValueError('Geçersiz etiket')
    if 'tur' in fields and fields['tur'] not in (
            None, 'video', 'makale', 'dokuman', 'arac', 'alisveris', 'sosyal', 'diger'):
        raise ValueError('Geçersiz tür')
    if 'durum' in fields and fields['durum'] not in (None, 'okunacak', 'devam', 'bitti'):
        raise ValueError('Geçersiz durum')
    if 'sure' in fields and fields['sure'] is not None and (
            type(fields['sure']) is not int or fields['sure'] < 0):
        raise ValueError('Geçersiz süre')
    if 'son_tarih' in fields and fields['son_tarih'] is not None:
        date.fromisoformat(fields['son_tarih'])
    if 'bolum' in fields and fields['bolum'] is not None:
        part = fields['bolum']
        if not isinstance(part, dict) or type(part.get('sira')) is not int or (
                type(part.get('toplam')) is not int or
                not 1 <= part['sira'] <= part['toplam']):
            raise ValueError('Geçersiz bölüm')
    if 'ai' in fields and fields['ai'] is not None:
        meta = fields['ai']
        if not isinstance(meta, dict) or not isinstance(meta.get('model'), str) or (
                not isinstance(meta.get('guven'), (int, float)) or
                not 0 <= meta['guven'] <= 1):
            raise ValueError('Geçersiz AI meta bilgisi')


def apply_plan(raf, request):
    plan = request.get('plan')
    if isinstance(plan, str):
        plan = json.loads(plan)
    if not isinstance(plan, dict) or not isinstance(plan.get('islemler'), list):
        raise ValueError('Plan işlemler listesi içermeli')
    writer = re.sub(r'[^a-zA-Z0-9_-]', '-', request.get('yazar', 'ai'))[:50]
    originals = {parse(p.read_bytes().decode('utf-8'))['alanlar']['id']:
                 (p, p.read_bytes().decode('utf-8')) for p in raf.files()}
    docs = {gid: parse(content) for gid, (_, content) in originals.items()}
    staged = copy.deepcopy(docs)
    removed = set()
    changes = set()
    report = []

    def group(gid):
        if gid not in staged or gid in removed:
            raise ValueError('Grup bulunamadı: ' + str(gid))
        if writer != 'kullanici' and staged[gid]['alanlar'].get('ai_kilit'):
            raise ValueError('AI kilidi')
        return staged[gid]

    def tab(doc, tid):
        match = next((t for t in doc['sekmeler'] if t['id'] == tid), None)
        if match is None:
            raise ValueError('Sekme bulunamadı: ' + str(tid))
        return match

    def new_group(name, fields=None, ident=None):
        ident = ident or uid()
        if ident in staged:
            raise ValueError('Grup kimliği var')
        f = {'schema': 'raf/v1', 'id': ident, 'ad': name,
             'ad_kaynak': 'kullanici' if writer == 'kullanici' else 'ai',
             'olusturma': now(), 'guncelleme': now(), 'revizyon': 1,
             'yazar': writer, 'kaynak': writer, 'etiketler': [], 'ai_kilit': False,
             'ai_notu': '', 'birlesen': [], 'kilit': False, 'arsiv': False}
        f.update(fields or {})
        staged[ident] = {'alanlar': f, 'sekmeler': [], 'govde': ''}
        changes.add(ident)
        return staged[ident]

    def move(source, target, tid, position=None):
        if source['alanlar'].get('kilit'):
            raise ValueError('Kilitli gruptan sekme taşınamaz')
        item = tab(source, tid)
        source['sekmeler'].remove(item)
        destination = target['sekmeler']
        index = len(destination) if position is None else max(0, min(len(destination), int(position)))
        destination.insert(index, item)

    for index, operation in enumerate(plan['islemler']):
        snapshot = copy.deepcopy(staged)
        old_removed, old_changes = removed.copy(), changes.copy()
        try:
            kind = operation['islem']
            gid = operation.get('grup')
            ids = [gid] if gid else []
            ids += operation.get('gruplar', [])
            if operation.get('hedef') and isinstance(operation['hedef'], str):
                ids.append(operation['hedef'])
            for ident in set(ids):
                if ident in originals:
                    revisions = operation.get('beklenen_revizyon')
                    expected = revisions.get(ident) if isinstance(revisions, dict) else revisions
                    if expected != docs[ident]['alanlar']['revizyon']:
                        raise ValueError('Revizyon çakışması')
            if kind == 'yeni_grup':
                validate_fields(operation.get('alanlar', {}), GROUP_FIELDS)
                new_group(operation['ad'], operation.get('alanlar'), operation.get('id'))
            elif kind == 'kaynak_sirasi_gocu':
                if writer != 'kullanici':
                    raise ValueError('Sıra göçü kullanıcı işlemi olmalı')
                source = operation['kaynak']
                if not isinstance(source, str) or not re.fullmatch(r'[a-zA-Z0-9_-]+', source):
                    raise ValueError('Geçersiz sıra kaynağı')
                for group_id, tab_orders in operation['gruplar'].items():
                    d = group(group_id)
                    for tab_id, order in tab_orders.items():
                        if type(order) is not int or order < 0:
                            raise ValueError('Geçersiz kaynak sırası')
                        item = tab(d, tab_id)
                        item['kaynak_sira'] = order
                        item['kaynak_sira_kaynak'] = source
                    changes.add(group_id)
            elif kind == 'grup_guncelle':
                d = group(gid)
                fields = operation['alanlar']
                validate_fields(fields, GROUP_FIELDS)
                for key in ('etiketler_ekle', 'etiketler_cikar'):
                    if key in fields:
                        labels = set(d['alanlar'].get('etiketler') or [])
                        labels = labels | set(fields[key]) if key.endswith('ekle') else labels - set(fields[key])
                        d['alanlar']['etiketler'] = sorted(labels)
                d['alanlar'].update({k: v for k, v in fields.items() if not k.startswith('etiketler_')})
                if 'ad' in fields:
                    d['alanlar']['ad_kaynak'] = 'kullanici' if writer == 'kullanici' else 'ai'
                changes.add(gid)
            elif kind == 'sekme_guncelle':
                d = group(gid)
                fields = operation['alanlar']
                validate_fields(fields, TAB_FIELDS)
                tab(d, operation['sekme']).update(fields)
                changes.add(gid)
            elif kind in {'sekme_tasi', 'ayiklamaya_aday'}:
                source = group(gid)
                item = tab(source, operation['sekme'])
                if kind == 'ayiklamaya_aday':
                    if item.get('ayiklama_red'):
                        raise ValueError('Ayıklama önerisi reddedilmiş')
                    reason = operation.get('neden', 'diger')
                    if reason not in REASONS:
                        raise ValueError('Geçersiz ayıklama nedeni')
                    target_id = next((i for i, d in staged.items() if i not in removed and
                                      d['alanlar'].get('ozel') == 'ayiklama'), None)
                    target = group(target_id) if target_id else new_group('Silinmeye uygun', {'ozel': 'ayiklama'})
                    item['ayiklama_nedeni'] = reason
                    item['ayiklama_aciklama'] = operation.get('aciklama', '')
                    item['ayiklama_kaynak'] = gid
                    item['ayiklama_tarihi'] = now()
                else:
                    target_id = operation.get('hedef')
                    target = group(target_id) if target_id else new_group(
                        operation.get('yeni_grup', 'Yeni grup'))
                move(source, target, item['id'], operation.get('sira'))
                changes.update((gid, target['alanlar']['id']))
            elif kind == 'sekme_sirala':
                d = group(gid)
                order = operation['sira']
                if Counter(order) != Counter(t['id'] for t in d['sekmeler']):
                    raise ValueError('Sekme sırası kimlikleri uyuşmuyor')
                d['sekmeler'] = [tab(d, tid) for tid in order]
                changes.add(gid)
            elif kind == 'grup_bol':
                source = group(gid)
                for part in operation['kumeler']:
                    if part.get('mevcut'):
                        source['alanlar']['konu'] = operation.get('konu')
                        source['alanlar']['bolum'] = part.get('bolum')
                        continue
                    target = new_group(part.get('ad', source['alanlar']['ad']),
                                       {'konu': operation.get('konu'), 'bolum': part.get('bolum')})
                    for tid in part['sekmeler']:
                        move(source, target, tid)
                    changes.add(target['alanlar']['id'])
                changes.add(gid)
            elif kind == 'grup_birlestir':
                ids = operation['gruplar']
                if len(ids) < 2:
                    raise ValueError('En az iki grup')
                target = group(ids[0])
                for other_id in ids[1:]:
                    source = group(other_id)
                    for item in list(source['sekmeler']):
                        move(source, target, item['id'])
                    removed.add(other_id)
                    changes.add(other_id)
                target['alanlar']['birlesen'] = list(dict.fromkeys(
                    (target['alanlar'].get('birlesen') or []) + ids[1:]))
                changes.add(ids[0])
            elif kind == 'klasore_tasi':
                group(gid)['alanlar']['klasor'] = operation.get('klasor')
                changes.add(gid)
            elif kind == 'arsivle':
                group(gid)['alanlar']['arsiv'] = True
                changes.add(gid)
            else:
                raise ValueError('Bilinmeyen plan işlemi')
            report.append({'sira': index, 'durum': 'uygulandi', 'islem': kind})
        except (ValueError, KeyError, TypeError) as exc:
            staged, removed, changes = snapshot, old_removed, old_changes
            report.append({'sira': index, 'durum': 'reddedildi', 'hata': str(exc),
                           'islem': operation.get('islem')})

    def identities(collection, excluded=()):
        return Counter(t['id'] for gid, d in collection.items() if gid not in excluded
                       for t in d['sekmeler'])
    if identities(docs) != identities(staged, removed):
        raise ValueError('Sekme kaybı veya çoğalması; tüm plan geri alındı')
    if request.get('kuru'):
        return {'kuru': True, 'islemler': report, 'degisecek_gruplar': sorted(changes)}
    if writer != 'kullanici' and raf.settings().get('ai_modu') == 'onayli' and not request.get('onayla'):
        path = raf.path('oneriler/' + datetime.now().strftime('%Y-%m/') + uid() + '.json')
        raf.write_json(path, {'plan': plan, 'yazar': writer, 'rapor': report})
        return {'oneri': path.relative_to(raf.root).as_posix(), 'islemler': report}
    if not changes:
        return {'islemler': report, 'degisen': 0}

    previous = {gid: originals[gid][1] if gid in originals else None for gid in changes}
    journal = raf.path('duzen-gunlugu/' + datetime.now().strftime('%Y-%m/') +
                       datetime.now().strftime('%Y-%m-%dT%H-%M-%S-%f') + '--' + writer + '.json')
    written = []
    try:
        for gid in changes:
            if gid in removed:
                p = originals[gid][0]
                p.unlink()
                written.append(p)
                continue
            d = staged[gid]
            f = d['alanlar']
            if gid in originals:
                p = originals[gid][0]
                f['revizyon'] = docs[gid]['alanlar']['revizyon'] + 1
            else:
                slug = re.sub(r'[^a-z0-9]+', '-', f['ad'].lower()).strip('-')[:40] or 'grup'
                p = raf.path(f'gruplar/{gid}--{slug}.md')
            f['guncelleme'] = now()
            f['yazar'] = writer
            extra = ''
            if gid in originals:
                extra = '\n'.join(line for line in docs[gid]['govde'].splitlines()
                                  if line.strip() and not line.startswith('# ')
                                  and not LINK.match(line) and not line.startswith('  - meta: '))
            raf.atomic(p, render(f, d['sekmeler'], extra))
            written.append(p)
        raf.write_json(journal, {'plan': plan, 'yazar': writer, 'islemler': report,
                                 'once': {gid: {'dosya': originals[gid][0].relative_to(raf.root).as_posix(),
                                                 'metin': text} if gid in originals else None
                                          for gid, text in previous.items()},
                                 'sonra': {gid: digest(raf.group_path(gid).read_text(encoding='utf-8'))
                                           for gid in changes if gid not in removed}})
    except Exception:
        for p in written:
            p.unlink(missing_ok=True)
        for gid, old in previous.items():
            if old is not None:
                p = originals[gid][0]
                p.parent.mkdir(parents=True, exist_ok=True)
                raf.atomic_bytes(p, old.encode('utf-8'))
        raise
    cutoff = datetime.now(timezone.utc).timestamp() - 90 * 86400
    for old in raf.path('duzen-gunlugu').rglob('*.json'):
        if old.stat().st_mtime < cutoff:
            old.unlink()
    return {'islemler': report, 'degisen': len(changes),
            'gunluk': journal.relative_to(raf.root).as_posix()}


def undo_plan(raf, relative):
    if isinstance(relative, str) and Path(relative).is_absolute():
        try:
            relative = Path(relative).resolve().relative_to(raf.root).as_posix()
        except ValueError:
            raise ValueError('Günlük veri kökü dışında') from None
    if not isinstance(relative, str) or not relative.startswith('duzen-gunlugu/') or not relative.endswith('.json'):
        raise ValueError('Geçersiz günlük yolu')
    entry = json.loads(raf.path(relative).read_text(encoding='utf-8'))
    if entry.get('geri_alindi'):
        raise ValueError('Plan zaten geri alındı')
    for gid, expected in entry['sonra'].items():
        if digest(raf.group_path(gid).read_text(encoding='utf-8')) != expected:
            raise ValueError('Revizyon çakışması; geri alma durduruldu')
    current = {}
    for gid in entry['once']:
        try:
            path = raf.group_path(gid)
            current[path] = path.read_bytes()
        except FileNotFoundError:
            continue
    try:
        for gid, old in entry['once'].items():
            if old is None:
                raf.group_path(gid).unlink(missing_ok=True)
            else:
                path = raf.path(old['dosya'])
                raf.atomic_bytes(path, old['metin'].encode('utf-8'))
        entry['geri_alindi'] = now()
        raf.write_json(raf.path(relative), entry)
    except Exception:
        for gid in entry['once']:
            try:
                path = raf.group_path(gid)
                if path not in current:
                    path.unlink(missing_ok=True)
            except FileNotFoundError:
                pass
        for path, content in current.items():
            raf.atomic_bytes(path, content)
        raise
    return {'geri_alindi': len(entry['once'])}
