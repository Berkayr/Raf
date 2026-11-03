"""Large-library benchmark (10,000 tabs in 600 groups). All generated data stays in a project-local TemporaryDirectory."""
import json
import random
import struct
import subprocess
import sys
import tempfile
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

PROJECT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(PROJECT))
from host.raf import Raf, render, uid


def dataset(root):
    rng = random.Random(4)
    counts = [1] * 600
    counts[0] = 400
    for _ in range(9001):
        while True:
            index = rng.randrange(2, 600)
            if counts[index] < 400:
                counts[index] += 1
                break
    assert sum(counts) == 10000 and min(counts) == 1 and max(counts) == 400
    directory = root / 'gruplar'
    directory.mkdir(parents=True)
    stamp = datetime(2026, 9, 30, 12, tzinfo=timezone.utc)
    long_title = 'Uzun bir araştırma başlığı ve önemli açıklamalar ' * 3
    for index, count in enumerate(counts):
        ident = uid()
        fields = {'schema': 'raf/v1', 'id': ident, 'ad': f'OneTab içe aktarma {index}',
                  'olusturma': (stamp - timedelta(days=index % 240)).isoformat(),
                  'guncelleme': stamp.isoformat(), 'revizyon': 1,
                  'kaynak': 'onetab-import', 'klasor': None, 'yildiz': index % 19 == 0,
                  'kilit': False, 'arsiv': False, 'gorev': None, 'etiketler': [],
                  'onem': index % 5 + 1, 'renk': None}
        tabs = [{'id': uid(), 'baslik': f'{long_title}{index}-{tab}',
                 'adres': f'https://site{tab % 120}.example.org/article/{index}/{tab}',
                 'eklendi': (stamp - timedelta(days=tab % 60)).isoformat()
                 if (index + tab) % 3 == 0 else None,
                 'ice_aktarma': stamp.isoformat(), 'kaynak_sira': index * 400 + tab,
                 'kaynak_sira_kaynak': 'onetab-2026-09-30'}
                for tab in range(count)]
        (directory / f'{ident}--onetab-{index}.md').write_text(render(fields, tabs), encoding='utf-8')


def request(process, payload):
    data = json.dumps(payload).encode('utf-8')
    process.stdin.write(struct.pack('<I', len(data)) + data)
    process.stdin.flush()
    header = process.stdout.read(4)
    if len(header) != 4:
        raise RuntimeError(process.stderr.read().decode('utf-8'))
    size = struct.unpack('<I', header)[0]
    response = json.loads(process.stdout.read(size))
    if response.get('_raf_id') != payload['_raf_id']:
        raise RuntimeError('Native response ID mismatch')
    if not response['ok']:
        raise RuntimeError(response['hata'])
    return response['sonuc']


def measured(fn):
    start = time.perf_counter()
    result = fn()
    return result, round((time.perf_counter() - start) * 1000, 2)


def main():
    with tempfile.TemporaryDirectory(dir=PROJECT) as temporary:
        base = Path(temporary)
        data = base / 'data'
        dataset(data)
        config = base / 'ayar.json'
        config.write_text(json.dumps({'veri_koku': str(data)}), encoding='utf-8')
        importer = Raf(config)
        _, index_build_ms = measured(importer.rebuild_index)
        raf = Raf(config)
        initial, startup_ms = measured(lambda: raf.run({'islem': 'baslangic'}))
        stats, stats_ms = measured(lambda: raf.run({'islem': 'istatistik'}))
        _, stats_cached_ms = measured(lambda: raf.run({'islem': 'istatistik'}))
        _, search_ms = measured(lambda: raf.run({'islem': 'ara', 'sorgu': 'site42'}))
        time_page, time_page_ms = measured(lambda: raf.run({'islem': 'zaman_listesi',
                                                            'sirala': 'yeni', 'sayfa': 0}))
        ids = [group['id'] for group in initial['gruplar'][:30]]
        docs = raf.run({'islem': 'oku_coklu', 'idler': ids})['belgeler']
        process = subprocess.run(['node', str(PROJECT / 'testler' / 'perf-dom.mjs')],
            input=json.dumps({'groups': initial['gruplar'], 'docs': docs}), text=True,
            capture_output=True, check=True)
        dom = json.loads(process.stdout)
        host = subprocess.Popen([sys.executable, str(PROJECT / 'host' / 'raf.py'),
            '--config', str(config)], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
            stderr=subprocess.PIPE)
        try:
            responses = [request(host, {'islem': 'baslangic', '_raf_id': 1}),
                         request(host, {'islem': 'istatistik', '_raf_id': 2}),
                         request(host, {'islem': 'oku_coklu', 'idler': ids, '_raf_id': 3})]
            assert responses[0]['toplam'] == 600 and responses[1]['tabs'] == 10000
            assert len(responses[2]['belgeler']) == 30
        finally:
            host.stdin.close()
            host.wait(timeout=10)
        result = {'groups': 600, 'tabs': stats['tabs'], 'min_group_tabs': 1,
                  'max_group_tabs': 400, 'startup_ms': startup_ms,
                  'index_build_ms': index_build_ms,
                  'statistics_ms': stats_ms, 'statistics_cached_ms': stats_cached_ms,
                  'search_ms': search_ms, 'time_first_page_ms': time_page_ms,
                  'time_first_page_rows': len(time_page['satirlar']),
                  'initial_native_requests': 3,
                  'initial_native_processes': 1, 'dom': dom,
                  'limits_pass': startup_ms < 500 and stats_ms < 300 and
                  stats_cached_ms < 30 and search_ms < 300 and dom['cards'] == 30 and
                  time_page_ms < 150 and len(time_page['satirlar']) == 200}
        print(json.dumps(result, ensure_ascii=False, indent=2))
        if not result['limits_pass']:
            raise SystemExit(1)


if __name__ == '__main__':
    main()
