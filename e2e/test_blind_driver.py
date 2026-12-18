"""Hand-made samples for blind_driver.py: two it must call blind, the rest must stay real failures (43ad)."""
import json
import sys
import tempfile
from datetime import datetime, timezone
from pathlib import Path

import blind_driver as b

T0 = 1797572900.0


def at(s):
    return datetime.fromtimestamp(T0 + s, timezone.utc).strftime('%Y-%m-%d %H:%M:%S.%f+0000')


def sample(want, none, looks, tree, box=None, scene=True, wait='visible', still=True, asked=2):
    d = Path(tempfile.mkdtemp())
    (d / 'debug/f/logs').mkdir(parents=True)
    (d / 'debug/f/screen-hierarchy').mkdir()
    cmds = [{'command': {'tapOnElement': {'selector': {'textRegex': 'Delete 2.*'}}}, 'metadata': {'status': 'COMPLETED', 'timestamp': T0 * 1000, 'duration': 6000}},
            {'command': {'assertConditionCommand': {'condition': {wait: {'textRegex': want}}}},
             'metadata': {'status': 'FAILED', 'timestamp': (T0 + 6) * 1000, 'duration': 60000}}]
    (d / 'debug/f/commands.json').write_text(json.dumps(cmds))
    log = []
    for i in range(looks):
        log.append(f'{at(7 + i * 0.5)} r[1:2] [FlyingFox] <127.0.0.1> {b.ASKED}')
        log.append(f'{at(7.1 + i * 0.5)} r[1:2] ' + (f'{b.NO_APP} returning springboard' if i < none else '[Done] View hierarchy'))
    (d / 'debug/xctest_runner_x.log').write_text('\n'.join(log))
    phone = []
    if box is not None:
        phone.append(f'{at(box)}  localhost K[1]: PhotoKit changes: [X] Request sent at HIGH, deletes: [Asset: {asked}]')
        if scene:
            phone.append(f'{at(box + 0.1)}  localhost S[1]: Activating scene for com.apple.mobileslideshow.DestructiveChangeConfirmation')
    (d / 'debug/f/logs/device-simulator.log').write_text('\n'.join(phone))
    (d / 'debug/f/screen-hierarchy/s.json').write_text(json.dumps({'children': [{'attributes': {'accessibilityText': t}} for t in tree]}))
    if still:
        box_text = 'Allow \u201cKeep & Toss\u201d to delete ' + (f'{asked} photos?' if asked > 1 else '1 photo?')
        (d / 'still-on-screen.txt').write_text('Running on x\n' + json.dumps({'children': [{'attributes': {'accessibilityText': box_text}}]}))
    return d


HOME = ['Keep & Toss', 'Smart Clear. Find similar shots']

def main():
    CASES = [
        ('blind, button on screen', sample(r'Smart Clear\..*', 50, 50, HOME), 0),
        ('blind, but the button never came', sample(r'Smart Clear\..*', 50, 50, ['Keep & Toss']), 1),
        ('driver saw the app all along', sample(r'Smart Clear\..*', 0, 50, HOME), 1),
        ('blind for half the wait only', sample(r'Smart Clear\..*', 25, 50, HOME), 1),
        ('too few looks to judge', sample(r'Smart Clear\..*', 5, 5, HOME), 1),
        ('delete box opened, unseen', sample('Delete', 0, 50, ['Bin'], box=2), 0),
        ('asked for one photo, not two', sample('Delete', 0, 50, ['Bin'], box=2, asked=1), 1),
    ('box opened but gone again', sample('Delete', 0, 50, ['Bin'], box=2, still=False), 1),
        ('app never asked to delete', sample('Delete', 0, 50, ['Bin']), 1),
        ('app asked too late', sample('Delete', 0, 50, ['Bin'], box=30), 1),
        ('asked, but iOS opened no box', sample('Delete', 0, 50, ['Bin'], box=2, scene=False), 1),
        ('waiting for something to go away', sample('Delete', 50, 50, ['Delete'], box=2, wait='notVisible'), 1),
        ('no logs at all', Path(tempfile.mkdtemp()), 1),
    ]
    wrong = [n for n, d, want in CASES if b.main(d) != want]
    print(f'blind_driver.py: {len(CASES) - len(wrong)} of {len(CASES)} samples judged right' + (f'; WRONG: {wrong}' if wrong else ''))
    return 1 if wrong else 0


if __name__ == '__main__':
    sys.exit(main())
