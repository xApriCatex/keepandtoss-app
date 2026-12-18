"""Was the robot blind while the app did its part? (APP-CHECKLIST 43gx)

Usage: python3 blind_driver.py <flow output folder>. Exit 0 (and one line of proof) only when the flow failed waiting for
something to be visible AND the logs prove the robot's driver, not the app, missed it. One of:
  a. No app in sight: while it waited, the driver answered "No foreground app found" nearly every time, yet the screen
     tree saved as the wait ended holds the very thing it waited for (Keep & Toss run 50106321290, try 5: two minutes).
  b. Delete box unseen: the wait was for iOS's own Delete button, and the phone's log shows the app's delete request and
     iOS opening its confirm box within 10 s of the tap before it (same run, try 4: 0.13 s after the touch), and a
     fresh read of the screen after the failure (still-on-screen.txt, saved by run.sh) still shows that box.
Anything else, or a log that is missing or unreadable, exits 1, so a real failure stays a failure.
Copied into an app's e2e folder by hand from App Pipeline/tools/e2e/blind_driver.py; keep the copies the same.
"""
import json
import re
import sys
from datetime import datetime, timezone
from pathlib import Path

STAMP = re.compile(r'^(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\.\d+)([+-]\d{4})')
BOX = r'Allow .* to delete {} (photo|item|video)s?\?'
NO_APP = 'No foreground app found'
ASKED = 'request: POST /viewHierarchy'
MIN_LOOKS, SHARE, BOX_SECONDS = 20, 0.95, 10


def when(line):
    m = STAMP.match(line)
    return datetime.strptime(m[1] + m[2], '%Y-%m-%d %H:%M:%S.%f%z').astimezone(timezone.utc).timestamp() if m else None


def texts(node):
    a = node.get('attributes', {}) or {}
    for k in ('accessibilityText', 'text', 'hintText'):
        if (a.get(k) or '').strip():
            yield a[k].strip()
    for c in node.get('children', []) or []:
        yield from texts(c)


def failed_wait(folder):
    """(text waited for, start of the wait, its end, start of the step before), or None."""
    files = sorted(folder.rglob('commands*.json'))
    if len(files) != 1:
        return None
    cmds = json.loads(files[0].read_text(encoding='utf-8'))
    bad = [i for i, c in enumerate(cmds) if c.get('metadata', {}).get('status') == 'FAILED']
    if len(bad) != 1 or bad[0] == 0:
        return None
    c, before = cmds[bad[0]], cmds[bad[0] - 1]
    want = (c['command'].get('assertConditionCommand') or {}).get('condition', {}).get('visible', {}).get('textRegex')
    if not want:
        return None
    start = c['metadata']['timestamp'] / 1000
    # How many the button before it said it would delete ("Delete 2.*"): iOS must have been asked for just that many.
    many = re.search(r'\d+', ((before['command'].get('tapOnElement') or {}).get('selector') or {}).get('textRegex') or '')
    return want, start, start + c['metadata']['duration'] / 1000, before['metadata']['timestamp'] / 1000, many and many[0]


def lines(folder, pattern):
    for f in folder.rglob(pattern):
        with open(f, encoding='utf-8', errors='replace') as fh:
            yield from fh


def no_app_in_sight(folder, want, start, end):
    asked = none = 0
    for line in lines(folder, 'xctest_runner*.log'):
        if NO_APP not in line and ASKED not in line:
            continue
        t = when(line)
        if t is None or not start <= t <= end:
            continue
        none += NO_APP in line
        asked += ASKED in line
    if asked < MIN_LOOKS or none < SHARE * asked:
        return None
    trees = sorted(folder.rglob('screen-hierarchy/*.json'))
    if not trees or not any(re.fullmatch(want, t, re.S) for t in texts(json.loads(trees[-1].read_text(encoding='utf-8')))):
        return None
    return f'the driver found no foreground app in {none} of {asked} looks, with "{want}" on screen when the wait ended'


def delete_box_unseen(folder, want, start, tapped, many):
    if want != 'Delete' or not many:
        return None
    sent = opened = None
    for line in lines(folder, 'device-simulator.log'):
        if 'PhotoKit changes' not in line and 'DestructiveChangeConfirmation' not in line:
            continue
        t = when(line)
        if t is None or not tapped <= t <= start + BOX_SECONDS:
            continue
        if sent is None and 'Request sent' in line and f'deletes: [Asset: {many}]' in line:
            sent = t
        elif sent is not None and opened is None and 'Activating scene' in line and 'DestructiveChangeConfirmation' in line:
            opened = t
    if sent is None or opened is None or opened - tapped > BOX_SECONDS:
        return None
    raw = (folder / 'still-on-screen.txt').read_text(encoding='utf-8', errors='replace')
    if '{' not in raw or not any(re.fullmatch(BOX.format(many), t, re.S) for t in texts(json.loads(raw[raw.index('{'):]))):
        return None
    return f'the app asked iOS to delete {sent - tapped:.1f} s after the tap step began and iOS opened its box at {opened - tapped:.1f} s; it is still on screen'


def main(folder):
    try:
        got = failed_wait(folder)
        if not got:
            return 1
        want, start, end, tapped, many = got
        why = no_app_in_sight(folder, want, start, end) or delete_box_unseen(folder, want, start, tapped, many)
    except (OSError, ValueError, KeyError, TypeError, AttributeError, re.error):
        return 1
    if not why:
        return 1
    print(f'ROBOT WAS BLIND: {why}')
    return 0


if __name__ == '__main__':
    sys.exit(main(Path(sys.argv[1])))
