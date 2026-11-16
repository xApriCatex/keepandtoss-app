"""Both-ways test of check_shots.py (APP-CHECKLIST 41z): it must fail a run whose photo screens are blank or missing,
and pass a run whose photo screens show colour.

    python -m unittest test_check_shots   (from this folder)
"""
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from PIL import Image

import check_shots

HERE = Path(__file__).parent


def shots(folder, colour, skip=()):
    for name in check_shots.EXPECTED:
        if name not in skip:
            Image.new('RGB', (390, 844), colour).save(Path(folder) / f'{name}.png')


def run(folder):
    return subprocess.run([sys.executable, str(HERE / 'check_shots.py'), str(folder)], capture_output=True, text=True)


class CheckShots(unittest.TestCase):
    def test_blank_screens_fail(self):
        with tempfile.TemporaryDirectory() as d:
            shots(d, (242, 242, 247))  # the app's plain grey background, no photos
            r = run(d)
            self.assertEqual(r.returncode, 1, r.stdout)
            self.assertIn('02-card', r.stdout.split('FAILED:')[1])

    def test_missing_screenshot_fails(self):
        with tempfile.TemporaryDirectory() as d:
            shots(d, (220, 40, 40), skip={'05-deleted'})
            r = run(d)
            self.assertEqual(r.returncode, 1, r.stdout)
            self.assertIn('05-deleted: no screenshot', r.stdout)

    def test_photos_on_screen_pass(self):
        with tempfile.TemporaryDirectory() as d:
            shots(d, (220, 40, 40))  # strongly coloured, like the test photos
            r = run(d)
            self.assertEqual(r.returncode, 0, r.stdout)


if __name__ == '__main__':
    unittest.main()
