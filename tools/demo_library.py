"""Create a fictional demo library for screenshots and UI work.

Usage: python3 tools/demo_library.py <empty-folder>
Writes <folder>/data (the library) and <folder>/config.json.
"""
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from host.raf import Raf  # noqa: E402

GROUPS = [
    ('Trip planning — Lisbon', 'Travel', 'teal', True, [
        ('https://www.visitlisboa.com/en', 'Visit Lisboa — official tourism site'),
        ('https://www.google.com/maps/place/Alfama', 'Alfama — Google Maps'),
        ('https://en.wikipedia.org/wiki/Bel%C3%A9m_Tower', 'Belém Tower — Wikipedia'),
        ('https://www.timeout.com/lisbon/restaurants', 'The best restaurants in Lisbon — Time Out'),
        ('https://www.carris.pt/en/', 'Carris — trams and buses'),
    ]),
    ('Watch later', 'Videos', 'red', False, [
        ('https://www.youtube.com/watch?v=demo0000001', 'How CSS cascade layers work'),
        ('https://www.youtube.com/watch?v=demo0000002', 'Building a keyboard from scratch'),
        ('https://www.youtube.com/watch?v=demo0000003', 'The physics of espresso'),
        ('https://www.youtube.com/watch?v=demo0000004', 'A beginner guide to woodworking joints'),
    ]),
    ('Rust learning path', 'Learning', 'orange', True, [
        ('https://doc.rust-lang.org/book/', 'The Rust Programming Language'),
        ('https://doc.rust-lang.org/rust-by-example/', 'Rust by Example'),
        ('https://rustlings.cool/', 'Rustlings — small exercises'),
        ('https://www.youtube.com/watch?v=demo0000005', 'Ownership explained in 10 minutes'),
        ('https://github.com/rust-lang/rustlings', 'rust-lang/rustlings on GitHub'),
        ('https://without.boats/blog/', 'Blog posts on async Rust'),
    ]),
    ('New desk setup', 'Shopping', 'yellow', False, [
        ('https://www.ikea.com/us/en/cat/desks-20649/', 'Desks — IKEA'),
        ('https://www.rtings.com/monitor/reviews/best/office', 'Best monitors for the office — RTINGS'),
        ('https://www.reddit.com/r/battlestations/', 'r/battlestations'),
    ]),
    ('Recipe ideas', 'Home', 'green', False, [
        ('https://www.seriouseats.com/the-food-lab', 'The Food Lab — Serious Eats'),
        ('https://cooking.nytimes.com/topics/weeknight', 'Weeknight dinners'),
        ('https://www.bbcgoodfood.com/recipes/collection/vegetarian', 'Vegetarian recipes — BBC Good Food'),
        ('https://www.youtube.com/watch?v=demo0000006', 'Perfect focaccia, step by step'),
    ]),
    ('Research: local-first software', 'Learning', 'blue', True, [
        ('https://www.inkandswitch.com/local-first/', 'Local-first software — Ink & Switch'),
        ('https://syncthing.net/', 'Syncthing'),
        ('https://en.wikipedia.org/wiki/Conflict-free_replicated_data_type', 'CRDT — Wikipedia'),
        ('https://news.ycombinator.com/', 'Hacker News'),
    ]),
    ('Side project — weather widget', 'Projects', 'purple', False, [
        ('https://open-meteo.com/en/docs', 'Open-Meteo API docs'),
        ('https://developer.mozilla.org/en-US/docs/Web/API/Geolocation_API', 'Geolocation API — MDN'),
        ('https://github.com/topics/weather-app', 'weather-app topic on GitHub'),
        ('https://www.figma.com/community', 'Figma community files'),
        ('https://developer.mozilla.org/en-US/docs/Web/CSS/color-mix', 'color-mix() — MDN'),
    ]),
    ('Read later', None, 'gray', False, [
        ('https://paulgraham.com/greatwork.html', 'How to do great work'),
        ('https://www.nature.com/articles/d41586-019-02208-0', 'Why sleep matters — Nature'),
        ('https://www.theverge.com/tech', 'The Verge — Tech'),
    ]),
]


def main(target):
    base = Path(target).resolve()
    # A used folder may hold a real config.json or library, which the demo would overwrite or fill.
    if base.exists() and any(base.iterdir()):
        raise SystemExit(f'{base} is not empty.\n{__doc__}')
    data = base / 'data'
    data.mkdir(parents=True, exist_ok=True)
    config = base / 'config.json'
    config.write_text(json.dumps({'data_root': str(data)}), encoding='utf-8')
    raf = Raf(config)
    folders = {}
    for name, folder, color, starred, tabs in GROUPS:
        fields = {'color': color, 'starred': starred}
        if folder:
            if folder not in folders:
                folders[folder] = raf.run({'op': 'create_folder', 'name': folder})['id']
            fields['folder'] = folders[folder]
        raf.run({'op': 'create', 'name': name, 'fields': fields,
                          'tabs': [{'url': u, 'title': t} for u, t in tabs]})
    print(config)


if __name__ == '__main__':
    main(sys.argv[1])
