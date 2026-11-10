# Development

## Translations

UI texts live in `extension/_locales/<lang>/messages.json` (standard `chrome.i18n` format) and the
helper’s messages in `host/locales/<lang>.json`. To add a language, copy `en`, translate, add the
code to `LOCALES` in `extension/i18n.js` and `host/messages.py`, and run the tests: they check that
every key and placeholder exists in every language. The non-English translations were written
without native-speaker review; corrections are welcome.

## Tests

No build step and no runtime dependencies. Tests:

```bash
python -m unittest discover -s tests -t . -v     # host, catalogs, installers (Python 3.9+)
cd extension && npm test                            # extension logic (Node 20+; no packages needed)
npx web-ext lint --source-dir extension --ignore-files "*.test.js" locale-setup.mjs package.json
```

GitHub Actions runs the Python and JavaScript tests on Ubuntu and Windows and lints the Firefox
manifest. `tests/perf.py` is a benchmark with a generated 10,000-tab library.

Legacy command: `raf.py migrate-order --file <source>-order.json [--dry-run]` was a one-off migration
that wrote original OneTab positions (`source_order`) onto already imported tabs. It is kept for
old libraries; new imports record these positions automatically.

## Verifying Firefox / LibreWolf by hand

Automated checks cover the manifest (web-ext lint), the Firefox code paths (mocked `browser`
API), the installers and the helper started with Firefox’s launch arguments. A real Firefox could
not be run in CI. To verify on a machine:

1. Install the helper: `bash install-linux.sh --browser firefox` or `./install-windows.ps1 -Browser firefox`.
2. Run the doctor: `firefox_manifest_matches` must be `true` and `host_locations.Firefox` must point
   to the manifest (Windows: `HKCU\Software\Mozilla\NativeMessagingHosts\raf_host`).
3. Load `extension/manifest.json` in `about:debugging`. *Inspect* the add-on: the console of the
   background page must have no errors.
4. Open a few web pages and click the Raf toolbar button: the pages close and a new file appears in
   `<data folder>/groups/`. If you see “Native application not found”, check step 2 and the
   Browser Console (`Ctrl+Shift+J`).
5. Open the library (right-click the button → *Open Raf library*; *Open in side panel* opens the
   sidebar). Click a saved tab: it opens in the background and Raf stays focused. Select two tabs
   and a group, click *Open selected*: all open, without switching tabs.
6. Settings → Language → العربية: the page switches to right-to-left.
7. LibreWolf: repeat with `--browser librewolf` / `-Browser librewolf`.

## Screenshots

Never use real tabs. Create a demo library and point a separate browser profile at it:

```bash
python3 tools/demo_library.py /tmp/raf-demo        # writes /tmp/raf-demo/data and config.json
node tools/screenshot.mjs 9222 chrome-extension://<id>/library.html out.png 1280 800 light
```

`tools/screenshot.mjs` talks to a browser started with `--remote-debugging-port`. Give that
browser its own `HOME`/profile so it registers the demo helper, not your real one.
