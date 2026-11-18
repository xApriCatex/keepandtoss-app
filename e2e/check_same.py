"""After a Cancel nothing at all may have changed (APP-CHECKLIST 43ao): every field of every stored row is compared
with a snapshot taken just before, not counts or one entry. A Cancel that moves, rewrites or deletes a row with the
totals kept passes a count check; it fails this one.

    python3 check_same.py dump <database> <snapshot.json> [--query "<sql>" ...]
    python3 check_same.py same <database> <snapshot.json> [--query "<sql>" ...]
    python3 check_same.py same <database> <snapshot.json> [--query "<sql>" ...] [--drop <value> ...]
    python3 check_same.py --selftest

--drop leaves out, on both sides, every row whose first column is that value: after deleting one item, the item
itself is dropped and every other row must still be exactly as before, field by field (APP-CHECKLIST 43as).

With no --query, every table of the database is read whole (every column, every row). With --query, only what those
queries return is compared (for a database another program also writes, such as the simulator's photo library).
Exits 1 when anything differs, the database cannot be read, or the snapshot holds no rows at all (nothing proves
nothing). The self-test judges hand-made databases, including ones that must fail (43ad).
"""
import json
import sqlite3
import sys
import tempfile
from pathlib import Path


def read(db, queries=None):
    if not Path(db).is_file():
        raise sqlite3.Error('no database file at %s' % db)
    con = sqlite3.connect('file:%s?mode=ro' % db, uri=True)
    try:
        if not queries:
            names = [r[0] for r in con.execute(
                "select name from sqlite_master where type = 'table' and name not like 'sqlite_%' order by name")]
            queries = ['select * from "%s"' % n for n in names]
        out = {}
        for q in queries:
            rows = [json.dumps(list(r), default=lambda b: b.hex() if isinstance(b, bytes) else str(b))
                    for r in con.execute(q)]
            out[q] = sorted(rows)
        return out
    finally:
        con.close()


def drop_rows(rows, drop):
    """The rows without those whose first column is one of the values in drop."""
    if not drop:
        return rows
    return {q: [r for r in v if not (json.loads(r) or [None])[0] in drop] for q, v in rows.items()}


def compare(before, now, drop=()):
    """The differences, as lines; empty when every row of every table or query is exactly as before."""
    before, now = drop_rows(before, drop), drop_rows(now, drop)
    bad = []
    for q in sorted(set(before) | set(now)):
        a, b = before.get(q), now.get(q)
        if a is None or b is None:
            bad.append('%s: %s' % (q, 'new' if a is None else 'no longer readable'))
            continue
        gone = [r for r in a if r not in b]
        new = [r for r in b if r not in a]
        if gone or new:
            bad.append('%s: %d rows changed or gone, %d new or changed%s%s' % (
                q, len(gone), len(new), ' (first before: %s)' % gone[0][:160] if gone else '',
                ' (first now: %s)' % new[0][:160] if new else ''))
    return bad


def run(cmd, db, snap, queries, drop=()):
    try:
        rows = read(db, queries)
    except sqlite3.Error as e:
        print('FAILED: could not read %s: %s' % (db, e))
        return 1
    total = sum(len(v) for v in rows.values())
    if cmd == 'dump':
        if total == 0:
            print('FAILED: the snapshot of %s holds no rows at all, so a later compare would prove nothing' % db)
            return 1
        Path(snap).write_text(json.dumps(rows))
        print('Snapshot: %d rows in %d tables kept to compare after the Cancel' % (total, len(rows)))
        return 0
    try:
        before = json.loads(Path(snap).read_text())
    except (OSError, ValueError) as e:
        print('FAILED: no snapshot to compare with (%s)' % e)
        return 1
    bad = compare(before, rows, drop)
    kept = sum(len(v) for v in drop_rows(rows, drop).values())
    if drop and kept == 0:
        bad.append('nothing left to compare once %s are left out' % ', '.join(drop))
    if bad:
        print('FAILED: the stored data changed: ' + '; '.join(bad))
        return 1
    print('Stored data: every field of all %d rows in %d tables is exactly as before%s (ok)' % (
        kept, len(rows), ' (left out: %s)' % ', '.join(drop) if drop else ''))
    return 0


def selftest():
    schema = ("create table entry (id text primary key, business text, amount integer, title text);"
              "create table setting (key text primary key, value text);"
              "insert into entry values ('e1', 'b1', 25000, 'Mrs Patel'), ('e2', 'b1', 1250, 'Screwfix');"
              "insert into setting values ('haptics', 'true');")
    changes = {
        'nothing changed passes': ('', True),
        'a field rewritten fails': ("update entry set title = 'Mrs Patil' where id = 'e1'", False),
        'a row moved, counts and totals kept, fails': ("update entry set business = 'b2' where id = 'e2'", False),
        'a row deleted and another added (same count) fails': (
            "delete from entry where id = 'e2'; insert into entry values ('e3', 'b1', 1250, 'Screwfix')", False),
        'a setting changed fails': ("update setting set value = 'false'", False),
        'a new table fails': ("create table extra (x)", False),
        'same rows read in another order pass': (
            "create temp table t as select * from entry; delete from entry; "
            "insert into entry select * from t order by id desc", True),
    }
    wrong = []
    with tempfile.TemporaryDirectory() as d:
        for i, (name, (sql, want_ok)) in enumerate(changes.items()):
            db, snap = Path(d) / ('s%d.db' % i), Path(d) / ('s%d.json' % i)
            con = sqlite3.connect(db)
            con.executescript(schema)
            con.commit()
            con.close()
            rows = read(str(db))
            snap.write_text(json.dumps(rows))
            if sql:
                con = sqlite3.connect(db)
                con.executescript(sql)
                con.commit()
                con.close()
            ok = not compare(json.loads(snap.read_text()), read(str(db)))
            if ok != want_ok:
                wrong.append(name)
        # A missing database and an empty one must both fail rather than pass.
        if run('same', str(Path(d) / 'missing.db'), str(Path(d) / 's0.json'), None) == 0:
            wrong.append('a missing database fails')
        empty = Path(d) / 'empty.db'
        sqlite3.connect(empty).close()
        if run('dump', str(empty), str(Path(d) / 'empty.json'), None) == 0:
            wrong.append('an empty snapshot fails')
        # --query compares only what the query returns.
        q = ['select id, amount from entry']
        db = Path(d) / 'q.db'
        con = sqlite3.connect(db)
        con.executescript(schema)
        con.close()
        snapq = json.dumps(read(str(db), q))
        con = sqlite3.connect(db)
        con.executescript("update setting set value = 'x'")
        con.commit()
        con.close()
        if compare(json.loads(snapq), read(str(db), q)):
            wrong.append('a change outside the query passes')
        con = sqlite3.connect(db)
        con.executescript("update entry set amount = 1 where id = 'e1'")
        con.commit()
        con.close()
        if not compare(json.loads(snapq), read(str(db), q)):
            wrong.append('a change inside the query fails')
        # --drop (43as): one item deleted, its row left out; a neighbour changed alongside it must still fail.
        db = Path(d) / 'drop.db'
        con = sqlite3.connect(db)
        con.executescript(schema)
        con.close()
        snapd = json.loads(json.dumps(read(str(db))))
        con = sqlite3.connect(db)
        con.executescript("delete from entry where id = 'e2'")
        con.commit()
        con.close()
        if compare(snapd, read(str(db)), ('e2',)):
            wrong.append('one item deleted and left out passes')
        if not compare(snapd, read(str(db))):
            wrong.append('one item deleted, not left out, fails')
        con = sqlite3.connect(db)
        con.executescript("update entry set title = 'Mrs Patil' where id = 'e1'")
        con.commit()
        con.close()
        if not compare(snapd, read(str(db)), ('e2',)):
            wrong.append('a neighbour changed beside the deleted item fails')
    n = len(changes) + 7
    if wrong:
        print('FAILED: check_same.py misjudged: ' + '; '.join(wrong))
        return 1
    print('check_same.py self-test: all %d samples judged right (ok)' % n)
    return 0


def main():
    args = sys.argv[1:]
    if args == ['--selftest']:
        return selftest()
    if len(args) < 3 or args[0] not in ('dump', 'same'):
        print(__doc__)
        return 2
    cmd, db, snap, rest = args[0], args[1], args[2], args[3:]
    queries = [rest[i + 1] for i in range(len(rest) - 1) if rest[i] == '--query']
    drop = tuple(rest[i + 1] for i in range(len(rest) - 1) if rest[i] == '--drop')
    return run(cmd, db, snap, queries, drop)


if __name__ == '__main__':
    sys.exit(main())
