"""Three frames of one burst, for the upgrade run (e2e/upgrade.sh): August 2025, the same scene a moment apart.

    python3 make_burst.py <folder>

They are saved as ordinary photos (kt-b1.jpg, kt-b2.jpg, kt-b3.jpg); upgrade.sh then marks them as one burst in the
simulator's own photo database (kt-b1 the burst's photo, kt-b2 and kt-b3 its spare frames), because a simulator has
no camera to shoot one.
"""
import sys
from pathlib import Path

from PIL import ImageDraw

from make_photos import save, scene


def main():
    out = Path(sys.argv[1])
    out.mkdir(parents=True, exist_ok=True)
    # The subject moves well across the frame, as in a real burst: frames a few pixels apart hash alike, so 1.1.0's
    # Smart Clear filed them as likely copies (checked before bursts) and showed no Bursts pile (run 46108857868).
    for i, (shift, where) in enumerate([(0, 300), (40, 540), (80, 780)]):
        im = scene(51, shift=shift, hue=0.08)
        d = ImageDraw.Draw(im)
        d.ellipse([where - 170, 400, where + 170, 1080], fill=(20, 20, 26), outline=(250, 250, 250), width=8)
        save(im, out, f'kt-b{i + 1}.jpg', f'2025:08:07 14:00:{i:02d}')
    print(f'3 burst frames in {out}')


if __name__ == '__main__':
    main()
