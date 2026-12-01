// The small adapter between the save layer (db.ts) and SQLite (docs/save-layer-playbook.md, "SQLite layer"). The app
// uses expo-sqlite behind it (sqlite.native.ts); the tests use the same file over a real SQLite engine (sql.js).
export type Param = string | number | null;

export interface Sql {
  /** Runs one statement; the number of rows it changed. */
  run(sql: string, params?: readonly Param[]): Promise<number>;
  all<T>(sql: string, params?: readonly Param[]): Promise<T[]>;
  /** Runs one or more statements with no parameters (the schema). */
  exec(sql: string): Promise<void>;
}

export interface SqlDb extends Sql {
  /** One transaction: everything `f` runs commits together, or, if anything throws, none of it does. */
  tx<T>(f: (t: Sql) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}
