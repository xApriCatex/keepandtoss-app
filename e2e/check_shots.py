"""Second line against blank pictures: measures the robot run's screenshots (App Pipeline/PLAYBOOK-qa.md).

    python3 check_shots.py <folder with the .png screenshots>

The test photos are strongly coloured and the app's own screens are mostly plain, so the share of strongly
coloured pixels says whether photos are really on screen. Prints every value; fails when a screen that must show
photos is below its floor, or when an expected screenshot is missing.
"""
import sys
from pathlib import Path

from PIL import Image

# Screenshot name -> least share of strongly coloured pixels. Set from real runs: about a third of what a good
# run shows, far above what the same screen shows with blank tiles.
FLOORS = {
    '02-card': 0.15,
    '04-bin': 0.05,
    '07-blurry': 0.15,
    '08-similar-set': 0.08,
    '10-bin-smart': 0.07,
    '13-swiped': 0.15,
}
EXPECTED = ['01-home', '02-card', '03-all-sorted', '04-bin', '05-deleted', '06-piles', '07-blurry',
            '08-similar-set', '09-similar-done', '10-bin-smart', '11-deleted-smart', '12-home-after', '13-swiped']


def vivid(path):
    im = Image.open(path).convert('RGB')
    im.thumbnail((300, 650))
    hsv = im.convert('HSV')
    raw = hsv.tobytes()
    n = len(raw) // 3
    return sum(1 for i in range(n) if raw[3 * i + 1] > 115 and raw[3 * i + 2] > 70) / n


def main():
    folder = Path(sys.argv[1])
    found = {p.stem: p for p in folder.rglob('*.png')}
    bad = []
    for name in EXPECTED:
        if name not in found:
            print(f'{name:18} MISSING')
            bad.append(f'{name}: no screenshot')
            continue
        share = vivid(found[name])
        floor = FLOORS.get(name)
        verdict = '' if floor is None else ('ok' if share >= floor else f'BELOW {floor:.2f}')
        print(f'{name:18} {share:.3f} {verdict}')
        if floor is not None and share < floor:
            bad.append(f'{name}: coloured share {share:.3f}, needs {floor:.2f} (photos not showing?)')
    if bad:
        print('FAILED: ' + '; '.join(bad))
        sys.exit(1)
    print('Screenshots show photos where they must.')


if __name__ == '__main__':
    main()
