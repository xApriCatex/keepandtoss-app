"""May a robot failure be called the Mac's fault? Only if the photos and the app's own records are as they should be
(APP-CHECKLIST 43gx; Codex read 2026-12-18: a wrong delete could end as "the Mac's fault" and vanish on the next try).

    python3 state_intact.py dump   <Photos.sqlite> <app db or -> <snapshot.json>         before every flow
    python3 state_intact.py photos <Photos.sqlite> <snapshot.json> <flow>                before any exit 75
    python3 state_intact.py same   <Photos.sqlite> <app db> <snapshot.json> <flow>       before repeating a flow
    python3 state_intact.py --selftest

photos: the only change allowed is a delete that flow is meant to make (01b: March's two; 03: at most two of each June
set); every other field of every photo must be as before. same: no photo changed at all, and the app's decisions,
holds, charges and tallies are exactly as before (its half-finished deletes too, except in 01b, which stops at iOS's
question with one open). Anything unreadable counts as changed.
"""
import json
import shutil
import sqlite3
import sys
import tempfile
from pathlib import Path

from check_trash import JUNE_SETS, MARCH_TOSSED

PHOTOS = ('select a.ZUUID, lower(x.ZORIGINALFILENAME), a.ZTRASHEDSTATE, a.ZTRASHEDDATE, a.ZHIDDEN, a.ZFAVORITE, '
          'a.ZDATECREATED from ZASSET a join ZADDITIONALASSETATTRIBUTES x on x.ZASSET = a.Z_PK')
TABLES = ('decision', 'hold', 'charge', 'tally', 'pending')


def photos(db):
    con = sqlite3.connect(f'{Path(db).resolve().as_uri()}?mode=ro', uri=True)
    try:
        rows = {r[0]: list(r[1:]) for r in con.execute(PHOTOS)}
    finally:
        con.close()
    if not rows:
        raise ValueError('no photos in the library')
    return rows


def app(db):
    """The app's own rows, read from a copy; None when it has no database yet."""
    if db == '-' or not Path(db).is_file():
        return None
    with tempfile.TemporaryDirectory() as d:
        for f in Path(db).parent.glob(Path(db).name + '*'):
            shutil.copy(f, d)
        con = sqlite3.connect(str(Path(d) / Path(db).name))
        try:
            have = {r[0] for r in con.execute("select name from sqlite_master where type = 'table'")}
            return {t: sorted(json.dumps(list(r)) for r in con.execute(f'select * from "{t}"')) if t in have else None
                    for t in TABLES}
        finally:
            con.close()


def photo_faults(before, now, flow):
    bad, deleted = [], set()
    for u in sorted(set(before) | set(now)):
        a, b = before.get(u), now.get(u)
        if a is None or b is None:
            bad.append(f'{(a or b)[0]} ' + ('is new' if a is None else 'is gone for good'))
        elif a != b:
            if a[1] == 0 and b[1] == 1 and a[:1] + a[3:] == b[:1] + b[3:]:
                deleted.add(a[0])
            else:
                bad.append(f'{a[0]} changed: {a} -> {b}')
    allowed = MARCH_TOSSED if flow.startswith('01b-') else JUNE_SETS[0] | JUNE_SETS[1] if flow.startswith('03-') else set()
    if deleted - allowed:
        bad.append('deleted but should not be: ' + ', '.join(sorted(deleted - allowed)))
    if flow.startswith('03-'):
        bad += [f'all of {sorted(s)} deleted' for s in JUNE_SETS if s <= deleted]
    return bad, deleted


def app_faults(before, now, flow):
    if before is None:  # the very first launch had nothing saved to lose
        return [] if flow.startswith('01-') else ['no snapshot of the app\'s own records']
    if now is None:
        return ['the app\'s database is gone']
    return [f'the app\'s {t} rows changed' for t in TABLES
            if before[t] != now[t] and not (t == 'pending' and flow.startswith('01b-'))]


def main(a):
    if a == ['--selftest']:
        return selftest()
    try:
        if a[0] == 'dump':
            Path(a[3]).write_text(json.dumps({'photos': photos(a[1]), 'app': app(a[2])}))
            return 0
        snap = json.loads(Path(a[-2]).read_text())
        bad, deleted = photo_faults(snap['photos'], photos(a[1]), a[-1])
        if a[0] == 'same':
            if deleted:
                bad.append('photos were deleted: ' + ', '.join(sorted(deleted)))
            bad += app_faults(snap['app'], app(a[2]), a[-1])
    except (sqlite3.Error, OSError, ValueError, KeyError, TypeError) as e:
        bad = [f'could not be read ({e})']
    if bad:
        print('STATE CHANGED: ' + '; '.join(bad))
        return 1
    print('State: photos' + (' and the app\'s records' if a[0] == 'same' else '') + ' are as they should be (ok)')
    return 0


def selftest():
    names = ['kt-%02d.jpg' % i for i in range(1, 17)]
    base = {n: [n, 0, None, 0, 0, 1.0] for n in names}

    def after(**ch):
        rows = {k: list(v) for k, v in base.items()}
        for k, (i, v) in ch.items():
            rows['kt-%s.jpg' % k[1:]][i] = v
        return rows

    gone = {k: v for k, v in base.items() if k != 'kt-05.jpg'}
    cases = [('untouched', base, '02-x', True), ('March two in 01b', after(k02=(1, 1), k03=(1, 1)), '01b-x', True),
             ('a kept photo in 01b', after(k01=(1, 1)), '01b-x', False), ('any delete in 02', after(k02=(1, 1)), '02-x', False),
             ('two of a set in 03', after(k11=(1, 1), k12=(1, 1)), '03-x', True),
             ('a whole set in 03', after(k11=(1, 1), k12=(1, 1), k13=(1, 1)), '03-x', False),
             ('an April photo in 03', after(k04=(1, 1)), '03-x', False), ('a favourite flag', after(k01=(4, 1)), '03-x', False),
             ('a photo gone for good', gone, '03-x', False)]
    wrong = [n for n, now, f, ok in cases if (not photo_faults(base, now, f)[0]) != ok]
    rows = {t: ['[1]'] for t in TABLES}
    for n, b, now, f, ok in [('same rows', rows, dict(rows), '02-x', True), ('a Keep lost', rows, {**rows, 'decision': []}, '02-x', False),
                             ('open delete in 01b', rows, {**rows, 'pending': []}, '01b-x', True),
                             ('open delete in 02', rows, {**rows, 'pending': []}, '02-x', False),
                             ('database gone', rows, None, '02-x', False), ('first launch', None, rows, '01-x', True),
                             ('no snapshot later', None, rows, '02-x', False)]:
        if (not app_faults(b, now, f)) != ok:
            wrong.append(n)
    # Real files: a snapshot, then the same library with a kept photo deleted, then one that cannot be read.
    with tempfile.TemporaryDirectory() as d:
        db, snap = str(Path(d) / 'p.sqlite'), str(Path(d) / 's.json')
        con = sqlite3.connect(db)
        con.executescript('create table ZASSET (Z_PK, ZUUID, ZTRASHEDSTATE, ZTRASHEDDATE, ZHIDDEN, ZFAVORITE, ZDATECREATED);'
                          'create table ZADDITIONALASSETATTRIBUTES (ZASSET, ZORIGINALFILENAME);')
        for i, n in enumerate(names):
            con.execute('insert into ZASSET values (?, ?, 0, null, 0, 0, 1.0)', (i, n))
            con.execute('insert into ZADDITIONALASSETATTRIBUTES values (?, ?)', (i, n.upper()))
        con.commit()
        if main(['dump', db, '-', snap]) or main(['photos', db, snap, '02-x']):
            wrong.append('an unchanged library on disk')
        con.execute("update ZASSET set ZTRASHEDSTATE = 1 where ZUUID = 'kt-01.jpg'")
        con.commit()
        con.close()
        if not main(['photos', db, snap, '01b-x']) or not main(['photos', str(Path(d) / 'none.sqlite'), snap, '02-x']):
            wrong.append('a changed or missing library on disk')
    print('state_intact.py self-test: ' + (f'WRONG: {wrong}' if wrong else 'all 18 samples judged right (ok)'))
    return 1 if wrong else 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
