"""Makes the test photos for the robot run of the real app (App Pipeline/PLAYBOOK-qa.md).

    python3 make_photos.py <folder>

Every picture is strongly coloured (so check_shots.py can tell a shown photo from a blank tile) and carries its own
date, so the app files it under a known month:
  March 2025   3 ordinary photos            -> the sort, bin and delete flow
  April 2025   3 ordinary photos and a copy -> Copies
  May 2025     2 blurry, 1 dark             -> Blurry photos, Dark photos
  June 2025    two sets of 3 look-alikes    -> Similar shots
"""
import math
import random
import sys
from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter

W, H = 1600, 1200


def scene(seed, shift=0, hue=None):
    """A sharp, busy, colourful picture. `shift` moves everything a little: the next shot of the same scene."""
    r = random.Random(seed)
    base = hue if hue is not None else r.random()

    def colour(k, light=0.55):
        import colorsys
        c = colorsys.hls_to_rgb((base + k) % 1.0, light, 0.85)
        return tuple(int(v * 255) for v in c)

    im = Image.new('RGB', (W, H), colour(0, 0.5))
    d = ImageDraw.Draw(im)
    for y in range(0, H, 4):
        t = y / H
        a, b = colour(0, 0.62), colour(0.08, 0.42)
        d.rectangle([0, y, W, y + 4], fill=tuple(int(a[i] * (1 - t) + b[i] * t) for i in range(3)))
    for _ in range(26):
        x, y = r.randint(0, W), r.randint(0, H)
        s = r.randint(70, 330)
        k = r.choice([0.33, 0.5, 0.66, 0.15, 0.85])
        box = [x + shift, y + shift // 2, x + s + shift, y + s + shift // 2]
        if r.random() < 0.5:
            d.ellipse(box, fill=colour(k, r.uniform(0.4, 0.65)), outline=(20, 20, 20), width=5)
        else:
            d.rectangle(box, fill=colour(k, r.uniform(0.4, 0.65)), outline=(245, 245, 245), width=5)
    # Fine sharp detail, so nothing here reads as out of focus.
    for _ in range(900):
        x, y = r.randint(0, W), r.randint(0, H)
        d.line([x + shift, y, x + shift + r.randint(8, 40), y + r.randint(-20, 20)], fill=(15, 15, 15), width=2)
    return im


def dark(seed):
    """Very dark but with detail, so it is a dark photo and not also a blurry one."""
    r = random.Random(seed)
    im = Image.new('RGB', (W, H), (4, 4, 6))
    d = ImageDraw.Draw(im)
    for _ in range(1500):
        x, y = r.randint(0, W), r.randint(0, H)
        v = r.randint(10, 34)
        d.line([x, y, x + r.randint(5, 30), y + r.randint(-15, 15)], fill=(v, v, v + 4), width=2)
    return im


def save(im, folder, name, when):
    exif = Image.Exif()
    exif[0x0132] = when  # DateTime
    ifd = exif.get_ifd(0x8769)
    ifd[0x9003] = when  # DateTimeOriginal
    ifd[0x9004] = when  # DateTimeDigitized
    exif[0x010F] = 'KeepAndToss'
    exif[0x0110] = 'Robot test photo'
    im.save(folder / name, 'JPEG', quality=92, exif=exif)


def main():
    out = Path(sys.argv[1])
    out.mkdir(parents=True, exist_ok=True)
    n = 0

    def put(im, when):
        nonlocal n
        n += 1
        save(im, out, f'kt-{n:02d}.jpg', when)

    # March: three quite different photos, hours apart.
    put(scene(11, hue=0.02), '2025:03:04 09:10:00')
    put(scene(12, hue=0.36), '2025:03:11 13:20:00')
    put(scene(13, hue=0.62), '2025:03:20 18:45:00')
    # April: three more, and a copy of the second saved again.
    put(scene(21, hue=0.12), '2025:04:02 08:00:00')
    twin = scene(22, hue=0.78)
    put(twin, '2025:04:09 12:00:00')
    put(twin, '2025:04:09 12:00:40')
    put(scene(23, hue=0.48), '2025:04:21 16:30:00')
    # May: two out-of-focus photos and one very dark one, days apart.
    put(scene(31, hue=0.9).filter(ImageFilter.GaussianBlur(38)), '2025:05:03 10:00:00')
    put(scene(32, hue=0.55).filter(ImageFilter.GaussianBlur(38)), '2025:05:17 11:00:00')
    put(dark(33), '2025:05:25 22:15:00')
    # June: the same scene three times, seconds apart; twice.
    # Something large stands in a different place in each shot, so they are look-alikes and not exact copies
    # (the app calls near-identical pictures Copies, which it did with the first version of these).
    def shot(seed, hue, shift, where):
        im = scene(seed, shift=shift, hue=hue)
        d = ImageDraw.Draw(im)
        d.ellipse([where - 190, 380, where + 190, 1100], fill=(18, 18, 22), outline=(250, 250, 250), width=8)
        return im

    for i, (s, x) in enumerate([(0, 380), (14, 800), (28, 1220)]):
        put(shot(41, 0.28, s, x), f'2025:06:10 10:00:{i * 4:02d}')
    for i, (s, x) in enumerate([(0, 1250), (16, 820), (30, 400)]):
        put(shot(42, 0.7, s, x), f'2025:06:18 15:30:{i * 4:02d}')
    print(f'{n} photos in {out}')


if __name__ == '__main__':
    main()
