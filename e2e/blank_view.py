"""Did the robot see no app at all when the flow failed? (APP-CHECKLIST 43gv)

Usage: python3 blank_view.py <flow output folder>. Exit 0 (and one line saying so) when the screen tree Maestro saved at
the failure holds nothing but the status bar and the app's own name: the robot's driver lost sight of the app, which is
the Mac's fault, not the app's (seen 2026-12-17 on Keep & Toss and Sowplot right after an update install, with the app
on screen in the screenshot). Exit 1 otherwise, also when there is no saved tree, so a real failure stays a failure.
Copied into each app's e2e folder by hand from App Pipeline/tools/e2e/blank_view.py; keep the copies the same.
"""
import json
import re
import sys
from pathlib import Path

STATUS = re.compile(r'^(\d{1,2}:\d{2}(\s?[AP]M)?|Cellular|No signal|Wi-?Fi|wifi|SSID.*|.*Wi-Fi bars|.*battery power|'
                    r'(Not )?[Cc]harging|Toolbar)$')


def texts(node, out):
    a = node.get('attributes', {}) or {}
    for k in ('accessibilityText', 'text', 'hintText'):
        v = (a.get(k) or '').strip()
        if v:
            out.append(v)
    for c in node.get('children', []) or []:
        texts(c, out)


def main(folder: Path) -> int:
    trees = sorted(folder.rglob('screen-hierarchy/*.json'))
    if not trees:
        return 1
    found = []
    try:
        texts(json.loads(trees[-1].read_text(encoding='utf-8')), found)
    except (OSError, ValueError):
        return 1
    app_names = {found[0]} if found else set()  # the application node's own label comes first
    left = [t for t in found if not STATUS.match(t) and t not in app_names]
    if left:
        return 1
    print(f'ROBOT SAW NO APP: the saved screen tree ({trees[-1].name}) holds only the status bar and the app name')
    return 0


if __name__ == '__main__':
    sys.exit(main(Path(sys.argv[1])))
