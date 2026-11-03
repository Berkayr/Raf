#!/usr/bin/env python3
"""Raf native messaging host. Only standard-library modules are used."""
import argparse
import hashlib
import json
import os
import re
import struct
import sys
import tempfile
import time
import uuid
import zipfile
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import quote, unquote, urlsplit
from collections import Counter

try:
    from . import mesajlar
except ImportError:
    import mesajlar
t = mesajlar.t

HOST = 'tr.berkay.raf'
# Firefox/LibreWolf eklenti kimliği (manifest.json -> browser_specific_settings.gecko.id).
FIREFOX_ID = 'raf@raf.local'
# Yerel yardımcı kaydının tarayıcıya göre konumları (Windows: HKCU kayıt anahtarı, diğer: dosya dizini).
REGISTRY_KEYS = [('Brave', r'Software\BraveSoftware\Brave-Browser\NativeMessagingHosts'),
                 ('Chrome', r'Software\Google\Chrome\NativeMessagingHosts'),
                 ('Firefox', r'Software\Mozilla\NativeMessagingHosts'),
                 ('LibreWolf', r'Software\LibreWolf\NativeMessagingHosts')]
MANIFEST_DIRS = [('Brave', '.config/BraveSoftware/Brave-Browser/NativeMessagingHosts'),
                 ('Chrome', '.config/google-chrome/NativeMessagingHosts'),
                 ('Chromium', '.config/chromium/NativeMessagingHosts'),
                 ('Firefox', '.mozilla/native-messaging-hosts'),
                 ('LibreWolf', '.librewolf/native-messaging-hosts')]
LIMIT = 900_000
GROUP = re.compile(r'^([0-9A-HJKMNP-TV-Z]{26})--[\w-]+\.md$')
# Başlıkta kaçışlı karakter (\] \[ \\) ve kaçışsız [ olabilir; "[GitHub] ..." veya "n8n[DEV]"
# gibi başlıklar da okunmalı, yoksa sekme dosyada kalır ama görünmez olur.
LINK = re.compile(r'^- \[((?:\\.|[^\]\\])*)\]\((?:<([^>]*)>|([^)]*))\)(.*)$')
TITLE_UNESCAPE = re.compile(r'\\([\[\]\\])')
COMMENT_FIELDS = ('etiketler', 'renk', 'onem', 'tur', 'sure', 'durum', 'ai_not',
                  'ayiklama_nedeni', 'ayiklama_kaynak', 'ayiklama_red')


_last_uid = 0


def uid():
    """ULID-style id: 48-bit millisecond time + 80 random bits, strictly increasing per process.

    Ids created in the same millisecond keep creation order, so tab ids written together
    sort in the order they were saved."""
    global _last_uid
    alphabet = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
    n = (int(time.time() * 1000) << 80) | (uuid.uuid4().int & ((1 << 80) - 1))
    if n <= _last_uid:
        n = _last_uid + 1
    _last_uid = n
    return ''.join(alphabet[(n >> (5 * i)) & 31] for i in range(25, -1, -1))


def now():
    return datetime.now().astimezone().isoformat(timespec='seconds')


def digest(data):
    return hashlib.sha256(data.encode('utf-8')).hexdigest()


def val(raw):
    try:
        return json.loads(raw)
    except ValueError:
        return raw.strip().strip('"\'')


def parse(text):
    if not text.startswith('---\n'):
        raise ValueError(t('yaml_missing'))
    pos = text.find('\n---\n', 4)
    if pos < 0:
        raise ValueError(t('yaml_unclosed'))
    fields = {}
    for line in text[4:pos].splitlines():
        if line and not line.startswith('#') and not line[0].isspace():
            if ':' not in line:
                raise ValueError(t('header_line_broken'))
            k, v = line.split(':', 1)
            fields[k.strip()] = val(v.strip())
    if fields.get('schema') != 'raf/v1':
        raise ValueError(t('schema_unsupported', schema=fields.get('schema')))
    tabs = []
    for line in text[pos + 5:].splitlines():
        if line.startswith('  - meta: ') and tabs:
            try:
                tabs[-1].update(json.loads(line[len('  - meta: '):]))
            except (ValueError, TypeError):
                pass
            continue
        m = LINK.match(line)
        if m:
            comment = m.group(4)
            ident = re.search(r'\bid=([0-9A-HJKMNP-TV-Z]{26})', comment)
            note = re.search(r'\bnot=("(?:\\.|[^"\\])*")', comment)
            added = re.search(r'\beklendi=([^\s>]+)', comment)
            item = {'id': ident.group(1) if ident else None, 'baslik': TITLE_UNESCAPE.sub(r'\1', m.group(1)),
                         'adres': m.group(2) if m.group(2) is not None else m.group(3),
                         'not': json.loads(note.group(1)) if note else '',
                         'eklendi': added.group(1) if added else None, 'raw': line}
            for key in COMMENT_FIELDS:
                encoded = re.search(r'\b' + key + r'=([^\s>]+)', comment)
                if not encoded:
                    continue
                raw = encoded.group(1)
                if key == 'etiketler':
                    item[key] = [unquote(part) for part in raw.split(',')]
                elif key in ('onem', 'sure'):
                    item[key] = int(unquote(raw))
                elif key == 'ayiklama_red':
                    item[key] = raw == 'true'
                else:
                    item[key] = unquote(raw)
            tabs.append(item)
    return {'alanlar': fields, 'sekmeler': tabs, 'govde': text[pos + 5:]}


def update_header(old, updates):
    pos = old.find('\n---\n', 4)
    lines = old[4:pos].splitlines()
    result, used, skip = [], set(), False
    for line in lines:
        if line and not line[0].isspace() and not line.startswith('#') and ':' in line:
            key = line.split(':', 1)[0].strip()
            skip = key in updates
            if skip:
                result.append(f'{key}: {scalar(updates[key])}')
                used.add(key)
                continue
        if skip and (not line or line[0].isspace()):
            continue
        skip = False
        result.append(line)
    for key, value in updates.items():
        if key not in used:
            result.append(f'{key}: {scalar(value)}')
    return '---\n' + '\n'.join(result) + '\n---\n'


def scalar(v):
    return json.dumps(v, ensure_ascii=False, separators=(',', ':'))


def render(fields, tabs, body_extra=''):
    lines = ['---'] + [f'{k}: {scalar(v)}' for k, v in fields.items()] + ['---', '', '# ' + str(fields.get('ad', 'Grup')), '']
    for tab in tabs:
        title = re.sub(r'([\[\]\\])', r'\\\1', str(tab.get('baslik') or tab.get('adres') or '').replace('\n', ' '))
        url = str(tab.get('adres') or '').replace('>', '%3E')
        meta = f"id={tab.get('id') or uid()}"
        if tab.get('not'):
            note = str(tab['not']).replace('\n', ' ')
            meta += ' not=' + json.dumps(note, ensure_ascii=False)
        for key in COMMENT_FIELDS:
            value = tab.get(key)
            if value is None or value == '' or value == []:
                continue
            if key == 'etiketler':
                encoded = ','.join(quote(str(part), safe='') for part in value)
            elif isinstance(value, bool):
                encoded = 'true' if value else 'false'
            else:
                encoded = quote(str(value), safe='')
            meta += f' {key}={encoded}'
        lines.append(f'- [{title}](<{url}>) <!-- {meta} -->')
        details = {k: tab[k] for k in ('eklendi', 'ice_aktarma', 'kaynak', 'son_acilis',
                  'acilma_sayisi', 'kaynak_pencere', 'sekme_grubu', 'sistem', 'ozgun_adres',
                  'erteleme', 'ayiklama_tarihi', 'ayiklama_aciklama')
                   if k in tab and tab[k] is not None}
        details.update({k: v for k, v in tab.items() if k not in
                        {'id', 'baslik', 'adres', 'not', 'raw', 'gecerli', *COMMENT_FIELDS}
                        and k not in details
                        and v is not None})
        if details:
            lines.append('  - meta: ' + scalar(details))
    if body_extra:
        lines += ['', body_extra.rstrip('\n')]
    return '\n'.join(lines) + '\n'


def import_onetab(text):
    groups, group, invalid = [], [], []
    source_order = 0
    for n, raw in enumerate(text.splitlines(), 1):
        if not raw.strip():
            if group:
                groups.append(group)
                group = []
            continue
        address, sep, title = raw.partition(' | ')
        address = address.strip()
        title = title.strip() if sep else address
        valid = bool(urlsplit(address).scheme in ('https', 'http', 'file', 'chrome', 'chrome-extension'))
        tab = {'id': uid(), 'baslik': title, 'adres': address, 'gecerli': valid,
               'kaynak_sira': source_order}
        source_order += 1
        group.append(tab)
        if not valid:
            invalid.append({'satir': n, 'metin': raw})
    if group:
        groups.append(group)
    return {'gruplar': groups, 'gecersizler': invalid, 'grup_sayisi': len(groups),
            'sekme_sayisi': sum(map(len, groups))}


def effective_time(tab, fields):
    """Return a sortable UTC instant, with imported tabs at their import instant."""
    value = tab.get('eklendi') or tab.get('ice_aktarma') or fields.get('ice_aktarma')
    if not value:
        return 0.0
    try:
        moment = datetime.fromisoformat(value.replace('Z', '+00:00'))
        return moment.replace(tzinfo=timezone.utc).timestamp() if moment.tzinfo is None else moment.timestamp()
    except (TypeError, ValueError, OverflowError):
        return 0.0


class Raf:
    def __init__(self, config):
        self.config_path = Path(config).resolve()
        cfg = json.loads(self.config_path.read_text(encoding='utf-8'))
        self.root = Path(cfg['veri_koku']).expanduser().resolve()
        self.extension_id = cfg.get('eklenti_kimligi', '')
        self.manifest_path = cfg.get('manifest_yolu')
        self.firefox_id = cfg.get('firefox_kimligi', FIREFOX_ID)
        self.firefox_manifest_path = cfg.get('firefox_manifest_yolu')
        # Hata ve varsayılan ad dili; istekteki _dil bunu geçersiz kılar (bkz. mesajlar.py).
        self.language = mesajlar.normalize(cfg.get('dil')) or mesajlar.default_language()
        self.signature_path = self.config_path.with_name('imzalar.json')
        self.undo_path = self.config_path.with_name('son-kayit.json')
        try:
            self.changes = json.loads(self.signature_path.read_text(encoding='utf-8'))
        except (OSError, ValueError):
            self.changes = {}
        self._group_cache = {}
        self._statistics_cache = None
        self._today_backup = None
        self._file_list_cache = None
        counter_cache = self.root / 'yedek' / 'sayim-onbellek.json'
        try:
            self._count_cache = json.loads(counter_cache.read_text(encoding='utf-8'))
        except (OSError, ValueError):
            self._count_cache = {}
        self._count_cache_dirty = False
        try:
            self._index_entries = json.loads((self.root / 'yedek' / 'indeks.json').read_text(encoding='utf-8'))
        except (OSError, ValueError):
            self._index_entries = {}

    def write_json(self, path, value):
        path.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile('w', encoding='utf-8', dir=path.parent, delete=False) as out:
            temp = Path(out.name)
            json.dump(value, out, ensure_ascii=False, indent=2)
            out.flush(); os.fsync(out.fileno())
        try:
            os.replace(temp, path)
        finally:
            temp.unlink(missing_ok=True)

    def settings(self):
        path = self.path('ayarlar.md')
        defaults = {'takip_temizle': False, 'dislanan_alanlar': [], 'kopya': 'izin_ver',
                    'kopya_baslik': 'koru', 'anlik_dakika': 15, 'anlik_sayi': 50,
                    'anlik_gun': 14, 'kurallar': [], 'acma_ust_sinir': 100,
                    'sekme_tarih_goster': True, 'acma_onayi': True,
                    'acma_onay_esigi': 8, 'acma_hedefi': 'current', 'uyuyan_ac': True,
                    'arka_planda_ac': True,
                    'acma_parti_boyutu': 5, 'cop_saklama': '30',
                    'kaydedince_kutuphane_ac': False, 'eski_isaretleri_goster': False,
                    'renk_anlamlari': {}, 'ai_modu': 'serbest', 'ayiklama_kurallari': []}
        if not path.exists():
            return defaults
        return {**defaults, **json.loads(path.read_text(encoding='utf-8'))}

    def folder_files(self):
        folder = self.path('klasorler')
        return [p for p in folder.glob('*.md') if p.resolve().is_relative_to(self.root)] if folder.exists() else []

    @contextmanager
    def lock(self):
        self.root.mkdir(parents=True, exist_ok=True)
        lock_path = self.root / '.raf.lock'
        with lock_path.open('a+b') as stream:
            stream.seek(0, os.SEEK_END)
            if stream.tell() == 0:
                stream.write(b'0')
                stream.flush()
            stream.seek(0)
            if os.name == 'nt':
                import msvcrt
                msvcrt.locking(stream.fileno(), msvcrt.LK_LOCK, 1)
            else:
                import fcntl
                fcntl.flock(stream.fileno(), fcntl.LOCK_EX)
            try:
                yield
            finally:
                stream.seek(0)
                if os.name == 'nt':
                    msvcrt.locking(stream.fileno(), msvcrt.LK_UNLCK, 1)
                else:
                    fcntl.flock(stream.fileno(), fcntl.LOCK_UN)

    def path(self, relative):
        if not isinstance(relative, str) or not relative or '\\' in relative:
            raise ValueError(t('path_invalid'))
        parts = Path(relative).parts
        if Path(relative).is_absolute() or any(x in ('..', '.') for x in parts):
            raise ValueError(t('path_escape'))
        p = self.root.joinpath(*parts)
        if not p.resolve().is_relative_to(self.root):
            raise ValueError(t('symlink_escape'))
        return p

    def atomic(self, p, data):
        parsed = parse(data)
        # Yazılan her "- [" satırı geri okunmalı; okunamayan satır yeniden yazımda kaybolur.
        body = data[data.find('\n---\n', 4) + 5:]
        link_lines = sum(1 for line in body.splitlines() if line.startswith('- ['))
        if link_lines != len(parsed['sekmeler']):
            raise ValueError(t('write_unreadable_lines', lines=link_lines, read=len(parsed['sekmeler'])))
        p.parent.mkdir(parents=True, exist_ok=True)
        temp = None
        backup = None
        try:
            with tempfile.NamedTemporaryFile('w', encoding='utf-8', newline='\n', dir=p.parent, prefix='.raf-', delete=False) as f:
                temp = Path(f.name)
                f.write(data)
                f.flush()
                os.fsync(f.fileno())
            if p.exists():
                backup = p.with_name(p.name + '.bak')
                backup.write_bytes(p.read_bytes())
            os.replace(temp, p)
            self._file_list_cache = None
            try:
                actual = p.read_text(encoding='utf-8')
                parse(actual)
                if digest(actual) != digest(data):
                    raise IOError(t('write_verify_failed'))
            except Exception:
                if backup and backup.exists():
                    os.replace(backup, p)
                else:
                    p.unlink(missing_ok=True)
                raise
            return digest(actual)
        finally:
            if temp and temp.exists():
                temp.unlink()
            if backup and backup.exists():
                backup.unlink()

    def atomic_bytes(self, p, content):
        parse(content.decode('utf-8'))
        p.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile(dir=p.parent, delete=False) as stream:
            temp = Path(stream.name)
            stream.write(content)
            stream.flush()
            os.fsync(stream.fileno())
        try:
            os.replace(temp, p)
            self._file_list_cache = None
            if p.read_bytes() != content:
                raise IOError(t('write_verify_failed'))
        finally:
            temp.unlink(missing_ok=True)

    def files(self):
        folder = self.path('gruplar')
        if not folder.exists():
            return []
        stamp = folder.stat().st_mtime_ns
        if self._file_list_cache and self._file_list_cache[0] == stamp:
            return self._file_list_cache[1]
        files = sorted(p for p in folder.glob('*.md') if p.is_file() and GROUP.fullmatch(p.name)
                       and not p.is_symlink())
        self._file_list_cache = (stamp, files, {p.name[:26]: p for p in files})
        return files

    def group_path(self, ident):
        if not isinstance(ident, str) or not re.fullmatch(r'[0-9A-HJKMNP-TV-Z]{26}', ident):
            raise ValueError(t('group_id_invalid'))
        self.files()
        p = self._file_list_cache[2].get(ident) if self._file_list_cache else None
        if p is None:
            raise FileNotFoundError(ident)
        return p

    def backup_files(self):
        if not self.root.exists():
            return []
        return sorted(p for p in self.root.rglob('*') if p.is_file()
                      and p.resolve().is_relative_to(self.root)
                      and 'yedek' not in p.relative_to(self.root).parts
                      and p.name != '.raf.lock' and not p.name.startswith('.raf-'))

    def backup(self, reason='elle'):
        reason = re.sub(r'[^a-zA-Z0-9_-]+', '-', str(reason)).strip('-')[:50] or 'elle'
        stamp = datetime.now().strftime('%Y-%m/%Y-%m-%dT%H-%M-%S-%f')
        dest = self.path(f'yedek/{stamp}--{reason}.zip')
        dest.parent.mkdir(parents=True, exist_ok=True)
        sources = {p.relative_to(self.root).as_posix(): p.read_bytes()
                   for p in self.backup_files()}
        temp = dest.with_suffix('.tmp')
        try:
            with zipfile.ZipFile(temp, 'w', compression=zipfile.ZIP_DEFLATED) as archive:
                for name, data in sources.items():
                    archive.writestr(name, data)
            with zipfile.ZipFile(temp) as archive:
                if set(archive.namelist()) != set(sources):
                    raise IOError(t('backup_count_mismatch'))
                for name, data in sources.items():
                    if hashlib.sha256(archive.read(name)).digest() != hashlib.sha256(data).digest():
                        raise IOError(t('backup_digest_mismatch', name=name))
            os.replace(temp, dest)
        finally:
            temp.unlink(missing_ok=True)
        self.prune_backups()
        return {'dosya': dest.relative_to(self.root).as_posix(),
                'dosya_sayisi': len(sources), 'boyut': dest.stat().st_size,
                'tarih': now(), 'neden': reason, 'grup_sayisi': len(self.files()),
                'sekme_sayisi': self.tab_count()}

    def prune_backups(self):
        folder = self.path('yedek')
        cutoff = datetime.now().timestamp() - 30 * 86400
        months = set()
        for p in sorted(folder.rglob('*.zip')):
            if p.stat().st_mtime >= cutoff:
                continue
            month = p.parent.name
            if month in months:
                p.unlink()
            else:
                months.add(month)

    def backup_list(self):
        folder = self.path('yedek')
        result = []
        for p in sorted(folder.rglob('*.zip'), reverse=True) if folder.exists() else []:
            with zipfile.ZipFile(p) as archive:
                groups = [name for name in archive.namelist() if name.startswith('gruplar/')
                          and name.endswith('.md')]
                tabs = sum(len(parse(archive.read(name).decode('utf-8'))['sekmeler'])
                           for name in groups)
            result.append({'dosya': p.relative_to(self.root).as_posix(),
                           'tarih': datetime.fromtimestamp(p.stat().st_mtime).astimezone().isoformat(),
                           'neden': p.stem.split('--', 1)[-1], 'boyut': p.stat().st_size,
                           'grup_sayisi': len(groups), 'sekme_sayisi': tabs})
        return result

    def restore_backup(self, relative, save_current=True):
        if isinstance(relative, str) and Path(relative).is_absolute():
            try:
                relative = Path(relative).resolve().relative_to(self.root).as_posix()
            except ValueError:
                raise ValueError(t('backup_outside_root')) from None
        if not isinstance(relative, str) or not relative.startswith('yedek/') or not relative.endswith('.zip'):
            raise ValueError(t('backup_path_invalid'))
        archive_path = self.path(relative)
        with zipfile.ZipFile(archive_path) as archive:
            names = archive.namelist()
            if len(names) != len(set(names)):
                raise ValueError(t('backup_duplicate_entry'))
            data = {}
            for name in names:
                if name.startswith('/') or '\\' in name or name.startswith('yedek/'):
                    raise ValueError(t('backup_entry_invalid'))
                path = self.path(name)
                if archive.getinfo(name).is_dir():
                    raise ValueError(t('backup_dir_entry'))
                data[path] = archive.read(name)
        if save_current:
            self.backup('geri-donus-oncesi')
        before = {p: p.read_bytes() for p in self.backup_files()}
        try:
            for p in before.keys() - data.keys():
                p.unlink()
            for p, content in data.items():
                p.parent.mkdir(parents=True, exist_ok=True)
                with tempfile.NamedTemporaryFile(dir=p.parent, delete=False) as stream:
                    tmp = Path(stream.name)
                    stream.write(content)
                    stream.flush()
                    os.fsync(stream.fileno())
                os.replace(tmp, p)
            if {p: p.read_bytes() for p in self.backup_files()} != data:
                raise IOError(t('restore_verify_failed'))
        except Exception:
            for p in data.keys() - before.keys():
                p.unlink(missing_ok=True)
            for p, content in before.items():
                p.parent.mkdir(parents=True, exist_ok=True)
                p.write_bytes(content)
            raise
        return {'geri_yuklendi': len(data)}

    def tab_count(self):
        total = 0
        seen = set()
        for p in self.files():
            stat = p.stat()
            key = str(p.relative_to(self.root))
            seen.add(key)
            cached = self._count_cache.get(key)
            if cached and cached[:2] == [stat.st_mtime_ns, stat.st_size]:
                total += cached[2]
            else:
                count = len(self.group_document(p)['sekmeler'])
                self._count_cache[key] = [stat.st_mtime_ns, stat.st_size, count]
                self._count_cache_dirty = True
                total += count
        for key in self._count_cache.keys() - seen:
            del self._count_cache[key]
            self._count_cache_dirty = True
        return total

    def group_document(self, p, full=False):
        stat = p.stat()
        key = (stat.st_mtime_ns, stat.st_size)
        cached = self._group_cache.get(p)
        if cached and cached[0] == key and (not full or 'metin' in cached[1]):
            return cached[1]
        entry = self._index_entries.get(p.name)
        # Dizindeki belgede 'ozet' yok; özetten alınamıyorsa dosyayı oku. Eski sürümlerin
        # yazdığı dizin kayıtlarında yeni özet alanları yoktur; bunlar KeyError ile açılışı kilitlememeli.
        if (not full and entry and entry['mtime'] == key[0] and entry['size'] == key[1]
                and entry.get('summary', {}).get('ozet')):
            doc = dict(entry['document'], ozet=entry['summary']['ozet'])
            self._group_cache[p] = (key, doc)
            return doc
        data = p.read_text(encoding='utf-8')
        doc = parse(data)
        doc['ozet'] = digest(data)
        doc['metin'] = data
        self._group_cache[p] = (key, doc)
        return doc

    def rebuild_index(self):
        """Refresh the persistent read model after a write; reads never persist it."""
        entries = {}
        for p in self.files():
            stat = p.stat()
            old = self._index_entries.get(p.name)
            if old and old['mtime'] == stat.st_mtime_ns and old['size'] == stat.st_size:
                entries[p.name] = old
                continue
            doc = self.group_document(p, full=True)
            entries[p.name] = {'mtime': stat.st_mtime_ns, 'size': stat.st_size,
                               'summary': self.summary(p),
                               'document': {'alanlar': doc['alanlar'],
                                            'sekmeler': [{k: v for k, v in tab.items()
                                                         if k != 'raw' or not tab.get('id')}
                                                         for tab in doc['sekmeler']]}}
        if entries != self._index_entries:
            self.write_json(self.path('yedek/indeks.json'), entries)
            self._index_entries = entries

    def record_count(self):
        p = self.path('yedek/sayac.json')
        entries = []
        if p.exists():
            entries = json.loads(p.read_text(encoding='utf-8'))
        count = self.tab_count()
        if entries and entries[-1]['sekme'] == count:
            return
        entries.append({'tarih': now(), 'sekme': count})
        self.write_json(p, entries[-100:])
        self.write_json(self.path('yedek/sayim-onbellek.json'), self._count_cache)
        self._count_cache_dirty = False

    def cleanup_candidates(self):
        roots = set(self.settings().get('ayiklama_kurallari') or [
            'youtube.com/', 'www.youtube.com/', 'google.com/', 'www.google.com/'])
        seen = set()
        result = []
        for p in self.files():
            doc = self.group_document(p)
            f = doc['alanlar']
            if f.get('ai_kilit') or f.get('ozel') == 'ayiklama':
                continue
            for tab in doc['sekmeler']:
                if tab.get('ayiklama_red') or not tab.get('id'):
                    continue
                address = tab.get('adres', '')
                parsed = urlsplit(address)
                key = (parsed.netloc.lower() + parsed.path).lower().rstrip('/') + '/'
                reason = None
                if address.startswith(('chrome://newtab', 'about:newtab')) or key in roots:
                    reason = 'bos_sayfa'
                elif parsed.hostname in ('google.com', 'www.google.com') and parsed.path == '/search':
                    reason = 'bos_sayfa'
                elif address in seen:
                    reason = 'kopya'
                seen.add(address)
                if reason:
                    result.append({'grup': f['id'], 'sekme': tab['id'], 'neden': reason,
                                   'beklenen_revizyon': f['revizyon']})
        return result

    def summary(self, p):
        entry = self._index_entries.get(p.name)
        if entry:
            stat = p.stat()
            if entry['mtime'] == stat.st_mtime_ns and entry['size'] == stat.st_size and 'en_yeni_sekme' in entry['summary']:
                return entry['summary']
        doc = self.group_document(p)
        f = doc['alanlar']
        result = {'id': f['id'], 'ad': f.get('ad'), 'dosya': p.relative_to(self.root).as_posix(),
                'ozet': doc['ozet'], 'revizyon': f.get('revizyon'), 'sekme_sayisi': len(doc['sekmeler']),
                'klasor': f.get('klasor'), 'yildiz': f.get('yildiz'), 'kilit': f.get('kilit'),
                'arsiv': f.get('arsiv'), 'gorev': f.get('gorev'), 'hizli_liste': f.get('hizli_liste'),
                'olusturma': f.get('olusturma'), 'guncelleme': f.get('guncelleme'), 'not': f.get('not'),
                'canli_pencere': f.get('canli_pencere'), 'canli_oturum': f.get('canli_oturum'),
                'erteleme': f.get('erteleme'), 'ice_aktarma': f.get('ice_aktarma')}
        tabs = doc['sekmeler']
        result['en_yeni_sekme'] = max((effective_time(t, f) for t in tabs), default=0)
        result['en_yeni_kaynak_sira'] = min((t['kaynak_sira'] for t in tabs
            if type(t.get('kaynak_sira')) is int), default=None)
        result['en_yeni_kaynak'] = next((t.get('kaynak_sira_kaynak') for t in tabs
            if t.get('kaynak_sira_kaynak')), None)
        result['son_acilis'] = max((t.get('son_acilis') or '' for t in tabs), default='')
        result['aciklama'] = f.get('ozet')
        for key in ('ad_kaynak', 'renk', 'onem', 'etiketler', 'konu', 'bolum',
                    'durum', 'son_tarih', 'ai', 'ai_kilit', 'ai_notu', 'ozel'):
            result[key] = f.get(key)
        if 'trash' in p.relative_to(self.root).parts:
            try:
                result['cope_atildi'] = json.loads(p.with_suffix('.trash.json').read_text(encoding='utf-8'))['cope_atildi']
            except (OSError, ValueError, KeyError):
                result['cope_atildi'] = None
        return result

    def create(self, a):
        ident = uid()
        name = a.get('ad') or t('name_new_group')
        settings = self.settings()
        tabs_in = list(a.get('sekmeler', []))
        if tabs_in and not a.get('kopya_atla'):
            known = {tab['adres']:tab['baslik'] for p in self.files()
                     for tab in self.group_document(p)['sekmeler']}
            if settings.get('kopya') == 'reddet' and any(tab.get('adres') in known for tab in tabs_in):
                raise ValueError(t('duplicate_refused'))
            if settings.get('kopya_baslik') == 'koru':
                tabs_in = [{**tab, 'baslik':known.get(tab.get('adres'),tab.get('baslik'))} for tab in tabs_in]
        folder = a.get('klasor')
        if not folder and tabs_in:
            for rule in settings.get('kurallar', []):
                domain = str(rule.get('alan', '')).lower()
                if domain and any((lambda host: host == domain or host.endswith('.' + domain))(
                        (urlsplit(t.get('adres', '')).hostname or '').lower()) for t in tabs_in):
                    folder = rule.get('klasor')
                    break
        imported = a.get('kaynak') in ('onetab-import', 'bookmarks', 'readingList')
        imported_at = (a.get('ice_aktarma') or now()) if imported else None
        if imported:
            try:
                datetime.fromisoformat(imported_at)
            except (TypeError, ValueError):
                raise ValueError(t('import_date_invalid')) from None
        fields = {'schema': 'raf/v1', 'id': ident, 'ad': name, 'olusturma': now(), 'guncelleme': now(),
                  'revizyon': 1, 'yazar': a.get('yazar', 'brave'), 'klasor': folder,
                  'yildiz': False, 'kilit': False, 'arsiv': False, 'gorev': None,
                  'hizli_liste': False, 'sekme_grubu': {'ad': None, 'renk': None, 'daraltilmis': False},
                  'etiketler': [], 'not': '', 'kaynak': a.get('kaynak', 'raf'), 'birlesen': [],
                  'geri_acma_gecmisi': [], 'sistem': a.get('sistem'),
                  'ad_kaynak': 'otomatik' if name.startswith('Pencere ') else 'kullanici',
                  'ozet': '', 'renk': None, 'onem': None, 'konu': None, 'bolum': None,
                  'durum': None, 'son_tarih': None, 'ai': None, 'ai_kilit': False,
                  'ai_notu': ''}
        if imported:
            fields['ice_aktarma'] = imported_at
        fields.update(a.get('alanlar', {}))
        fields.update(id=ident, schema='raf/v1', revizyon=1)
        slug = re.sub(r'[^a-z0-9]+', '-', name.lower()).strip('-')[:40] or 'grup'
        p = self.path(f'gruplar/{ident}--{slug}.md')
        tabs = [{**tab, 'eklendi': tab.get('eklendi') if 'eklendi' in tab else (None if imported else now()),
                 'ice_aktarma': tab.get('ice_aktarma') or imported_at,
                 'kaynak': tab.get('kaynak') or (a.get('kaynak') if imported else None),
                 **({'kaynak_sira': tab.get('kaynak_sira', a.get('kaynak_sira_baslangic', 0) + index),
                     'kaynak_sira_kaynak': tab.get('kaynak_sira_kaynak') or
                         ('onetab-' + imported_at[:10] if a.get('kaynak') == 'onetab-import'
                          else a.get('kaynak'))} if imported else {}),
                 'acilma_sayisi': tab.get('acilma_sayisi', 0),
                 'sistem': tab.get('sistem') or fields.get('sistem')}
                for index, tab in enumerate(tabs_in)]
        data = render(fields, tabs, a.get('ek_govde', ''))
        self.atomic(p, data)
        return self.summary(p)

    def sira_gocu(self, a):
        """Legacy, one-off migration: write original source positions (kaynak_sira) onto tabs.

        Input maps tab ids to {"sira": n}; it was used once to restore OneTab order for tabs
        imported before kaynak_sira existed. The source label must be given explicitly
        (the CLI derives it from the file name '<source>-sira.json')."""
        order = a.get('sira')
        if not isinstance(order, dict) or any(
                not isinstance(item, dict) or type(item.get('sira')) is not int or
                item['sira'] < 0 for item in order.values()):
            raise ValueError(t('order_file_invalid'))
        source = a.get('kaynak')
        if not isinstance(source, str) or not re.fullmatch(r'[a-zA-Z0-9_-]+', source):
            raise ValueError(t('order_source_invalid'))
        matches, revisions = {}, {}
        found = set()
        for p in self.files():
            doc = self.group_document(p)
            tabs = {tab.get('id') for tab in doc['sekmeler']}
            selected = {tid: order[tid]['sira'] for tid in tabs & order.keys()}
            if selected:
                gid = doc['alanlar']['id']
                matches[gid] = selected
                revisions[gid] = doc['alanlar']['revizyon']
                found.update(selected)
        missing = sorted(order.keys() - found)
        if not matches:
            return {'kuru': bool(a.get('kuru')), 'eslesen': 0, 'eslesmeyen': missing,
                    'degisen': 0}
        plan = {'islemler': [{'islem': 'kaynak_sirasi_gocu', 'gruplar': matches,
                             'kaynak': source, 'beklenen_revizyon': revisions}]}
        result = self.run({'islem': 'duzen', 'plan': plan, 'yazar': 'kullanici',
                           'kuru': bool(a.get('kuru'))})
        return {'kuru': bool(a.get('kuru')), 'eslesen': len(found),
                'eslesmeyen': missing, **result}

    def time_list(self, a):
        direction = a.get('sirala', 'yeni')
        if direction not in ('yeni', 'eski'):
            raise ValueError(t('sort_invalid'))
        page = a.get('sayfa', 0)
        if type(page) is not int or page < 0:
            raise ValueError(t('page_invalid'))
        filt = a.get('suzgec') or {}
        if not isinstance(filt, dict):
            raise ValueError(t('filter_invalid'))
        group_ids = filt.get('gruplar')
        if group_ids is not None and (not isinstance(group_ids, list) or
                                      any(not isinstance(x, str) for x in group_ids)):
            raise ValueError(t('group_filter_invalid'))
        allowed = set(group_ids) if group_ids is not None else None
        query = str(filt.get('sorgu') or '')
        case = bool(filt.get('buyuk_kucuk'))
        needle = query if case else query.casefold()
        site = str(filt.get('site') or '').lower().strip('. ')
        site_subdomains = bool(filt.get('alt_alanlar', False))
        rows = []
        for p in self.files():
            doc = self.group_document(p)
            fields = doc['alanlar']
            gid = fields['id']
            if allowed is not None and gid not in allowed:
                continue
            for position, tab in enumerate(doc['sekmeler']):
                if site:
                    hostname = (urlsplit(tab.get('adres') or '').hostname or '').lower()
                    if hostname != site and not (site_subdomains and hostname.endswith('.' + site)):
                        continue
                if filt.get('notlu') and not (fields.get('not') or tab.get('not')):
                    continue
                if needle:
                    values = (fields.get('ad'), fields.get('not'), fields.get('klasor'),
                              tab.get('baslik'), tab.get('adres'), tab.get('not'))
                    values = [str(value or '') if case else str(value or '').casefold()
                              for value in values]
                    if not any(re.search(r'(?<!\w)' + re.escape(needle) + r'(?!\w)', value)
                               if filt.get('tam_kelime') else needle in value for value in values):
                        continue
                stamp = effective_time(tab, fields)
                source_order = tab.get('kaynak_sira')
                source_order = 0 if tab.get('eklendi') else (
                    source_order if type(source_order) is int else 2**31)
                row = {'id': tab.get('id'), 'grup': gid, 'grup_adi': fields.get('ad'),
                       'klasor': fields.get('klasor'), 'grup_renk': fields.get('renk'),
                       'baslik': tab.get('baslik'), 'adres': tab.get('adres'),
                       'eklendi': tab.get('eklendi'),
                       'ice_aktarma': tab.get('ice_aktarma') or fields.get('ice_aktarma'),
                       'kaynak_sira': tab.get('kaynak_sira'),
                       'kaynak_sira_kaynak': tab.get('kaynak_sira_kaynak'),
                       'not': tab.get('not'), 'renk': tab.get('renk'),
                       'etiketler': tab.get('etiketler') or []}
                rows.append((stamp, source_order, gid, position, row))
        # Bir içe aktarma birkaç saniye sürebilir; aynı kaynaktaki tarihsiz sekmeler tek an sayılır,
        # yoksa saniye farkı kaynak sırasını ezer ve en eski içe aktarılanlar en üste çıkar.
        batch = {}
        for stamp, _, _, _, row in rows:
            if not row['eklendi'] and row['kaynak_sira_kaynak'] and type(row['kaynak_sira']) is int:
                key = row['kaynak_sira_kaynak']
                batch[key] = min(batch.get(key, stamp), stamp)
        rows = [(batch.get(row['kaynak_sira_kaynak'], stamp)
                 if not row['eklendi'] and type(row['kaynak_sira']) is int else stamp,
                 order, gid, position, row) for stamp, order, gid, position, row in rows]
        # Timestamps have one-second resolution, so ties are common (one save writes many tabs,
        # several windows are saved within a second). Ties are broken deterministically:
        # newer group first (group ids are time-ordered), then the tab's position in its file.
        # 'eski' is the exact reverse of 'yeni'. Sorting is stable, so sort by the least
        # significant key first.
        rows.sort(key=lambda item: item[3])
        rows.sort(key=lambda item: item[2], reverse=True)
        rows.sort(key=lambda item: (-item[0], item[1]))
        if direction == 'eski':
            rows.reverse()
        start = page * 200
        result = {'satirlar': [item[4] for item in rows[start:start + 200]],
                  'toplam': len(rows), 'sonraki_sayfa': page + 1 if start + 200 < len(rows) else None}
        if len(json.dumps(result, ensure_ascii=False).encode('utf-8')) > LIMIT:
            raise ValueError(t('time_page_too_large'))
        return result

    def operation_files(self, op, a):
        """Only files an operation can overwrite or remove need rollback bytes."""
        if op == 'degistir' or op == 'cope_tasi':
            return [self.group_path(a['id'])]
        if op in ('ayar_yaz',):
            return [self.path('ayarlar.md')]
        if op in ('son_kayit_yaz', 'son_kayit_sil'):
            return [self.undo_path]
        if op in ('klasor_degistir', 'klasor_sil'):
            return [self.path('klasorler/' + a['id'] + '.md')]
        if op == 'copu_geri_al':
            p = self.path(a['dosya'])
            return [p, p.with_suffix('.trash.json')]
        if op == 'copten_sekme_geri_al':
            p = self.path(a['dosya'])
            return [p, p.with_suffix('.trash.json')]
        if op == 'ayiklama_tut':
            source = self.group_path(a['grup'])
            doc = self.group_document(source)
            tab = next(t for t in doc['sekmeler'] if t['id'] == a['sekme'])
            return [source, self.group_path(tab['ayiklama_kaynak'])]
        if op in ('olustur', 'klasor_olustur', 'anlik_kaydet', 'son_kayit_sil'):
            return []
        # Bulk operations can touch several groups; leave autosave and trash out.
        return self.files()

    def is_noop(self, op, a):
        if op == 'bos_gruplari_temizle':
            return not any(not self.group_document(p)['sekmeler'] for p in self.files())
        if op == 'anlik_kaydet':
            return not any(w.get('sekmeler') for w in a.get('pencereler', []))
        if op == 'copu_bosalt':
            trash = self.path('trash')
            return not trash.exists() or not next(trash.rglob('*.md'), None)
        if op == 'copu_temizle':
            if self.settings().get('cop_saklama') != '30':
                return True
            trash = self.path('trash')
            cutoff = time.time() - 30 * 86400
            if not trash.exists():
                return True
            for p in trash.rglob('*.trash.json'):
                try:
                    timestamp = datetime.fromisoformat(json.loads(p.read_text(encoding='utf-8'))['cope_atildi']).timestamp()
                    if timestamp < cutoff:
                        return False
                except (OSError, ValueError, KeyError):
                    pass
            return True
        if op == 'kuralla_ayikla':
            return not self.cleanup_candidates()
        if op == 'ayar_yaz':
            return {**self.settings(), **a['ayarlar']} == self.settings()
        return False

    def has_today_backup(self):
        today = datetime.now().strftime('%Y-%m-%d')
        if self._today_backup == today:
            return True
        folder = self.path('yedek/' + today[:7])
        found = folder.exists() and next(folder.glob(today + '*.zip'), None) is not None
        if found:
            self._today_backup = today
        return found

    def statistics(self):
        if self._statistics_cache and time.monotonic() - self._statistics_cache[2] < 1:
            return self._statistics_cache[1]
        files = self.files()
        signature = tuple((p.name, p.stat().st_mtime_ns, p.stat().st_size) for p in files)
        if self._statistics_cache and self._statistics_cache[0] == signature:
            return self._statistics_cache[1]
        groups = [self.summary(p) for p in files if self.summary(p)['sekme_sayisi']]
        sites, opened_sites, addresses, folders = Counter(), Counter(), Counter(), Counter()
        saved_dates, opened_dates, most_opened, recent_opened, upcoming = [], [], [], [], []
        never_opened = stale90 = undated = this_week = reminders = 0
        current = time.time() * 1000
        folder_map = {item['id']: item for item in
                      (json.loads(p.read_text(encoding='utf-8')) for p in self.folder_files())}
        def folder_label(ident):
            if not ident:
                return t('no_folder')
            parts, seen = [], set()
            while ident and ident not in seen:
                seen.add(ident)
                item = folder_map.get(ident)
                if not item:
                    parts.append(ident)
                    break
                parts.append(item['ad'])
                ident = item.get('ust')
            return ' / '.join(reversed(parts))
        for p in files:
            group = self.summary(p)
            if not group['sekme_sayisi']:
                continue
            folders[folder_label(group.get('klasor'))] += 1
            if group.get('erteleme') and datetime.fromisoformat(group['erteleme']).timestamp() * 1000 > current:
                reminders += 1
                upcoming.append({'title': group['ad'], 'when': group['erteleme']})
            for tab in self.group_document(p)['sekmeler']:
                address = tab.get('adres') or ''
                addresses[address] += 1
                site = urlsplit(address).hostname or (t('local_file') if address.startswith('file:') else t('other_site'))
                sites[site] += 1
                opened_sites[site] += int(tab.get('acilma_sayisi') or 0)
                try:
                    added = datetime.fromisoformat(tab['eklendi']).timestamp() * 1000 if tab.get('eklendi') else None
                except ValueError:
                    added = None
                if added:
                    saved_dates.append(added)
                    this_week += added >= current - 7 * 86400000
                else:
                    undated += 1
                try:
                    opened = datetime.fromisoformat(tab['son_acilis']).timestamp() * 1000 if tab.get('son_acilis') else None
                except ValueError:
                    opened = None
                if opened:
                    opened_dates.append(opened)
                    stale90 += opened < current - 90 * 86400000
                    recent_opened.append(tab)
                else:
                    never_opened += 1
                if tab.get('acilma_sayisi'):
                    most_opened.append(tab)
                if tab.get('erteleme'):
                    try:
                        if datetime.fromisoformat(tab['erteleme']).timestamp() * 1000 > current:
                            reminders += 1
                            upcoming.append({'title': tab.get('baslik') or address, 'when': tab['erteleme']})
                    except ValueError:
                        pass
        descending = lambda counter: sorted(counter.items(), key=lambda row: (-row[1], row[0]))
        result = {'groups': len(groups), 'tabs': sum(g['sekme_sayisi'] for g in groups),
                  'siteCount': len(sites), 'duplicateAddresses': sum(n > 1 for n in addresses.values()),
                  'neverOpened': never_opened, 'stale90': stale90, 'undated': undated,
                  'thisWeek': this_week, 'reminders': reminders,
                  'upcoming': sorted(upcoming, key=lambda x: x['when'])[:5],
                  'sites': descending(sites), 'openedSites': descending(opened_sites),
                  'folders': descending(folders),
                  'folderIds': {folder_label(g.get('klasor')): g.get('klasor') for g in groups},
                  'mostOpened': sorted(most_opened, key=lambda t: -int(t.get('acilma_sayisi') or 0))[:10],
                  'recentOpened': sorted(recent_opened, key=lambda t: t.get('son_acilis') or '', reverse=True)[:5],
                  'savedDates': saved_dates, 'openedDates': opened_dates,
                  'starred': sum(bool(g['yildiz']) for g in groups),
                  'tasks': sum(bool(g['gorev']) for g in groups),
                  'archived': sum(bool(g['arsiv']) for g in groups)}
        self._statistics_cache = (signature, result, time.monotonic())
        return result

    def run(self, a):
        with mesajlar.language((a.get('_dil') if isinstance(a, dict) else None) or self.language):
            return self._dispatch(a)

    def _dispatch(self, a):
        op = a.get('islem')
        if op == 'sira_gocu':
            return self.sira_gocu(a)
        if op == 'duzen' and a.get('kuru'):
            return self._run(a)
        if op == 'duzen' and self.settings().get('ai_modu') == 'onayli' and (
                a.get('yazar') != 'kullanici' and not a.get('onayla')):
            with self.lock():
                return self._run(a)
        if op in {'olustur','degistir','cope_tasi','copu_bosalt','copu_geri_al','copu_temizle',
                              'onetab_aktar','anlik_kaydet','cakisma_coz','ayar_yaz',
                              'klasor_olustur','klasor_degistir','klasor_sil','birlestir',
                              'son_kayit_yaz','son_kayit_sil','duzen','duzen_geri_al',
                              'yedek','yedekten_don','ayiklama_tut','kuralla_ayikla',
                              'oneri_kabul','oneri_ret','bos_gruplari_temizle',
                              'copten_sekme_geri_al'}:
            with self.lock():
                if op == 'yedek':
                    return self.backup(a.get('neden', 'elle'))
                if op == 'yedekten_don':
                    result = self.restore_backup(a['dosya'])
                    self.rebuild_index()
                    self.record_count()
                    return result
                if op == 'duzen':
                    preview = self._run({**a, 'kuru': True})
                    if not preview['degisecek_gruplar']:
                        return {'islemler': preview['islemler'], 'degisen': 0}
                if self.is_noop(op, a):
                    if op == 'anlik_kaydet': return {'kaydedildi': False}
                    if op in ('copu_bosalt', 'copu_temizle'): return {'silinen': 0}
                    if op == 'kuralla_ayikla': return {'islemler': [], 'degisen': 0}
                    if op == 'ayar_yaz': return self.settings()
                    if op == 'bos_gruplari_temizle': return {'silinen': 0}
                critical = op in {'onetab_aktar', 'birlestir', 'copu_bosalt', 'cakisma_coz',
                                  'duzen', 'duzen_geri_al', 'kuralla_ayikla', 'oneri_kabul',
                                  'bos_gruplari_temizle', 'copten_sekme_geri_al'}
                if op == 'cope_tasi' and a.get('toplu'):
                    critical = True
                if critical or not self.has_today_backup():
                    self.backup(op if critical else 'gunluk')
                    self._today_backup = datetime.now().strftime('%Y-%m-%d')
                before_paths = set(self.files())
                snapshot = {p: p.read_bytes() for p in self.operation_files(op, a) if p.exists()}
                before = self.tab_count()
                expected_trash = 0
                if op == 'cope_tasi':
                    expected_trash = len(parse(self.group_path(a['id']).read_text(
                        encoding='utf-8'))['sekmeler'])
                result = self._run(a)
                # The file list is cached by the folder's mtime, which on Windows (NTFS) does not
                # always change in the same tick when a file is moved out. This process just wrote,
                # so drop the cache instead of trusting the timestamp.
                self._file_list_cache = None
                after = self.tab_count()
                allowed = 0
                if op == 'cope_tasi':
                    allowed = expected_trash
                elif op == 'degistir':
                    allowed = int(a.get('izinli_azalma', 0))
                elif op == 'copu_bosalt':
                    allowed = before
                elif op == 'bos_gruplari_temizle':
                    allowed = 0
                if before - after > allowed:
                    for p in set(self.files()) - before_paths:
                        p.unlink(missing_ok=True)
                    for p, content in snapshot.items():
                        p.parent.mkdir(parents=True, exist_ok=True)
                        p.write_bytes(content)
                    raise ValueError(t('tab_count_dropped'))
                if before != after:
                    self.record_count()
                if self._count_cache_dirty:
                    self.write_json(self.path('yedek/sayim-onbellek.json'), self._count_cache)
                    self._count_cache_dirty = False
                if op in {'olustur', 'degistir', 'cope_tasi', 'copu_geri_al', 'onetab_aktar',
                          'birlestir', 'duzen', 'duzen_geri_al', 'cakisma_coz',
                          'kuralla_ayikla', 'ayiklama_tut', 'oneri_kabul',
                          'bos_gruplari_temizle', 'copten_sekme_geri_al',
                          'klasor_olustur', 'klasor_degistir', 'klasor_sil'}:
                    self._statistics_cache = None
                    self.rebuild_index()
                    current = {p.relative_to(self.root).as_posix():
                               [p.stat().st_mtime_ns, p.stat().st_size] for p in self.files()}
                    self.write_json(self.signature_path, current)
                return result
        return self._run(a)

    def _run(self, a):
        op = a.get('islem')
        if op == 'zaman_listesi':
            return self.time_list(a)
        if op == 'bos_gruplari_temizle':
            candidates = [p for p in self.files() if not self.group_document(p)['sekmeler']]
            for p in candidates:
                p.unlink()
            log = self.path('yedek/bos-grup-temizleme.jsonl')
            log.parent.mkdir(parents=True, exist_ok=True)
            with log.open('a', encoding='utf-8') as stream:
                stream.write(json.dumps({'tarih': now(), 'silinen': len(candidates),
                    'kimlikler': [p.stem.split('--')[0] for p in candidates]}, ensure_ascii=False) + '\n')
            return {'silinen': len(candidates)}
        if op == 'baslangic':
            groups = [self.summary(p) for p in self.files()]
            trash = self.path('trash')
            backup_dir = self.path('yedek')
            backups = sorted(backup_dir.glob('*/*.zip'), reverse=True) if backup_dir.exists() else []
            counter = self.path('yedek/sayac.json')
            result = {'ayarlar': self.settings(),
                      'klasorler': self._run({'islem': 'klasor_listele'})['klasorler'],
                      'gruplar': groups,
                      'cakismalar': self._run({'islem': 'cakismalar'})['dosyalar'],
                      'toplam': len(groups),
                      'cop_toplam': sum(1 for _ in trash.rglob('*.md')) if trash.exists() else 0,
                      'son_yedek': datetime.fromtimestamp(backups[0].stat().st_mtime).astimezone().isoformat() if backups else None,
                      'sayac': json.loads(counter.read_text(encoding='utf-8')) if counter.exists() else []}
            if len(json.dumps(result, ensure_ascii=False).encode('utf-8')) > LIMIT:
                raise ValueError(t('startup_too_large'))
            return result
        if op == 'istatistik':
            return self.statistics()
        if op == 'oku_coklu':
            ids = a.get('idler', [])
            if not isinstance(ids, list) or len(ids) > 30:
                raise ValueError(t('read_max_30'))
            docs = {}
            for ident in ids:
                p = self.group_path(ident)
                doc = self.group_document(p)
                docs[ident] = {'alanlar': doc['alanlar'], 'sekmeler': doc['sekmeler'],
                               'ozet': self.summary(p)['ozet']}
            if len(json.dumps(docs, ensure_ascii=False).encode('utf-8')) > LIMIT:
                raise ValueError(t('batch_too_large'))
            return {'belgeler': docs}
        if op == 'durum':
            return {'host': HOST, 'veri_koku': str(self.root), 'eklenti_kimligi': self.extension_id,
                    'platform': 'windows' if sys.platform.startswith('win') else 'linux'}
        if op == 'ayar_oku':
            return self.settings()
        if op == 'yedek_listele':
            return {'yedekler': self.backup_list(), 'toplam_boyut': sum(
                item['boyut'] for item in self.backup_list())}
        if op == 'yedek_durum':
            counter = self.path('yedek/sayac.json')
            entries = json.loads(counter.read_text(encoding='utf-8')) if counter.exists() else []
            backups = self.backup_list()
            return {'son_yedek': backups[0]['tarih'] if backups else None,
                    'sayac': entries[-2000:], 'toplam_boyut': sum(x['boyut'] for x in backups)}
        if op == 'oneri_listele':
            folder = self.path('oneriler')
            paths = sorted(folder.rglob('*.json'), reverse=True) if folder.exists() else []
            return {'oneriler': [{'dosya': p.relative_to(self.root).as_posix(),
                                 **json.loads(p.read_text(encoding='utf-8'))} for p in paths]}
        if op in ('oneri_kabul', 'oneri_ret'):
            relative = a['dosya']
            if not relative.startswith('oneriler/') or not relative.endswith('.json'):
                raise ValueError(t('suggestion_path_invalid'))
            p = self.path(relative)
            if op == 'oneri_ret':
                p.unlink()
                return {'reddedildi': relative}
            item = json.loads(p.read_text(encoding='utf-8'))
            result = self._run({'islem': 'duzen', 'plan': item['plan'],
                                'yazar': item['yazar'], 'onayla': True})
            p.unlink()
            return result
        if op == 'ayiklama_onizle':
            candidates = self.cleanup_candidates()
            return {'adaylar': candidates, 'bos_sayfa': sum(x['neden'] == 'bos_sayfa' for x in candidates),
                    'kopya': sum(x['neden'] == 'kopya' for x in candidates)}
        if op == 'kuralla_ayikla':
            return self._run({'islem': 'duzen', 'plan': {'islemler': [
                {'islem': 'ayiklamaya_aday', **item} for item in self.cleanup_candidates()]},
                'yazar': 'raf-kurallar'})
        if op == 'duzen' or op == 'duzen_geri_al':
            try:
                from . import duzen
            except ImportError:
                import duzen
            return duzen.apply_plan(self, a) if op == 'duzen' else duzen.undo_plan(self, a['gunluk'])
        if op == 'duzen_gunlukleri':
            folder = self.path('duzen-gunlugu')
            entries = []
            for p in sorted(folder.rglob('*.json'), reverse=True) if folder.exists() else []:
                item = json.loads(p.read_text(encoding='utf-8'))
                entries.append({'dosya': p.relative_to(self.root).as_posix(),
                                'yazar': item['yazar'], 'islemler': item['islemler'],
                                'geri_alindi': item.get('geri_alindi')})
            return {'gunlukler': entries}
        if op == 'ayiklama_tut':
            source = self.group_path(a['grup'])
            doc = parse(source.read_text(encoding='utf-8'))
            if doc['alanlar'].get('ozel') != 'ayiklama':
                raise ValueError(t('not_cleanup_group'))
            tab = next(t for t in doc['sekmeler'] if t['id'] == a['sekme'])
            target = self.group_path(tab['ayiklama_kaynak'])
            target_doc = parse(target.read_text(encoding='utf-8'))
            tab['ayiklama_red'] = True
            tab.pop('ayiklama_nedeni', None)
            tab.pop('ayiklama_kaynak', None)
            target_doc['sekmeler'].append(tab)
            doc['sekmeler'].remove(tab)
            source_old, target_old = source.read_bytes(), target.read_bytes()
            try:
                for item in (doc, target_doc):
                    item['alanlar']['revizyon'] += 1
                    item['alanlar']['guncelleme'] = now()
                self.atomic(target, render(target_doc['alanlar'], target_doc['sekmeler']))
                self.atomic(source, render(doc['alanlar'], doc['sekmeler']))
            except Exception:
                source.write_bytes(source_old)
                target.write_bytes(target_old)
                raise
            return {'tutuldu': a['sekme']}
        if op == 'son_kayit_yaz':
            groups=a.get('gruplar',[])
            if not isinstance(groups,list) or any(not isinstance(g,dict) or not g.get('id') or not g.get('ozet') for g in groups):
                raise ValueError(t('last_save_invalid'))
            self.write_json(self.undo_path,{'gruplar':groups})
            return {'grup_sayisi':len(groups)}
        if op == 'son_kayit_oku':
            if not self.undo_path.exists():return {'gruplar':[]}
            return json.loads(self.undo_path.read_text(encoding='utf-8'))
        if op == 'son_kayit_sil':
            self.undo_path.unlink(missing_ok=True)
            return {'silindi':True}
        if op == 'ayar_yaz':
            value = a['ayarlar']
            if not isinstance(value, dict): raise ValueError(t('setting_invalid'))
            value = {**self.settings(), **value}
            self.write_json(self.path('ayarlar.md'), value)
            return value
        if op == 'klasor_listele':
            return {'klasorler': [json.loads(p.read_text(encoding='utf-8')) for p in self.folder_files()]}
        if op == 'klasor_olustur':
            ident = uid()
            parent = a.get('ust')
            if parent and (not re.fullmatch(r'[0-9A-HJKMNP-TV-Z]{26}', parent)
                           or not self.path(f'klasorler/{parent}.md').exists()):
                raise ValueError(t('parent_folder_missing'))
            item = {'id': ident, 'ad': str(a['ad']), 'ust': a.get('ust'), 'sira': int(a.get('sira', 0)), 'sabit': False}
            self.write_json(self.path(f'klasorler/{ident}.md'), item)
            return item
        if op in ('klasor_degistir', 'klasor_sil'):
            ident = a['id']
            if not re.fullmatch(r'[0-9A-HJKMNP-TV-Z]{26}', ident): raise ValueError(t('folder_invalid'))
            p = self.path(f'klasorler/{ident}.md')
            item = json.loads(p.read_text(encoding='utf-8'))
            if op == 'klasor_sil':
                if any(g.get('klasor') == ident for g in (self.summary(x) for x in self.files())) or any(
                        json.loads(x.read_text(encoding='utf-8')).get('ust') == ident for x in self.folder_files()):
                    raise ValueError(t('folder_not_empty'))
                p.unlink(); return {'silindi': ident}
            item.update({k: a[k] for k in ('ad', 'ust', 'sira', 'sabit') if k in a})
            parent = item.get('ust')
            visited = {ident}
            while parent:
                if parent in visited: raise ValueError(t('folder_cycle'))
                visited.add(parent)
                parent_file = self.path(f'klasorler/{parent}.md')
                if not parent_file.exists(): raise ValueError(t('parent_folder_missing'))
                parent = json.loads(parent_file.read_text(encoding='utf-8')).get('ust')
            self.write_json(p, item)
            return item
        if op == 'olustur':
            return self.create(a)
        if op == 'birlestir':
            ids = a.get('kimlikler', [])
            if len(set(ids)) < 2: raise ValueError(t('merge_needs_two'))
            originals = [(self.group_path(ident), self._run({'islem':'oku','id':ident})) for ident in ids]
            if any(doc['alanlar'].get('kilit') for _, doc in originals): raise ValueError(t('merge_locked'))
            tabs = [tab for _, doc in originals for tab in doc['sekmeler']]
            created = self.create({'ad':a.get('ad') or originals[0][1]['alanlar']['ad'],
                                   'sekmeler':tabs, 'alanlar':{'birlesen':ids}, 'kopya_atla':True})
            moved = []
            try:
                for p, doc in originals:
                    result = self._run({'islem':'cope_tasi','id':doc['alanlar']['id'],'beklenen_ozet':doc['ozet']})
                    moved.append((p,self.path(result['dosya'])))
            except Exception:
                for p, trash in moved: os.replace(trash,p)
                self.group_path(created['id']).unlink(missing_ok=True)
                raise
            return created
        if op == 'listele':
            page = max(0, int(a.get('sayfa', 0)))
            size = min(100, max(1, int(a.get('boyut', 30))))
            fs = self.files()
            items = [self.summary(p) for p in fs[page * size:(page + 1) * size]]
            while len(json.dumps(items, ensure_ascii=False).encode()) > LIMIT and items:
                items.pop()
            return {'gruplar': items, 'sonraki_sayfa': page + 1 if (page * size + len(items)) < len(fs) else None,
                    'toplam': len(fs)}
        if op == 'oku':
            p = self.group_path(a['id'])
            doc = self.group_document(p, full=True)
            data = doc['metin']
            if len(data.encode()) > LIMIT:
                raise ValueError(t('group_too_large'))
            return {'metin': data, **doc}
        if op == 'ara':
            query = str(a.get('sorgu', ''))
            if not a.get('buyuk_kucuk'): query = query.casefold()
            hits = []
            for p in self.files():
                doc = self.group_document(p)
                f = doc['alanlar']
                if a.get('yildiz') and not f.get('yildiz'): continue
                if a.get('notlu') and not (f.get('not') or any(t.get('not') for t in doc['sekmeler'])): continue
                if a.get('gorev') and not f.get('gorev'): continue
                if a.get('arsiv') and not f.get('arsiv'): continue
                if a.get('adli') and (not f.get('ad') or f.get('ad_kaynak') == 'otomatik'
                                      or f['ad'].startswith(('Pencere ', 'Sekmeler '))): continue
                if a.get('klasor') and f.get('klasor') != a['klasor']: continue
                if a.get('baslangic') and (f.get('olusturma') or '')[:10] < a['baslangic']: continue
                if a.get('bitis') and (f.get('olusturma') or '')[:10] > a['bitis']: continue
                search = [f.get('ad'), f.get('not'), f.get('klasor')]
                search += [x for tab in doc['sekmeler'] for x in (tab['baslik'], tab['adres'], tab.get('not'))]
                if not a.get('buyuk_kucuk'): search = [str(v or '').casefold() for v in search]
                if any((re.search(r'(?<!\w)' + re.escape(query) + r'(?!\w)', str(v or '')) if a.get('tam_kelime') else query in str(v or '')) for v in search):
                    hits.append(f['id'])
            return {'kimlikler': hits[:500], 'sinir': len(hits) > 500}
        if op == 'degistir':
            p = self.group_path(a['id'])
            old = p.read_text(encoding='utf-8')
            doc = parse(old)
            if doc['alanlar']['revizyon'] != a.get('beklenen_revizyon') or digest(old) != a.get('beklenen_ozet'):
                raise ValueError(t('revision_conflict'))
            fields = doc['alanlar']
            if any(k in a.get('alanlar', {}) for k in ('id', 'schema', 'revizyon')):
                raise ValueError(t('fixed_field'))
            fields.update(a.get('alanlar', {}))
            if 'ad' in a.get('alanlar', {}) and 'ad_kaynak' not in a['alanlar']:
                fields['ad_kaynak'] = 'kullanici'
            fields['revizyon'] += 1
            fields['guncelleme'] = now()
            fields['yazar'] = a.get('yazar', 'brave')
            updates = dict(a.get('alanlar', {}), revizyon=fields['revizyon'],
                           guncelleme=fields['guncelleme'], yazar=fields['yazar'])
            tabs = a.get('sekmeler')
            if tabs is None:
                body = doc['govde']
                for tab in doc['sekmeler']:
                    if not tab['id']:
                        body = body.replace(tab['raw'], tab['raw'] + f' <!-- id={uid()} -->', 1)
                data = update_header(old, updates) + body
            else:
                extra = a.get('ek_govde')
                if extra is None:
                    extra = '\n'.join(line for line in doc['govde'].splitlines()
                                      if line.strip() and not line.startswith('# ')
                                      and not LINK.match(line) and not line.startswith('  - meta: '))
                rendered = render(fields, tabs, extra)
                data = update_header(old, updates) + rendered.split('\n---\n', 1)[1]
                if len(tabs) < len(doc['sekmeler']):
                    trash = self.path('trash/' + datetime.now().strftime('%Y-%m') + '/' + p.stem + '--onceki-' + uid() + '.md')
                    self.atomic(trash, old)
                    self.write_json(trash.with_suffix('.trash.json'), {'cope_atildi': now()})
            self.atomic(p, data)
            return self.summary(p)
        if op == 'cope_tasi':
            p = self.group_path(a['id'])
            if a.get('beklenen_ozet') and digest(p.read_text(encoding='utf-8')) != a['beklenen_ozet']:
                raise ValueError(t('revision_conflict'))
            destination = self.path('trash/' + datetime.now().strftime('%Y-%m') + '/' + p.name)
            destination.parent.mkdir(parents=True, exist_ok=True)
            if destination.exists():
                destination = destination.with_name(destination.stem + '-' + uid() + '.md')
            os.replace(p, destination)
            self._file_list_cache = None
            self.write_json(destination.with_suffix('.trash.json'), {'cope_atildi': now()})
            return {'dosya': destination.relative_to(self.root).as_posix()}
        if op == 'copu_temizle':
            if self.settings().get('cop_saklama') != '30':
                return {'silinen': 0}
            cutoff = datetime.now(timezone.utc).timestamp() - 30 * 86400
            trash = self.path('trash')
            deleted = 0
            for p in trash.rglob('*.md') if trash.exists() else []:
                marker = p.with_suffix('.trash.json')
                try:
                    timestamp = datetime.fromisoformat(json.loads(marker.read_text(encoding='utf-8'))['cope_atildi']).timestamp()
                except (OSError, ValueError, KeyError):
                    continue
                if timestamp < cutoff:
                    p.unlink(); marker.unlink(missing_ok=True); deleted += 1
            return {'silinen': deleted}
        if op == 'copu_bosalt':
            n = 0
            trash = self.path('trash')
            if trash.exists():
                for p in trash.rglob('*.md'):
                    p.unlink(); p.with_suffix('.trash.json').unlink(missing_ok=True); n += 1
            return {'silinen': n}
        if op == 'copu_listele':
            trash = self.path('trash')
            files = sorted(trash.rglob('*.md'),
                key=lambda p: self.summary(p).get('cope_atildi') or '', reverse=True) if trash.exists() else []
            query = str(a.get('sorgu') or '').casefold()
            if query:
                files = [p for p in files if query in str(self.summary(p).get('ad') or '').casefold()
                         or any(query in str(t.get('baslik') or '').casefold()
                                or query in str(t.get('adres') or '').casefold()
                                for t in self.group_document(p)['sekmeler'])]
            page = int(a.get('sayfa') or 0)
            if page < 0:
                raise ValueError(t('page_invalid'))
            return {'gruplar':[self.summary(p) for p in files[page*100:(page+1)*100]],
                    'toplam':len(files), 'sonraki_sayfa':page+1 if (page+1)*100<len(files) else None}
        if op == 'copu_oku':
            relative = a['dosya']
            if not relative.startswith('trash/') or not relative.endswith('.md'):
                raise ValueError(t('trash_path_invalid'))
            doc = self.group_document(self.path(relative))
            return {'sekmeler': [{'id': t.get('id'), 'baslik': t.get('baslik'),
                    'adres': t.get('adres')} for t in doc['sekmeler']]}
        if op == 'copten_sekme_geri_al':
            relative = a['dosya']
            if not relative.startswith('trash/') or not relative.endswith('.md'):
                raise ValueError(t('trash_path_invalid'))
            p = self.path(relative)
            doc = self.group_document(p)
            picked = next((t for t in doc['sekmeler'] if t.get('id') == a['sekme']), None)
            if picked is None:
                raise ValueError(t('tab_not_found'))
            fields = {k:v for k,v in doc['alanlar'].items() if k not in ('id','schema','revizyon')}
            created = self.create({'ad': fields.get('ad', t('name_recovered_tab')),
                'alanlar': fields, 'sekmeler': [picked], 'kopya_atla': True})
            remaining = [t for t in doc['sekmeler'] if t.get('id') != a['sekme']]
            if remaining:
                extra = '\n'.join(line for line in doc['govde'].splitlines()
                    if not LINK.match(line) and not line.startswith('  - meta:')
                    and line != '# ' + str(doc['alanlar'].get('ad', 'Grup'))).strip()
                self.atomic(p, render(doc['alanlar'], remaining, extra))
            else:
                p.unlink()
                p.with_suffix('.trash.json').unlink(missing_ok=True)
            return created
        if op == 'copu_geri_al':
            relative = a['dosya']
            if not relative.startswith('trash/') or not relative.endswith('.md'):
                raise ValueError(t('trash_path_invalid'))
            p = self.path(relative)
            doc = parse(p.read_text(encoding='utf-8'))
            fields = {k:v for k,v in doc['alanlar'].items() if k not in ('id','schema','revizyon')}
            created = self.create({'ad':fields.get('ad',t('name_recovered_group')),'alanlar':fields,
                                   'sekmeler':doc['sekmeler'],'kopya_atla':True})
            p.unlink()
            p.with_suffix('.trash.json').unlink(missing_ok=True)
            return created
        if op == 'onetab_onizle' or op == 'onetab_aktar':
            parsed = import_onetab(a['metin'])
            if op == 'onetab_onizle':
                return {k: v for k, v in parsed.items() if k != 'gruplar'}
            created = []
            folder_id = None
            imported_at = now()
            try:
                folder = t('name_onetab_folder', date=datetime.now().strftime('%Y-%m-%d'))
                folder_id = self._run({'islem':'klasor_olustur','ad':folder})['id']
                for i, tabs in enumerate(parsed['gruplar'], 1):
                    result = self.create({'ad': t('name_onetab_group', n=i), 'kaynak': 'onetab-import',
                                          'klasor': folder_id, 'sekmeler': tabs,
                                          'ice_aktarma': imported_at})
                    created.append(self.group_path(result['id']))
            except Exception:
                for p in created:
                    p.unlink(missing_ok=True)
                if folder_id:
                    self.path(f'klasorler/{folder_id}.md').unlink(missing_ok=True)
                raise
            return {'grup_sayisi': len(created), 'sekme_sayisi': parsed['sekme_sayisi']}
        if op == 'anlik_kaydet':
            windows = a.get('pencereler', [])
            tabs = [tab for window in windows for tab in window.get('sekmeler', [])]
            if not tabs:
                return {'kaydedildi': False}
            ident = uid()
            fields = {'schema':'raf/v1', 'id':ident, 'ad':t('name_autosave', time=now()),
                      'olusturma':now(), 'guncelleme':now(), 'revizyon':1,
                      'yazar':'brave-autosave', 'kaynak':'raf',
                      'pencere_sayisi':len(windows), 'pencereler': [len(w.get('sekmeler', [])) for w in windows]}
            p = self.path('autosave/'+datetime.now().strftime('%Y-%m')+'/'+ident+'.md')
            self.atomic(p,render(fields,tabs))
            all_snapshots = sorted(self.path('autosave').rglob('*.md'), key=lambda x:x.stat().st_mtime, reverse=True)
            settings = self.settings()
            cutoff = time.time() - int(settings['anlik_gun']) * 86400
            for old in all_snapshots:
                if old not in all_snapshots[:int(settings['anlik_sayi'])] or old.stat().st_mtime < cutoff:
                    old.unlink()
            return {'kaydedildi':True, 'dosya':p.relative_to(self.root).as_posix(), 'sekme_sayisi':len(tabs)}
        if op == 'anlik_listele':
            directory = self.path('autosave')
            files = sorted(directory.rglob('*.md'), reverse=True) if directory.exists() else []
            return {'kayitlar':[self.summary(p) for p in files[:50]]}
        if op == 'anlik_oku':
            relative = a['dosya']
            if not relative.startswith('autosave/') or not relative.endswith('.md'):
                raise ValueError(t('snapshot_path_invalid'))
            p = self.path(relative)
            data = p.read_text(encoding='utf-8')
            return {'metin':data, **parse(data)}
        if op == 'cakismalar':
            return {'dosyalar': [p.relative_to(self.root).as_posix() for p in self.root.rglob('*')
                                 if p.is_file() and '.sync-conflict-' in p.name] if self.root.exists() else []}
        if op == 'cakisma_oku' or op == 'cakisma_coz':
            relative = a['dosya']
            if '.sync-conflict-' not in relative or not relative.startswith('gruplar/'):
                raise ValueError(t('conflict_path_invalid'))
            conflict = self.path(relative)
            original = conflict.with_name(conflict.name.split('.sync-conflict-', 1)[0] + '.md')
            if not GROUP.fullmatch(original.name) or not original.exists():
                raise ValueError(t('conflict_original_missing'))
            left = original.read_text(encoding='utf-8')
            right = conflict.read_text(encoding='utf-8')
            ldoc, rdoc = parse(left), parse(right)
            if op == 'cakisma_oku':
                return {'sol':left, 'sag':right, 'sol_ozet':digest(left), 'sag_ozet':digest(right)}
            if digest(left) != a.get('sol_ozet') or digest(right) != a.get('sag_ozet'):
                raise ValueError(t('conflict_changed'))
            choice = a.get('secim')
            if choice == 'sag':
                self.atomic(original, right)
            elif choice == 'ikisi':
                self.create({'ad':t('name_conflict_suffix', name=rdoc['alanlar'].get('ad', t('name_conflict_copy'))),
                             'sekmeler':rdoc['sekmeler'], 'kopya_atla':True, 'alanlar':{k:v for k,v in rdoc['alanlar'].items()
                                                                      if k not in ('id','schema','revizyon')}})
            elif choice == 'birlestir':
                tabs = list(ldoc['sekmeler'])
                known = {t['id'] for t in tabs if t['id']}
                for tab in rdoc['sekmeler']:
                    if not tab['id'] or tab['id'] not in known:
                        tabs.append(tab)
                fields = ldoc['alanlar']
                fields['revizyon'] = max(fields['revizyon'], rdoc['alanlar'].get('revizyon', 1)) + 1
                fields['guncelleme'] = now()
                self.atomic(original, render(fields, tabs))
            elif choice != 'sol':
                raise ValueError(t('conflict_choice_invalid'))
            quarantine = self.path('conflicts/' + conflict.name)
            quarantine.parent.mkdir(parents=True, exist_ok=True)
            if quarantine.exists(): quarantine = quarantine.with_name(quarantine.stem + '-' + uid() + '.md')
            os.replace(conflict, quarantine)
            return {'secim':choice, 'dosya':original.relative_to(self.root).as_posix(),
                    'karantina':quarantine.relative_to(self.root).as_posix()}
        if op == 'degisenler':
            changes = []
            current = {}
            for p in self.files():
                relative = p.relative_to(self.root).as_posix()
                current[relative] = (p.stat().st_mtime_ns, p.stat().st_size)
                previous = a.get('imza', {k: list(v) for k, v in self.changes.items()})
                if previous.get(relative) != list(current[relative]):
                    changes.append(relative)
            previous = a.get('imza', self.changes)
            changes += [p for p in previous if p not in current]
            self.changes = current
            return {'dosyalar': changes, 'imza': {k: list(v) for k, v in current.items()},
                    'cakismalar': self.run({'islem': 'cakismalar'})['dosyalar']}
        if op == 'doktor':
            self.root.mkdir(parents=True, exist_ok=True)
            p = self.path('.raf-doktor-' + uid())
            p.write_text('test', encoding='utf-8')
            read_ok = p.read_text(encoding='utf-8') == 'test'
            p.unlink()
            broken = []
            for file in self.files():
                try:
                    parse(file.read_text(encoding='utf-8'))
                except Exception as e:
                    broken.append({'dosya': file.name, 'hata': str(e)})
            def manifest_matches(path, key, allowed):
                try:
                    manifest = json.loads(Path(path).read_text(encoding='utf-8'))
                except (OSError, ValueError, TypeError):
                    return False
                return manifest.get('name') == HOST and allowed in manifest.get(key, [])
            manifest_ok = bool(self.manifest_path) and manifest_matches(
                self.manifest_path, 'allowed_origins', 'chrome-extension://' + self.extension_id + '/')
            firefox_ok = bool(self.firefox_manifest_path) and manifest_matches(
                self.firefox_manifest_path, 'allowed_extensions', self.firefox_id)
            host_locations = {}
            if os.name == 'nt':
                import winreg
                for browser, key in REGISTRY_KEYS:
                    try:
                        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, key + '\\' + HOST) as handle:
                            host_locations[browser] = winreg.QueryValueEx(handle, None)[0]
                    except OSError:
                        host_locations[browser] = None
            else:
                for browser, folder in MANIFEST_DIRS:
                    path = Path.home() / folder / (HOST + '.json')
                    host_locations[browser] = str(path) if path.exists() else None
            return {'yaz_oku_sil': read_ok, 'veri_koku': str(self.root),
                    'eklenti_kimligi': self.extension_id, 'manifest_yolu': self.manifest_path,
                    'manifest_uyumlu': manifest_ok, 'firefox_manifest_yolu': self.firefox_manifest_path,
                    'firefox_manifest_uyumlu': firefox_ok, 'host_kayitlari': host_locations,
                    'cakismalar': self.run({'islem': 'cakismalar'})['dosyalar'],
                    'bozuklar': broken}
        raise ValueError(t('unknown_operation'))


def receive(stream):
    head = stream.read(4)
    if not head:
        return None
    if len(head) != 4:
        raise EOFError(t('frame_incomplete'))
    size = struct.unpack('<I', head)[0]
    if size > 16_000_000:
        raise ValueError(t('message_too_large'))
    return json.loads(stream.read(size).decode('utf-8'))


def send(stream, obj):
    data = json.dumps(obj, ensure_ascii=False).encode('utf-8')
    if len(data) > 1_000_000:
        error = {'ok': False, 'hata': t('response_too_large')}
        if '_raf_id' in obj:
            error['_raf_id'] = obj['_raf_id']
        data = json.dumps(error).encode()
    stream.write(struct.pack('<I', len(data)) + data)
    stream.flush()


def command_line(argv):
    """Drop the arguments a browser adds when it starts the host.

    Chromium passes the caller origin (chrome-extension://<id>/) and, on Windows,
    --parent-window=<handle>. Firefox/LibreWolf pass the absolute path of the host
    manifest (<HOST>*.json) and the add-on id (name@domain)."""
    kept = []
    for value in argv:
        if value.startswith(('chrome-extension://', '--parent-window=')):
            continue
        if value.endswith('.json') and re.split(r'[\\/]', value)[-1].startswith(HOST):
            continue
        if re.fullmatch(r'[\w.+-]+@[\w.-]+', value):
            continue
        kept.append(value)
    return kept


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--config', default=str((Path(os.environ.get('LOCALAPPDATA', '')) / 'Raf' / 'ayar.json') if os.name == 'nt' else (Path.home() / '.local/share/raf/ayar.json')))
    parser.add_argument('--doktor', action='store_true')
    parser.add_argument('komut', nargs='?')
    parser.add_argument('hedef', nargs='?')
    parser.add_argument('--plan')
    parser.add_argument('--dosya')
    parser.add_argument('--kuru', action='store_true')
    parser.add_argument('--yazar', default='ai')
    parser.add_argument('--neden', default='elle')
    parser.add_argument('--dil', help='message language: ' + ', '.join(mesajlar.LOCALES))
    args, _ = parser.parse_known_args(command_line(sys.argv[1:]))
    raf = Raf(args.config)
    raf.language = mesajlar.normalize(args.dil) or raf.language
    if args.doktor:
        print(json.dumps(raf.run({'islem': 'doktor'}), ensure_ascii=False, indent=2))
        return
    if args.komut:
        if args.komut == 'yedek':
            command = {'islem': 'yedek', 'neden': args.neden}
        elif args.komut == 'yedekten-don':
            command = {'islem': 'yedekten_don', 'dosya': args.hedef}
        elif args.komut == 'duzen':
            if not args.plan:
                parser.error(t('cli_plan_required'))
            command = {'islem': 'duzen', 'plan': json.loads(Path(args.plan).read_text(encoding='utf-8')),
                       'kuru': args.kuru, 'yazar': args.yazar}
        elif args.komut == 'duzen-geri-al':
            command = {'islem': 'duzen_geri_al', 'gunluk': args.hedef}
        elif args.komut == 'sira-gocu':
            if not args.dosya:
                parser.error(t('cli_file_required'))
            source_file = Path(args.dosya)
            payload = json.loads(source_file.read_text(encoding='utf-8'))
            source = re.sub(r'-sira$', '', source_file.stem)
            command = {'islem': 'sira_gocu', 'sira': payload.get('sira'),
                       'kaynak': source, 'kuru': args.kuru}
        else:
            parser.error(t('cli_unknown_command'))
        print(json.dumps(raf.run(command), ensure_ascii=False, indent=2))
        return
    while True:
        message = receive(sys.stdin.buffer)
        if message is None:
            break
        try:
            result = {'ok': True, 'sonuc': raf.run(message)}
        except Exception as exc:
            result = {'ok': False, 'hata': str(exc)}
        if isinstance(message, dict) and '_raf_id' in message:
            result['_raf_id'] = message['_raf_id']
        send(sys.stdout.buffer, result)


if __name__ == '__main__':
    main()
