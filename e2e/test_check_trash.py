"""check_trash.py tried on small hand-made photo databases before it gates a build (APP-CHECKLIST 43ad), with
samples that must fail. Run: python3 test_check_trash.py (plain Python, no Mac needed)."""
import os
import sqlite3
import subprocess
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent


def library(path, trashed, extra=()):
    """A cut-down Photos.sqlite: the two tables and columns check_trash.py reads, as iOS lays them out."""
    con = sqlite3.connect(path)
    con.execute('create table ZASSET (Z_PK integer primary key, ZTRASHEDSTATE integer, ZFILENAME text)')
    con.execute('create table ZADDITIONALASSETATTRIBUTES (Z_PK integer primary key, ZASSET integer, ZORIGINALFILENAME text)')
    names = ['kt-%02d.jpg' % i for i in range(1, 17)] + list(extra)
    for i, n in enumerate(names, 1):
        # iOS renames the file itself (IMG_0001.JPG) and keeps the name it was imported with beside it.
        con.execute('insert into ZASSET values (?, ?, ?)', (i, 1 if n in trashed else 0, 'IMG_%04d.JPG' % i))
        con.execute('insert into ZADDITIONALASSETATTRIBUTES values (?, ?, ?)', (100 + i, i, n.upper() if i % 2 else n))
    con.commit()
    con.close()


def run(db, flow):
    return subprocess.run([sys.executable, str(HERE / 'check_trash.py'), str(db), flow], capture_output=True, text=True)


CASES = [
    # (flow, trashed, extra photos, should pass)
    ('01-sort-and-delete', set(), (), True),
    ('01-sort-and-delete', {'kt-02.jpg'}, (), False),  # Don't Allow deleted something anyway
    ('01b-delete', {'kt-02.jpg', 'kt-03.jpg'}, (), True),
    ('01b-delete', {'kt-01.jpg', 'kt-03.jpg'}, (), False),  # right count, the kept photo went instead
    ('02-smart-clear', {'kt-02.jpg', 'kt-03.jpg'}, (), True),
    ('03-similar-and-delete', {'kt-02.jpg', 'kt-03.jpg', 'kt-11.jpg', 'kt-13.jpg', 'kt-14.jpg', 'kt-15.jpg'}, (), True),
    ('03-similar-and-delete', {'kt-02.jpg', 'kt-03.jpg', 'kt-11.jpg', 'kt-12.jpg', 'kt-13.jpg', 'kt-15.jpg'}, (), False),
    ('03-similar-and-delete', {'kt-02.jpg', 'kt-08.jpg', 'kt-11.jpg', 'kt-13.jpg', 'kt-14.jpg', 'kt-15.jpg'}, (), False),
    ('04-finger-swipes', {'kt-02.jpg', 'kt-03.jpg', 'kt-12.jpg', 'kt-13.jpg', 'kt-14.jpg', 'kt-16.jpg'}, (), True),
    ('04-finger-swipes', {'kt-02.jpg', 'kt-03.jpg', 'kt-12.jpg', 'kt-13.jpg', 'kt-14.jpg', 'kt-16.jpg', 'kt-05.jpg'}, (), False),
    ('01b-delete', {'kt-02.jpg', 'kt-03.jpg', 'img_9999.heic'}, ('img_9999.heic',), False),  # not a test photo
]


def main():
    bad = 0
    with tempfile.TemporaryDirectory() as d:
        for i, (flow, trashed, extra, ok) in enumerate(CASES):
            db = os.path.join(d, 'lib%d.sqlite' % i)
            library(db, trashed, extra)
            r = run(db, flow)
            if (r.returncode == 0) != ok:
                bad += 1
                print('WRONG: %s with %s should %s: %s' % (flow, sorted(trashed), 'pass' if ok else 'fail', r.stdout.strip()))
        # A database without the name table fails, never passes.
        db = os.path.join(d, 'broken.sqlite')
        con = sqlite3.connect(db)
        con.execute('create table ZASSET (Z_PK integer primary key, ZTRASHEDSTATE integer)')
        con.close()
        r = run(db, '01b-delete')
        if r.returncode == 0 or 'columns ZASSET has' not in r.stdout:
            bad += 1
            print('WRONG: a library without names should fail and list the columns: ' + r.stdout.strip())
    print('check_trash.py: %d of %d samples judged right' % (len(CASES) + 1 - bad, len(CASES) + 1))
    return 1 if bad else 0


if __name__ == '__main__':
    sys.exit(main())
