// The save layer's model (docs/save-layer-playbook.md): the app state plus the bookkeeping that decides what may be
// saved, and every change to them as a pure function, model in, model out. store.ts holds the one live model and
// applies these one at a time; nothing here waits, reads the clock or touches a file.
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
   *  starts fresh. 'repaired': a few damaged entries were skipped and the rest loaded. Either way the file was kept
   *  aside as marks.unreadable.json, and Home says so until it is dismissed. */
  marksNotice: 'unreadable' | 'repaired' | null;
  /** The saved choices are there but could not be read (the phone still locked after a restart, say), or their
   *  damaged bytes could not be kept aside. Saving them stays off so nothing on disk is overwritten; choices made
   *  meanwhile are kept in memory and merged in when a later read works (on return to the app, or Try again). */
  marksLocked: boolean;
  /** The saved burst-frame index (hidden.json) is there but could not be read, or is damaged. Decided per file: ordinary
   *  choices still save; the index is not written over, and no mark is dropped as "gone" while it is unread. Cleared
   *  by a read that works, or by a full-access scan, which lists every frame afresh. */
  hiddenLocked: boolean;
  /** The choices file holds no daily count (a fresh install, a reinstall, a damaged file) and the keychain's copy could
   *  not be read either (rule 40b). Free decisions pause until it is read; Try again reads it again. */
  quotaUnread: boolean;
};

/** Bookkeeping the screens never see. */
export type Book = {
  /** The one version counter: up by one with every change. */
  v: number;
  /** For each marked photo, the version its present mark was made at. A late answer about a photo ("gone") removes
   *  its mark only if this is unchanged since the question was asked. */
  seq: ReadonlyMap<string, number>;
  /** The saved choice a choice made here covered when the marks file was read late (made while it was locked), with
   *  the version of the covering choice. Undo of that covering choice gives the saved one back, not a blank. */
  under: ReadonlyMap<string, { kind: Kind; seq: number }>;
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
  /** Start overs so far, and whether the emptied marks are not on disk yet. */
  resets: number;
  resetPending: boolean;
  /** The saved burst-frame index has been read (or there was none). Until then it is not written over. */
  hiddenRead: boolean;
  /** The saved choices have been read (or there were none). Until then they are not written over. */
  marksLoaded: boolean;
  /** Burst frames saved under the scanner's bare names, and their photo-list names. */
  renamed: ReadonlyMap<string, string>;
  /** The version of the marks in memory and of the marks known to be on disk; equal means clean. */
  marksV: number;
  diskMarksV: number;
  /** The same for the frame index. -1 on disk means "write it again". */
  hiddenV: number;
  diskHiddenV: number;
  /** Today's charges are known: read from the choices file, or, when the file holds no count, from the keychain's copy.
   *  Until then free decisions pause. The choices file is the only source of truth (round 4 of 2026-11-25). */
  counted: boolean;
  /** The keychain's copy as read at start-up (a damaged one reads as "used up today"); undefined: not read, or the read
   *  failed. Used only when the choices file holds no count (a reinstall). */
  keyQuota: quota.Quota | null | undefined;
  /** A keychain read has finished, either way: the mirror may be written from now on. */
  keyTried: boolean;
  /** The highest count per day known to be in the keychain (read or written), as text. The mirror only goes up. */
  mirror: string | null;
  /** The count in the choices file on disk, the mirror's source. */
  diskCount: quota.Quota | null;
  /** Burst frames Photos confirmed it deleted here, with their entries: a reload looks for them again, so a frame
   *  restored from Recently Deleted comes back (the re-read 5 of 2026-11-25). */
  back: ReadonlyMap<string, Item>;
  /** The photos handed to Photos to delete, while that request is out (the re-read 3 of 2026-11-25). The app cannot
   *  take them back, so no Undo, rescue, Keep or Start over may change their choice until Photos answers. */
  sending: ReadonlySet<string>;
  /** Burst frames a Photos lookup took out of the index or out of view, with the version it did so at. A scan begun
   *  before that (or an old snapshot) is older than the lookup and never puts them back (the re-read 3). */
  pulled: ReadonlyMap<string, number>;
  /** Photos Photos confirmed it deleted, this run. A saved choice read late (the file was locked) never brings one of
   *  them back (the re-read 4 of 2026-11-25: a Toss of a deleted photo was written back and binned it once restored). */
  gone: ReadonlySet<string>;
  /** The Tosses (not held) the main choices file is known to hold: as this run last read it, or as this run last wrote
   *  it, narrowed while a write is out (either copy may be on disk then). Empty Bin sends only these (round 5). */
  diskTossed: ReadonlySet<string>;
  /** Every Toss the main choices file on disk may hold as an ordinary one (re-read 8 of 2026-11-25): as read, plus
   *  each write's Tosses while it is out. One no longer an ordinary Toss here (rescued, deleted, held) is written to the
   *  hold note when a save fails, so a later launch holds it if the app is closed before a save lands. */
  maybeDisk: ReadonlySet<string>;
};

export type Model = { readonly s: State; readonly b: Book };
export type Effect = 'save' | 'reload' | 'refreshAccess' | 'forget' | 'mirror';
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
      hiddenLocked: false,
      quotaUnread: false,
    },
    b: {
      v: 0,
      seq: new Map(),
      under: new Map(),
      unshared: new Set(),
      accessReads: 0,
      accessLanded: 0,
      accessEpoch: 0,
      deletions: 0,
      outside: 0,
      resets: 0,
      resetPending: false,
      hiddenRead: false,
      marksLoaded: false,
      renamed: new Map(),
      marksV: 0,
      diskMarksV: 0,
      hiddenV: 0,
      diskHiddenV: 0,
      counted: false,
      keyQuota: undefined,
      keyTried: false,
      mirror: null,
      diskCount: null,
      back: new Map(),
      sending: new Set(),
      pulled: new Map(),
      gone: new Set(),
      diskTossed: new Set(),
      maybeDisk: new Set(),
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

/** The one way the state changes: a new version, `tossedSet` and `byId` worked out again from what they come from,
 *  the marks' and index's versions moved on when they change, and `touched` photos stamped with the new version. */
function put(m: Model, p: Patch, bp: Partial<Book> = {}, touched?: Iterable<string>): Model {
  const v = m.b.v + 1;
  const b: Book = { ...m.b, ...bp, v };
  const s: State = { ...m.s, ...p };
  if (p.tossed) s.tossedSet = new Set(p.tossed);
  // A held Toss that is no longer a Toss (rescued, undone, deleted, Start over) is held no longer.
  if ((p.tossed || p.held) && s.held.size && [...s.held].some(id => !s.tossedSet.has(id)))
    s.held = new Set([...s.held].filter(id => s.tossedSet.has(id)));
  // The daily count lives in the choices file with the choices it paid for: one write carries both.
  if (p.kept || p.tossed || p.held || 'deleted' in p || 'quota' in p) b.marksV = v;
  if (p.hidden) {
    b.hiddenV = v;
    // A marked frame's entry is saved with the marks too.
    if (!p.kept && !p.tossed && [...s.kept, ...s.tossed].some(id => s.hidden.get(id) !== m.s.hidden.get(id))) b.marksV = v;
  }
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

// ---- what may be written ----
/** The marks file may be written once it was read. Start over too waits for the read (the re-read 4 of 2026-11-25:
 *  writing over a locked file lost the charges and the lifetime deletion count it held, and gave a free swipe back);
 *  the read then forgets the choices it finds and keeps only those counts. Until then the save warning shows. */
export const canWriteMarks = (m: Model) => !m.s.marksLocked && m.b.marksLoaded;
export const canWriteHidden = (m: Model) => m.b.hiddenRead && m.b.hiddenV !== m.b.diskHiddenV;
/** Something is owed to disk (cheap: nothing is turned into text). The keychain is never owed anything: it is a
 *  best-effort mirror, written after the file (round 4 of 2026-11-25). */
export function saveDue(m: Model): boolean {
  return canWriteHidden(m) || (canWriteMarks(m) && m.b.marksV !== m.b.diskMarksV);
}
export type SavePlan = {
  hidden: string | null;
  hiddenV: number;
  marks: string | null;
  marksV: number;
  resets: number;
  /** The daily count written inside `marks`, for the keychain mirror once the file has it. */
  count: quota.Quota | null;
  /** The Tosses (not held) written inside `marks`: the last gate's list once the file has them. */
  tossed: readonly string[];
};
/** One snapshot for a whole save pass (rule 43bp): the index and the marks, with the daily count inside the marks,
 *  written from the same moment. */
export function planSave(m: Model, skipHidden: boolean): SavePlan | null {
  const { s, b } = m;
  const hidden = !skipHidden && canWriteHidden(m) ? JSON.stringify([...s.hidden.values()]) : null;
  const marks = canWriteMarks(m) && b.marksV !== b.diskMarksV ? marksText(m) : null;
  if (hidden === null && marks === null) return null;
  return { hidden, hiddenV: b.hiddenV, marks, marksV: b.marksV, resets: b.resets, count: fileCount(m), tossed: freeTosses(s) };
}
/** The Tosses that are not held, as the file's `tossed` list holds them. */
const freeTosses = (s: State): readonly string[] => (s.held.size ? s.tossed.filter(id => !s.held.has(id)) : s.tossed);
/** The count written with the marks: only once it is known, so a file written before then never carries a count that
 *  would hide the keychain's at the next launch. */
const fileCount = (m: Model): quota.Quota | null => (m.b.counted ? m.s.quota : null);
/** The marks file: the marks, the burst frames among them (only when there are any), the lifetime deletion count and
 *  the daily charges, all in one atomic write, so the choices and what they cost can never disagree on disk. */
function marksText(m: Model): string {
  const s = m.s;
  const frames: Item[] = [];
  for (const id of s.kept) {
    const f = s.hidden.get(id);
    if (f) frames.push(f);
  }
  for (const id of s.tossed) {
    const f = s.hidden.get(id);
    if (f) frames.push(f);
  }
  // Held Tosses go under their own key (round 5), never in `tossed`, so no later read takes them for ordinary ones; an
  // older version of the app ignores the key and simply forgets them (the safe direction).
  const o: Record<string, unknown> = { v: 1, kept: [...s.kept], tossed: freeTosses(s), deleted: s.deleted };
  if (s.held.size) o.held = s.tossed.filter(id => s.held.has(id));
  if (frames.length) o.frames = frames;
  const q = fileCount(m);
  if (q) o.quota = q;
  return JSON.stringify(o);
}
export const savedHidden = (m: Model, hiddenV: number): Step => same(book(m, { diskHiddenV: hiddenV }));
/** A write of the marks with these Tosses is starting: until it answers, either the old or the new file may be on disk,
 *  so the last gate trusts only the Tosses both hold. */
export function savingMarks(m: Model, tossed: readonly string[]): Step {
  const t = new Set(tossed);
  const d = m.b.diskTossed;
  const may = m.b.maybeDisk;
  const grow = tossed.some(id => !may.has(id));
  const narrow = [...d].some(id => !t.has(id));
  if (!grow && !narrow) return same(m);
  return same(
    book(m, {
      ...(narrow ? { diskTossed: new Set([...d].filter(id => t.has(id))) } : {}),
      ...(grow ? { maybeDisk: new Set([...may, ...tossed]) } : {}),
    }),
  );
}
/** A write of the marks failed: what is on disk is not known (the old file, the new one, or only the copy beside it), so
 *  nothing passes the last gate until a write lands (re-read 8 of 2026-11-25). */
export const marksWriteFailed = (m: Model): Step => same(m.b.diskTossed.size ? book(m, { diskTossed: new Set() }) : m);
/** What the hold note must list after a save failed (re-read 8 of 2026-11-25): the Tosses the main file on disk may
 *  still hold that are no longer ordinary Tosses here. Read at the next launch, each is held (shown with Check, never
 *  deleted until tossed again), so a rescue or a deletion that never reached the file is not undone by it. */
export function holdNote(m: Model): string[] {
  const { s } = m;
  return [...m.b.maybeDisk].filter(id => !s.tossedSet.has(id) || s.held.has(id));
}
/** The marks at `marksV`, with the count `count` and the Tosses `tossed`, are on disk. */
export function savedMarks(
  m: Model,
  marksV: number,
  resets: number,
  count: quota.Quota | null = m.b.diskCount,
  tossed?: readonly string[],
): Step {
  const done = m.b.resetPending && m.b.resets === resets;
  const bp: Partial<Book> = { diskMarksV: marksV, diskCount: count };
  if (tossed) {
    bp.diskTossed = new Set(tossed);
    bp.maybeDisk = new Set(tossed);
  }
  if (!done) return { m: book(m, bp), out: undefined, fx: ['mirror'] };
  // Start over is on disk: the file holds exactly what is in memory, so it counts as read (a read still out is old).
  const next = book(m, { ...bp, resetPending: false, marksLoaded: true });
  return { m: next.s.marksLocked ? put(next, { marksLocked: false }) : next, out: undefined, fx: ['mirror'] };
}
export const setSaveFailed = (m: Model, f: boolean): Step => same(m.s.saveFailed === f ? m : put(m, { saveFailed: f }));
const dirtyHidden = (m: Model): Model => book(m, { diskHiddenV: -1 });

// ---- the keychain mirror (round 4 of 2026-11-25) ----
// The keychain holds, per day, the highest count ever saved in the choices file, so a reinstall (which removes the
// file but not the keychain) does not refill today's free swipes. It is written after the file, best effort; a failure
// is logged and ignored, and nothing about the choices ever waits for it. Undo never lowers it: after a reinstall an
// undone swipe may still count, which errs toward fewer free swipes.
/** The text the keychain should hold now, or null when it already does (or may not be written yet). */
export function mirrorTarget(m: Model, now: Date): string | null {
  const { b } = m;
  if (!b.keyTried || !b.diskCount) return null;
  const t = quota.atLeast(quota.parse(b.mirror), b.diskCount, now);
  const text = t && JSON.stringify(t);
  return text && text !== b.mirror ? text : null;
}
/** The keychain took `text`: the mirror is at least that high. */
export function mirrored(m: Model, text: string, now: Date): Step {
  const t = quota.atLeast(quota.parse(m.b.mirror), quota.parse(text), now);
  return same(book(m, { mirror: t && JSON.stringify(t) }));
}

// ---- reading what was saved ----
const MARKS_VERSION = 1;
/** The saved choices, or null when the file is damaged, cut off, not ours, or from a newer version. A bad entry
 *  inside an otherwise good file is skipped and counted in `dropped`, never a reason to lose the rest. */
/** A marks file as read. `quotaDamaged`: the count saved with it is there but damaged (counted in `dropped` too). */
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
    const good = [...new Set(a.filter((x): x is string => typeof x === 'string' && x.length > 0))];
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
  // The burst frames among the marked photos, saved with their marks in the one file (so a frame's choice is never on
  // disk without the frame, whatever happened to the index file).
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
  return !!o && typeof o.id === 'string' && typeof o.time === 'number' && typeof o.video === 'boolean';
}
/** A saved date outside what a Date can hold (a damaged row, 1e20) becomes "no date" instead of crashing a screen (C4). */
const MAX_TIME = 8.64e15;
const cleanItem = (i: Item): Item => (Number.isFinite(i.time) && Math.abs(i.time) <= MAX_TIME ? i : { ...i, time: 0 });

type ListId = (id: string) => string;
/** A burst frame's photo-list name, whether or not the frame is in the index now (round 4). */
const nameOf = (m: Model, listId: ListId) => (id: string) => m.b.renamed.get(id) ?? listId(id);

/** Marks saved under a burst frame's old name take its new one (either name is accepted until both files are
 *  rewritten, rule 43bp). A choice already under the new name is the newer one and wins. Null if nothing changed. */
function renameMarks(m: Model, listId: ListId): Model | null {
  const to = nameOf(m, listId);
  const { kept: k, tossed: t } = m.s;
  if (![...k, ...t].some(id => to(id) !== id)) return null;
  const direct = new Set([...k, ...t].filter(id => to(id) === id));
  const kept = new Set<string>();
  const moved: string[] = [];
  for (const id of k) if (to(id) === id || !direct.has(to(id))) kept.add(to(id));
  const tossed: string[] = [];
  for (const id of t) {
    const n = to(id);
    if ((n === id || !direct.has(n)) && !kept.has(n) && !tossed.includes(n)) tossed.push(n);
  }
  for (const id of [...k, ...t]) if (to(id) !== id) moved.push(id, to(id));
  // A held Toss stays held under its new name (round 5), unless a choice under the new name won.
  const held = new Set([...m.s.held].filter(id => to(id) === id || !direct.has(to(id))).map(to));
  return put(m, { kept, tossed, held }, {}, moved);
}

/** Takes in frames read from the saved index. Frames a scan found meanwhile are newer and win. Without full access a
 *  frame from the file stays out of view until Photos says it is shared (rule 43bo). `whole`: the file was read whole,
 *  so what is now in memory is what is on disk unless something was added or renamed. */
function adopt(m: Model, list: readonly Item[], listId: ListId, whole: boolean): Step {
  const renamed = new Map(m.b.renamed);
  const hidden = new Map<string, Item>();
  for (const raw of list) {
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
  let next = put(m, { hidden }, { renamed, unshared });
  const fx: Effect[] = [];
  // Frames found while the index was unread, or renamed, are written now (rule 43bp).
  if (scanned.size || renamed.size) {
    next = dirtyHidden(next);
    fx.push('save');
  } else if (whole) next = book(next, { diskHiddenV: next.b.hiddenV });
  const r = renameMarks(next, listId);
  if (r) {
    next = r;
    fx.push('save');
  }
  // The frames read are checked against Photos like the rest (once access is known).
  if (isLive(next.s.access)) fx.push('reload');
  return { m: next, out: undefined, fx };
}

/** The saved index as read: an array, or undefined when the file could not be read or parsed. A damaged row makes
 *  the whole file unreadable (its frame's decision must not be dropped), but the healthy rows still show. */
export function hiddenLoaded(m: Model, list: unknown, listId: ListId): Step {
  if (m.b.hiddenRead) return same(m); // a full-access scan listed every frame meanwhile
  if (!Array.isArray(list) || !list.every(validItem)) {
    const good = Array.isArray(list) ? list.filter(validItem) : [];
    const r = good.length ? adopt(m, good, listId, false) : same(m);
    if (!r.m.s.hiddenLocked) r.m = put(r.m, { hiddenLocked: true });
    return r;
  }
  const r = adopt(book(m, { hiddenRead: true }), list, listId, true);
  if (r.m.s.hiddenLocked) r.m = put(r.m, { hiddenLocked: false });
  return r;
}

/** A read of the marks file failed. One that lands after the marks were read (or Start over wrote them) is old. */
export const marksLocked = (m: Model): Step => same(m.s.marksLocked || m.b.marksLoaded ? m : put(m, { marksLocked: true }));

export type MarksFound = {
  found: ReturnType<typeof parseMarks>;
  notice: State['marksNotice'];
  /** The damaged bytes were kept aside as marks.unreadable.json. */
  keptAside: boolean;
  resetsAtStart: number;
  /** `found` is the main file as read (not the backup copy): its Tosses that are not held pass the last gate. */
  fromMain?: boolean;
  /** The hold note left by a save that failed (re-read 8 of 2026-11-25): these Tosses in the file are held. 'all': the
   *  note is there but damaged, so every Toss in the file is. */
  hold?: readonly string[] | 'all';
};
/** The saved choices, merged with any made meanwhile (the newer choice wins). `forget`: the damaged copy kept aside
 *  must be removed, because Start over was tapped while the file was being read. */
export function marksRead(m: Model, r: MarksFound, listId: ListId, now: Date): Step<{ forget: boolean }> {
  if (m.b.marksLoaded) return { m, out: { forget: false } };
  let { found, notice } = r;
  let next = m;
  let forget = false;
  let need = false;
  let framesAdded = false;
  // Today's charges are the file's (round 4 of 2026-11-25: the file is the only source of truth). A damaged count is no
  // fresh allowance (the re-read 2): it counts as used up today and is written again at once. A file with no count (a
  // fresh install, a reinstall, a file from 1.0.1) takes the keychain's mirror, now if it was read, or when it is.
  const fq = r.found?.quotaDamaged ? { day: quota.dayOf(now), used: quota.FREE_PER_DAY, floor: quota.dayOf(now) } : r.found?.quota;
  if (fq) next = settle(next, fq, now, r.found?.quota ?? null);
  else if (m.b.keyQuota !== undefined) {
    next = settle(next, m.b.keyQuota, now, null);
    need ||= !!m.b.keyQuota;
  }
  if (m.b.resetPending || m.b.resets !== r.resetsAtStart) {
    // Start over was tapped while the old file was locked or being read: forget what was read, damaged copy included.
    forget = r.keptAside;
    if (found) next = put(next, { deleted: found.marks.deleted + next.s.deleted });
    need = true;
    found = null;
    notice = null;
  }
  const s = next.s;
  const madeMeanwhile = s.kept.size > 0 || s.tossed.length > 0;
  const to = nameOf(next, listId);
  const renamedOnRead = !!found && [...found.marks.kept, ...found.marks.tossed].some(id => to(id) !== id);
  if (found) {
    // Old names are renamed before the merge (round 3), so a choice made here under the new name is newer and wins.
    // Inside the one file, a photo saved as kept under one name and tossed under the other stays kept (round 4).
    // A photo Photos confirmed it deleted this run never gets a choice back from the file (the re-read 4 of 2026-11-25:
    // its Toss came back and binned it again once restored from Recently Deleted).
    const gone = next.b.gone;
    const fKept = new Set([...found.marks.kept].map(to).filter(id => !gone.has(id)));
    const fTossed = [...new Set(found.marks.tossed.map(to))].filter(id => !fKept.has(id) && !gone.has(id));
    const fHeld = new Set((found.held ?? []).map(to));
    // A save that failed left a note of the Tosses the file may still hold that were rescued, deleted or held since:
    // each is held now (re-read 8 of 2026-11-25), under either of its names.
    const note = r.hold === 'all' ? null : r.hold && new Set(r.hold);
    if (r.hold) for (const id of found.marks.tossed) if (!note || note.has(id) || note.has(to(id))) fHeld.add(to(id));
    const memKept = s.kept;
    const memTossed = s.tossedSet;
    const kept = new Set([...fKept].filter(id => !memTossed.has(id)));
    for (const id of memKept) kept.add(id);
    const fNew = fTossed.filter(id => !memKept.has(id) && !memTossed.has(id));
    const tossed = [...fNew, ...s.tossed];
    // A held Toss from the file stays held; one made here meanwhile is the newer choice and is not.
    const held = new Set([...s.held, ...fNew.filter(id => fHeld.has(id))]);
    const fromFile = [...fKept, ...fTossed].filter(id => !memKept.has(id) && !memTossed.has(id));
    next = put(next, { kept, tossed, held, deleted: found.marks.deleted + s.deleted }, {}, fromFile);
    // The last gate (round 5): the main file's own Tosses, never the backup copy's or a held one.
    if (r.fromMain) next = book(next, { diskTossed: new Set(fTossed.filter(id => !fHeld.has(id))), maybeDisk: new Set(fTossed) });
    // A photo marked here while the file was unread and also marked in the file: the file's choice is kept under it.
    // Never a held Toss (round 5): an Undo would bring it back as an ordinary one.
    const under = new Map(next.b.under);
    const fTossedSet = new Set(fTossed);
    for (const id of [...memKept, ...s.tossed]) {
      const fk: Kind | null = fKept.has(id) ? 'keep' : fTossedSet.has(id) && !fHeld.has(id) ? 'toss' : null;
      const sq = next.b.seq.get(id);
      if (fk && sq !== undefined) under.set(id, { kind: fk, seq: sq });
    }
    if (under.size !== next.b.under.size) next = book(next, { under });
    // Frames saved with the marks join the index if it does not hold them (an index write that failed, or an index
    // that cannot be read). Without full access they stay out of view until Photos says they are shared.
    // A frame Photos deleted this run never comes back from the file, and every frame from it waits out of view for
    // Photos' word, with any access (the re-read 5 of 2026-11-25: a late read made a gone frame chargeable again).
    const add = (found.frames ?? [])
      .map(cleanItem)
      .map(i => ({ ...i, id: to(i.id) }))
      .filter(i => !next.s.hidden.has(i.id) && !gone.has(i.id));
    if (add.length) {
      const hidden = new Map(next.s.hidden);
      for (const i of add) hidden.set(i.id, i);
      const unshared = new Set([...next.b.unshared, ...add.map(i => i.id)]);
      next = put(next, { hidden }, { unshared });
      framesAdded = true;
    }
  }
  next = book(next, { marksLoaded: true });
  const named = renameMarks(next, listId);
  if (named) next = named;
  const wasLocked = next.s.marksLocked;
  // Not counted yet: free decisions pause, said on screen, until the keychain is read (or Try again reads it).
  next = put(next, { marksLocked: false, quotaUnread: !next.b.counted, ...(notice ? { marksNotice: notice } : {}) });
  // A damaged count saved with the choices is repaired once, on this read (the re-read 3 of 2026-11-25): the file is
  // written again with a good count at once, or every later launch would charge the damage to that day again.
  const repairCount = !!r.found?.quotaDamaged;
  // A hold note is written into the file as held at once, so the note can go (re-read 8 of 2026-11-25).
  need ||= wasLocked || !!named || renamedOnRead || madeMeanwhile || next.b.resetPending || repairCount || !!r.hold;
  // Nothing new: what is in memory is what is on disk.
  if (!need) next = book(next, { diskMarksV: next.b.marksV });
  const fx: Effect[] = need || framesAdded ? ['save', 'mirror'] : ['mirror'];
  // Frames taken from the marks file are checked against Photos like the rest.
  if (framesAdded && isLive(next.s.access)) fx.push('reload');
  return { m: next, out: { forget }, fx };
}

/** Today's charges are known from now on: `q`, plus anything spent before (nothing, since free decisions wait for
 *  this; Unlimited ones are not charged). `onDisk`: the count the choices file holds now. */
function settle(m: Model, q: quota.Quota | null, now: Date, onDisk: quota.Quota | null): Model {
  const merged = quota.addSpent(q, m.s.quota, now);
  const p: Patch = { quotaUnread: false };
  if (merged !== m.s.quota) p.quota = merged;
  return put(m, p, { counted: true, diskCount: onDisk });
}

/** The keychain could not be read. It matters only when the choices file holds no count: free decisions then pause
 *  (rule 40b) until a read works. Its mirror may still be written: the file's count is the truth. */
export function quotaFailed(m: Model): Step {
  const next = book(m, { keyTried: true });
  const unread = next.b.marksLoaded && !next.b.counted;
  return { m: unread && !m.s.quotaUnread ? put(next, { quotaUnread: true }) : next, out: undefined, fx: ['mirror'] };
}
/** The keychain's mirror as read (round 4 of 2026-11-25). It only fills in a count the choices file does not hold (a
 *  reinstall removes the file, not the keychain); a file with a count is never changed by it. A record that is there
 *  but damaged counts as used up today (rule 43bn). */
export function quotaRead(m: Model, raw: string | null, now: Date): Step {
  const parsed = quota.parse(raw);
  const damaged = raw !== null && !parsed;
  const key = damaged ? { day: quota.dayOf(now), used: quota.FREE_PER_DAY, floor: quota.dayOf(now) } : parsed;
  let next = book(m, { keyQuota: key, keyTried: true, mirror: parsed ? JSON.stringify(parsed) : null });
  const fx: Effect[] = ['mirror'];
  if (next.b.marksLoaded && !next.b.counted) {
    next = settle(next, key, now, next.b.diskCount);
    // The file is written with the count at once, so a later launch reads it there.
    if (key) fx.unshift('save');
  }
  return { m: next, out: undefined, fx };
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
  if (hidden !== s.hidden) {
    p.hidden = hidden;
    fx.push('save');
  }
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
  // Only a scan begun and finished with full access lists every frame (the re-read of 2026-11-25: one begun under
  // Limited and landing after full access came back is a partial list, never a cure for an unreadable index).
  if (!m.b.hiddenRead && m.s.access === 'all' && from.access === 'all' && from.epoch === m.b.accessEpoch) {
    next = dirtyHidden(book(next, { hiddenRead: true }));
    if (next.s.hiddenLocked) next = put(next, { hiddenLocked: false });
  }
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
  if (!found.size && sameKeys(hidden, next.s.hidden) && sameKeys(hide, next.b.unshared)) return { m: next, out: undefined, fx: ['save'] };
  next = put(next, { hidden }, { unshared: hide });
  next = renameMarks(next, listId) ?? next;
  const fx: Effect[] = ['save'];
  if (next.s.access === 'limited' && hide.size) fx.push('reload');
  return { m: next, out: undefined, fx };
}

// ---- decisions ----
const free = (s: State) => isLive(s.access);
/** Today's free count is not known: the choices file, which holds it, could not be read (the re-read 3 of 2026-11-25:
 *  100 in the locked file and 99 in the keychain let a 101st free swipe through), or it holds none and the keychain's
 *  mirror could not be read either. Free decisions pause until it is known; Unlimited carries on. */
export const countUnknown = (s: State) => s.quotaUnread || s.marksLocked;
const notCounted = (m: Model) => !m.b.counted || countUnknown(m.s);
/** A photo in a delete request still out with Photos: its choice is frozen until Photos answers. */
const frozen = (m: Model, ids: readonly string[]) => ids.some(id => m.b.sending.has(id));
/** A burst frame that gets a mark has its index written with the mark (C2). */
const noteFrames = (m: Model, ids: readonly string[]) => (ids.some(id => m.s.hidden.has(id)) ? dirtyHidden(m) : m);
export type Kind = 'keep' | 'toss';
const stillMarked = (s: State, id: string, kind: Kind) => (kind === 'keep' ? s.kept : s.tossedSet).has(id);
/** The saved choice under a photo's present one, if that present one is still the choice that covered it. */
const savedUnder = (m: Model, id: string): Kind | null => {
  const u = m.b.under.get(id);
  return u && u.seq === m.b.seq.get(id) ? u.kind : null;
};
/** Undo of these photos' choices: each goes back to the saved choice it covered (made before a late file read), or
 *  to unmarked. */
function takeBack(m: Model, ids: readonly string[]): Patch {
  const drop = new Set(ids);
  const kept = new Set([...m.s.kept].filter(id => !drop.has(id)));
  const tossed = m.s.tossed.filter(t => !drop.has(t));
  for (const id of ids) {
    const k = savedUnder(m, id);
    if (k === 'keep') kept.add(id);
    else if (k === 'toss') tossed.push(id);
  }
  return { kept, tossed };
}
const underLess = (m: Model, ids: readonly string[]) => {
  if (!ids.some(id => m.b.under.has(id))) return m.b.under;
  const under = new Map(m.b.under);
  for (const id of ids) under.delete(id);
  return under;
};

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
  return { m: noteFrames(next, [id]), out: { charged, v: next.b.v }, fx: ['save'] };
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
  const bp: Partial<Book> = { under: underLess(m, [id]) };
  // The refund is written with the marks, in the one file; the keychain's mirror never goes down (round 4).
  if (charged && charged === quota.dayOf(now)) p.quota = quota.refund(s.quota, now);
  return { m: noteFrames(put(m, p, bp, [id]), [id]), out: true, fx: ['save'] };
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
  return { m: noteFrames(next, ids), out: { charged, ids, toss, v: next.b.v }, fx: ['save'] };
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
  const bp: Partial<Book> = { under: underLess(m, ids) };
  if (commit.charged && commit.charged === quota.dayOf(now)) p.quota = quota.refundN(s.quota, now, ids.length);
  return { m: noteFrames(put(m, p, bp, ids), ids), out: true, fx: ['save'] };
}

/** From the bin: keep it after all. Not while Photos is deleting it: the request cannot be taken back. */
export function rescue(m: Model, id: string): Step<boolean | 'deleting'> {
  const s = m.s;
  if (!s.tossedSet.has(id)) return { m, out: false };
  if (frozen(m, [id])) return { m, out: 'deleting' };
  const next = put(m, { tossed: s.tossed.filter(t => t !== id), kept: new Set(s.kept).add(id) }, {}, [id]);
  return { m: noteFrames(next, [id]), out: true, fx: ['save'] };
}

/** Forgets every keep/toss mark (and, by the 'forget' effect, the damaged copy kept aside). Deletes no photos. Refused
 *  ('deleting') while a delete request is out with Photos: its photos' choices are frozen until it answers. */
export function startOver(m: Model): Step<true | 'deleting'> {
  if (m.b.sending.size) return { m, out: 'deleting' };
  const next = put(
    m,
    { kept: new Set(), tossed: [], marksNotice: null },
    { resetPending: true, resets: m.b.resets + 1, seq: new Map(), under: new Map() },
  );
  return { m: next, out: true, fx: ['save', 'forget'] };
}

export const tick = (m: Model, today: string): Step => same(today === m.s.today ? m : put(m, { today }));
export const ready = (m: Model): Step => same(put(m, { ready: true }));
export const dismissNotice = (m: Model): Step => same(put(m, { marksNotice: null }));

// ---- emptying the bin ----
/** The photos in the bin that still exist (and that we can see), held ones included. */
export function binIds(s: State): string[] {
  return s.tossed.filter(id => s.byId.has(id));
}
/** The last gate on the one step that cannot be undone (round 5 of 2026-11-25): a photo goes to Photos only while its
 *  Toss is in the main choices file as this run last read or wrote it, it was not brought back from the backup copy or
 *  a repair (held), and the saved choices are read and not locked. Whatever went wrong before, a Keep or a rescue in
 *  memory or on disk is never sent. */
export function sendable(m: Model, id: string): boolean {
  const { s, b } = m;
  return (
    b.marksLoaded && !s.marksLocked && s.tossedSet.has(id) && !s.kept.has(id) && !s.held.has(id) && b.diskTossed.has(id)
  );
}
/** "Toss them again" in the Bin: the person has looked at these held Tosses and confirms them. They become ordinary
 *  Tosses, saved as such, and may be deleted once the file holds them. Nothing held, or none of these: 0. */
export function confirmHeld(m: Model, ids: readonly string[]): Step<number | 'deleting'> {
  // Only the photos named, never "all held" (re-read 8 of 2026-11-25: the Bin's button confirmed held photos it was not
  // showing, out of a Limited choice, and one was deleted once back in view).
  const want = (ids ?? []).filter(id => m.s.held.has(id));
  if (!want.length) return { m, out: 0 };
  if (frozen(m, want)) return { m, out: 'deleting' };
  const drop = new Set(want);
  const held = new Set([...m.s.held].filter(id => !drop.has(id)));
  return { m: put(m, { held }, {}, want), out: want.length, fx: ['save'] };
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
    under: underLess(m, [...gone]),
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
  return { m: put(m, p, bp, gone), out: gone.size, fx: ['save', 'reload'] };
}
