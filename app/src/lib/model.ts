// The save layer's model (docs/save-layer-playbook.md): the app state plus its bookkeeping, and every change to them
// as a pure function, model in, model out. store.ts holds the one live model and applies these one at a time, saving
// the part the database holds (`persisted`) before a change shows; nothing here waits, reads the clock or touches a file.
import type { Snap } from './db';
import type * as lib from './library';
import * as quota from './quota';
import type { Item } from './sessions';

export type State = {
  ready: boolean;
  access: lib.Access | null;
  items: readonly Item[];
  /** Every photo the app can sort or bin: `items` plus the `hidden` frames shared with the app right now. */
  byId: ReadonlyMap<string, Item>;
  /** Burst frames the photo list leaves out (iOS shows only the picked frame). The Smart Clear scanner finds them, so a
   *  burst's spare frames can be binned; they never appear in the month sessions. */
  hidden: ReadonlyMap<string, Item>;
  kept: ReadonlySet<string>;
  /** Oldest first. */
  tossed: readonly string[];
  tossedSet: ReadonlySet<string>;
  /** Tosses brought back from the backup copy or from a repaired file (round 5 of 2026-11-25): shown in the Bin, but
   *  never sent to Photos until the person tosses them again there. Always a part of `tossed`. */
  held: ReadonlySet<string>;
  /** Photos moved to Recently Deleted through the app, all time. */
  deleted: number;
  quota: quota.Quota | null;
  deleting: boolean;
  /** The phone's local date; moves on at midnight and whenever the app comes back, so the free allowance refills. */
  today: string;
  /** The last photo-library read failed (and nothing was loaded yet, or it may be out of date). */
  loadFailed: boolean;
  /** The last save failed (a full phone, say). Kept and retried on the next change or return. */
  saveFailed: boolean;
  /** 'unreadable': the saved choices could not be read (damaged, cut off, or from a newer version), so sorting
   *  starts fresh. 'repaired': a few damaged entries were skipped and the rest loaded. Either way the damaged bytes are
   *  kept aside in the database, and Home says so until it is dismissed. */
  marksNotice: 'unreadable' | 'repaired' | null;
  /** The database could not be opened or read (the phone still locked after a restart, say). Nothing that would change
   *  it is made meanwhile: no choice shows before it is saved. Read again on return to the app, or by Try again. */
  marksLocked: boolean;
  /** The database holds no daily count (a fresh install, a reinstall) and the keychain's copy could not be read either
   *  (rule 40b). Free decisions pause until it is read; Try again reads it again. */
  quotaUnread: boolean;
};

/** Bookkeeping the screens never see. */
export type Book = {
  /** The one version counter: up by one with every change. */
  v: number;
  /** For each marked photo, the version its present mark was made at. A late answer about a photo ("gone") removes
   *  its mark only if this is unchanged since the question was asked. */
  seq: ReadonlyMap<string, number>;
  /** Saved burst frames not shared with the app right now (limited access). They stay in `hidden`, with their marks,
   *  but are left out of `byId`, so the Bin neither shows nor counts nor deletes them (H2). */
  unshared: ReadonlySet<string>;
  /** Readings of photo access are numbered when they start; one lands only if nothing started later has landed. */
  accessReads: number;
  accessLanded: number;
  /** Up with every change of access or of the shared selection: a library read begun before one is stale. */
  accessEpoch: number;
  /** Up each time photos are deleted here: a library read begun before that is stale. */
  deletions: number;
  /** Up each time Photos may have changed under a read: iOS said the library changed, or the app left the screen
   *  (where access is changed). A read that saw one may add but never removes (a Limited answer looks like deletion). */
  outside: number;
  /** Start overs so far: a Photos lookup that began before one is old. */
  resets: number;
  /** Start overs the database has committed, as far as the model knows (db.Snap.starts). */
  starts: number;
  /** The database has been read. Until then nothing that would change it is made. */
  marksLoaded: boolean;
  /** Burst frames saved under the scanner's bare names, and their photo-list names. */
  renamed: ReadonlyMap<string, string>;
  /** Today's charges are known: read from the database, or, when it holds no count, from the keychain's copy. Until
   *  then free decisions pause. The database is the only source of truth. */
  counted: boolean;
  /** The keychain's copy as read at start-up (a damaged one reads as "used up today"); undefined: not read, or the read
   *  failed. Used only when the database holds no count (a reinstall). */
  keyQuota: quota.Quota | null | undefined;
  /** A keychain read has finished, either way: the mirror may be written from now on. */
  keyTried: boolean;
  /** The highest count per day known to be in the keychain (read or written), as text. The mirror only goes up. */
  mirror: string | null;
  /** Burst frames Photos confirmed it deleted here, with their entries: a reload looks for them again, so a frame
   *  restored from Recently Deleted comes back (the re-read 5 of 2026-11-25). */
  back: ReadonlyMap<string, Item>;
  /** The photos handed to Photos to delete, while that request is out (the re-read 3 of 2026-11-25). The app cannot
   *  take them back, so no Undo, rescue, Keep or Start over may change their choice until Photos answers. */
  sending: ReadonlySet<string>;
  /** Burst frames a Photos lookup took out of the index or out of view, with the version it did so at. A scan begun
   *  before that (or an old snapshot) is older than the lookup and never puts them back (the re-read 3). */
  pulled: ReadonlyMap<string, number>;
  /** Photos Photos confirmed it deleted, this run. */
  gone: ReadonlySet<string>;
  /** The database keeps the bytes of a damaged 1.1.0 choices file aside (imported). Start over forgets them. */
  aside: boolean;
};

export type Model = { readonly s: State; readonly b: Book };
export type Effect = 'reload' | 'refreshAccess';
export type Step<R = void> = { m: Model; out: R; fx?: Effect[] };
type Patch = Partial<Omit<State, 'tossedSet' | 'byId'>>;

export const isLive = (a: lib.Access | null) => a === 'all' || a === 'limited';

export function initial(today: string): Model {
  return {
    s: {
      ready: false,
      access: null,
      items: [],
      byId: new Map(),
      hidden: new Map(),
      kept: new Set(),
      tossed: [],
      tossedSet: new Set(),
      held: new Set(),
      deleted: 0,
      quota: null,
      deleting: false,
      today,
      loadFailed: false,
      saveFailed: false,
      marksNotice: null,
      marksLocked: false,
      quotaUnread: false,
    },
    b: {
      v: 0,
      seq: new Map(),
      unshared: new Set(),
      accessReads: 0,
      accessLanded: 0,
      accessEpoch: 0,
      deletions: 0,
      outside: 0,
      resets: 0,
      starts: 0,
      marksLoaded: false,
      renamed: new Map(),
      counted: false,
      keyQuota: undefined,
      keyTried: false,
      mirror: null,
      back: new Map(),
      sending: new Set(),
      pulled: new Map(),
      gone: new Set(),
      aside: false,
    },
  };
}

/** The photos the app can see: the photo list, plus the hidden burst frames shared with it. Nothing without access. */
export function indexOf(
  access: lib.Access | null,
  items: readonly Item[],
  hidden: ReadonlyMap<string, Item>,
  unshared: ReadonlySet<string>,
): Map<string, Item> {
  if (access !== null && !isLive(access)) return new Map();
  const m = new Map(unshared.size ? [...hidden].filter(([id]) => !unshared.has(id)) : hidden);
  for (const i of items) m.set(i.id, i);
  return m;
}

/** The one way the state changes: a new version, `tossedSet` and `byId` worked out again from what they come from, and
 *  `touched` photos stamped with the new version. */
function put(m: Model, p: Patch, bp: Partial<Book> = {}, touched?: Iterable<string>): Model {
  const v = m.b.v + 1;
  const b: Book = { ...m.b, ...bp, v };
  const s: State = { ...m.s, ...p };
  if (p.tossed) s.tossedSet = new Set(p.tossed);
  // A held Toss that is no longer a Toss (rescued, undone, deleted, Start over) is held no longer.
  if ((p.tossed || p.held) && s.held.size && [...s.held].some(id => !s.tossedSet.has(id)))
    s.held = new Set([...s.held].filter(id => s.tossedSet.has(id)));
  if (p.items || p.hidden || 'access' in p || bp.unshared) s.byId = indexOf(s.access, s.items, s.hidden, b.unshared);
  if (touched) {
    const seq = new Map(b.seq);
    for (const id of touched) {
      if (s.kept.has(id) || s.tossedSet.has(id)) seq.set(id, v);
      else seq.delete(id);
    }
    b.seq = seq;
  }
  return { s, b };
}
/** A bookkeeping change only: the screens are not told. */
const book = (m: Model, bp: Partial<Book>): Model => ({ s: m.s, b: { ...m.b, ...bp } });
const same = (m: Model): Step => ({ m, out: undefined });

// ---- what the database holds ----
/** The part of the model the database holds (db.ts): the choices in Bin order, the holds, the lifetime deletion count,
 *  the daily charges once known, the frame index, the photos out with Photos, and whether a damaged copy is kept aside.
 *  store.ts saves every change to it, in one transaction, before the change shows (write-ahead). */
export function persisted(m: Model): Snap {
  const { s, b } = m;
  return {
    kept: s.kept,
    tossed: s.tossed,
    held: s.held,
    deleted: s.deleted,
    quota: b.counted ? s.quota : null,
    frames: s.hidden,
    pending: b.sending,
    aside: b.aside,
    starts: b.starts,
  };
}
export const setSaveFailed = (m: Model, f: boolean): Step => same(m.s.saveFailed === f ? m : put(m, { saveFailed: f }));

// ---- the keychain mirror (round 4 of 2026-11-25) ----
// The keychain holds, per day, the highest count ever saved in the database, so a reinstall (which removes the database
// but not the keychain) does not refill today's free swipes. It is written after each commit, best effort; a failure
// is logged and ignored, and nothing about the choices ever waits for it. Undo never lowers it: after a reinstall an
// undone swipe may still count, which errs toward fewer free swipes.
/** The text the keychain should hold now, or null when it already does (or may not be written yet). `count`: the
 *  count the database holds now (committed), the mirror's only source. */
export function mirrorTarget(m: Model, count: quota.Quota | null, now: Date): string | null {
  const { b } = m;
  // A keychain that could not be read is never written: it may hold a higher count than the database (Codex SQLite
  // read 1), and the mirror only goes up. Try again and the return to the app read it again.
  if (!b.keyTried || b.keyQuota === undefined || !count) return null;
  const t = quota.atLeast(quota.parse(b.mirror), count, now);
  const text = t && JSON.stringify(t);
  return text && text !== b.mirror ? text : null;
}
/** The keychain has not been read yet, or its read failed: the mirror waits for a read that works. */
export const keyUnread = (m: Model) => m.b.keyQuota === undefined;
/** The keychain took `text`: the mirror is at least that high. */
export function mirrored(m: Model, text: string, now: Date): Step {
  const t = quota.atLeast(quota.parse(m.b.mirror), quota.parse(text), now);
  return same(book(m, { mirror: t && JSON.stringify(t) }));
}

// ---- reading what was saved ----
const MARKS_VERSION = 1;
/** A 1.1.0 choices file (marks.json) as the one-time import (db.ts) and the browser preview read it. A bad entry
 *  inside an otherwise good file is skipped and counted in `dropped`, never a reason to lose the rest.
 *  `quotaDamaged`: the count saved with it is there but damaged (counted in `dropped` too). */
export type ParsedMarks = {
  marks: Pick<State, 'kept' | 'tossed' | 'deleted'>;
  dropped: number;
  frames?: Item[];
  quota?: quota.Quota;
  quotaDamaged?: true;
  /** The Tosses (all of them also in `marks.tossed`) held back from deleting: saved as held, or held by the read
   *  because they came from the backup copy or a repaired file (round 5 of 2026-11-25). */
  held?: string[];
};
export function parseMarks(raw: string): ParsedMarks | null {
  let m: unknown;
  try {
    m = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!m || typeof m !== 'object' || Array.isArray(m)) return null;
  const o = m as { v?: unknown; kept?: unknown; tossed?: unknown; deleted?: unknown; frames?: unknown };
  if (o.v !== undefined && o.v !== MARKS_VERSION) return null;
  if (!Array.isArray(o.kept) || !Array.isArray(o.tossed)) return null;
  let dropped = 0;
  const ids = (a: unknown[]) => {
    const good = [...new Set(a.filter(validId))];
    dropped += a.length - good.length;
    return good;
  };
  const kept = new Set(ids(o.kept));
  // A photo is in one place only: if it shows up as both kept and tossed, keeping it is the safe reading.
  const tossed = ids(o.tossed).filter(id => {
    if (!kept.has(id)) return true;
    dropped++;
    return false;
  });
  // Held Tosses (round 5): Tosses too, in the Bin, but never sent to Photos until tossed again. A damaged list loses
  // them (they are only Tosses, so losing one deletes nothing).
  const rawHeld = (m as { held?: unknown }).held;
  let held: string[] = [];
  if (Array.isArray(rawHeld)) {
    const inTossed = new Set(tossed);
    held = ids(rawHeld).filter(id => {
      if (kept.has(id)) {
        dropped++;
        return false;
      }
      return true;
    });
    for (const id of held) if (!inTossed.has(id)) tossed.push(id);
  } else if (rawHeld !== undefined) dropped++;
  let deleted = 0;
  if (typeof o.deleted === 'number' && Number.isFinite(o.deleted) && o.deleted >= 0) deleted = Math.floor(o.deleted);
  else if (o.deleted !== undefined) dropped++;
  // The burst frames among the marked photos, which 1.1.0 saved with their marks in the one file (so a frame's choice
  // is never imported without the frame, whatever happened to the index file).
  let frames: Item[] = [];
  if (Array.isArray(o.frames)) {
    frames = o.frames.filter(validItem);
    dropped += o.frames.length - frames.length;
  } else if (o.frames !== undefined) dropped++;
  const out: ParsedMarks = {
    marks: { kept, tossed, deleted },
    dropped,
  };
  if (frames.length) out.frames = frames;
  if (held.length) out.held = held;
  // The count saved with the choices is the count (round 4 of 2026-11-25). A damaged one is no reason to doubt the marks,
  // but it is no fresh allowance either (the re-read 2 of 2026-11-25): it counts as used up today, and the file as
  // repaired, so its bytes are kept aside before the next save writes over them.
  const rawQuota = (m as { quota?: unknown }).quota;
  if (rawQuota !== undefined) {
    const q = quota.fromValue(rawQuota);
    if (q) out.quota = q;
    else {
      out.quotaDamaged = true;
      out.dropped++;
    }
  }
  return out;
}

export function validItem(i: unknown): i is Item {
  const o = i as Item;
  return !!o && validId(o.id) && typeof o.time === 'number' && typeof o.video === 'boolean';
}
/** A saved photo id that could name a photo: no control character (SQLite on iOS cuts text at a NUL, so
 *  "ph://A<NUL>x" would be saved as "ph://A", another photo's name), no space at either end, and something after
 *  "ph://". Anything else in a saved file is damage: the entry is dropped and the file counts as repaired, so its
 *  older copy's Keeps come back and its Tosses are held (Codex SQLite read 3, Highs 2 and 3). */
export function validId(x: unknown): x is string {
  if (typeof x !== 'string' || x !== x.trim() || x.replace(/^ph:\/\//, '').length === 0) return false;
  for (let i = 0; i < x.length; i++) {
    const c = x.charCodeAt(i);
    if (c < 0x20 || c === 0x7f) return false;
  }
  return true;
}
/** A saved date outside what a Date can hold (a damaged row, 1e20) becomes "no date" instead of crashing a screen (C4). */
const MAX_TIME = 8.64e15;
const cleanItem = (i: Item): Item => (Number.isFinite(i.time) && Math.abs(i.time) <= MAX_TIME ? i : { ...i, time: 0 });

type ListId = (id: string) => string;
/** A burst frame's photo-list name, whether or not the frame is in the index now (round 4). */
const nameOf = (m: Model, listId: ListId) => (id: string) => m.b.renamed.get(id) ?? listId(id);

/** Marks saved under a burst frame's old name take its new one (either name is accepted until the database is next
 *  written, rule 43bp). Two choices that meet under one name: a Keep wins over a Toss whichever name it was under (the
 *  SQLite read 2026-11-25: a 1.1.0 file holding a Keep under the old name and a Toss under the new one must never send
 *  the kept photo to delete); between two of a kind the one under the new name stays. Null if nothing changed. */
function renameMarks(m: Model, listId: ListId): Model | null {
  const to = nameOf(m, listId);
  const { kept: k, tossed: t } = m.s;
  if (![...k, ...t].some(id => to(id) !== id)) return null;
  const direct = new Set([...t].filter(id => to(id) === id));
  const kept = new Set([...k].map(to));
  const moved: string[] = [];
  const out = new Set<string>();
  for (const id of t) {
    const n = to(id);
    if ((n === id || !direct.has(n)) && !kept.has(n)) out.add(n);
  }
  const tossed = [...out];
  for (const id of [...k, ...t]) if (to(id) !== id) moved.push(id, to(id));
  // A held Toss stays held under its new name (round 5), unless a choice under the new name won (a hold is only ever
  // on a Toss).
  const held = new Set([...m.s.held].filter(id => to(id) === id || !direct.has(to(id))).map(to).filter(n => out.has(n)));
  return put(m, { kept, tossed, held }, {}, moved);
}

/** The database as read at start-up (or by Try again): the choices, holds and counts, and the frame index, with the
 *  frames a scan found meanwhile (newer, they win). Without full access a saved frame stays out of view until Photos
 *  says it is shared (rule 43bo). Nothing was decided meanwhile: no choice is made before the database is read. */
export function loaded(m: Model, snap: Snap, notice: State['marksNotice'], listId: ListId, now: Date): Step {
  if (m.b.marksLoaded) return same(m);
  const renamed = new Map(m.b.renamed);
  const hidden = new Map<string, Item>();
  for (const raw of snap.frames.values()) {
    const i = cleanItem(raw);
    const id = listId(i.id);
    if (id !== i.id) renamed.set(i.id, id);
    hidden.set(id, id === i.id ? i : { ...i, id });
  }
  const scanned = m.s.hidden;
  for (const [id, i] of scanned) hidden.set(id, i);
  let unshared = m.b.unshared;
  if (m.s.access !== 'all') {
    const seen = new Set([...scanned.keys()].filter(id => !unshared.has(id)));
    unshared = new Set([...hidden.keys()].filter(id => !seen.has(id)));
  }
  const tossed = snap.tossed.filter(id => !snap.kept.has(id));
  let next = put(
    m,
    { kept: new Set(snap.kept), tossed, held: new Set(snap.held), deleted: snap.deleted, hidden },
    { renamed, unshared, marksLoaded: true, aside: snap.aside, starts: snap.starts },
    [...snap.kept, ...tossed],
  );
  // Today's charges are the database's. One with no count (a fresh install, a reinstall) takes the keychain's mirror,
  // now if it was read, or when it is.
  if (snap.quota) next = settle(next, snap.quota, now);
  else if (m.b.keyQuota !== undefined) next = settle(next, m.b.keyQuota, now);
  next = renameMarks(next, listId) ?? next;
  // Not counted yet: free decisions pause, said on screen, until the keychain is read (or Try again reads it).
  next = put(next, { marksLocked: false, quotaUnread: !next.b.counted, ...(notice ? { marksNotice: notice } : {}) });
  // The frames read are checked against Photos like the rest (once access is known).
  return { m: next, out: undefined, fx: hidden.size && isLive(next.s.access) ? ['reload'] : [] };
}

/** The database turned out to hold more than the model knew (a write reported as failed had committed: Codex SQLite
 *  read 1, High 1): the model takes `snap`, already merged with its own changes (db.merge). The photos out with Photos
 *  stay as they are. */
export function adopt(m: Model, snap: Snap): Model {
  const kindOf = (kept: ReadonlySet<string>, tossed: ReadonlySet<string>, id: string) =>
    kept.has(id) ? 'keep' : tossed.has(id) ? 'toss' : null;
  const tossed = snap.tossed.filter(id => !snap.kept.has(id));
  const tset = new Set(tossed);
  const touched = [...new Set([...m.s.kept, ...m.s.tossed, ...snap.kept, ...tossed])].filter(
    id => kindOf(m.s.kept, m.s.tossedSet, id) !== kindOf(snap.kept, tset, id),
  );
  const p: Patch = { kept: new Set(snap.kept), tossed, held: new Set(snap.held), deleted: snap.deleted };
  if (m.b.counted && snap.quota) p.quota = snap.quota;
  const h = m.s.hidden;
  if (snap.frames.size !== h.size || [...snap.frames].some(([id, i]) => h.get(id) !== i)) p.hidden = new Map(snap.frames);
  // A Start over the model did not know of (one that committed while reported as failed) counts as a reset, so a Smart
  // Clear set worked out before it is dropped, as after any Start over (Codex SQLite read 2, High 4). It is known by the
  // database's own count of Start overs, never guessed from choices that went (read 3: a Start over that cleared no
  // choice was missed, and an Undo that did clear some was taken for one).
  const reset = snap.starts !== m.b.starts;
  return put(m, p, { aside: snap.aside, starts: snap.starts, ...(reset ? { resets: m.b.resets + 1 } : {}) }, touched);
}

/** The database could not be opened or read. One that lands after it was read is old. */
export const marksLocked = (m: Model): Step => same(m.s.marksLocked || m.b.marksLoaded ? m : put(m, { marksLocked: true }));

/** Today's charges are known from now on: `q`, plus anything spent before (nothing, since free decisions wait for
 *  this; Unlimited ones are not charged). */
function settle(m: Model, q: quota.Quota | null, now: Date): Model {
  const merged = quota.addSpent(q, m.s.quota, now);
  const p: Patch = { quotaUnread: false };
  if (merged !== m.s.quota) p.quota = merged;
  return put(m, p, { counted: true });
}

/** The keychain could not be read. It matters only when the database holds no count: free decisions then pause
 *  (rule 40b) until a read works. The mirror is not written until a read works (it could hold more). */
export function quotaFailed(m: Model): Step {
  const next = book(m, { keyTried: true });
  const unread = next.b.marksLoaded && !next.b.counted;
  return same(unread && !m.s.quotaUnread ? put(next, { quotaUnread: true }) : next);
}
/** The keychain's mirror as read (round 4 of 2026-11-25). It only fills in a count the database does not hold (a
 *  reinstall removes the database, not the keychain); a database with a count is never changed by it. A record that is
 *  there but damaged counts as used up today (rule 43bn). */
export function quotaRead(m: Model, raw: string | null, now: Date): Step {
  const parsed = quota.parse(raw);
  const damaged = raw !== null && !parsed;
  const key = damaged ? { day: quota.dayOf(now), used: quota.FREE_PER_DAY, floor: quota.dayOf(now) } : parsed;
  let next = book(m, { keyQuota: key, keyTried: true, mirror: parsed ? JSON.stringify(parsed) : null });
  if (next.b.marksLoaded && !next.b.counted) next = settle(next, key, now);
  return same(next);
}

// ---- access ----
export function accessStart(m: Model): Step<number> {
  const n = m.b.accessReads + 1;
  return { m: book(m, { accessReads: n }), out: n };
}
/** Start-up's reading: lands only if no newer one (a return to the app, the permission prompt) has landed. */
export function accessAtStart(m: Model, n: number, access: lib.Access): Step {
  if (n <= m.b.accessLanded) return same(m);
  const epoch = m.b.accessEpoch + (access !== m.s.access ? 1 : 0);
  return same(put(m, { access }, { accessLanded: n, accessEpoch: epoch }));
}
/** A return to the app re-reads access. `access` null: the check failed, keep what we had. */
export function accessRefreshed(m: Model, n: number, read: lib.Access | null): Step {
  if (n < m.b.accessLanded) return same(m);
  const access = read ?? m.s.access;
  // Still Limited: the shared selection may have been changed in Settings without iOS saying so; read the list again.
  if (access === m.s.access) return { m: book(m, { accessLanded: n }), out: undefined, fx: read === 'limited' ? ['reload'] : [] };
  const bp: Partial<Book> = { accessLanded: n, accessEpoch: m.b.accessEpoch + 1 };
  let next: Model;
  if (access === 'all') next = put(m, { access }, bp);
  // Limited now: nothing from the full list shows until the limited list and Photos' answer are in (fails closed).
  else if (access === 'limited') next = put(m, { access, items: [] }, { ...bp, unshared: new Set(m.s.hidden.keys()) });
  // Taken away: nothing stays on screen. The frame index stays (C2).
  else next = put(m, { access, items: [] }, bp);
  return { m: next, out: undefined, fx: isLive(access) ? ['reload'] : [] };
}
/** The person's answer to the permission prompt, `asked` the reading number taken when it opened. It outranks every
 *  check begun while it was open, unless one begun since has landed and disagrees: then the answer may be old (it was
 *  delivered late, after a return from Settings), so Photos is asked again instead of applying it. */
export function accessAnswered(m: Model, access: lib.Access, asked?: number): Step {
  if (asked !== undefined && m.b.accessLanded > asked && m.s.access !== access) return { m, out: undefined, fx: ['refreshAccess'] };
  const n = m.b.accessReads + 1;
  const bp: Partial<Book> = { accessReads: n, accessLanded: n, accessEpoch: m.b.accessEpoch + 1 };
  if (access === 'limited' && m.s.access !== 'limited')
    return same(put(m, { access, items: [] }, { ...bp, unshared: new Set(m.s.hidden.keys()) }));
  return same(put(m, { access }, bp));
}

// ---- the photo list ----
export type LoadAsk = {
  askedWith: lib.Access | null;
  epoch: number;
  before: number;
  outside: number;
  had: ReadonlyMap<string, Item>;
  /** Frames deleted here, asked about too: Photos lists one again once it is restored from Recently Deleted. */
  back: ReadonlyMap<string, Item>;
};
export const loadAsk = (m: Model): LoadAsk => ({
  askedWith: m.s.access,
  epoch: m.b.accessEpoch,
  before: m.b.deletions,
  outside: m.b.outside,
  had: m.s.hidden,
  back: m.b.back,
});
export const loadStale = (m: Model, a: LoadAsk) =>
  m.b.accessEpoch !== a.epoch || m.s.access !== a.askedWith || m.b.deletions !== a.before;

/** The frame index and the frames kept out of view, given Photos' answer about the frames that were saved when it was
 *  asked. Decided per frame: an entry a newer scan replaced, or one added since, is not judged by this answer. */
export function framesAfter(
  m: Model,
  a: LoadAsk,
  live: ReadonlyMap<string, lib.Live> | null | undefined,
): { hidden: ReadonlyMap<string, Item>; unshared: ReadonlySet<string> } {
  const { s, b } = m;
  const asked = (id: string, i: Item) => a.had.get(id) === i;
  if (a.askedWith === 'all') {
    // A frame deleted, hidden away or made its burst's own photo since goes. No answer: nothing goes, and a frame held
    // out of view stays out (the re-read 4 of 2026-11-25: a failed lookup after Limited showed, and sent again, a frame
    // Photos no longer had). A held frame shows again only once this answer has judged it.
    if (!live) return { hidden: s.hidden, unshared: b.unshared };
    const drop = [...s.hidden].filter(([id, i]) => {
      const l = live.get(id);
      return asked(id, i) && !(!!l && l.frame && !l.away);
    });
    const d = new Set(drop.map(([id]) => id));
    const unshared = new Set([...b.unshared].filter(id => !d.has(id) && s.hidden.has(id) && !asked(id, s.hidden.get(id) as Item)));
    return { hidden: drop.length ? new Map([...s.hidden].filter(([id]) => !d.has(id))) : s.hidden, unshared };
  }
  // Limited (H2): the index and its marks stay, but only the frames Photos says are shared show. No answer, or no way
  // to ask: none shows (rule 43bo). A frame added since keeps the view it had.
  const hide = new Set<string>();
  for (const [id, i] of s.hidden) {
    if (!asked(id, i)) {
      if (b.unshared.has(id)) hide.add(id);
      continue;
    }
    const l = live?.get(id);
    if (!live || !l?.frame || l.away) hide.add(id);
  }
  return { hidden: s.hidden, unshared: hide };
}

export type Loaded = {
  ask: LoadAsk;
  items: Item[];
  frameLive: ReadonlyMap<string, lib.Live> | null | undefined;
  /** Photos' access asked again before removing anything (round 4); undefined when not asked. */
  accessNow: lib.Access | null | undefined;
  /** Photos' access asked before the read began. Every answer that removes something lies between this reading and
   *  `accessNow`, so a lookup made while access was briefly less than full proves nothing gone. */
  accessBefore?: lib.Access | null;
};
/** A library read lands. 'again': it was begun before an access change or a deletion, read again. */
export function libraryLoaded(m: Model, r: Loaded): Step<'ok' | 'again' | 'stale'> {
  const { s, b } = m;
  if (b.accessEpoch !== r.ask.epoch || s.access !== r.ask.askedWith) return { m, out: isLive(s.access) ? 'again' : 'stale' };
  if (b.deletions !== r.ask.before) return { m, out: 'again' };
  const after = framesAfter(m, r.ask, r.frameLive);
  let hidden = after.hidden;
  const fx: Effect[] = [];
  // Removing frames only with full access confirmed just now: changed to limited in Settings before the app heard,
  // the limited list makes every unshared photo look gone.
  let out: 'ok' | 'again' = 'ok';
  let judged = !!r.frameLive;
  let unshared = after.unshared;
  if (hidden !== s.hidden && (r.accessBefore !== 'all' || r.accessNow !== 'all' || b.outside !== r.ask.outside)) {
    // The answer proves nothing: the index and what is out of view stay as they were.
    hidden = s.hidden;
    unshared = b.unshared;
    judged = false;
    if (r.accessNow || r.accessBefore) fx.push('refreshAccess');
    // Photos changed while it was asked: the answer proves nothing gone; ask again.
    if (b.outside !== r.ask.outside) out = 'again';
  }
  // A frame deleted here that Photos lists again as a frame (restored from Recently Deleted) is back in the index, with
  // no choice: like any restored photo it is sorted again (the re-read 5 of 2026-11-25: it never came back).
  let back = b.back;
  const restored = r.frameLive ? [...(r.ask.back ?? new Map())].filter(([id]) => b.back.has(id) && !hidden.has(id)) : [];
  const found = restored.filter(([id]) => {
    const l = r.frameLive?.get(id);
    return !!l && l.frame && !l.away;
  });
  if (found.length) {
    hidden = new Map([...hidden, ...found]);
    const ids = new Set(found.map(([id]) => id));
    back = new Map([...b.back].filter(([id]) => !ids.has(id)));
    unshared = new Set([...unshared].filter(id => !ids.has(id)));
  }
  const p: Patch = { items: r.items, loadFailed: false };
  if (hidden !== s.hidden) p.hidden = hidden;
  // No lookup ever removes a choice (the re-read 3 of 2026-11-25): a photo Photos does not list right now may be back
  // a moment later (restored from Recently Deleted, shared again under Limited), and its choice must still be there.
  // A choice for a photo that is really gone just never shows: every screen counts only the photos in view.
  // Frames this answer took out of the index or out of view are noted, so an older scan does not put them back; the
  // ones it saw shared and still a frame are no longer held back.
  let pulled = b.pulled;
  if (found.length) pulled = new Map([...pulled].filter(([id]) => !found.some(([f]) => f === id)));
  const v = b.v + 1;
  const outNow = (id: string) => !hidden.has(id) || unshared.has(id);
  if (judged) {
    const next = new Map(pulled);
    for (const id of r.ask.had.keys()) {
      if (r.ask.had.get(id) !== s.hidden.get(id)) continue; // replaced by a newer scan: not judged by this answer
      if (outNow(id)) next.set(id, v);
      else next.delete(id);
    }
    pulled = next;
  }
  return { m: put(m, p, { unshared, pulled, back }), out, fx };
}
/** iOS said the library changed, or the app left the screen. */
export const photosMayChange = (m: Model): Step => same(book(m, { outside: m.b.outside + 1 }));
export const loadFailed = (m: Model): Step => same(put(m, { loadFailed: true }));

/** The scanner's list of burst frames the photo list leaves out. A scan only adds to the index (rule 43bt): it may
 *  have been made with less access than now. With full access it heals an index that could not be read. Without full
 *  access nothing it found shows until Photos has said it is shared (the reload asks). */
/** When a scan began: the access it read the library with, the access epoch then, and the version then (-1: an old
 *  snapshot of unknown age, older than every lookup). */
/** `held`: the frames held out of view when the scan began. With full access a scan shows one again only if it was
 *  held before the scan began and the scan is a fresh one (the re-read 5 of 2026-11-25: a cached scan replayed at start
 *  showed a frame Photos no longer had, and Empty Bin sent it). */
export type ScanFrom = { access: lib.Access | null; epoch: number; v: number; held?: ReadonlySet<string> };
export const scanFrom = (m: Model): ScanFrom => ({ access: m.s.access, epoch: m.b.accessEpoch, v: m.b.v, held: m.b.unshared });
export function setHidden(m: Model, list: readonly Item[], listId: ListId, from: ScanFrom = scanFrom(m)): Step {
  // A frame Photos took out after this scan began is not put back by it (the re-read 3 of 2026-11-25: an old snapshot
  // relisted a frame hidden in Photos, and it showed in the Bin again). A scan begun after that lookup is newer.
  const held = (id: string) => (m.b.pulled.get(id) ?? -1) > from.v;
  // Nor does it replace such a frame's entry (the re-read 5: the newer lookup's answer about it was then ignored).
  const found = new Map(list.filter(validItem).filter(i => !held(i.id)).map(i => [i.id, cleanItem(i)]));
  let next = m;
  const stillPulled = new Map([...m.b.pulled].filter(([id]) => held(id)));
  if (stillPulled.size !== m.b.pulled.size) next = book(next, { pulled: stillPulled });
  const hidden = new Map([...next.s.hidden, ...found]);
  // With full access, a frame held out of view stays out unless this scan found it (the re-read 4 of 2026-11-25: a
  // scan that left out a frame Photos no longer had showed it again, and Empty Bin sent it again).
  const hide: ReadonlySet<string> =
    next.s.access !== 'all'
      ? new Set(hidden.keys())
      : new Set(
          [...hidden.keys()].filter(
            id => stillPulled.has(id) || (m.b.unshared.has(id) && !(found.has(id) && from.v >= 0 && !!from.held?.has(id))),
          ),
        );
  const sameKeys = (x: ReadonlySet<string> | ReadonlyMap<string, unknown>, y: ReadonlySet<string> | ReadonlyMap<string, unknown>) =>
    x.size === y.size && [...x.keys()].every(id => y.has(id));
  // A frame found again takes its new entry even when nothing else changed: this scan is newer than any answer about
  // the old entry still on its way (a reload that heard it was gone just before it was restored).
  if (!found.size && sameKeys(hidden, next.s.hidden) && sameKeys(hide, next.b.unshared)) return same(next);
  next = put(next, { hidden }, { unshared: hide });
  next = renameMarks(next, listId) ?? next;
  const fx: Effect[] = [];
  if (next.s.access === 'limited' && hide.size) fx.push('reload');
  return { m: next, out: undefined, fx };
}

// ---- decisions ----
const free = (s: State) => isLive(s.access);
/** Today's free count is not known: the database, which holds it, could not be read (the re-read 3 of 2026-11-25:
 *  100 in the locked 1.1.0 file and 99 in the keychain let a 101st free swipe through), or it holds none and the keychain's
 *  mirror could not be read either. Free decisions pause until it is known; Unlimited carries on. */
export const countUnknown = (s: State) => s.quotaUnread || s.marksLocked;
const notCounted = (m: Model) => !m.b.counted || countUnknown(m.s);
/** A photo in a delete request still out with Photos: its choice is frozen until Photos answers. */
const frozen = (m: Model, ids: readonly string[]) => ids.some(id => m.b.sending.has(id));
export type Kind = 'keep' | 'toss';
const stillMarked = (s: State, id: string, kind: Kind) => (kind === 'keep' ? s.kept : s.tossedSet).has(id);
/** Undo of these photos' choices: each goes back to unmarked. */
function takeBack(m: Model, ids: readonly string[]): Patch {
  const drop = new Set(ids);
  return { kept: new Set([...m.s.kept].filter(id => !drop.has(id))), tossed: m.s.tossed.filter(t => !drop.has(t)) };
}

/** A decision made: the day it was charged to (null: free), and the version of the mark it made, which its Undo must
 *  still find (null: nothing was marked, the photo already had a choice, so there is nothing to undo). */
export type Decided = { charged: string | null; v: number | null };
export function decide(m: Model, id: string, kind: Kind, unlimited: boolean, now: Date): Step<false | Decided> {
  const s = m.s;
  // A photo no longer in view (deleted, or out of the shared selection, while the swipe was on its way) is not marked
  // or charged for (the re-read 4 of 2026-11-25: a late swipe cost a free decision for a photo already gone).
  if (s.kept.has(id) || s.tossedSet.has(id) || !free(s) || !s.byId.has(id)) return { m, out: { charged: null, v: null } };
  const p: Patch = kind === 'keep' ? { kept: new Set(s.kept).add(id) } : { tossed: [...s.tossed, id] };
  let charged: string | null = null;
  if (!unlimited) {
    // Today's count unread: how many are left is unknown, so no free decision is offered (rule 43bn). One reading of
    // the clock for the check and the charge (rule 43t).
    if (notCounted(m) || quota.left(s.quota, now) <= 0) return { m, out: false };
    p.quota = quota.spend(s.quota, now);
    charged = p.quota.day;
  }
  const next = put(m, p, {}, [id]);
  return { m: next, out: { charged, v: next.b.v } };
}

/** Undo. Given the recorded choice, takes back only that choice: a newer one (a rescue from the bin) stays. Given the
 *  decision's version, only that very mark: not the same choice loaded from the file or made again after Start over. */
/** 'deleting': refused, the photo is in a delete request still out with Photos (the re-read 3 of 2026-11-25: an Undo
 *  then gave back a Keep and a free swipe for a photo Photos went on to delete). Asked again once Photos answers. */
export function unmark(
  m: Model,
  id: string,
  charged: string | null,
  kind: Kind | undefined,
  now: Date,
  v?: number | null,
): Step<boolean | 'deleting'> {
  const s = m.s;
  if (!(kind ? stillMarked(s, id, kind) : s.kept.has(id) || s.tossedSet.has(id))) return { m, out: false };
  if (v !== undefined && (v === null || m.b.seq.get(id) !== v)) return { m, out: false };
  if (frozen(m, [id])) return { m, out: 'deleting' };
  const p: Patch = takeBack(m, [id]);
  // The refund is saved with the marks, in the one transaction; the keychain's mirror never goes down (round 4).
  if (charged && charged === quota.dayOf(now)) p.quota = quota.refund(s.quota, now);
  return { m: put(m, p, {}, [id]), out: true };
}

export type SetEntry = { id: string; kind: Kind };
/** `v`: the version the set's marks were made at; its Undo takes back only marks still at it. */
export type SetCommit = { charged: string | null; ids: string[]; toss?: string[]; v?: number };
export function decideMany(
  m: Model,
  entries: readonly SetEntry[],
  unlimited: boolean,
  now: Date,
): Step<false | { need: number; left: number } | SetCommit> {
  const s = m.s;
  if (!free(s)) return { m, out: false };
  const seen = new Set<string>();
  const fresh: SetEntry[] = [];
  for (const e of entries) {
    if (seen.has(e.id)) continue;
    seen.add(e.id);
    if (!s.byId.has(e.id) || s.kept.has(e.id) || s.tossedSet.has(e.id)) continue;
    fresh.push(e);
  }
  if (!fresh.length) return { m, out: { charged: null, ids: [] } };
  const p: Patch = {};
  let charged: string | null = null;
  if (!unlimited) {
    if (notCounted(m)) return { m, out: false };
    const left = quota.left(s.quota, now);
    if (left < fresh.length) return { m, out: { need: fresh.length, left } };
    p.quota = quota.spendN(s.quota, now, fresh.length);
    charged = p.quota.day;
  }
  const kept = new Set(s.kept);
  const toss: string[] = [];
  for (const e of fresh) {
    if (e.kind === 'keep') kept.add(e.id);
    else toss.push(e.id);
  }
  p.kept = kept;
  p.tossed = [...s.tossed, ...toss];
  const ids = fresh.map(e => e.id);
  const next = put(m, p, {}, ids);
  return { m: next, out: { charged, ids, toss, v: next.b.v } };
}

/** Undo of a set: true when taken back (or nothing of it is left to take back), 'deleting' when refused whole because
 *  one of its photos is in a delete request still out with Photos (asked again once Photos answers). */
export function unmarkMany(m: Model, commit: SetCommit, now: Date): Step<true | 'deleting'> {
  const s = m.s;
  const toss = commit.toss && new Set(commit.toss);
  const ids = commit.ids.filter(
    id =>
      (toss ? stillMarked(s, id, toss.has(id) ? 'toss' : 'keep') : s.kept.has(id) || s.tossedSet.has(id)) &&
      (commit.v === undefined || m.b.seq.get(id) === commit.v),
  );
  if (!ids.length) return { m, out: true };
  if (frozen(m, ids)) return { m, out: 'deleting' };
  const p: Patch = takeBack(m, ids);
  if (commit.charged && commit.charged === quota.dayOf(now)) p.quota = quota.refundN(s.quota, now, ids.length);
  return { m: put(m, p, {}, ids), out: true };
}

/** From the bin: keep it after all. Not while Photos is deleting it: the request cannot be taken back. */
export function rescue(m: Model, id: string): Step<boolean | 'deleting'> {
  const s = m.s;
  if (!s.tossedSet.has(id)) return { m, out: false };
  if (frozen(m, [id])) return { m, out: 'deleting' };
  return { m: put(m, { tossed: s.tossed.filter(t => t !== id), kept: new Set(s.kept).add(id) }, {}, [id]), out: true };
}

/** After rescue has checked the Toss, protect it on disk before attempting the Keep. */
export function holdForRescue(m: Model, id: string): Step {
  return same(m.s.held.has(id) ? m : put(m, { held: new Set(m.s.held).add(id) }));
}

/** Forgets every keep/toss mark and hold, and the damaged copy kept aside, in one transaction. Keeps the daily charges
 *  and the lifetime deletion count. Deletes no photos. Refused ('deleting') while a delete request is out with Photos:
 *  its photos' choices are frozen until it answers. */
export function startOver(m: Model): Step<true | 'deleting'> {
  if (m.b.sending.size) return { m, out: 'deleting' };
  // Counted in the database too (`starts`), so the write always happens (it clears the import's notice even when there
  // is no choice to forget: Codex SQLite read 3, Medium 2) and a read-back recognises it.
  const next = put(
    m,
    { kept: new Set(), tossed: [], marksNotice: null },
    { resets: m.b.resets + 1, starts: m.b.starts + 1, seq: new Map(), aside: false },
  );
  return { m: next, out: true };
}

export const tick = (m: Model, today: string): Step => same(today === m.s.today ? m : put(m, { today }));
export const ready = (m: Model): Step => same(put(m, { ready: true }));
export const dismissNotice = (m: Model): Step => same(put(m, { marksNotice: null }));

// ---- emptying the bin ----
/** The photos in the bin that still exist (and that we can see), held ones included. */
export function binIds(s: State): string[] {
  return s.tossed.filter(id => s.byId.has(id));
}
/** The model's half of the last gate on the one step that cannot be undone: the database is read and not locked, and
 *  the photo is a Toss here, not kept and not held. The database's half (db.ts) runs in the transaction that records
 *  the pending delete: only a Toss committed there, not held and not already out with Photos, is sent. */
export function sendable(m: Model, id: string): boolean {
  const { s, b } = m;
  return b.marksLoaded && !s.marksLocked && s.tossedSet.has(id) && !s.kept.has(id) && !s.held.has(id);
}
/** "Toss them again" in the Bin: the person has looked at these held Tosses and confirms them. They become ordinary
 *  Tosses, saved as such, and may be deleted once the database holds them. Nothing held, or none of these: 0. */
export function confirmHeld(m: Model, ids: readonly string[]): Step<number | 'deleting'> {
  // Only the photos named, never "all held" (re-read 8 of 2026-11-25: the Bin's button confirmed held photos it was not
  // showing, out of a Limited choice, and one was deleted once back in view).
  const want = (ids ?? []).filter(id => m.s.held.has(id));
  if (!want.length) return { m, out: 0 };
  if (frozen(m, want)) return { m, out: 'deleting' };
  const drop = new Set(want);
  const held = new Set([...m.s.held].filter(id => !drop.has(id)));
  return { m: put(m, { held }, {}, want), out: want.length };
}
/** How many deleted frames a reload keeps looking for. */
const BACK_MAX = 500;
export type DeleteStart = { ids: string[]; limited: boolean; epoch: number; outside: number };
/** `shown`: the photos the Bin screen displayed when its button was pressed. Only those can be sent: a toss that
 *  landed after the last render is not in the count the button showed (re-read 2026-11-25). */
export function deleteBegin(m: Model, shown?: readonly string[]): Step<DeleteStart | null> {
  const on = shown && new Set(shown);
  const ids = binIds(m.s).filter(id => (!on || on.has(id)) && sendable(m, id));
  if (!ids.length || m.s.deleting) return { m, out: null };
  return { m: put(m, { deleting: true }), out: { ids, limited: m.s.access === 'limited', epoch: m.b.accessEpoch, outside: m.b.outside } };
}
export const deleteEnd = (m: Model): Step => same(put(m, { deleting: false }, { sending: new Set() }));
/** With limited access Photos is asked again right before deleting (rule 43bo). Only what it confirms now is sent; a
 *  burst frame needs Photos to say it is a frame. Frames it did not confirm leave view at once. */
export function deleteChecked(
  m: Model,
  d: DeleteStart,
  live: ReadonlyMap<string, lib.Live> | null,
): Step<string[] | 'failed' | 0> {
  const { s, b } = m;
  if (!live || b.accessEpoch !== d.epoch || s.access !== 'limited')
    return { m: put(m, { deleting: false }), out: 'failed' };
  const ok = (id: string) => {
    const l = live.get(id);
    return !!l && (!s.hidden.has(id) || (l.frame && !l.away));
  };
  const refused = d.ids.filter(id => !ok(id));
  const frames = refused.filter(id => s.hidden.has(id));
  let next = frames.length ? put(m, {}, { unshared: new Set([...b.unshared, ...frames]) }) : m;
  const fx: Effect[] = refused.length ? ['reload'] : [];
  const keep = d.ids.filter(ok);
  if (!keep.length) return { m: put(next, { deleting: false }), out: 0, fx };
  return { m: next, out: keep, fx };
}
/** The list sent to iOS, made from the model at the last moment: still tossed, not kept, still in view. A photo
 *  rescued, undone or forgotten (Start over) while Photos was being asked is not sent. */
export function deleteList(m: Model, ids: readonly string[]): string[] {
  const s = m.s;
  return ids.filter(id => s.byId.has(id) && sendable(m, id));
}
/** The list is made and frozen in the same step it is handed to Photos (the re-read 3 of 2026-11-25): from here until
 *  Photos answers, no Undo, rescue, Keep or Start over may change these photos' choices, since the request cannot be
 *  taken back. Nothing left to send: the delete ends here. */
export function deleteSend(m: Model, ids: readonly string[]): Step<string[]> {
  const send = deleteList(m, ids);
  if (!send.length) return { m: put(m, { deleting: false }, { sending: new Set() }), out: send };
  return { m: book(m, { sending: new Set(send) }), out: send };
}
/** iOS answered, and is applied at once, with no other lookup first (the re-read 4 of 2026-11-25: a follow-up lookup
 *  that never answered left these photos frozen, and a restart brought a deleted one's Toss back). Only what Photos
 *  really deleted counts, by identity: those photos lose their choices (whatever they are now) and leave, and are
 *  noted as gone so a late read of the saved choices never brings their choices back. A burst frame iOS did not delete
 *  keeps its toss and index entry, out of view: it may just not be shared any more. The reload that always follows
 *  (the re-read 4: an old reply that said every photo went left a restored one out of view) settles every photo and
 *  frame left over, with full access confirmed, and drops from the index a frame Photos no longer has. */
export function deleteDone(m: Model, ids: readonly string[], r: lib.DeleteResult | 'failed'): Step<number | 'cancelled' | 'failed'> {
  const { s, b } = m;
  if (r === 'cancelled' || r === 'failed') return { m: put(m, { deleting: false }, { sending: new Set() }), out: r };
  const gone = new Set((r === 'deleted' ? ids : r).filter(id => ids.includes(id)));
  const stuck = ids.filter(id => !gone.has(id) && s.hidden.has(id));
  const items = s.items.filter(i => !gone.has(i.id));
  const hidden = new Map([...s.hidden].filter(([id]) => !gone.has(id)));
  const p: Patch = {
    deleting: false,
    deleted: s.deleted + gone.size,
    tossed: s.tossed.filter(id => !gone.has(id)),
    items,
  };
  if ([...gone].some(id => s.kept.has(id))) p.kept = new Set([...s.kept].filter(id => !gone.has(id)));
  if (hidden.size !== s.hidden.size) p.hidden = hidden;
  const v = b.v + 1;
  const bp: Partial<Book> = {
    deletions: b.deletions + 1,
    sending: new Set(),
    gone: gone.size ? new Set([...b.gone, ...gone]) : b.gone,
  };
  if (stuck.length) bp.unshared = new Set([...b.unshared, ...stuck]);
  // Sent, but Photos did not say it went (Expo Go's delete never does; a photo iOS could not find): held from now on
  // (re-read 8 of 2026-11-25), so one that went and is later restored from Recently Deleted is never sent again
  // without the person tossing it again.
  const unproven = ids.filter(id => !gone.has(id) && s.tossedSet.has(id) && !s.held.has(id));
  if (unproven.length) p.held = new Set([...s.held, ...unproven]);
  // Frames out of the index or out of view by this answer: an older scan does not put them back.
  const pull = [...gone, ...stuck].filter(id => s.hidden.has(id));
  if (pull.length) bp.pulled = new Map([...b.pulled, ...pull.map(id => [id, v] as const)]);
  // Frames Photos deleted are looked for again by later reloads: one restored from Recently Deleted comes back.
  const back = [...gone].filter(id => s.hidden.has(id));
  if (back.length) bp.back = new Map([...b.back, ...back.map(id => [id, s.hidden.get(id) as Item] as const)].slice(-BACK_MAX));
  return { m: put(m, p, bp, gone), out: gone.size, fx: ['reload'] };
}
/** After a launch (Codex 1.1.1 read, M6): of the Tosses an earlier run handed to Photos and never heard back about
 *  (held since), the ones Photos no longer has, asked with full access before and after, were deleted by that request.
 *  They leave and are counted, as deleteDone would have done, so one restored from Recently Deleted later comes back as
 *  a new photo to sort, never as a held Toss. One Photos still has stays held. Nothing while a delete is out. */
export function healUnanswered(m: Model, ids: readonly string[], live: ReadonlyMap<string, unknown>): Step<number> {
  const { s, b } = m;
  if (b.sending.size || s.access !== 'all') return { m, out: 0 };
  const gone = new Set(ids.filter(id => s.tossedSet.has(id) && s.held.has(id) && !live.has(id)));
  if (!gone.size) return { m, out: 0 };
  const p: Patch = {
    deleted: s.deleted + gone.size,
    tossed: s.tossed.filter(id => !gone.has(id)),
    held: new Set([...s.held].filter(id => !gone.has(id))),
  };
  const bp: Partial<Book> = { gone: new Set([...b.gone, ...gone]) };
  const frames = [...gone].filter(id => s.hidden.has(id));
  if (frames.length) {
    p.hidden = new Map([...s.hidden].filter(([id]) => !gone.has(id)));
    bp.pulled = new Map([...b.pulled, ...frames.map(id => [id, b.v + 1] as const)]);
    bp.back = new Map([...b.back, ...frames.map(id => [id, s.hidden.get(id) as Item] as const)].slice(-BACK_MAX));
  }
  return { m: put(m, p, bp, gone), out: gone.size };
}
