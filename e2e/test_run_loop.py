"""Runs the real flow loop of Keep & Toss's run.sh with a pretend phone and robot, one case per way it can end."""
import json
import os
import re
import sqlite3
import subprocess
import sys
import tempfile
from pathlib import Path

E2E = Path(sys.argv[1]).resolve()
SH = (E2E / 'run.sh').read_text(encoding='utf-8')
LOOP = SH[SH.index('TRASHED=2\n'):SH.index('if [ -n "$OLD_APP" ] && [ "${UPGRADE_CHECKED')]
SAME_Q = re.search(r'^SAME_Q=.*$', SH, re.M)[0]
WAIT = SH[SH.index('trashed() {'):SH.index('wait_trashed -eq 0 "before the run"')]
BASH = sys.argv[2]

ROBOT = r'''
import json, os, sqlite3, sys
from pathlib import Path
sys.path.insert(0, os.environ['E2E'])
import test_blind_driver as t
W = Path(os.environ['W']); case = os.environ['CASE']
if 'hierarchy' in sys.argv:
    print(json.dumps({'children': [{'attributes': {'accessibilityText': 'Allow K to delete 2 photos?'}}]})); sys.exit()
flow = Path(next(a for a in sys.argv if a.endswith('.yaml'))).stem
out = Path(next(a for a in sys.argv if a.startswith('--test-output-dir=')).split('=', 1)[1])
with open(W / 'calls', 'a') as f: f.write(flow + '\n')
n = (W / 'calls').read_text().split().count(flow)
def photos(sql):
    c = sqlite3.connect(W / 'p.sqlite'); c.execute(sql); c.commit(); c.close()
def trash(*ns): photos("update ZASSET set ZTRASHEDSTATE=1 where ZUUID in (%s)" % ','.join("'kt-%s.jpg'" % x for x in ns))
def fail(sample, taps=0):
    import shutil; shutil.copytree(sample, out, dirs_exist_ok=True)
    (out / 'still-on-screen.txt').unlink(missing_ok=True)
    f = out / 'debug/f/commands.json'; c = json.loads(f.read_text())
    if not taps: c[0]['command'] = {'launchAppCommand': {}}
    f.write_text(json.dumps(c)); sys.exit(1)
out.mkdir(parents=True, exist_ok=True)
blind = lambda: t.sample(r'Smart Clear\..*', 50, 50, t.HOME)
if flow.startswith('01b'):
    if case == 'box' and n == 1: fail(t.sample('Delete', 0, 50, ['Bin'], box=2), 1)
    if case == 'asked-one' and n == 1: fail(t.sample('Delete', 0, 50, ['Keep & Toss', 'Bin'], box=2, asked=1), 1)
    if case == 'says-deleted' and n == 1: fail(t.sample('2 photos moved.*', 50, 50, ['Keep & Toss', 'Bin', '2 photos moved x']), 1)
    trash('02', '03')
if flow.startswith('02'):
    if case in ('blind02',) and n == 1: fail(blind())
    if case == 'blind02twice': fail(blind())
    if case == 'real02': fail(t.sample(r'Smart Clear\..*', 0, 50, ['Keep & Toss', 'Settings']))
    if case == 'flag02' and n == 1: photos("update ZASSET set ZFAVORITE=1 where ZUUID='kt-01.jpg'"); fail(blind())
    if case == 'lostkeep02' and n == 1:
        c = sqlite3.connect(W / 'data/Documents/SQLite/keepandtoss.db'); c.execute('delete from decision'); c.commit(); c.close(); fail(blind())
    if case == 'lostkeepdead02' and n == 1:
        c = sqlite3.connect(W / 'data/Documents/SQLite/keepandtoss.db'); c.execute('delete from decision'); c.commit(); c.close()
        out.mkdir(exist_ok=True); (out / 'x.log').write_text('DeviceUnreachableException'); fail(blind())
    if case == 'shutdown02' and n == 1: fail(blind())
    if case == 'dead02': (out / 'x.log').write_text('DeviceUnreachableException'); sys.exit(1)
if flow.startswith('03'):
    if case == 'wrong03': trash('04'); fail(blind(), 1)
    if case == 'wrongdead03': trash('04'); (out / 'x.log').write_text('DeviceUnreachableException'); sys.exit(1)
    trash('11', '12', '14', '15')
    if case == 'flag03dead04': photos("update ZASSET set ZFAVORITE=1 where ZUUID='kt-01.jpg'")
if flow.startswith('04') and case == 'flag03dead04': (out / 'x.log').write_text('DeviceUnreachableException'); sys.exit(1)
'''
XCRUN = '''#!/bin/bash
case "$*" in *"list devices"*) echo "x ($UDID) (Booted)";; *get_app_container*) echo "$W/data";;
  *shutdown*) [ "$CASE" != shutdown02 ] || python3 -c "import sqlite3,os; c=sqlite3.connect(os.environ['W']+'/data/Documents/SQLite/keepandtoss.db'); c.execute('delete from decision'); c.commit()";; esac
'''
CASES = {'clean': (0, {}), 'box': (0, {'01b-delete': 2}), 'says-deleted': (1, {'01b-delete': 1}), 'asked-one': (1, {'01b-delete': 1}),
         'lostkeepdead02': (1, {'02-smart-clear': 1}), 'shutdown02': (1, {'02-smart-clear': 1}),
         'blind02': (0, {'02-smart-clear': 2}), 'blind02twice': (1, {'02-smart-clear': 2}), 'real02': (1, {'02-smart-clear': 1}),
         'flag02': (1, {'02-smart-clear': 1}), 'lostkeep02': (1, {'02-smart-clear': 1}), 'dead02': (75, {'02-smart-clear': 1}),
         'wrong03': (1, {'03-similar-and-delete': 1}), 'wrongdead03': (1, {'03-similar-and-delete': 1}),
         'flag03dead04': (1, {'04-finger-swipes': 1})}
from concurrent.futures import ThreadPoolExecutor


def one(item):
    case, (want, calls) = item
    w = Path(tempfile.mkdtemp())
    (w / 'bin').mkdir(); (w / 'out').mkdir(); (w / 'data/Documents/SQLite').mkdir(parents=True)
    c = sqlite3.connect(w / 'p.sqlite')
    c.executescript('create table ZASSET (Z_PK, ZUUID, ZTRASHEDSTATE, ZTRASHEDDATE, ZHIDDEN, ZFAVORITE, ZDATECREATED);'
                    'create table ZADDITIONALASSETATTRIBUTES (ZASSET, ZORIGINALFILENAME);')
    for i in range(1, 17):
        c.execute('insert into ZASSET values (?,?,0,null,0,0,1.0)', (i, 'kt-%02d.jpg' % i))
        c.execute('insert into ZADDITIONALASSETATTRIBUTES values (?,?)', (i, 'kt-%02d.jpg' % i))
    c.commit(); c.close()
    c = sqlite3.connect(w / 'data/Documents/SQLite/keepandtoss.db')
    c.executescript('create table decision (id); create table hold (id); create table charge (id); create table tally (id);'
                    'create table pending (id); insert into decision values (1);')
    c.close()
    (w / 'robot.py').write_text(ROBOT, encoding='utf-8')
    py = sys.executable.replace('\\', '/')
    (w / 'bin/maestro').write_text(f'#!/bin/bash\n"{py}" "$W/robot.py" "$@"\n', newline='\n')
    (w / 'bin/python3').write_text(f'#!/bin/bash\n"{py}" "$@"\n', newline='\n')
    (w / 'bin/sqlite3').write_text(f'#!/bin/bash\n"{py}" -c "import sqlite3,sys; sys.stdout.reconfigure(newline=chr(10)); print(chr(10).join(str(r[0]) for r in sqlite3.connect(sys.argv[-2]).execute(sys.argv[-1])))" "$@"\n', newline='\n')
    (w / 'bin/xcrun').write_text(XCRUN, newline='\n')
    (w / 'bin/sleep').write_text('#!/bin/bash\n', newline='\n')
    sh = ('set -uo pipefail\nexport PATH="$(cygpath "$W")/bin:$PATH"\nHERE="$E2E"; OUT="$W/out"; DB="$W/p.sqlite"; BUNDLE=app.keepandtoss; NAME=none\n'
          'OLD_APP=""; FAILED=0\ndocs() { echo "$W/data/Documents"; }\nkt_rows() { :; }\n' + SAME_Q + '\n' + WAIT
          + '\npython3 "$HERE/check_same.py" dump "$DB" "$OUT/before-dont-allow.json" --query "$SAME_Q"\nFLOWS="01-sort-and-delete 01b-delete 02-smart-clear 03-similar-and-delete 04-finger-swipes"\n'
          + LOOP + '\nexit $FAILED\n')
    (w / 'run.sh').write_text(sh, encoding='utf-8', newline='\n')
    env = dict(os.environ, W=str(w).replace('\\', '/'), E2E=str(E2E).replace('\\', '/'), CASE=case, UDID='U1', PYTHONIOENCODING='utf-8',
               PYTHONUTF8='1')
    r = subprocess.run([BASH, str(w / 'run.sh').replace('\\', '/')], env=env, capture_output=True, text=True, encoding='utf-8', errors='replace')
    seen = (w / 'calls').read_text().split() if (w / 'calls').exists() else []
    ok = r.returncode == want and all(seen.count(f) == n for f, n in calls.items())
    text = ('ok    ' if ok else 'WRONG ') + f'{case} exit {r.returncode} wanted {want} ' + str({f: seen.count(f) for f in calls})
    why = [l for l in (r.stdout + r.stderr).splitlines() if 'STATE CHANGED' in l or 'earlier check' in l or 'nothing_done:' in l or 'once more' in l]
    return ok, text + ''.join('\n        ' + l[:200] for l in why) + ('' if ok else '\n' + '\n'.join((r.stdout + r.stderr).splitlines()[-25:]))


with ThreadPoolExecutor(4) as ex:
    res = list(ex.map(one, CASES.items()))
print('\n'.join(t for _, t in res))
sys.exit(0 if all(o for o, _ in res) else 1)
