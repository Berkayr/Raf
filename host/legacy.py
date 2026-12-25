"""Read-only compatibility with v1 persisted keys, paths and enum values."""
import json
import base64
import re
from urllib.parse import quote, unquote

LEGACY_HOST = base64.b64decode('dHIuYmVya2F5LnJhZg==').decode('ascii')

# Legacy spelling is deliberately confined to this compatibility table.
KEYS = {
    "islem": "op",
    "islemler": "ops",
    "sekme": "tab",
    "sekmeler": "tabs",
    "sekme_sayisi": "tab_count",
    "ad": "name",
    "ust": "parent",
    "sira": "order",
    "sabit": "pinned",
    "olusturma": "created",
    "guncelleme": "updated",
    "revizyon": "revision",
    "yazar": "author",
    "kaynak": "source",
    "etiketler": "tags",
    "ai_kilit": "ai_locked",
    "kilit": "locked",
    "arsiv": "archived",
    "ozet": "summary",
    "renk": "color",
    "onem": "priority",
    "konu": "topic",
    "durum": "status",
    "bolum": "part",
    "klasor": "folder",
    "birlesen": "merged_from",
    "sonuc": "result",
    "_dil": "_locale",
    "dil": "language",
    "duzen": "organize",
    "izin_ver": "allow",
    "bekliyor": "pending",
    "reddet": "refuse",
    "koru": "keep",
    "guncelle": "update",
    "birlestir": "merge",
    "sol": "left",
    "sag": "right",
    "mesajlar": "messages",
    "veri_koku": "data_root",
    "eklenti_kimligi": "extension_id",
    "manifest_yolu": "manifest_path",
    "firefox_kimligi": "firefox_id",
    "firefox_manifest_yolu": "firefox_manifest_path",
    "imzalar": "signatures",
    "imza": "signature",
    "ayar": "config",
    "ayarlar": "settings",
    "gruplar": "groups",
    "klasorler": "folders",
    "yedek": "backup",
    "ice_aktarma": "imported",
    "baslik": "title",
    "adres": "url",
    "eklendi": "added",
    "alanlar": "fields",
    "govde": "body",
    "grup": "group",
    "gecerli": "valid",
    "gecersizler": "invalid",
    "grup_sayisi": "group_count",
    "satir": "line",
    "zaman": "time",
    "gerekce": "rationale",
    "metin": "text",
    "kaynak_sira": "source_order",
    "kaynak_pencere": "source_window",
    "sekme_grubu": "tab_group",
    "sistem": "system",
    "ozgun_adres": "original_url",
    "erteleme": "snooze_until",
    "ayiklama": "cleanup",
    "ayiklama_nedeni": "cleanup_reason",
    "ayiklama_kaynak": "cleanup_source",
    "ayiklama_red": "cleanup_rejected",
    "ayiklama_tarihi": "cleanup_date",
    "ayiklama_aciklama": "cleanup_description",
    "ai_not": "ai_note",
    "ai_notu": "ai_note",
    "tur": "kind",
    "sure": "duration",
    "takip_temizle": "clean_tracking",
    "dislanan_alanlar": "excluded_domains",
    "kopya": "duplicates",
    "kopya_baslik": "duplicate_title",
    "anlik_dakika": "autosave_minutes",
    "anlik_sayi": "autosave_count",
    "anlik_gun": "autosave_days",
    "kurallar": "rules",
    "acma_ust_sinir": "open_limit",
    "sekme_tarih_goster": "show_tab_date",
    "acma_onayi": "confirm_open",
    "acma_onay_esigi": "open_confirmation_threshold",
    "acma_hedefi": "open_target",
    "uyuyan_ac": "discard_tabs",
    "arka_planda_ac": "open_in_background",
    "acma_parti_boyutu": "open_batch_size",
    "cop_saklama": "trash_retention",
    "kaydedince_kutuphane_ac": "open_library_after_save",
    "eski_isaretleri_goster": "show_legacy_marks",
    "renk_anlamlari": "color_meanings",
    "ai_modu": "ai_mode",
    "serbest": "free",
    "onayli": "approval",
    "ayiklama_kurallari": "cleanup_rules",
    "neden": "reason",
    "elle": "manual",
    "tarih": "date",
    "dosya": "file",
    "dosya_sayisi": "file_count",
    "boyut": "size",
    "yedekler": "backups",
    "geri_yuklendi": "restored",
    "onceki": "previous",
    "once": "before",
    "sayim": "count",
    "onbellek": "cache",
    "indeks": "index",
    "sayac": "counter",
    "adaylar": "candidates",
    "bos_sayfa": "blank_page",
    "olu_baglanti": "dead_link",
    "bayat": "stale",
    "diger": "other",
    "son_acilis": "last_opened",
    "acilma_sayisi": "open_count",
    "yildiz": "starred",
    "gorev": "task",
    "son_tarih": "due_date",
    "ad_kaynak": "name_source",
    "otomatik": "automatic",
    "kullanici": "user",
    "kopya_atla": "skip_duplicates",
    "sira_gocu": "migrate_order",
    "kuru": "dry_run",
    "onayla": "approve",
    "degisecek_gruplar": "changed_groups",
    "degisen": "changed",
    "degisenler": "changes",
    "olustur": "create",
    "degistir": "edit",
    "cope_tasi": "move_to_trash",
    "copu_bosalt": "empty_trash",
    "copu_geri_al": "restore_trash",
    "copu_temizle": "prune_trash",
    "copu_listele": "list_trash",
    "copu_oku": "read_trash",
    "copten_sekme_geri_al": "restore_trash_tab",
    "onetab_aktar": "import_onetab",
    "onetab_onizle": "preview_onetab",
    "anlik_kaydet": "save_snapshot",
    "anlik_listele": "list_snapshots",
    "anlik_oku": "read_snapshot",
    "cakisma_coz": "resolve_conflict",
    "cakisma_oku": "read_conflict",
    "cakismalar": "conflicts",
    "ayar_oku": "read_settings",
    "ayar_yaz": "write_settings",
    "klasor_olustur": "create_folder",
    "klasor_degistir": "edit_folder",
    "klasor_sil": "delete_folder",
    "klasor_listele": "list_folders",
    "son_kayit_yaz": "write_last_save",
    "son_kayit_oku": "read_last_save",
    "son_kayit_sil": "delete_last_save",
    "duzen_geri_al": "undo_organize",
    "duzen_gunlukleri": "organize_journals",
    "yedekten_don": "restore_backup",
    "yedek_listele": "list_backups",
    "yedek_durum": "backup_status",
    "ayiklama_tut": "keep_cleanup",
    "kuralla_ayikla": "cleanup_by_rules",
    "oneri_kabul": "accept_suggestion",
    "oneri_ret": "reject_suggestion",
    "oneri_listele": "list_suggestions",
    "bos_gruplari_temizle": "delete_empty_groups",
    "beklenen_ozet": "expected_summary",
    "beklenen_revizyon": "expected_revision",
    "izinli_azalma": "allowed_decrease",
    "toplu": "bulk",
    "gunluk": "journal",
    "gunlukler": "journals",
    "gunlugu": "journal",
    "zaman_listesi": "time_list",
    "baslangic": "startup",
    "cop_toplam": "trash_total",
    "son_yedek": "last_backup",
    "oku_coklu": "read_many",
    "oku": "read",
    "idler": "ids",
    "belgeler": "documents",
    "host_kayitlari": "host_locations",
    "manifest_uyumlu": "manifest_matches",
    "firefox_manifest_uyumlu": "firefox_manifest_matches",
    "oneriler": "suggestions",
    "reddedildi": "rejected",
    "oneri": "suggestion",
    "ayiklama_onizle": "preview_cleanup",
    "ayiklamaya_aday": "cleanup_candidate",
    "ozel": "special",
    "tutuldu": "kept",
    "silindi": "deleted",
    "silinen": "deleted",
    "cope_atildi": "trashed_at",
    "sorgu": "query",
    "sayfa": "page",
    "sonraki_sayfa": "next_page",
    "toplam": "total",
    "ek_govde": "extra_body",
    "pencereler": "windows",
    "pencere_sayisi": "window_count",
    "kaydedildi": "saved",
    "kayitlar": "records",
    "secim": "choice",
    "sol_ozet": "left_summary",
    "sag_ozet": "right_summary",
    "ikisi": "both",
    "karantina": "quarantine",
    "doktor": "doctor",
    "yaz_oku_sil": "write_read_delete",
    "bozuklar": "broken",
    "hata": "error",
    "komut": "command",
    "hedef": "target",
    "ara": "search",
    "listele": "list",
    "buyuk_kucuk": "case_sensitive",
    "notlu": "with_notes",
    "adli": "named",
    "tam_kelime": "whole_word",
    "bitis": "end",
    "sinir": "limited",
    "daraltilmis": "collapsed",
    "makale": "article",
    "dokuman": "document",
    "arac": "tool",
    "alisveris": "shopping",
    "sosyal": "social",
    "okunacak": "to_read",
    "devam": "in_progress",
    "bitti": "done",
    "etiketler_ekle": "add_tags",
    "etiketler_cikar": "remove_tags",
    "guven": "confidence",
    "sekme_guncelle": "update_tab",
    "grup_guncelle": "update_group",
    "sekme_tasi": "move_tab",
    "yeni_grup": "new_group",
    "grup_bol": "split_group",
    "grup_birlestir": "merge_groups",
    "sekme_sirala": "sort_tabs",
    "klasore_tasi": "move_to_folder",
    "hizli_liste": "quick_list",
    "adlar": "names",
    "eski": "oldest",
    "yeni": "newest",
    "en_yeni_sekme": "newest_tab",
    "en_yeni_kaynak": "newest_source",
    "en_yeni_kaynak_sira": "newest_source_order",
    "kaynak_sira_baslangic": "source_order_start",
    "kaynak_sira_kaynak": "source_order_source",
    "kaynak_sirasi_gocu": "source_order_migration",
    "canli_pencere": "live_window",
    "canli_oturum": "live_session",
    "adres_gorunumu": "address_display",
    "kumeler": "clusters",
    "eslesen": "matched",
    "eslesmeyen": "unmatched",
    "rapor": "report",
    "uygulandi": "applied",
    "geri_alindi": "undone",
    "geri_acma_gecmisi": "reopen_history",
    "suzgec": "filter",
    "alt_alanlar": "subdomains",
    "grupu": "group",
    "tek": "single",
    "ay": "month",
    "hafta": "week",
    "gun": "day",
    "bos": "empty",
    "sirala": "sort",
    "kayit": "record",
    "baslangic_tarihi": "start_date",
    "Tarayici": "Browser",
    "VeriKoku": "DataRoot",
    "hepsi": "all",
    "tarayici": "browser",
    "veri": "data",
    "koku": "root",
    "dizini": "directory",
    "kur": "install",
    "kaldir": "uninstall",
    "testler": "tests",
    "ornek": "sample",
    "BaslikKacisTests": "TitleEscapingTests",
    "RAF_DIL": "RAF_LANGUAGE",
    "not": "note",
    "kimlikler": "ids",
    "aciklama": "description",
    "alan": "domain",
    "dosyalar": "files",
    "arsivle": "archive",
    "grup_adi": "group_name",
    "istatistik": "statistics",
    "mevcut": "existing",
    "satirlar": "rows",
    "sonra": "after"
}
PATHS = {
    'gruplar': 'groups', 'klasorler': 'folders', 'yedek': 'backups',
    'ice-aktarma': 'imports', 'duzen-gunlugu': 'organize-log',
    'oneriler': 'suggestions', 'ayarlar.md': 'settings.md',
    'sayim-onbellek.json': 'count-cache.json', 'sayac.json': 'counter.json',
    'indeks.json': 'index.json', 'son-kayit.json': 'last-save.json',
    'imzalar.json': 'signatures.json', 'ayar.json': 'config.json',
}
AUTO_NAME_PREFIXES = ('Pencere ', 'Sekmeler ')

ENUM_FIELDS = {'kind', 'status', 'duplicates', 'duplicate_title', 'ai_mode',
               'special', 'name_source', 'cleanup_reason', 'choice', 'op', 'author', 'task'}

def path_name(value):
    parts = value.replace('\\', '/').split('/')
    # Historical backup trees must retain their original paths and bytes.
    if len(parts) > 1 and PATHS.get(parts[0], parts[0]) == 'backups':
        return '/'.join([PATHS.get(parts[0], parts[0]), *parts[1:]])
    return '/'.join(PATHS.get(part, part) for part in parts)


def normalize(value):
    """Map structural keys and known enums; user text, URLs and tags are unchanged."""
    if isinstance(value, list):
        return [normalize(item) for item in value]
    if not isinstance(value, dict):
        return value
    result = {}
    for key, item in value.items():
        name = KEYS.get(key, key)
        converted = normalize(item)
        if name in ENUM_FIELDS and isinstance(converted, str):
            converted = KEYS.get(converted, converted)
        if name == 'schema' and converted == 'raf/v1':
            converted = 'raf/v2'
        if name in ('file', 'folder_path', 'journal') and isinstance(converted, str):
            converted = path_name(converted)
        # An English key wins when mixed-version data contains both spellings.
        if name not in result or key == name:
            result[name] = converted
    return result


# Characters that str.splitlines() ends a line at. Web page titles can contain them.
LINE_BREAK = re.compile('[\r\n\v\f\x1c-\x1e\x85\u2028\u2029]')


def json_line(value, **options):
    # JSON leaves \x85, \u2028 and \u2029 as they are, and splitlines() would end the line there.
    return LINE_BREAK.sub(lambda m: f'\\u{ord(m[0]):04x}', json.dumps(value, ensure_ascii=False, **options))


def markdown(text):
    """Map syntax only, preserving link titles, note contents and the manual body."""
    text = text.replace('\r\n', '\n')
    if not text.startswith('---\n'):
        return text
    end = text.find('\n---\n', 4)
    if end < 0:
        return text
    header = []
    for line in text[4:end].splitlines():
        if ':' in line and line and not line[0].isspace() and not line.startswith('#'):
            key, value = line.split(':', 1)
            try:
                obj = normalize({key: json.loads(value.strip())})
                line = next(iter(obj)) + ': ' + json_line(next(iter(obj.values())))
            except ValueError:
                name = KEYS.get(key, key)
                raw = value.strip()
                if name in ENUM_FIELDS:
                    raw = KEYS.get(raw, raw)
                if name == 'schema' and raw.strip('\"\'') == 'raf/v1':
                    raw = '"raf/v2"'
                line = name + ': ' + raw
        header.append(line)
    body = []
    for line in text[end + 5:].splitlines(keepends=True):
        if line.startswith('  - meta: '):
            try:
                obj = normalize(json.loads(line[len('  - meta: '):]))
                line = '  - meta: ' + json_line(obj) + '\n'
            except (ValueError, TypeError):
                pass
        elif line.startswith('- [') and '<!--' in line:
            # Only metadata assignments outside JSON strings may be renamed.
            start = line.rfind('<!--')
            comment = line[start:]
            pattern = r'"(?:\\.|[^"\\])*"|\b([\w]+)=([^\s>"]*)'
            def replace(match):
                if not match[1]:
                    return match[0]
                key = KEYS.get(match[1], match[1])
                raw = match[2]
                if key in ENUM_FIELDS and raw:
                    raw = quote(KEYS.get(unquote(raw), unquote(raw)), safe='')
                return key + '=' + raw
            comment = re.sub(pattern, replace, comment)
            line = line[:start] + comment
        body.append(line)
    return '---\n' + '\n'.join(header) + '\n---\n' + ''.join(body)
