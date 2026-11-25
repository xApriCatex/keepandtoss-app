// Tests only: expo-sqlite over a real SQLite engine (sql.js, compiled from SQLite's own C source), so transactions,
// rollback, triggers and constraints are SQLite's, not a stand-in's. The app's adapter (src/lib/sqlite.native.ts) runs
// on top unchanged. What only the tests have:
// - "disk": the bytes of each database as of its last commit, kept on globalThis so a restarted app (jest.resetModules)
//   reads what the killed one committed, and nothing it had not;
// - fault points: every statement (and every open) is numbered; one may be made to fail, to kill the app before or
//   after it runs, or to wait (a slow write); the phone may be "locked", so the file cannot be opened or read.
// Statements of a killed app never settle: nothing it would have done after the kill happens.
/* eslint-disable @typescript-eslint/no-require-imports */
type SqlJsDb = {
  run(sql: string, params?: unknown[]): void;
  exec(sql: string): unknown;
  prepare(sql: string): {
    bind(p: unknown[]): void;
    step(): boolean;
    getAsObject(): Record<string, unknown>;
    free(): void;
  };
  getRowsModified(): number;
  export(): Uint8Array;
  close(): void;
};
type SqlJs = { Database: new (data?: Uint8Array) => SqlJsDb };

export type Ctl = {
  disk: Map<string, Uint8Array>;
  /** The app's run: a restart starts a new one. Handles from an older run never settle again. */
  gen: number;
  dead: boolean;
  /** Statements (and opens) so far in this run, and each one's text. */
  count: number;
  log: string[];
  failAt: number | null;
  killAt: number | null;
  killAfter: number | null;
  /** The statement runs (a COMMIT commits), then reports failure: iOS can fail a transaction after its COMMIT. */
  failAfter: number | null;
  failWhen: ((n: number, sql: string) => boolean) | null;
  gate: ((n: number, sql: string) => Promise<void> | void) | null;
  locked: boolean;
  /** The app is killed now: what it has not committed is lost. */
  kill(): void;
  /** A new run of the app, with no fault points set. */
  restart(): void;
  /** No database on the phone at all (a fresh install, or a reinstall). */
  wipe(): void;
  /** The committed contents, read through a fresh connection (for checks). */
  peek<T = Record<string, unknown>>(sql: string, name?: string): T[];
};

const g = globalThis as { __sqlite?: Ctl; __sqljs?: SqlJs };
// sql-wasm-inline: one file, the WebAssembly embedded (nothing to fetch).
let SQL: SqlJs | null = g.__sqljs ?? null;
const ready: Promise<void> = SQL
  ? Promise.resolve()
  : (require('sql.js/dist/sql-wasm-inline.js') as () => Promise<SqlJs>)().then(s => {
      SQL = g.__sqljs = s;
    });
/** Tests only: resolves once the engine is loaded (a real wait, not a microtask), so a test can count turns after it. */
export const loaded = ready;
// The shared controls below were made by whichever copy of this module loaded first, which may still be loading its
// engine when a later copy has finished: any loaded engine will do, they are the same SQLite.
const engine = (): SqlJs => {
  const e = SQL ?? g.__sqljs;
  if (!e) throw new Error('sql.js is not loaded yet');
  return e;
};

type Live = { gen: number; db: SqlJsDb; inTx: boolean };
// Shared by every copy of this module (each app launch in a test loads a new copy), so an older run's connection is
// found and closed when a new run opens the file.
const live: Map<string, Live> = ((g as { __sqliteLive?: Map<string, Live> }).__sqliteLive ??= new Map());

const ctl: Ctl = (g.__sqlite ??= {
  disk: new Map(),
  gen: 1,
  dead: false,
  count: 0,
  log: [],
  failAt: null,
  killAt: null,
  killAfter: null,
  failAfter: null,
  failWhen: null,
  gate: null,
  locked: false,
  kill() {
    this.dead = true;
  },
  restart() {
    this.gen++;
    this.dead = false;
    this.count = 0;
    this.log = [];
    this.failAt = this.killAt = this.killAfter = this.failAfter = null;
    this.failWhen = this.gate = null;
    this.locked = false;
  },
  wipe() {
    this.disk.clear();
  },
  peek<T>(sql: string, name = 'keepandtoss.db'): T[] {
    const bytes = this.disk.get(name);
    const db = new (engine().Database)(bytes);
    try {
      return rows(db, sql, []) as T[];
    } finally {
      db.close();
    }
  },
});

const never = <T>() => new Promise<T>(() => {});

function rows(db: SqlJsDb, sql: string, params: unknown[]) {
  const st = db.prepare(sql);
  try {
    st.bind(params);
    const out: Record<string, unknown>[] = [];
    while (st.step()) out.push(st.getAsObject());
    return out;
  } finally {
    st.free();
  }
}

function conn(name: string, gen: number): Live {
  let l = live.get(name);
  if (!l || l.gen !== gen) {
    // The older run's connection is never used again (its statements never settle): closed, or sql.js's memory fills
    // up after a few hundred restarts and every later open fails (a long random run, 2026-11-25).
    l?.db.close();
    l = { gen, db: new (engine().Database)(ctl.disk.get(name)), inTx: false };
    live.set(name, l);
  }
  return l;
}

/** One numbered step: the fault points, then `f`. */
async function step<T>(gen: number, sql: string, f: () => T): Promise<T> {
  if (gen !== ctl.gen || ctl.dead) return never();
  const n = ++ctl.count;
  ctl.log.push(sql);
  if (ctl.gate) await ctl.gate(n, sql);
  if (gen !== ctl.gen || ctl.dead) return never();
  if (ctl.killAt === n) {
    ctl.dead = true;
    return never();
  }
  // ROLLBACK is never made to fail: SQLite can always roll back (a full disk does not stop it).
  const rollback = word(sql) === 'ROLLBACK';
  if (ctl.locked && !rollback) throw new Error('unable to open database file (the phone is locked)');
  if (!rollback && (ctl.failAt === n || ctl.failWhen?.(n, sql))) throw new Error(`disk I/O error (injected at statement ${n})`);
  const out = f();
  if (ctl.killAfter === n) {
    ctl.dead = true;
    return never();
  }
  if (!rollback && ctl.failAfter === n) throw new Error(`disk I/O error (injected after statement ${n})`);
  return out;
}

const params = (p: unknown[]): unknown[] => (p.length === 1 && Array.isArray(p[0]) ? (p[0] as unknown[]) : p);
const word = (sql: string) => sql.trim().split(/\s+/)[0].toUpperCase();

class Handle {
  constructor(
    readonly name: string,
    readonly gen: number,
    readonly isTx: boolean,
  ) {}
  private get l() {
    return conn(this.name, this.gen);
  }
  /** The main connection may not run anything while a transaction holds the file (it would join or block it). */
  private guard() {
    if (!this.isTx && this.l.inTx) throw new Error('database is locked');
  }
  /** Outside a transaction every statement commits by itself. */
  private settle(sql: string) {
    const l = this.l;
    const w = word(sql);
    if (this.isTx) {
      if (w === 'BEGIN') l.inTx = true;
      if (w === 'COMMIT' || w === 'END') {
        l.inTx = false;
        ctl.disk.set(this.name, l.db.export());
      }
      if (w === 'ROLLBACK') l.inTx = false;
    } else ctl.disk.set(this.name, l.db.export());
  }
  execAsync(sql: string): Promise<void> {
    return step(this.gen, sql, () => {
      this.guard();
      try {
        this.l.db.exec(sql);
      } catch (e) {
        // A failed COMMIT leaves the transaction open; ROLLBACK follows. A failed BEGIN leaves none.
        if (word(sql) === 'ROLLBACK') this.l.inTx = false;
        throw e;
      }
      this.settle(sql);
    });
  }
  runAsync(sql: string, ...p: unknown[]): Promise<{ lastInsertRowId: number; changes: number }> {
    return step(this.gen, sql, () => {
      this.guard();
      this.l.db.run(sql, params(p));
      const changes = this.l.db.getRowsModified();
      if (!this.isTx) this.settle(sql);
      return { lastInsertRowId: 0, changes };
    });
  }
  getAllAsync<T>(sql: string, ...p: unknown[]): Promise<T[]> {
    return step(this.gen, sql, () => {
      this.guard();
      return rows(this.l.db, sql, params(p)) as T[];
    });
  }
  async getFirstAsync<T>(sql: string, ...p: unknown[]): Promise<T | null> {
    const r = await this.getAllAsync<T>(sql, ...p);
    return r[0] ?? null;
  }
  // As expo-sqlite's own (SQLiteDatabase.withExclusiveTransactionAsync): BEGIN, the task on its own connection, COMMIT;
  // anything thrown rolls back.
  async withExclusiveTransactionAsync(task: (txn: Handle) => Promise<void>): Promise<void> {
    await step(this.gen, 'OPEN (transaction connection)', () => {
      if (this.l.inTx) throw new Error('database is locked');
    });
    const t = new Handle(this.name, this.gen, true);
    let error: unknown;
    try {
      await t.execAsync('BEGIN');
      await task(t);
      await t.execAsync('COMMIT');
    } catch (e) {
      try {
        await t.execAsync('ROLLBACK');
      } catch {}
      error = e;
    }
    if (error) throw error;
  }
  async withTransactionAsync(task: () => Promise<void>): Promise<void> {
    await this.withExclusiveTransactionAsync(() => task());
  }
  async closeAsync(): Promise<void> {}
}

export async function openDatabaseAsync(name: string): Promise<Handle> {
  await ready;
  const gen = ctl.gen;
  await step(gen, `OPEN ${name}`, () => conn(name, gen));
  return new Handle(name, gen, false);
}

export const defaultDatabaseDirectory = 'Documents/SQLite';
