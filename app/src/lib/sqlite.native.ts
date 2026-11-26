// On the phone: the saved state lives in one SQLite database (expo-sqlite), in the app's own Documents/SQLite folder,
// which iOS never purges (not a cache) and includes in the phone's backups. docs/save-layer-playbook.md, "SQLite layer".
import * as SQLite from 'expo-sqlite';

import type { Param, Sql, SqlDb } from './sql';

export const DB_NAME = 'keepandtoss.db';

type Conn = Pick<SQLite.SQLiteDatabase, 'runAsync' | 'getAllAsync' | 'execAsync'>;
/** expo-sqlite on iOS binds text only up to its first NUL character, so "ph://A<NUL>x" would be saved, and looked up,
 *  as "ph://A": another photo (Codex SQLite read 3, High 2). Such text is refused here, loudly, never cut silently; the
 *  layer above keeps NUL out of everything it writes (model.validId, db.nulSafe). */
const NUL = String.fromCharCode(0);
function bound(params: readonly Param[]): Param[] {
  for (const p of params) if (typeof p === 'string' && p.includes(NUL)) throw new Error('text with a NUL character cannot be saved');
  return params as Param[];
}
const wrap = (c: Conn): Sql => ({
  run: async (sql, params = []) => (await c.runAsync(sql, bound(params))).changes,
  all: async <T>(sql: string, params: readonly Param[] = []) => c.getAllAsync<T>(sql, bound(params)),
  exec: sql => c.execAsync(sql),
});

/** Opens the database. Throws when it cannot be opened or read (the phone still locked after a restart: iOS keeps the
 *  file encrypted until the first unlock); the caller treats that as "could not be read", never as "nothing saved". */
export async function openDb(): Promise<SqlDb> {
  const d = await SQLite.openDatabaseAsync(DB_NAME);
  try {
    // WAL: a commit is one append to the log, readers never block the writer, and a kill mid-write leaves the last
    // commit whole. The mode is stored in the file; asked for on every open, it is a no-op once set.
    await d.execAsync('PRAGMA journal_mode = WAL;');
  } catch (e) {
    await d.closeAsync().catch(() => {});
    throw e;
  }
  return {
    ...wrap(d),
    // Exclusive: its own connection, so nothing outside the transaction can run inside it, and a write elsewhere while
    // it is open fails ("database is locked") rather than joining it. Commit or roll back, never half.
    async tx<T>(f: (t: Sql) => Promise<T>): Promise<T> {
      let out: { v: T } | null = null;
      await d.withExclusiveTransactionAsync(async t => {
        out = { v: await f(wrap(t)) };
      });
      if (!out) throw new Error('transaction did not run');
      return (out as { v: T }).v;
    },
    close: () => d.closeAsync(),
  };
}
