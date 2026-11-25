// On the phone: the saved state lives in one SQLite database (expo-sqlite), in the app's own Documents/SQLite folder,
// which iOS never purges (not a cache) and includes in the phone's backups. docs/save-layer-playbook.md, "SQLite layer".
import * as SQLite from 'expo-sqlite';

import type { Param, Sql, SqlDb } from './sql';

export const DB_NAME = 'keepandtoss.db';

type Conn = Pick<SQLite.SQLiteDatabase, 'runAsync' | 'getAllAsync' | 'execAsync'>;
const wrap = (c: Conn): Sql => ({
  run: async (sql, params = []) => (await c.runAsync(sql, params as Param[])).changes,
  all: <T>(sql: string, params: readonly Param[] = []) => c.getAllAsync<T>(sql, params as Param[]),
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
