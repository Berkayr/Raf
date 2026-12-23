import tempfile
import unittest
from pathlib import Path

from tools import demo_library


class DemoLibraryTests(unittest.TestCase):
    def test_a_used_folder_is_refused_and_left_as_it_was(self):
        with tempfile.TemporaryDirectory() as folder:
            config = Path(folder, 'config.json')
            config.write_text('{"data_root": "/real/library"}', encoding='utf-8')
            with self.assertRaises(SystemExit):
                demo_library.main(folder)
            self.assertEqual(config.read_text(encoding='utf-8'), '{"data_root": "/real/library"}')
            self.assertEqual(list(Path(folder).iterdir()), [config])
