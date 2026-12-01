// Tests only: what is committed in the app's database (the sql.js stand-in in __mocks__/expo-sqlite.ts), read the way
// 1.1.0's marks.json was, so a test can say "this is saved" without knowing the tables. Not a test file itself.
import type { Ctl } from '../../../__mocks__/expo-sqlite';

export const DB = 'keepandtoss.db';

/** The fake phone's SQLite: fault points, kill/restart and the committed bytes. Load expo-sqlite (the store does) first. */
export function sq(): Ctl {
  const c = (globalThis as { __sqlite?: Ctl }).__sqlite;
  if (!c) throw new Error('expo-sqlite is not loaded yet');
  return c;
}

export type Saved = {
  kept: string[];
  /** In Bin order. */
  tossed: string[];
  held: string[];
  pending: string[];
  deleted: number;
  /** Burst frames the Bin keeps a picture of (1.1.0's hidden.json). */
  hidden: string[];
  quota: { day: string; used: number; past?: Record<string, number>; floor?: string } | null;
  aside: boolean;
  /** The 1.1.0 import: null (none yet), 'done' (committed, old files kept), 'removing' (unchanged or reset: only removed from now on), 'clean' (old files removed). */
  import: string | null;
  meta: Record<string, string>;
};

/** What a restarted app would read, or null when there is no database at all. */
export function saved(): Saved | null {
  const c = sq();
  if (!c.disk.has(DB)) return null;
  const has = c.peek<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'decision'");
  if (!has.length) return null;
  const ids = (sql: string) => c.peek<{ id: string }>(sql).map(r => r.id);
  const meta = Object.fromEntries(c.peek<{ k: string; v: string }>('SELECT k, v FROM meta').map(r => [r.k, r.v]));
  const charges = c.peek<{ day: string; used: number }>('SELECT day, used FROM charge ORDER BY day');
  let quota: Saved['quota'] = null;
  if (meta['quota.day']) {
    const day = meta['quota.day'];
    const past: Record<string, number> = {};
    let used = 0;
    for (const ch of charges) {
      if (ch.day === day) used = ch.used;
      else past[ch.day] = ch.used;
    }
    quota = { day, used, ...(Object.keys(past).length ? { past } : {}), ...(meta['quota.floor'] ? { floor: meta['quota.floor'] } : {}) };
  }
  return {
    kept: ids("SELECT id FROM decision WHERE kind = 'keep' ORDER BY ord, id"),
    tossed: ids("SELECT id FROM decision WHERE kind = 'toss' ORDER BY ord, id"),
    held: ids('SELECT id FROM hold ORDER BY id'),
    pending: ids('SELECT id FROM pending ORDER BY id'),
    deleted: c.peek<{ n: number }>("SELECT n FROM tally WHERE name = 'deleted'")[0]?.n ?? 0,
    hidden: ids('SELECT id FROM frame ORDER BY id'),
    quota,
    aside: 'aside' in meta,
    import: meta.import ?? null,
    meta,
  };
}

/** As saved(), but a test that expects a database fails here, not on a null. */
export function must(): Saved {
  const s = saved();
  if (!s) throw new Error('nothing is saved in the database');
  return s;
}

/** The phone's storage is full (or failing): every write and every commit fails; reads still work. */
export function diskFull(on: boolean): void {
  sq().failWhen = on ? (_n, sql) => /^\s*(INSERT|UPDATE|DELETE|REPLACE|COMMIT|END|PRAGMA user_version =|CREATE)/i.test(sql) : null;
}

/** Waits for the SQLite engine to load (once per test file): call in beforeAll where a test counts microtask turns. */
export function warm(): Promise<void> {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return (require('expo-sqlite') as { loaded: Promise<void> }).loaded;
}

/** Lets every queued job, transaction and timer-free promise chain finish. */
export async function settle(rounds = 3): Promise<void> {
  for (let i = 0; i < rounds; i++) await new Promise(r => setTimeout(r, 0));
}

const ctl = () => (globalThis as { __sqlite?: Ctl }).__sqlite;

/** A new phone for the next test: the app closed and no database at all. Safe before expo-sqlite has loaded. */
export function newPhone(): void {
  ctl()?.restart();
  ctl()?.wipe();
}

/** The app is closed and opened again: open handles are gone and fault points cleared; what was committed stays. */
export function relaunch(): void {
  ctl()?.restart();
}
