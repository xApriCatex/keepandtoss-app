// The saved state's one home (docs/save-layer-playbook.md, "SQLite layer"): one SQLite database on the phone. Every
// change is one transaction, so it lands whole or not at all; there are no copies, no renames and no notes to fall out
// of step. The browser preview keeps the same state in localStorage instead (no SQLite there).
import { parseMarks, validId, validItem } from './model';
import * as quota from './quota';
import type { Item } from './sessions';
import type { Param, Sql, SqlDb } from './sql';
import { openDb } from './sqlite';
import * as disk from './storage';

/** What the database holds, as the store sees it. Tosses are in Bin order. `pending`: photos handed to Photos to
 *  delete, its answer not applied yet. `aside`: the bytes of a damaged 1.1.0 choices file are kept (imported). */
export type Snap = {
  kept: ReadonlySet<string>;
  tossed: readonly string[];
  held: ReadonlySet<string>;
  deleted: number;
  quota: quota.Quota | null;
  frames: ReadonlyMap<string, Item>;
  pending: ReadonlySet<string>;
  aside: boolean;
  /** Start overs committed so far. A read that finds it higher than the model knew has found a Start over (even one
   *  that cleared no choice), so a Smart Clear set worked out before it is dropped (Codex SQLite read 3, High 1). */
  starts: number;
};
export const EMPTY: Snap = {
  kept: new Set(),
  tossed: [],
  held: new Set(),
  deleted: 0,
  quota: null,
  frames: new Map(),
  pending: new Set(),
  aside: false,
  starts: 0,
};
export type Notice = 'unreadable' | 'repaired' | null;
/** `unanswered`: the held Tosses whose delete was handed to Photos by an earlier run that was killed before it heard
 *  back (Photos may have deleted them). The store asks Photos about them once it can (store.healUnanswered). */
export type Loaded = { snap: Snap; notice: Notice; unanswered?: readonly string[] };

export interface Repo {
  /** Opens the database (creating or upgrading it), imports the 1.1.0 files the first time, turns deletes left
   *  unanswered by a kill into holds, and reads it all. Throws when it cannot be opened or read (the phone locked):
   *  never "nothing saved". */
  load(now: number): Promise<Loaded>;
  /** What the database holds now, read in a transaction of its own. Throws when it cannot be read. */
  read(): Promise<Snap>;
  /** Writes the change from `base` (what the database held at its last known commit) to `to` in one transaction, and
   *  returns what it holds after. Throws if it did not answer "committed" (it may have committed all the same: iOS can
   *  fail a transaction after its COMMIT, so the caller reads it again). `src`: what made the change, kept with each
   *  decision. `check`: a write before this one threw and could not be read back, so the transaction reads what is
   *  there first and writes only what the caller changed since `base` (merge): a change that did land is never undone
   *  by an older screen. */
  save(base: Snap, to: Snap, now: number, src: string, check: boolean): Promise<Snap>;
  /** The deletion gate. In one transaction: saves `base` -> `to`, then of `ids` takes the ones the database holds as
   *  Tosses, not held and not already out with Photos, records them as pending (frozen) and returns them: only the ones
   *  this call recorded. Nothing else is ever handed to Photos. */
  claim(base: Snap, to: Snap, ids: readonly string[], now: number): Promise<string[]>;
  /** The 1.1.0 import's notice has been seen: it is not shown again. Best effort. */
  seen(): Promise<void>;
}

/** The three-way merge after an unsure write (Codex SQLite read 1, High 1): what the database holds (`cur`) with the
 *  caller's own changes since `base` on top. A photo the caller did not change keeps what the database holds, so a
 *  choice that committed while it was reported as failed stands; a photo out with Photos keeps its decision. A photo's
 *  rows out with Photos that the caller never handed over are freed (never sent). The deleted total and the day's count
 *  only go up. */
export function merge(base: Snap, to: Snap, cur: Snap, now: Date): Snap {
  const pending = new Set([...to.pending].filter(id => cur.pending.has(id)));
  const kindOf = (s: Snap) => {
    const m = new Map<string, 'keep' | 'toss'>();
    for (const id of s.kept) m.set(id, 'keep');
    for (const id of s.tossed) if (!m.has(id)) m.set(id, 'toss');
    return m;
  };
  const kb = kindOf(base);
  const kt = kindOf(to);
  const kc = kindOf(cur);
  const kind = new Map<string, 'keep' | 'toss'>();
  for (const id of new Set([...kb.keys(), ...kt.keys(), ...kc.keys()])) {
    const k = pending.has(id) ? kc.get(id) : kt.get(id) !== kb.get(id) ? kt.get(id) : kc.get(id);
    if (k) kind.set(id, k);
  }
  const tossed = [...new Set([...cur.tossed, ...to.tossed])].filter(id => kind.get(id) === 'toss');
  const tset = new Set(tossed);
  const pick = (b: boolean, t: boolean, c: boolean) => (t !== b ? t : c);
  const held = new Set(
    [...new Set([...base.held, ...to.held, ...cur.held])].filter(id => tset.has(id) && pick(base.held.has(id), to.held.has(id), cur.held.has(id))),
  );
  const frames = new Map<string, Item>();
  for (const id of new Set([...base.frames.keys(), ...to.frames.keys(), ...cur.frames.keys()])) {
    const changed = itemText(to.frames.get(id)) !== itemText(base.frames.get(id));
    const i = changed ? to.frames.get(id) : cur.frames.get(id);
    if (i) frames.set(id, i);
  }
  return {
    kept: new Set([...kind].filter(([, k]) => k === 'keep').map(([id]) => id)),
    tossed,
    held,
    deleted: Math.max(to.deleted, cur.deleted),
    quota: qText(to.quota) !== qText(base.quota) ? quota.atLeast(cur.quota, to.quota, now) : cur.quota,
    frames,
    pending,
    aside: to.aside !== base.aside ? to.aside : cur.aside,
    starts: Math.max(to.starts, cur.starts),
  };
}

/** The same contents (what a transaction would write is nothing). */
export function same(a: Snap, b: Snap): boolean {
  if (a === b) return true;
  return (
    a.deleted === b.deleted &&
    a.aside === b.aside &&
    a.starts === b.starts &&
    sameSet(a.kept, b.kept) &&
    sameSet(a.held, b.held) &&
    sameSet(a.pending, b.pending) &&
    a.tossed.length === b.tossed.length &&
    a.tossed.every((id, i) => b.tossed[i] === id) &&
    qText(a.quota) === qText(b.quota) &&
    a.frames.size === b.frames.size &&
    [...a.frames].every(([id, i]) => b.frames.get(id) === i || itemText(b.frames.get(id)) === itemText(i))
  );
}
const sameSet = (a: ReadonlySet<string>, b: ReadonlySet<string>) => a === b || (a.size === b.size && [...a].every(x => b.has(x)));
const qText = (q: quota.Quota | null) => (q ? JSON.stringify(q) : '');
const itemText = (i: Item | undefined) => (i ? JSON.stringify(i) : '');

// ---- the schema ----
// One row per decision; per-day charges; the lifetime deletion total; the photos out with Photos; the holds; the burst
// frame index; and a few single values (meta). The rules that keep a photo safe are in the database itself, so no
// mistake in the code above it can break them: a hold is always of a Toss, only a Toss that is not held can be sent,
// and a photo out with Photos keeps its decision until Photos answers.
export const SCHEMA_VERSION = 1;
const SCHEMA_1 = `
CREATE TABLE decision (
  id TEXT PRIMARY KEY NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('keep', 'toss')),
  at INTEGER NOT NULL,
  src TEXT NOT NULL,
  ord INTEGER NOT NULL
);
CREATE TABLE hold (id TEXT PRIMARY KEY NOT NULL, why TEXT NOT NULL, at INTEGER NOT NULL);
CREATE TABLE charge (day TEXT PRIMARY KEY NOT NULL, used INTEGER NOT NULL CHECK (used >= 0));
CREATE TABLE tally (name TEXT PRIMARY KEY NOT NULL, n INTEGER NOT NULL CHECK (n >= 0));
CREATE TABLE pending (id TEXT PRIMARY KEY NOT NULL, at INTEGER NOT NULL, run TEXT NOT NULL);
CREATE TABLE frame (id TEXT PRIMARY KEY NOT NULL, item TEXT NOT NULL);
CREATE TABLE meta (k TEXT PRIMARY KEY NOT NULL, v TEXT NOT NULL);
CREATE TRIGGER hold_is_toss BEFORE INSERT ON hold
  WHEN NOT EXISTS (SELECT 1 FROM decision WHERE id = NEW.id AND kind = 'toss')
  BEGIN SELECT RAISE(ABORT, 'a hold must be of a Toss'); END;
CREATE TRIGGER pending_is_sendable BEFORE INSERT ON pending
  WHEN NOT EXISTS (SELECT 1 FROM decision WHERE id = NEW.id AND kind = 'toss')
    OR EXISTS (SELECT 1 FROM hold WHERE id = NEW.id)
  BEGIN SELECT RAISE(ABORT, 'only a Toss that is not held can be sent to Photos'); END;
CREATE TRIGGER frozen_update BEFORE UPDATE ON decision
  WHEN EXISTS (SELECT 1 FROM pending WHERE id = OLD.id)
  BEGIN SELECT RAISE(ABORT, 'Photos is deleting this photo'); END;
CREATE TRIGGER frozen_delete BEFORE DELETE ON decision
  WHEN EXISTS (SELECT 1 FROM pending WHERE id = OLD.id)
  BEGIN SELECT RAISE(ABORT, 'Photos is deleting this photo'); END;
CREATE TRIGGER hold_goes_with_keep AFTER UPDATE OF kind ON decision WHEN NEW.kind = 'keep'
  BEGIN DELETE FROM hold WHERE id = NEW.id; END;
CREATE TRIGGER hold_goes_with_decision AFTER DELETE ON decision
  BEGIN DELETE FROM hold WHERE id = OLD.id; END;
`;

/** Brings the schema up to date inside the caller's transaction (PRAGMA user_version is part of it: a kill mid-way
 *  leaves the old version, and the next launch does it again). A database from a newer app is not touched. */
export async function migrate(t: Sql): Promise<void> {
  const [{ user_version: v }] = await t.all<{ user_version: number }>('PRAGMA user_version');
  if (v > SCHEMA_VERSION) throw new Error(`database version ${v} is newer than this app`);
  if (v < 1) await t.exec(SCHEMA_1);
  // Version 2 and later go here, each one step: if (v < 2) { ... }
  if (v !== SCHEMA_VERSION) await t.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
}

// ---- writing ----
const CHUNK = 400;
const chunks = <T>(a: readonly T[]): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < a.length; i += CHUNK) out.push(a.slice(i, i + CHUNK));
  return out;
};
const marks = (n: number) => Array(n).fill('?').join(',');
async function each(t: Sql, sql: (q: string) => string, ids: readonly string[], head: Param[] = []) {
  for (const c of chunks(ids)) await t.run(sql(marks(c.length)), [...head, ...c]);
}

/** Writes the difference between two snapshots, in an order the database's own rules accept: deletes Photos has
 *  answered first (they unfreeze), then decisions, then holds, then the rest. */
export async function apply(t: Sql, from: Snap, to: Snap, now: number, src: string): Promise<void> {
  const unsent = [...from.pending].filter(id => !to.pending.has(id));
  await each(t, q => `DELETE FROM pending WHERE id IN (${q})`, unsent);

  const kind = (s: Snap) => {
    const m = new Map<string, 'keep' | 'toss'>();
    for (const id of s.kept) m.set(id, 'keep');
    for (const id of s.tossed) if (!m.has(id)) m.set(id, 'toss');
    return m;
  };
  const was = kind(from);
  const now_ = kind(to);
  const gone = [...was.keys()].filter(id => !now_.has(id));
  await each(t, q => `DELETE FROM decision WHERE id IN (${q})`, gone);
  const changed = [...now_].filter(([id, k]) => was.get(id) !== k);
  if (changed.length) {
    // New Tosses go to the end of the Bin, in the order they were made.
    const [{ top }] = await t.all<{ top: number | null }>('SELECT MAX(ord) AS top FROM decision');
    let ord = (top ?? 0) + 1;
    const pos = new Map(to.tossed.map((id, i) => [id, i]));
    changed.sort(([a], [b]) => (pos.get(a) ?? -1) - (pos.get(b) ?? -1));
    for (const [id, k] of changed)
      await t.run(
        `INSERT INTO decision (id, kind, at, src, ord) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET kind = excluded.kind, at = excluded.at, src = excluded.src, ord = excluded.ord`,
        [id, k, now, src, ord++],
      );
  }

  const unheld = [...from.held].filter(id => !to.held.has(id) && now_.get(id) === 'toss');
  await each(t, q => `DELETE FROM hold WHERE id IN (${q})`, unheld);
  // A Toss newly held, or one that was held and was rescued and tossed again in between: (re)written either way.
  const held = [...to.held].filter(id => !from.held.has(id) || was.get(id) !== 'toss');
  for (const id of held)
    await t.run('INSERT INTO hold (id, why, at) VALUES (?, ?, ?) ON CONFLICT (id) DO NOTHING', [id, src, now]);

  if (qText(from.quota) !== qText(to.quota)) await writeQuota(t, to.quota);
  if (from.deleted !== to.deleted)
    await t.run("INSERT INTO tally (name, n) VALUES ('deleted', ?) ON CONFLICT (name) DO UPDATE SET n = excluded.n", [to.deleted]);

  const unframed = [...from.frames.keys()].filter(id => !to.frames.has(id));
  await each(t, q => `DELETE FROM frame WHERE id IN (${q})`, unframed);
  for (const [id, i] of to.frames) {
    const old = from.frames.get(id);
    if (old === i || (old && itemText(old) === itemText(i))) continue;
    await t.run('INSERT INTO frame (id, item) VALUES (?, ?) ON CONFLICT (id) DO UPDATE SET item = excluded.item', [id, JSON.stringify(i)]);
  }

  if (from.aside && !to.aside) await t.run("DELETE FROM meta WHERE k = 'aside'");
  if (from.starts !== to.starts)
    await t.run("INSERT INTO meta (k, v) VALUES ('starts', ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v", [String(to.starts)]);
}

async function writeQuota(t: Sql, q: quota.Quota | null) {
  await t.run('DELETE FROM charge');
  await t.run("DELETE FROM meta WHERE k IN ('quota.day', 'quota.floor')");
  if (!q) return;
  const days: [string, number][] = [[q.day, q.used], ...Object.entries(q.past ?? {}).filter(([d]) => d !== q.day)];
  for (const [d, n] of days) await t.run('INSERT INTO charge (day, used) VALUES (?, ?)', [d, n]);
  await t.run("INSERT INTO meta (k, v) VALUES ('quota.day', ?)", [q.day]);
  if (q.floor) await t.run("INSERT INTO meta (k, v) VALUES ('quota.floor', ?)", [q.floor]);
}

// ---- reading ----
async function read(t: Sql): Promise<Snap> {
  const rows = await t.all<{ id: string; kind: string }>('SELECT id, kind FROM decision ORDER BY ord, id');
  const kept = new Set<string>();
  const tossed: string[] = [];
  for (const r of rows) {
    if (r.kind === 'keep') kept.add(r.id);
    else tossed.push(r.id);
  }
  const held = new Set((await t.all<{ id: string }>('SELECT id FROM hold')).map(r => r.id));
  const pending = new Set((await t.all<{ id: string }>('SELECT id FROM pending')).map(r => r.id));
  const tally = await t.all<{ n: number }>("SELECT n FROM tally WHERE name = 'deleted'");
  const meta = new Map((await t.all<{ k: string; v: string }>('SELECT k, v FROM meta')).map(r => [r.k, r.v]));
  const charges = await t.all<{ day: string; used: number }>('SELECT day, used FROM charge ORDER BY day');
  const frames = new Map<string, Item>();
  for (const r of await t.all<{ id: string; item: string }>('SELECT id, item FROM frame')) {
    try {
      const i = JSON.parse(r.item) as Item;
      if (i && i.id === r.id && typeof i.time === 'number' && typeof i.video === 'boolean') frames.set(r.id, i);
    } catch {}
  }
  return {
    kept,
    tossed,
    held,
    deleted: tally[0]?.n ?? 0,
    quota: readQuota(meta, charges),
    frames,
    pending,
    aside: meta.has('aside'),
    starts: count(meta.get('starts')),
  };
}
const count = (v: string | null | undefined) => {
  const n = Number(v ?? 0);
  return Number.isSafeInteger(n) && n > 0 ? n : 0;
};

function readQuota(meta: Map<string, string>, charges: { day: string; used: number }[]): quota.Quota | null {
  const day = meta.get('quota.day');
  if (!day) return null;
  const past: Record<string, number> = {};
  let used = 0;
  for (const c of charges) {
    if (c.day === day) used = c.used;
    else past[c.day] = c.used;
  }
  // Read back through the same checks as any saved count: a damaged one counts as used up today (rule 43bn).
  const q = quota.fromValue({ day, used, ...(Object.keys(past).length ? { past } : {}), ...(meta.get('quota.floor') ? { floor: meta.get('quota.floor') } : {}) });
  return q ?? { day, used: quota.FREE_PER_DAY, floor: day };
}

// ---- the one-time import of 1.1.0's files ----
/** A short fingerprint of each 1.1.0 file there as read (FNV-1a), by name: kept with the import, so their removal
 *  waits if they are not the files that were imported (Codex SQLite read 1, High 3). */
export function oldSum(f: OldFiles): string {
  const out: Record<string, string> = {};
  for (const n of Object.keys(f).sort()) {
    const v = f[n];
    if (v === null || v === undefined) continue;
    let h = 0x811c9dc5;
    for (let i = 0; i < v.length; i++) {
      h ^= v.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    out[n] = `${v.length}.${h.toString(16)}`;
  }
  return JSON.stringify(out);
}
/** A file there now that was not imported, or differs from the one that was. A file gone since (a removal that stopped
 *  part way) is no change. A fingerprint that cannot be read counts as a change: the files are imported again, held. */
export function oldChanged(f: OldFiles, sum: string): boolean {
  let was: unknown;
  try {
    was = JSON.parse(sum);
  } catch {
    return true;
  }
  if (!was || typeof was !== 'object' || Array.isArray(was)) return true;
  const now = JSON.parse(oldSum(f)) as Record<string, string>;
  return Object.keys(now).some(n => (was as Record<string, unknown>)[n] !== now[n]);
}
// 1.1.0 kept the choices in marks.json (with a ".old" copy a save left beside it), the burst frame index in
// hidden.json, a note of Tosses at risk after a failed save in marks.hold.json, damaged files' bytes in
// marks.unreadable.json, and a note that Start over still owed their removal in marks.forget-owed.
export const OLD_FILES = ['marks.json', 'hidden.json', 'marks.hold.json', 'marks.unreadable.json', 'marks.forget-owed'];

/** The damaged copies kept aside, each byte for byte. One copy is kept as it is; two or more go in one JSON envelope.
 *  Text that is not an envelope is one copy. */
const ENVELOPE = 'keepAndTossDamagedCopies';
export function asideCopies(text: string | null): string[] {
  if (text === null) return [];
  try {
    const o = JSON.parse(text) as Record<string, unknown> | null;
    const env = !!o && typeof o === 'object' && !Array.isArray(o) && Object.keys(o).length === 1;
    const a = env && o ? o[ENVELOPE] : undefined;
    if (Array.isArray(a) && a.length > 1 && a.every(x => typeof x === 'string')) return a as string[];
  } catch {}
  return [text];
}
export const asideText = (copies: readonly string[]) => (copies.length === 1 ? copies[0] : JSON.stringify({ [ENVELOPE]: copies }));
/** Damaged bytes may hold a NUL character, which SQLite on iOS would cut the text at (expo-sqlite binds text up to the
 *  first NUL; rule 43db), and the adapter refuses (sqlite.native.ts). Such text is kept as one JSON string, which
 *  writes a NUL as "\u0000": every byte survives. Text with no NUL is kept as it is. */
export const NUL_SAFE = 'keepAndTossNulSafe';
export const nulSafe = (text: string) => (text.includes(String.fromCharCode(0)) ? JSON.stringify({ [NUL_SAFE]: text }) : text);

export type OldFiles = Partial<Record<string, string | null>>;
export type Imported = {
  kept: string[];
  tossed: string[];
  held: Set<string>;
  deleted: number;
  quota: quota.Quota | null;
  frames: Item[];
  aside: string | null;
  notice: Notice;
  /** Which file the choices came from. */
  from: 'main' | 'backup' | 'repaired' | 'none';
  /** The hold note's photos ('all': it is damaged; null: there is none). Read again on a later import, against the
   *  Tosses the database holds by then (Codex SQLite read 2, High 2). */
  note: string[] | 'all' | null;
};
/** A photo id in a hold note: one that could name a photo (model.validId; Codex SQLite read 3, High 3). */
const noteId = validId;

/** 1.1.0's files as one import, by the rules its own read followed (rule 43ev, round 5 of 2026-11-25): the main file
 *  when it is whole; a main file repaired around damaged entries, or the ".old" copy when the main file is missing,
 *  empty or damaged, may be older than the person's last choices, so their Keeps stand and every Toss is held (in the
 *  Bin, never sent until tossed again there) and today counts as used up. A hold note holds the Tosses it names (all
 *  of them if it is damaged). Damaged bytes are kept aside, unless Start over owed their removal. Pure: the files are
 *  read by the caller, `f[name]` null when the file is not there. `name`: the photo list's name for an id (1.1.0 may
 *  hold one photo under two names, its bare id and "ph://" one: they become one, a Keep under either winning, a hold
 *  under either kept; Codex SQLite read 1, High 2). The ".old" copy is read beside a good main file too: a Toss of a
 *  photo it keeps is held, and beside a repaired main file its Keeps the main file lost come back (read 1, High 3). */
export function importOld(f: OldFiles, now: Date, name: (id: string) => string = id => id): Imported {
  const out: Imported = { kept: [], tossed: [], held: new Set(), deleted: 0, quota: null, frames: [], aside: null, notice: null, from: 'none', note: null };
  // The note a failed save left: these Tosses may have been rescued since, in a save that never landed. 1.1.0 wrote
  // it only with Tosses in it, so an empty one, or one with an entry that is not a photo id, is damaged: all held.
  const noteText = f['marks.hold.json'] ?? null;
  if (noteText !== null) {
    out.note = 'all';
    try {
      const v = JSON.parse(noteText) as unknown;
      if (Array.isArray(v) && v.length && v.every(noteId)) out.note = [...new Set((v as string[]).map(name))];
    } catch {}
  }
  const today = quota.dayOf(now);
  const usedUp: quota.Quota = { day: today, used: quota.FREE_PER_DAY, floor: today };
  const bad: string[] = [];
  const main = f['marks.json'] ?? null;
  const backup = f['marks.json.old'] ?? null;
  let found: ReturnType<typeof parseMarks> = null;
  let mainBad = false;
  if (main === '') {
    // An empty main file is a cut-off save, not "nothing saved".
    mainBad = true;
    out.notice = 'unreadable';
  } else if (main !== null) {
    found = parseMarks(main);
    if (!found) {
      bad.push(main);
      mainBad = true;
      out.notice = 'unreadable';
    } else {
      const repaired = found.dropped > (found.quotaDamaged ? 1 : 0);
      out.from = repaired ? 'repaired' : 'main';
      if (found.dropped) {
        bad.push(main);
        out.notice = 'repaired';
      }
    }
  }
  const bk = backup ? parseMarks(backup) : null;
  if (!found && backup) {
    if (bk) {
      found = bk;
      out.from = 'backup';
      if (bk.dropped) bad.push(backup);
      out.notice = bad.length || mainBad ? 'repaired' : out.notice;
    } else {
      if (!bad.includes(backup)) bad.push(backup);
      out.notice = 'unreadable';
    }
  }
  if (found) {
    const kept = new Set([...found.marks.kept].map(name));
    const tossed = [...new Set(found.marks.tossed.map(name))].filter(id => !kept.has(id));
    const held = new Set<string>();
    const all = out.from === 'backup' || out.from === 'repaired';
    if (all) for (const id of tossed) held.add(id);
    for (const id of found.held ?? []) held.add(name(id));
    if (out.note !== null) {
      const ids = out.note === 'all' ? null : new Set(out.note);
      for (const id of tossed) if (!ids || ids.has(id)) held.add(id);
    }
    // The older copy beside a main file that was read: a photo it keeps is never sent on the main file's word alone.
    if (bk && found !== bk) {
      const tset = new Set(tossed);
      for (const k of bk.marks.kept) {
        const id = name(k);
        if (tset.has(id)) held.add(id);
        else if (out.from === 'repaired' && !kept.has(id)) kept.add(id);
      }
    }
    const tossedNow = tossed.filter(id => !kept.has(id));
    out.kept = [...kept];
    out.tossed = tossedNow;
    out.held = new Set(tossedNow.filter(id => held.has(id)));
    out.deleted = found.marks.deleted;
    out.frames = found.frames ?? [];
    // Anything damaged, repaired or from the older copy: today counts as used up (a repair is no fresh allowance).
    // Only a count the file itself carried is in doubt: 1.1.0 kept the count in the keychain alone, and that copy is
    // undamaged by a file repair, so a file with no count leaves the keychain's word to stand (Codex 1.1.1 read, M5).
    const doubt = (out.from !== 'main' || out.notice !== null || !!found.quotaDamaged) && (found.quota !== undefined || !!found.quotaDamaged);
    out.quota = doubt ? quota.atLeast(found.quota ?? null, usedUp, now) : (found.quota ?? null);
  } else if (out.notice !== null) out.quota = usedUp;
  // The burst frame index: frames saved with the marks win (the newer write); a damaged index adds none of its own,
  // and its bytes are kept aside (an index with a damaged row too, after its good rows are read). Its frames' choices
  // stand: they show again once a scan lists the frames.
  const idx = f['hidden.json'] ?? null;
  if (idx !== null) {
    let v: unknown = null;
    try {
      v = JSON.parse(idx) as unknown;
    } catch {}
    if (!Array.isArray(v)) bad.push(idx);
    else {
      const have = new Set(out.frames.map(i => i.id));
      let damaged = false;
      for (const i of v) {
        const o = i as Item;
        if (!validItem(o)) damaged = true;
        else if (!have.has(o.id)) {
          out.frames.push(o);
          have.add(o.id);
        }
      }
      if (damaged) bad.push(idx);
    }
  }
  // Damaged bytes: added to those already kept aside, never written over them; none if Start over owed their removal.
  const forget = (f['marks.forget-owed'] ?? null) !== null;
  const have = forget ? [] : asideCopies(f['marks.unreadable.json'] ?? null);
  const copies = [...have, ...bad.filter(b => !have.includes(b))];
  out.aside = copies.length ? asideText(copies) : null;
  return out;
}

/** Reads every 1.1.0 file the import needs. A file that is there but cannot be read throws: the import waits (the
 *  database stays unread, Try again) rather than import too little. A side file's ".old" copy stands in for it when
 *  the file itself is missing (1.1.0 read them so); the choices file's copy is read as its own, older, file. */
async function readOld(): Promise<OldFiles> {
  const f: OldFiles = {};
  for (const n of ['marks.json', 'marks.json.old']) f[n] = await fileCall(() => disk.readText(n));
  for (const n of OLD_FILES.slice(1)) f[n] = (await fileCall(() => disk.readText(n))) ?? (await fileCall(() => disk.readText(`${n}.old`)));
  return f;
}
/** A 1.1.0 file call that has not answered in this long counts as failed (a read: the import waits, Try again; a
 *  removal: tried again next launch), so a stuck file never keeps the app on its splash screen (re-reads 2 and 5 of
 *  2026-11-25 found that route in the file layer; the import reads the same files). */
export const OLD_FILE_MS = 10_000;
function fileCall<T>(f: () => Promise<T>): Promise<T> {
  return new Promise<T>((res, rej) => {
    const t = setTimeout(() => rej(new Error('timed out')), OLD_FILE_MS);
    (t as { unref?: () => void }).unref?.();
    Promise.resolve()
      .then(f)
      .then(
        v => {
          clearTimeout(t);
          res(v);
        },
        e => {
          clearTimeout(t);
          rej(e);
        },
      );
  });
}
const anyOld = (f: OldFiles) => Object.values(f).some(v => v !== null && v !== undefined);

/** Holds `id` if the database holds it as a Toss (a hold of anything else would be refused by the schema and roll the
 *  whole import back, every launch: Codex SQLite read 2, Medium 1). */
const holdToss = (t: Sql, id: string, why: string, now: number) =>
  t.run("INSERT INTO hold (id, why, at) SELECT id, ?, ? FROM decision WHERE id = ? AND kind = 'toss' ON CONFLICT (id) DO NOTHING", [why, now, id]);

/** Writes an import. `again`: the files changed after they were imported (nothing writes them once this version is
 *  installed, so this is a guard): what they keep is kept, unless Photos is deleting it now, a Toss new to the
 *  database comes in held, and the hold note holds the Tosses it names that the database holds now (all of them if it
 *  is damaged). False when a Keep had to wait for Photos: the import is not counted as done with these files. */
async function writeImport(t: Sql, r: Imported, now: number, again = false): Promise<boolean> {
  const [{ top }] = await t.all<{ top: number | null }>('SELECT MAX(ord) AS top FROM decision');
  let ord = (top ?? 0) + 1;
  const src = `import:${r.from}`;
  const kept = new Set(r.kept);
  let whole = true;
  for (const id of r.kept) {
    const n = await t.run(
      `INSERT INTO decision (id, kind, at, src, ord) VALUES (?, 'keep', ?, ?, ?) ON CONFLICT (id) DO UPDATE SET kind = 'keep', at = excluded.at, src = excluded.src
       WHERE decision.kind = 'toss' AND NOT EXISTS (SELECT 1 FROM pending p WHERE p.id = excluded.id)`,
      [id, now, src, ord++],
    );
    if (n === 0 && again) {
      const [d] = await t.all<{ kind: string }>('SELECT kind FROM decision WHERE id = ?', [id]);
      if (d?.kind === 'toss') whole = false; // out with Photos now: tried again at a later launch
    }
  }
  for (const id of r.tossed) {
    if (kept.has(id)) continue;
    const n = await t.run("INSERT INTO decision (id, kind, at, src, ord) VALUES (?, 'toss', ?, ?, ?) ON CONFLICT (id) DO NOTHING", [id, now, src, ord++]);
    if (r.held.has(id) || (again && n > 0)) await holdToss(t, id, src, now);
  }
  if (again && r.note !== null) {
    const ids =
      r.note === 'all'
        ? (await t.all<{ id: string }>("SELECT id FROM decision WHERE kind = 'toss'")).map(x => x.id)
        : r.note;
    for (const id of ids) await holdToss(t, id, src, now);
  }
  for (const i of r.frames)
    await t.run('INSERT INTO frame (id, item) VALUES (?, ?) ON CONFLICT (id) DO NOTHING', [i.id, JSON.stringify(i)]);
  if (again) return whole;
  if (r.deleted) await t.run("INSERT INTO tally (name, n) VALUES ('deleted', ?) ON CONFLICT (name) DO UPDATE SET n = excluded.n", [r.deleted]);
  if (r.quota) await writeQuota(t, r.quota);
  if (r.aside !== null) await t.run("INSERT INTO meta (k, v) VALUES ('aside', ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v", [nulSafe(r.aside)]);
  if (r.notice) await t.run("INSERT INTO meta (k, v) VALUES ('import.notice', ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v", [r.notice]);
  return true;
}

/** Removes the 1.1.0 files once a later launch has found the import committed. Best effort: what fails is tried at
 *  the next launch. True when every one is gone. */
async function removeOld(): Promise<boolean> {
  let ok = true;
  for (const n of OLD_FILES) {
    try {
      await fileCall(() => disk.removeText(n));
    } catch {
      ok = false;
    }
  }
  return ok;
}

// ---- the phone: SQLite ----
/** The `src` of a Start over's write (store.startOver). */
export const START_OVER = 'start over';
const metaOf = async (t: Sql, k: string) => (await t.all<{ v: string }>('SELECT v FROM meta WHERE k = ?', [k]))[0]?.v ?? null;

function sqlRepo(open: () => Promise<SqlDb>, name: (id: string) => string): Repo {
  let db: SqlDb | null = null;
  const conn = async () => (db ??= await open());
  // This run of the app. A photo it hands to Photos is marked with it, so only rows a kill left from an earlier run
  // turn into holds at start-up: never one this run is deleting now, even if an abandoned read commits late (Codex
  // SQLite read 1).
  const run = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  const settleUnanswered = async (t: Sql, now: number) => {
    await t.run(
      "INSERT INTO hold (id, why, at) SELECT p.id, 'unanswered delete', ? FROM pending p JOIN decision d ON d.id = p.id AND d.kind = 'toss' WHERE p.run <> ? ON CONFLICT (id) DO NOTHING",
      [now, run],
    );
    await t.run('DELETE FROM pending WHERE run <> ?', [run]);
  };
  return {
    async load(now) {
      try {
        const d = await conn();
        // Import state, read before the files so a launch after the import never reads them again.
        const [state, sum] = await d.tx(async t => {
          await migrate(t);
          // Deletes a kill left unanswered (an earlier run's) are settled first, so an import below never has to wait
          // on one (Codex SQLite read 2, Medium 2): Photos may or may not have deleted them. Each is held (never sent
          // again until tossed again in the Bin) and unfrozen.
          await settleUnanswered(t, now);
          return [await metaOf(t, 'import'), await metaOf(t, 'import.sum')] as const;
        });
        if (state === 'done') {
          // A later launch: the files go once they are the ones imported. Files that differ are imported again on top
          // (their Keeps kept, their new Tosses held) and stay until a launch finds them unchanged. A fingerprint that
          // is missing counts as a change.
          const fresh = await readOld().catch(() => null); // unreadable now: tried again at the next launch
          if (!fresh) {
            // nothing to do yet
          } else if (!anyOld(fresh)) await d.tx(t => t.run("UPDATE meta SET v = 'clean' WHERE k = 'import' AND v = 'done'"));
          else if (sum === null || oldChanged(fresh, sum))
            await d.tx(async t => {
              if ((await metaOf(t, 'import')) !== 'done') return; // a Start over or a cleanup landed since: never on top
              if (await writeImport(t, importOld(fresh, new Date(now), name), now, true))
                await t.run("INSERT INTO meta (k, v) VALUES ('import.sum', ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v", [oldSum(fresh)]);
            });
          // Unchanged: marked as being removed before the first removal, so files a removal left part way (or a
          // side file's older copy standing in for one removed) are never read, nor imported, again (read 2, High 3).
          else await d.tx(t => t.run("UPDATE meta SET v = 'removing' WHERE k = 'import' AND v = 'done'"));
        }
        if (state === 'done' || state === 'removing') {
          const now_ = await d.tx(t => metaOf(t, 'import'));
          if (now_ === 'removing' && (await removeOld())) await d.tx(t => t.run("UPDATE meta SET v = 'clean' WHERE k = 'import' AND v = 'removing'"));
        }
        // The files are read first, outside the transaction (a read may wait on iOS); the transaction checks again that
        // no import has landed, so two launches, or a kill and a relaunch, never import twice.
        const old = state === null ? await readOld() : null;
        return await d.tx(async t => {
          const again = await metaOf(t, 'import');
          if (again === null && old) {
            const r = importOld(old, new Date(now), name);
            await writeImport(t, r, now);
            // Marked done only in the transaction that wrote it all. With no 1.1.0 files there is nothing to remove.
            await t.run("INSERT INTO meta (k, v) VALUES ('import', ?)", [anyOld(old) ? 'done' : 'clean']);
            if (anyOld(old)) await t.run("INSERT INTO meta (k, v) VALUES ('import.sum', ?)", [oldSum(old)]);
          }
          await settleUnanswered(t, now);
          // The import's notice stays until it is seen (a kill before it showed must not hide it).
          const notice = (await metaOf(t, 'import.notice')) as Notice;
          const unanswered = await t.all<{ id: string }>(
            "SELECT h.id FROM hold h JOIN decision d ON d.id = h.id AND d.kind = 'toss' WHERE h.why = 'unanswered delete'",
          );
          return {
            snap: await read(t),
            notice: notice === 'unreadable' || notice === 'repaired' ? notice : null,
            unanswered: unanswered.map(r => r.id),
          };
        });
      } catch (e) {
        // The next load opens it afresh (the phone may be unlocked by then).
        const d = db;
        db = null;
        await d?.close().catch(() => {});
        throw e;
      }
    },
    async read() {
      const d = await conn();
      return d.tx(t => read(t));
    },
    async save(base, to, now, src, check) {
      const d = await conn();
      return d.tx(async t => {
        if (src === START_OVER) {
          // In the same commit: the 1.1.0 files are only removed from now on, never imported on top of the fresh start,
          // and the import's notice goes with the choices (Codex SQLite read 2, High 3 and Medium 4).
          await t.run("UPDATE meta SET v = 'removing' WHERE k = 'import' AND v = 'done'");
          await t.run("DELETE FROM meta WHERE k = 'import.notice'");
        }
        if (!check) {
          await apply(t, base, to, now, src);
          return to;
        }
        const cur = await read(t);
        await apply(t, cur, merge(base, to, cur, new Date(now)), now, src);
        return read(t);
      });
    },
    async claim(base, to, ids, now) {
      const d = await conn();
      return d.tx(async t => {
        await apply(t, base, to, now, 'save');
        const want = [...new Set(ids)].filter(id => !to.pending.has(id));
        const before = new Set((await t.all<{ id: string }>('SELECT id FROM pending')).map(r => r.id));
        for (const c of chunks(want))
          await t.run(
            `INSERT INTO pending (id, at, run) SELECT d.id, ?, ? FROM decision d WHERE d.kind = 'toss' AND d.id IN (${marks(c.length)})
             AND NOT EXISTS (SELECT 1 FROM hold h WHERE h.id = d.id) AND NOT EXISTS (SELECT 1 FROM pending p WHERE p.id = d.id)`,
            [now, run, ...c],
          );
        // Only the rows this call recorded (Codex SQLite read 1, High 4): never a photo another caller is deleting.
        const out = new Set((await t.all<{ id: string }>('SELECT id FROM pending')).map(r => r.id));
        return want.filter(id => out.has(id) && !before.has(id));
      });
    },
    async seen() {
      const d = await conn();
      await d.tx(t => t.run("DELETE FROM meta WHERE k = 'import.notice'"));
    },
  };
}

// ---- the browser preview: localStorage ----
// One key holds the whole state as 1.1.0's marks.json did (the preview's persona checks read it). One setItem per
// change, so it is whole too. Not the phone's safety: there is nothing to delete for real here.
const WEB_FILE = 'marks.json';
const WEB_ASIDE = 'marks.unreadable.json';
function webText(s: Snap): string {
  return JSON.stringify({
    v: 1,
    kept: [...s.kept],
    tossed: [...s.tossed],
    ...(s.held.size ? { held: [...s.held] } : {}),
    deleted: s.deleted,
    ...(s.frames.size ? { frames: [...s.frames.values()] } : {}),
    ...(s.quota ? { quota: s.quota } : {}),
    ...(s.pending.size ? { pending: [...s.pending] } : {}),
    ...(s.starts ? { starts: s.starts } : {}),
  });
}
const webStarts = (raw: string) => {
  try {
    return count(String((JSON.parse(raw) as { starts?: unknown }).starts ?? 0));
  } catch {
    return 0;
  }
};
function webRepo(): Repo {
  return {
    async load(now) {
      const raw = await disk.readText(WEB_FILE);
      let notice: Notice = null;
      let snap: Snap = EMPTY;
      if (raw !== null) {
        const r = importOld({ 'marks.json': raw, 'marks.unreadable.json': await disk.readText(WEB_ASIDE) }, new Date(now));
        notice = r.notice;
        const kept = new Set(r.kept);
        let pending: string[] = [];
        try {
          const p = (JSON.parse(raw) as { pending?: unknown }).pending;
          if (Array.isArray(p)) pending = p.filter((x): x is string => typeof x === 'string');
        } catch {}
        const tossed = r.tossed.filter(id => !kept.has(id));
        // An unanswered delete is held, as on the phone.
        const held = new Set([...r.held, ...pending].filter(id => tossed.includes(id)));
        snap = {
          kept,
          tossed,
          held,
          deleted: r.deleted,
          quota: r.quota,
          frames: new Map(r.frames.map(i => [i.id, i])),
          pending: new Set(),
          aside: r.aside !== null,
          starts: webStarts(raw),
        };
        if (r.aside !== null) await disk.writeText(WEB_ASIDE, r.aside);
        if (notice || pending.length) await disk.writeText(WEB_FILE, webText(snap));
      }
      return { snap, notice };
    },
    async read() {
      const raw = await disk.readText(WEB_FILE);
      if (raw === null) return EMPTY;
      const r = importOld({ 'marks.json': raw }, new Date());
      let pending: string[] = [];
      try {
        const p = (JSON.parse(raw) as { pending?: unknown }).pending;
        if (Array.isArray(p)) pending = p.filter((x): x is string => typeof x === 'string');
      } catch {}
      const kept = new Set(r.kept);
      return {
        kept,
        tossed: r.tossed.filter(id => !kept.has(id)),
        held: r.held,
        deleted: r.deleted,
        quota: r.quota,
        frames: new Map(r.frames.map(i => [i.id, i])),
        pending: new Set(pending),
        aside: (await disk.readText(WEB_ASIDE)) !== null,
        starts: webStarts(raw),
      };
    },
    async save(base, to) {
      if (base.aside && !to.aside) await disk.removeText(WEB_ASIDE);
      await disk.writeText(WEB_FILE, webText(to));
      return to;
    },
    async claim(_base, to, ids) {
      const ok = ids.filter(id => to.tossed.includes(id) && !to.kept.has(id) && !to.held.has(id) && !to.pending.has(id));
      await disk.writeText(WEB_FILE, webText({ ...to, pending: new Set([...to.pending, ...ok]) }));
      return ok;
    },
    async seen() {},
  };
}

/** `name`: the photo list's name for a photo id (the import makes one name of two). */
export function repo(name: (id: string) => string = id => id): Repo {
  return openDb ? sqlRepo(openDb, name) : webRepo();
}
