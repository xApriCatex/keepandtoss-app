"""Makes kt-b1, kt-b2 and kt-b3 one burst in a simulator's photo database (run with the simulator shut down), for
the upgrade run (e2e/upgrade.sh): kt-b1 the burst's own photo, kt-b2 and kt-b3 its spare frames.

    python3 mark_burst.py <Photos.sqlite> <burst uuid>

Values as Photos itself stores a burst (community notes on the Photos database, osxphotos): ZAVALANCHEPICKTYPE 52 on
the key photo (key + default pick), 2 on a spare frame; spare frames are not visible in the library (state 2).
Some of the database's own triggers on ZASSET need SQLite modules or functions only Photos has. If the update hits
one, those triggers are set aside for this one update and put back exactly as they were, and each is named.
"""
import sqlite3
import sys

NAMES = "select a.Z_PK from ZASSET a join ZADDITIONALASSETATTRIBUTES x on x.ZASSET = a.Z_PK where lower(x.ZORIGINALFILENAME)"


def update(con, burst):
    asset = {r[1] for r in con.execute('pragma table_info(ZASSET)')}
    extra = {r[1] for r in con.execute('pragma table_info(ZADDITIONALASSETATTRIBUTES)')}
    # Avalanche kind 1 marks a burst member on recent iOS (community reports); without it PhotoKit saw no burst.
    kind = ', ZAVALANCHEKIND = 1' if 'ZAVALANCHEKIND' in asset else ''
    con.execute("update ZASSET set ZAVALANCHEUUID = ?%s where Z_PK in (%s in ('kt-b1.jpg', 'kt-b2.jpg', 'kt-b3.jpg'))" % (kind, NAMES), (burst,))
    con.execute("update ZASSET set ZAVALANCHEPICKTYPE = 52, ZVISIBILITYSTATE = 0 where Z_PK in (%s = 'kt-b1.jpg')" % NAMES)
    con.execute("update ZASSET set ZAVALANCHEPICKTYPE = 2, ZVISIBILITYSTATE = 2 where Z_PK in (%s in ('kt-b2.jpg', 'kt-b3.jpg'))" % NAMES)
    if 'ZCLOUDAVALANCHEPICKTYPE' in extra:
        for name, pick in (('kt-b1.jpg', 52), ('kt-b2.jpg', 2), ('kt-b3.jpg', 2)):
            con.execute("update ZADDITIONALASSETATTRIBUTES set ZCLOUDAVALANCHEPICKTYPE = ? where lower(ZORIGINALFILENAME) = ?", (pick, name))


def main():
    db, burst = sys.argv[1], sys.argv[2]
    con = sqlite3.connect(db, isolation_level=None)
    con.execute('begin immediate')
    try:
        update(con, burst)
    except sqlite3.OperationalError as e:
        con.execute('rollback')
        print('direct update refused (%s); setting the ZASSET update triggers aside for it' % e)
        con.execute('begin immediate')
        trig = con.execute("select name, sql from sqlite_master where type = 'trigger' and tbl_name = 'ZASSET' "
                           "and sql like '%UPDATE%'").fetchall()
        for name, _ in trig:
            con.execute('drop trigger "%s"' % name.replace('"', '""'))
        update(con, burst)
        for name, sql in trig:
            con.execute(sql)
        print('  %d triggers set aside and put back: %s' % (len(trig), ', '.join(n for n, _ in trig)))
    con.execute('commit')
    rows = con.execute("select lower(x.ZORIGINALFILENAME), a.ZAVALANCHEUUID, a.ZAVALANCHEPICKTYPE, a.ZVISIBILITYSTATE, a.ZAVALANCHEKIND "
                       "from ZASSET a join ZADDITIONALASSETATTRIBUTES x on x.ZASSET = a.Z_PK "
                       "where lower(x.ZORIGINALFILENAME) like 'kt-b%' order by 1").fetchall()
    con.close()
    for r in rows:
        print('  %s %s pick %s visibility %s kind %s' % r)
    if len(rows) != 3 or any(r[1] != burst for r in rows):
        sys.exit('the three frames are not one burst')


if __name__ == '__main__':
    main()
