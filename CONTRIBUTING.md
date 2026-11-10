# Contributing to Raf

Thanks for helping. Raf is small on purpose: no build step, no runtime dependencies, and a
Python helper that uses only the standard library. Please keep it that way.

## Before you start

- For a bug, open an issue with the browser, the operating system and the output of
  `python3 host/raf.py --doctor`. Remove personal addresses and titles.
- For a larger change, open an issue first so we can agree on the approach.
- Never put real browsing data in issues, tests or screenshots. `tools/demo_library.py` creates a
  demo library for screenshots.

## Making a change

1. Fork the repository and create a branch (`feat/…` or `fix/…`).
2. Make the change. Keep functions short and names in English. User-visible text goes into
   `extension/_locales/<lang>/messages.json` (and `host/locales/<lang>.json` for the helper), in
   **every** language; English is the source.
3. Run the checks:
   ```bash
   python3 -m unittest discover -s tests -t .
   cd extension && npm test
   ```
4. Try it in a browser with a separate data folder (see [docs/INSTALL.md](docs/INSTALL.md)).
5. Open a pull request. Its title is the final commit message and follows
   [Conventional Commits](https://www.conventionalcommits.org/): `feat: …`, `fix: …`, `docs: …`.
   Pull requests are squash-merged.

## Changing the file format

The `raf/v2` files described in [docs/DATA-FORMAT.md](docs/DATA-FORMAT.md) are the public
interface. A change must keep reading existing files, migrate safely (backup first, verify,
then swap), and come with tests.

## Translations

Corrections to any language are welcome, especially from native speakers. The tests check that
every key and placeholder exists in all languages. See [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md).

By contributing you agree that your contribution is licensed under the [MIT License](LICENSE)
and that you follow the [Code of Conduct](CODE_OF_CONDUCT.md).
