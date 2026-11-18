"""Which test photos iOS itself holds in Recently Deleted after a robot flow, by name (APP-CHECKLIST 43aj): a count
alone stays right when the wrong photo was deleted and a kept one went with it.

    python3 check_trash.py <Photos.sqlite> <flow name>

The photos come from make_photos.py, named kt-01.jpg ... kt-16.jpg; iOS keeps each file's original name beside the
asset (ZADDITIONALASSETATTRIBUTES.ZORIGINALFILENAME). A month's cards run oldest first, so:
  March  kt-01 kept, kt-02 and kt-03 tossed            (flow 01 bins them, 01b deletes them)
  April  kt-04 to kt-07, never deleted                  (flow 04 only sorts into the app's own bin)
  May    kt-08 to kt-10, never deleted                  (flow 02 only looks)
  June   kt-11 to kt-13 and kt-14 to kt-16: flow 03 deletes two of each set and keeps the one the app picks.
Prints what it found; exits 1 when the set is wrong or the names cannot be read (an unreadable database fails).
"""
import sqlite3
import sys

MARCH_TOSSED = {'kt-02.jpg', 'kt-03.jpg'}
JUNE_SETS = [{'kt-11.jpg', 'kt-12.jpg', 'kt-13.jpg'}, {'kt-14.jpg', 'kt-15.jpg', 'kt-16.jpg'}]
ALL = {'kt-%02d.jpg' % i for i in range(1, 17)}


def trashed_names(db):
    con = sqlite3.connect('file:%s?mode=ro' % db, uri=True)
    try:
        rows = con.execute(
            'select a.ZTRASHEDSTATE, lower(x.ZORIGINALFILENAME) from ZASSET a '
            'join ZADDITIONALASSETATTRIBUTES x on x.ZASSET = a.Z_PK').fetchall()
    finally:
        con.close()
    names = [n for _, n in rows]
    return {n for t, n in rows if t == 1}, names


def verdict(flow, trashed, names):
    """The problems with what is in Recently Deleted after this flow; empty when right."""
    bad = []
    missing = ALL - set(names)
    if missing:
        bad.append('test photos not in the library at all: ' + ', '.join(sorted(missing)))
    stray = trashed - ALL
    if stray:
        bad.append('photos that are not test photos were deleted: ' + ', '.join(sorted(stray)))
    if flow.startswith('01-'):
        want = set()
    elif flow.startswith('01b-') or flow.startswith('02-'):
        want = MARCH_TOSSED
    else:
        want = None  # 03 and 04: March's two plus two of each June set
    if want is not None:
        if trashed != want:
            bad.append('needed exactly %s, found %s' % (sorted(want) or 'none', sorted(trashed) or 'none'))
        return bad
    if not MARCH_TOSSED <= trashed:
        bad.append('the two photos deleted in flow 01b are no longer there: ' + ', '.join(sorted(MARCH_TOSSED - trashed)))
    for s in JUNE_SETS:
        if len(trashed & s) != 2:
            bad.append('needed two of %s deleted, found %s' % (sorted(s), sorted(trashed & s) or 'none'))
    rest = trashed - MARCH_TOSSED - JUNE_SETS[0] - JUNE_SETS[1]
    if rest:
        bad.append('photos no flow deleted are in Recently Deleted: ' + ', '.join(sorted(rest)))
    return bad


def main():
    db, flow = sys.argv[1], sys.argv[2]
    try:
        trashed, names = trashed_names(db)
    except sqlite3.Error as e:
        print('FAILED: could not read photo names from %s (%s); the columns ZASSET has: %s' % (db, e, columns(db)))
        return 1
    bad = verdict(flow, trashed, names)
    if bad:
        print('FAILED: Recently Deleted after %s: %s' % (flow, '; '.join(bad)))
        return 1
    print('Photo library: Recently Deleted holds %s after %s (ok)' % (', '.join(sorted(trashed)) or 'nothing', flow))
    return 0


def columns(db):
    try:
        con = sqlite3.connect('file:%s?mode=ro' % db, uri=True)
        return ', '.join(r[1] for r in con.execute('pragma table_info(ZASSET)'))
    except sqlite3.Error as e:
        return 'unreadable (%s)' % e


if __name__ == '__main__':
    sys.exit(main())
