"""Checks for the upgrade run (e2e/upgrade.sh): Keep & Toss 1.1.0's saved files against what the new build made of
them, and against iOS's own photo database.

    python3 check_upgrade.py db <old-docs> <keepandtoss.db copy> <Photos.sqlite> <free left today>
        Every Keep and Toss 1.1.0 saved is the same choice in the new database, the burst frame index came across
        (and its frames really are burst spares in Photos), the deleted count is the same, and today's charge
        matches the free count 1.1.0 showed. Prints one "TOSSED <file name>" line per Toss, for check_same --drop.
    python3 check_upgrade.py after <old-docs> <Photos.sqlite>
        After the new build emptied the carried-over bin: every Toss is in Recently Deleted, no Keep is, and the
        number in Recently Deleted is exactly 1.1.0's deletions plus those Tosses.
    python3 check_upgrade.py --selftest
        Proves each check fails on the fault it is there to catch (APP-CHECKLIST 43ad).

Exit 0 when every check holds; 1 with one "FAIL ..." line per broken check.
"""
import json
import os
import sqlite3
import sys
import tempfile
from pathlib import Path

FREE_PER_DAY = 100
# What upgrade/u1-old-110.yaml does: March emptied (2 deleted); April Toss 1; the burst's 2 spare frames binned.
EXPECT_TOSSED = 3
# upgrade.sh sets KT_BURST=0 when the simulator gave 1.1.0 no Bursts pile: then 1 Toss and no frames are expected.
BURST = os.environ.get('KT_BURST', '1') != '0'
EXPECT_DELETED = 2


def uuid_of(i):
    """ph://<UUID>/L0/001 (the app's id) -> UUID (Photos' ZASSET.ZUUID)."""
    s = i[len('ph://'):] if i.startswith('ph://') else i
    return s.split('/')[0].upper()


def ro(db):
    return sqlite3.connect('file:%s?mode=ro' % db, uri=True)


def old_state(docs):
    docs = Path(docs)
    m = docs / 'marks.json'
    if not m.exists():
        raise SystemExit('FAIL 1.1.0 left no marks.json in %s (the old flow did not save)' % docs)
    marks = json.loads(m.read_text(encoding='utf-8'))
    h = docs / 'hidden.json'
    hidden = json.loads(h.read_text(encoding='utf-8')) if h.exists() else []
    return marks, [x['id'] for x in hidden]


def photos(db):
    """UUID -> (file name, trashed, burst uuid, burst pick type) from Photos.sqlite."""
    con = ro(db)
    cols = {r[1] for r in con.execute('pragma table_info(ZASSET)')}
    burst = 'a.ZAVALANCHEUUID' if 'ZAVALANCHEUUID' in cols else 'null'
    pick = 'a.ZAVALANCHEPICKTYPE' if 'ZAVALANCHEPICKTYPE' in cols else 'null'
    rows = con.execute('select upper(a.ZUUID), lower(x.ZORIGINALFILENAME), a.ZTRASHEDSTATE, %s, %s from ZASSET a '
                       'join ZADDITIONALASSETATTRIBUTES x on x.ZASSET = a.Z_PK' % (burst, pick)).fetchall()
    con.close()
    return {r[0]: (r[1], r[2] == 1, r[3], r[4]) for r in rows}


def check_db(docs, kdb, pdb, free):
    marks, hidden = old_state(docs)
    lib = photos(pdb)
    bad = []
    con = ro(kdb)
    keep = {r[0] for r in con.execute("select id from decision where kind = 'keep'")}
    toss = {r[0] for r in con.execute("select id from decision where kind = 'toss'")}
    frames = {r[0] for r in con.execute('select id from frame')}
    tally = con.execute("select n from tally where name = 'deleted'").fetchone()
    meta = dict(con.execute('select k, v from meta').fetchall())
    charge = dict(con.execute('select day, used from charge').fetchall())
    holds = [r[0] for r in con.execute('select id from hold')]
    con.close()

    if keep != set(marks['kept']):
        bad.append('keeps changed: 1.1.0 %s, new %s' % (sorted(marks['kept']), sorted(keep)))
    if toss != set(marks['tossed']):
        bad.append('tosses changed: 1.1.0 %s, new %s' % (sorted(marks['tossed']), sorted(toss)))
    if frames != set(hidden):
        bad.append('burst frame index changed: 1.1.0 %s, new %s' % (sorted(hidden), sorted(frames)))
    got = tally[0] if tally else 0
    if got != marks.get('deleted', 0):
        bad.append('deleted count changed: 1.1.0 %s, new %s' % (marks.get('deleted', 0), got))
    if holds:
        bad.append('the import put photos on hold (a doubt it should not have had): %s' % holds)
    day = meta.get('quota.day')
    if not day or day not in charge:
        bad.append("today's free count did not come across (quota.day %r, charges %s)" % (day, charge))
    elif charge[day] != FREE_PER_DAY - int(free):
        bad.append("today's free count changed: 1.1.0 showed %s left (%s used), new has %s used on %s"
                   % (free, FREE_PER_DAY - int(free), charge[day], day))
    # The run really made what it claims to test, or a quiet flow could pass on an empty state.
    want = EXPECT_TOSSED if BURST else 1
    if len(marks['tossed']) != want:
        bad.append('1.1.0 saved %d tosses, the old flow makes %d' % (len(marks['tossed']), want))
    if marks.get('deleted') != EXPECT_DELETED:
        bad.append('1.1.0 saved %s deleted, the old flow makes %d' % (marks.get('deleted'), EXPECT_DELETED))
    if not marks['kept']:
        bad.append('1.1.0 saved no keeps')
    spares = [i for i in marks['tossed'] if i in set(hidden)]
    if BURST and len(spares) < 2:
        bad.append('fewer than 2 binned photos are burst frames (%s): the burst part did not happen' % spares)
    for i in hidden:
        p = lib.get(uuid_of(i))
        if not p or not p[2]:
            bad.append('burst frame %s is not a burst photo in Photos (%s)' % (i, p))
    for i in marks['kept'] + marks['tossed']:
        if uuid_of(i) not in lib:
            bad.append('%s is not in the photo library' % i)

    for i in sorted(marks['tossed']):
        p = lib.get(uuid_of(i))
        if p:
            print('TOSSED %s' % p[0])
    print('checked: %d keeps, %d tosses, %d burst frames, %d deleted, %s used today (%s)'
          % (len(keep), len(toss), len(frames), got, charge.get(day), day), file=sys.stderr)
    return bad


def check_after(docs, pdb):
    marks, _ = old_state(docs)
    lib = photos(pdb)
    bad = []
    for i in marks['kept']:
        p = lib.get(uuid_of(i))
        if not p:
            bad.append('kept photo %s is gone from the library' % i)
        elif p[1]:
            bad.append('kept photo %s (%s) was deleted' % (i, p[0]))
    for i in marks['tossed']:
        p = lib.get(uuid_of(i))
        if not p or not p[1]:
            bad.append('tossed photo %s (%s) is not in Recently Deleted' % (i, p and p[0]))
    n = sum(1 for p in lib.values() if p[1])
    want = marks.get('deleted', 0) + len(marks['tossed'])
    if n != want:
        bad.append('%d photos in Recently Deleted, want %d (1.1.0 deleted %d + %d tosses)'
                   % (n, want, marks.get('deleted', 0), len(marks['tossed'])))
    print('checked: %d keeps untouched, %d tosses deleted, %d in Recently Deleted'
          % (len(marks['kept']), len(marks['tossed']), n), file=sys.stderr)
    return bad


# ---- self-test ----
def _photos_db(path, rows):
    con = sqlite3.connect(path)
    con.executescript('create table ZASSET (Z_PK integer primary key, ZUUID text, ZTRASHEDSTATE integer, '
                      'ZAVALANCHEUUID text, ZAVALANCHEPICKTYPE integer);'
                      'create table ZADDITIONALASSETATTRIBUTES (ZASSET integer, ZORIGINALFILENAME text);')
    for k, (uuid, name, trashed, burst) in enumerate(rows, 1):
        con.execute('insert into ZASSET values (?, ?, ?, ?, ?)', (k, uuid, trashed, burst, 2 if burst else None))
        con.execute('insert into ZADDITIONALASSETATTRIBUTES values (?, ?)', (k, name))
    con.commit()
    con.close()


def _kt_db(path, keep, toss, frames, deleted, day, used):
    con = sqlite3.connect(path)
    con.executescript('create table decision (id, kind, at, src, ord); create table hold (id, why, at);'
                      'create table charge (day, used); create table tally (name, n); create table frame (id, item);'
                      'create table meta (k, v);')
    for i in keep:
        con.execute("insert into decision values (?, 'keep', 0, 'x', 0)", (i,))
    for i in toss:
        con.execute("insert into decision values (?, 'toss', 0, 'x', 0)", (i,))
    for i in frames:
        con.execute("insert into frame values (?, '{}')", (i,))
    con.execute("insert into tally values ('deleted', ?)", (deleted,))
    if day:
        con.execute("insert into meta values ('quota.day', ?)", (day,))
        con.execute('insert into charge values (?, ?)', (day, used))
    con.commit()
    con.close()


def selftest():
    ph = lambda u: 'ph://%s/L0/001' % u
    K, T, B1, B2 = 'AAAA-1', 'BBBB-2', 'CCCC-3', 'DDDD-4'
    marks = {'v': 1, 'kept': [ph(K)], 'tossed': [ph(T), ph(B1), ph(B2)], 'deleted': 2}
    hidden = [{'id': ph(B1)}, {'id': ph(B2)}]
    lib = [(K, 'kt-01.jpg', 0, None), (T, 'kt-05.jpg', 0, None), (B1, 'kt-b2.jpg', 0, 'BURST'),
           (B2, 'kt-b3.jpg', 0, 'BURST'), ('EEEE-5', 'kt-02.jpg', 1, None), ('FFFF-6', 'kt-03.jpg', 1, None)]
    fails = []
    with tempfile.TemporaryDirectory() as d:
        d = Path(d)
        (d / 'marks.json').write_text(json.dumps(marks))
        (d / 'hidden.json').write_text(json.dumps(hidden))

        def db_case(name, want_ok, keep=(ph(K),), toss=(ph(T), ph(B1), ph(B2)), frames=(ph(B1), ph(B2)),
                    deleted=2, day='2026-11-28', used=7, free='93', rows=lib):
            p, k = d / (name + '-p.sqlite'), d / (name + '-k.sqlite')
            _photos_db(p, rows)
            _kt_db(k, keep, toss, frames, deleted, day, used)
            bad = check_db(d, k, p, free)
            if bool(bad) == want_ok:
                fails.append('%s: %s' % (name, bad or 'passed but should fail'))

        db_case('good', True)
        db_case('a keep lost', False, keep=())
        db_case('a keep became a toss', False, keep=(), toss=(ph(K), ph(T), ph(B1), ph(B2)))
        db_case('a toss lost', False, toss=(ph(T), ph(B1)))
        db_case('frames lost', False, frames=())
        db_case('deleted count lost', False, deleted=0)
        db_case('free count reset', False, used=0)
        db_case('free count missing', False, day=None)
        db_case('frame not a burst', False, rows=[r if r[0] != B2 else (B2, 'kt-b3.jpg', 0, None) for r in lib])

        def after_case(name, want_ok, trashed):
            p = d / (name + '-a.sqlite')
            _photos_db(p, [(u, n, 1 if u in trashed else 0, b) for u, n, _, b in lib])
            bad = check_after(d, p)
            if bool(bad) == want_ok:
                fails.append('after %s: %s' % (name, bad or 'passed but should fail'))

        after_case('good', True, {T, B1, B2, 'EEEE-5', 'FFFF-6'})
        after_case('a keep deleted', False, {K, T, B1, B2, 'EEEE-5', 'FFFF-6'})
        after_case('a toss not deleted', False, {T, B1, 'EEEE-5', 'FFFF-6'})
        after_case('Recently Deleted count off', False, {T, B1, B2, 'EEEE-5'})
    if fails:
        print('check_upgrade self-test FAILED:\n  ' + '\n  '.join(fails))
        return 1
    print('check_upgrade self-test passed (13 cases)')
    return 0


def main():
    a = sys.argv[1:]
    if a[:1] == ['--selftest']:
        sys.exit(selftest())
    if a[:1] == ['db'] and len(a) == 5:
        bad = check_db(*a[1:])
    elif a[:1] == ['after'] and len(a) == 3:
        bad = check_after(*a[1:])
    else:
        sys.exit(__doc__)
    for b in bad:
        print('FAIL ' + b)
    sys.exit(1 if bad else 0)


if __name__ == '__main__':
    main()
