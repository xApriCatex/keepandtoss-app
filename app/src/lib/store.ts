// App state: the photo list, the person's keep/toss marks, the bin and the daily allowance.
// One writer (docs/save-layer-playbook.md): the model changes only inside `dispatch`, by the pure commands in
// model.ts, one at a time. Everything that waits (files, the keychain, Photos, the delete prompt) waits out here and
// hands its answer to a command that checks it is still true before applying it.
import { useSyncExternalStore } from 'react';
import { AppState } from 'react-native';

import * as lib from './library';
import * as C from './model';
import * as quota from './quota';
import { buildSessions, type Item, type Session } from './sessions';
import * as disk from './storage';

export type State = C.State;
export type SetEntry = C.SetEntry;
export type SetCommit = C.SetCommit;
export type ScanFrom = C.ScanFrom;
export const parseMarks = C.parseMarks;

/** One state for "something saved could not be read or written" (rule 43bm): the save warning and its Try again show
 *  on every screen whenever this is true, whichever file it is. */
export function saveBlocked(s: State): boolean {
  return s.saveFailed || s.marksLocked || s.hiddenLocked || s.quotaUnread;
}

const MARKS_FILE = 'marks.json';
const HIDDEN_FILE = 'hidden.json';
const UNREADABLE_FILE = 'marks.unreadable.json';
// Rule 42w: written before Start over removes the damaged copy, and removed once it has gone, so a removal that fails
// (the phone locked, the file busy) is finished at the next launch.
const FORGET_NOTE = 'marks.forget-owed';
// Re-read 8 of 2026-11-25: written when a save of the choices fails, listing the Tosses the file on disk may still hold
// that were rescued, deleted or held here since. A later launch holds each of them, so a rescue that never reached the
// file is not undone by closing the app. Removed once a save lands with nothing left to list.
const HOLD_FILE = 'marks.hold.json';
const QUOTA_KEY = 'quota';

/** Photos' own word on these photos right now (burst frames included), or null where it cannot be asked this way
 *  (the browser preview). A photo that is gone has no entry. */
function check(ids: readonly string[], deep: boolean): Promise<Map<string, lib.Live> | null> {
  // Timed (round 4 of 2026-11-25): one that never answers counts as failed, never as an answer.
  return lib.check ? io(lib.check(ids, deep), LIST_MS) : Promise.resolve(null);
}
const listId = (id: string) => (lib.listId ? lib.listId(id) : id);
/** Still fair game for the bin: there, and not a favourite, hidden away, a burst's pick or edited. */
const binnable = (l: lib.Live | undefined) => !!l && !l.fav && !l.away && !l.pick && l.edited !== true;

// ---- every call to the files and the keychain is timed (round 4 of 2026-11-25) ----
/** One that has not answered in this long is abandoned: it counts as failed, its late answer is ignored, and the next
 *  attempt or Try again goes ahead. Nothing (a save, a read, a lock) waits on it any longer. */
const IO_MS = 10_000;
/** Reads may be long (a big library's choices): given longer before they count as failed. */
const READ_MS = 20_000;
/** Photos' own lookups. Reading the whole library may take a while on a big one. */
const CHECK_MS = 15_000;
const LIST_MS = 60_000;
function io<T>(p: Promise<T>, ms = IO_MS): Promise<T> {
  return new Promise<T>((res, rej) => {
    let done = false;
    const t = setTimeout(() => {
      done = true;
      rej(new Error('timed out'));
    }, ms);
    (t as { unref?: () => void }).unref?.();
    p.then(
      v => {
        if (done) return;
        done = true;
        clearTimeout(t);
        res(v);
      },
      e => {
        if (done) return;
        done = true;
        clearTimeout(t);
        rej(e);
      },
    );
  });
}
const call = <T>(f: () => Promise<T>, ms?: number): Promise<T> => {
  try {
    return io(f(), ms);
  } catch (e) {
    return Promise.reject(e);
  }
};
const readText = (n: string) => call(() => disk.readText(n), READ_MS);
/** A side file (the frame index, the Start over note, the damaged copies kept aside): the main file, else the copy a
 *  save left beside it. Only the choices file never falls back this way (rule 43ev): its copy is read as stale. */
const readSideFile = async (n: string) => {
  const t = await readText(n);
  return t !== null ? t : readText(`${n}.old`);
};
const writeText = (n: string, t: string) => call(() => disk.writeText(n, t));
const removeText = (n: string) => call(() => disk.removeText(n));
const discardMain = (n: string) => call(() => disk.discardMain(n));
const readSecret = (k: string) => call(() => disk.readSecret(k));
const writeSecret = (k: string, v: string) => call(() => disk.writeSecret(k, v));

// ---- the one writer ----
let model: C.Model = C.initial(quota.dayOf(new Date()));
const listeners = new Set<() => void>();

/** Applies one command to the model and runs the work it asks for. The only place the model is replaced. */
function dispatch<R>(cmd: (m: C.Model) => C.Step<R>): R {
  const prev = model;
  const r = cmd(prev);
  model = r.m;
  if (model.s !== prev.s) listeners.forEach(l => l());
  for (const f of r.fx ?? []) {
    if (f === 'save') save();
    else if (f === 'reload') void reload();
    else if (f === 'refreshAccess') void refreshAccess();
    else if (f === 'mirror') mirror();
    else void side(forgetDamagedCopy);
  }
  return r.out;
}

export function getState() {
  return model.s;
}

export function subscribe(l: () => void) {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}

export function useStore<T>(pick: (s: State) => T): T {
  return useSyncExternalStore(subscribe, () => pick(model.s), () => pick(model.s));
}

// Sessions are rebuilt only when the photo list itself changes.
let sessionCache: { items: readonly Item[]; sessions: Session[] } | null = null;
export function sessionsOf(items: readonly Item[]): Session[] {
  if (sessionCache?.items !== items) sessionCache = { items, sessions: buildSessions(items) };
  return sessionCache.sessions;
}

export function useSessions(): Session[] {
  return sessionsOf(useStore(s => s.items));
}

// ---- side files (the damaged copy and its removal note): one at a time, in order ----
let sideChain: Promise<unknown> = Promise.resolve();
function side<T>(f: () => Promise<T>): Promise<T> {
  const p = sideChain.then(f, f);
  // A job that hangs holds the next one back for STALL_MS at most (the re-read 4 of 2026-11-25: Try again could never
  // unlock behind an archive write that never answered). Writes to one file still run in turn (storage).
  sideChain = within(
    p.catch(() => {}),
    undefined,
  );
  return p;
}
/** Start over's removal of the damaged copy has not gone through: the save warning stays and Try again redoes it (the
 *  re-read 2 of 2026-11-25: with the note unwritten too, nothing would ever have tried again). */
let forgetOwed = false;
/** Removes the damaged copy kept aside, noting it on disk first so a removal that fails is tried again at launch. Owed
 *  from the start, not only once a step has failed (the re-read 3 of 2026-11-25: a note write that never answered left
 *  no obligation at all), and a note that hangs is not waited for: the removal itself goes ahead. */
async function forgetDamagedCopy() {
  forgetOwed = true;
  const note = writeText(FORGET_NOTE, '1').then(() => true);
  const noted = await within(note, false);
  try {
    await removeText(UNREADABLE_FILE);
    // A note still being written is removed once it lands (writes and removals of one file run in turn), so it never
    // removes a newer copy at the next launch.
    if (noted) await removeText(FORGET_NOTE);
    else void note.catch(() => false).then(() => removeText(FORGET_NOTE)).catch(() => {});
    forgetOwed = false;
  } catch {
    // The note stays, if it could be written: the next launch tries again, and so does Try again now.
    forgetOwed = true;
    dispatch(m => C.setSaveFailed(m, true));
  }
}
/** A side-file job still running after STALL_MS is not waited for any longer (it carries on behind): start-up never
 *  hangs on one, and Try again is never stuck behind it (the re-read 2 of 2026-11-25). */
function within<T>(p: Promise<T>, late: T): Promise<T> {
  return new Promise<T>(res => {
    const t = setTimeout(() => res(late), STALL_MS);
    (t as { unref?: () => void }).unref?.();
    p.then(
      v => {
        clearTimeout(t);
        res(v);
      },
      () => {
        clearTimeout(t);
        res(late);
      },
    );
  });
}

// ---- saving: one loop, one snapshot per pass ----
// Written straight away after every change, one pass at a time (a newer state is picked up by the next pass), so
// killing the app loses at most the change being written. Each file write is atomic. A failed write is not dropped:
// the screen says so, and the next change, a return to the app or Try again saves again. Each pass reports what it wrote back as a command, by version, so a change made during the
// write stays owed. The daily count is inside the marks file (round 4 of 2026-11-25): nothing here waits for the
// keychain, whose mirror is written after the file and never holds a save back.
let writing: Promise<void> | null = null;
let pending = false;
/** A hold note may be on disk (written this run, or found at start-up). */
let holdOnDisk = false;
/** Brings the hold note up to date: written while anything is at risk, removed once nothing is. Best effort and timed:
 *  a note that is not written leaves things as before, and one left over only holds Tosses (the safe way). */
async function writeHold(): Promise<void> {
  const ids = C.holdNote(model);
  if (!ids.length && !holdOnDisk) return;
  await within(
    (async () => {
      try {
        if (ids.length) {
          holdOnDisk = true;
          await writeText(HOLD_FILE, JSON.stringify(ids));
        } else {
          await removeText(HOLD_FILE);
          holdOnDisk = false;
        }
      } catch {}
    })(),
    undefined,
  );
}
/** Counts Try again taps: one tapped while a pass is writing earns another pass even if that one fails. */
let retries = 0;
/** A change not on disk this long after it was made shows the save warning (the re-reads of 2026-11-25): a write that
 *  hangs must never look like a save while the choices made after it wait in memory. Timed from the change, across
 *  every write and pass it waits for, never per write. */
const STALL_MS = 3000;
/** A clock that never goes backwards (the re-read 3 of 2026-11-25: moving the phone's clock back an hour hid the
 *  warning). The wall clock only where there is no other. */
const mono = (): number => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now());
/** When the oldest change made while a pass was writing was made (null: none since that pass began), by `mono`. */
let owedSince: number | null = null;
let stall: ReturnType<typeof setTimeout> | null = null;
function stallFrom(since: number | null) {
  if (stall) clearTimeout(stall);
  stall = null;
  if (since === null) return;
  stall = setTimeout(() => dispatch(m => C.setSaveFailed(m, true)), Math.max(0, since + STALL_MS - mono()));
  (stall as { unref?: () => void }).unref?.();
}
/** Everything owed is on disk: the save warning goes (unless Start over's removal is still owed). */
function allSaved() {
  if (model.s.saveFailed && !forgetOwed) dispatch(m => C.setSaveFailed(m, false));
}
function save() {
  pending = true;
  if (writing) {
    owedSince ??= mono();
    return;
  }
  // Checked before the loop starts: a loop that ended at once would clear `writing` before it was even set. Nothing
  // owed: a warning left by a write that landed late, or by one a Try again redid, goes now.
  if (!C.saveDue(model)) {
    allSaved();
    return;
  }
  const start = mono();
  writing = (async () => {
    // An index write that failed is not tried again in this run (Try again does), but the ordinary choices carry on.
    let indexFailed = false;
    let ok = true;
    let seen = retries;
    let since: number | null = start;
    while (pending) {
      pending = false;
      // Every change made so far is in this pass's snapshot: the oldest of them sets the deadline.
      stallFrom(since ?? owedSince ?? mono());
      since = null;
      owedSince = null;
      if (retries !== seen) {
        seen = retries;
        indexFailed = false;
      }
      const p = C.planSave(model, indexFailed);
      if (!p) break;
      let failed = false;
      if (p.hidden !== null) {
        try {
          await writeText(HIDDEN_FILE, p.hidden);
          dispatch(m => C.savedHidden(m, p.hiddenV));
        } catch {
          indexFailed = true;
          dispatch(m => C.setSaveFailed(m, true));
        }
      }
      // Each file on its own (round 3): an index that could not be written never stops the ordinary choices. The
      // marks carry the daily count: one write, so choices and charges can never disagree on disk.
      if (p.marks !== null) {
        try {
          // The last gate trusts only Tosses both the old and the new file hold until the write answers.
          dispatch(m => C.savingMarks(m, p.tossed));
          await writeText(MARKS_FILE, p.marks);
          dispatch(m => C.savedMarks(m, p.marksV, p.resets, p.count, p.tossed));
        } catch {
          failed = true;
          dispatch(C.marksWriteFailed);
        }
        // After every write of the marks, landed or not: a failure lists what the file may still hold against the
        // person's newer choices; a landed one removes the note once nothing is left to list.
        if (failed || holdOnDisk) await writeHold();
      }
      if (failed) {
        dispatch(m => C.setSaveFailed(m, true));
        // Try again tapped while this pass was writing, or a change made meanwhile (the re-read 6 of 2026-11-25: a
        // rescue made during a failed write was left unsaved until the next change): it gets its own pass, never
        // swallowed by this failure. Each extra pass needs a new change or tap, so this never spins on its own.
        if (retries !== seen || pending) {
          pending = true;
          continue;
        }
        ok = false;
        break;
      }
    }
    stallFrom(null);
    owedSince = null;
    if (ok && !indexFailed) allSaved();
    writing = null;
  })();
}
const flush = save;

export function dismissMarksNotice() {
  dispatch(C.dismissNotice);
}
/** Try again: reads what could not be read, then saves. */
export async function retrySave() {
  retries++;
  if (forgetOwed) await within(side(forgetDamagedCopy), undefined);
  if (model.s.marksLocked || model.s.hiddenLocked) await loadMarks();
  if (model.s.quotaUnread) await readQuota();
  save();
  mirror(); // a mirror write that failed earlier is tried again too
  return writing;
}

// ---- the keychain mirror (round 4 of 2026-11-25): after the file, best effort, never waited for ----
// It holds the highest count per day the choices file has held, so a reinstall (which removes the file) does not
// refill today's free swipes. A failure is only logged: the next marks write tries again.
let mirroring = false;
let mirrorAgain = false;
function mirror() {
  if (mirroring) {
    mirrorAgain = true;
    return;
  }
  const text = C.mirrorTarget(model, new Date());
  if (text === null) return;
  mirroring = true;
  void writeSecret(QUOTA_KEY, text)
    .then(
      () => dispatch(m => C.mirrored(m, text, new Date())),
      e => {
        if (__DEV__ && process.env.NODE_ENV !== 'test') console.warn('Keep & Toss: the keychain copy of the daily count was not written', e);
      },
    )
    .finally(() => {
      mirroring = false;
      if (mirrorAgain) {
        mirrorAgain = false;
        mirror();
      }
    });
}

// ---- the daily count's mirror, read at start-up (rule 40b, 43bn): one read at a time ----
let quotaReading: Promise<void> | null = null;
let quotaAgain = false;
function readQuota(): Promise<void> {
  if (quotaReading) {
    quotaAgain = true; // as loadMarks: a read asked for during a failing one follows it
    return quotaReading;
  }
  quotaReading = (async () => {
    do {
      quotaAgain = false;
      await doReadQuota();
    } while (model.s.quotaUnread && quotaAgain);
  })().finally(() => (quotaReading = null));
  return quotaReading;
}
async function doReadQuota(): Promise<void> {
  let raw: string | null;
  try {
    raw = await readSecret(QUOTA_KEY);
  } catch {
    dispatch(C.quotaFailed);
    return;
  }
  dispatch(m => C.quotaRead(m, raw, new Date()));
}

// ---- start-up ----
// 42t: one read of the saved choices at a time. Two taps on Try again share the same read.
let marksRead: Promise<boolean> | null = null;
let marksAgain = false;
function loadMarks(): Promise<boolean> {
  if (marksRead) {
    // Asked again while a read is out: if that one fails (it may have been asked before the phone unlocked), one
    // more read follows, so a Try again is never swallowed by an older read.
    marksAgain = true;
    return marksRead;
  }
  marksRead = (async () => {
    let ok: boolean;
    do {
      marksAgain = false;
      ok = await readMarks();
    } while ((!ok || model.s.hiddenLocked) && marksAgain);
    return ok;
  })().finally(() => (marksRead = null));
  return marksRead;
}

/** Reads the saved burst-frame index. A file that cannot be read, or is cut off or damaged, is unreadable, never
 *  "no frames" (C2): hiddenLocked, until a read works or a full-access scan heals it. */
async function readHidden(): Promise<void> {
  if (model.b.hiddenRead) return;
  let list: unknown;
  try {
    const raw = await readSideFile(HIDDEN_FILE);
    try {
      list = raw === null ? [] : JSON.parse(raw);
    } catch {
      list = undefined;
    }
  } catch {
    list = undefined;
  }
  dispatch(m => C.hiddenLoaded(m, list, listId));
}

/** The damaged copies kept aside, each byte for byte. One copy is kept as it is; two or more go in one JSON envelope
 *  (the re-read 4 of 2026-11-25: copies joined by a line break lost the bytes of a copy that held a line break). Text
 *  that is not an envelope is one copy. The same bytes are never kept twice. */
const ENVELOPE = 'keepAndTossDamagedCopies';
export function asideCopies(text: string | null): string[] {
  if (text === null) return [];
  try {
    const o = JSON.parse(text) as Record<string, unknown> | null;
    // Exactly the one key (the re-read 5 of 2026-11-25: a damaged copy that held this key among others was taken for
    // an envelope, and its bytes lost).
    const env = !!o && typeof o === 'object' && !Array.isArray(o) && Object.keys(o).length === 1;
    const a = env && o ? o[ENVELOPE] : undefined;
    if (Array.isArray(a) && a.length > 1 && a.every(x => typeof x === 'string')) return a as string[];
  } catch {}
  return [text];
}
const asideText = (copies: readonly string[]) => (copies.length === 1 ? copies[0] : JSON.stringify({ [ENVELOPE]: copies }));
const addCopy = (have: string[], raw: string) => (have.includes(raw) ? have : [...have, raw]);

/** Reads the saved choices, checked whole before anything changes: the main file first, then the copy a save leaves
 *  aside on the phone. A file that is there but cannot be read is not "no saved choices": saving them stays off
 *  (marksLocked) until a read works, and choices made meanwhile are merged in (the newer choice wins). */
async function readMarks(): Promise<boolean> {
  const resetsAtStart = model.b.resets;
  // A damaged copy an earlier Start over could not remove goes first, before a newer copy could take its name.
  await within(
    side(async () => {
      try {
        if ((await readSideFile(FORGET_NOTE)) !== null) await forgetDamagedCopy();
      } catch {}
    }),
    undefined,
  );
  await readHidden(); // its own lock never stops the ordinary choices from saving
  if (model.b.marksLoaded) return true;
  let unreadable: string[] = [];
  let notice: State['marksNotice'] = null;
  let found: ReturnType<typeof parseMarks> = null;
  // The main file is there but damaged, and the copy beside it is good (the re-read of 2026-11-25): its bytes are
  // kept aside too, and it is moved out of the way, or the next save would push the good copy out to make room.
  let mainBad = false;
  let fromMain = false;
  for (const name of [MARKS_FILE, `${MARKS_FILE}.old`]) {
    let raw: string | null;
    try {
      raw = await readText(name);
    } catch {
      dispatch(C.marksLocked);
      return false;
    }
    if (raw === '' && name === MARKS_FILE) {
      // An empty main file is a cut-off save, not "nothing saved" (the re-read 2 of 2026-11-25): the copy beside it is
      // read, and the empty one is moved out of its way like a damaged one.
      mainBad = true;
      notice = 'unreadable';
      continue;
    }
    if (!raw) continue;
    const read = parseMarks(raw);
    // Rule 43ev (round 5 of 2026-11-25): the ".old" copy is always older than what the main file held, whatever the
    // reason it is read (the main file damaged, cut off, moved aside by a repair that failed halfway, or not there).
    // A photo tossed there may have been rescued since, so its Keeps stand and its Tosses are held: shown in the Bin,
    // never deleted until the person tosses them again. Today counts as used up (its count may be behind too). A main
    // file repaired around a damaged entry is held the same way: what was lost may have been a later choice.
    const backup = name !== MARKS_FILE;
    const repaired = !!read && !backup && read.dropped > (read.quotaDamaged ? 1 : 0);
    const m: typeof read =
      read && (backup || repaired)
        ? { ...read, held: [...read.marks.tossed], ...(backup ? { quotaDamaged: true as const } : {}) }
        : read;
    if (m) {
      found = m;
      fromMain = !backup;
      if (read!.dropped) {
        unreadable = addCopy(unreadable, raw);
        notice = 'repaired';
      } else if (unreadable.length || mainBad) notice = 'repaired';
      break;
    }
    // Both files damaged: the bytes of each are kept (the re-read 2 of 2026-11-25), not only the first one's.
    unreadable = addCopy(unreadable, raw);
    if (name === MARKS_FILE) mainBad = true;
    notice = 'unreadable';
  }
  if (unreadable.length || (mainBad && found)) {
    // Keep the damaged bytes before any save can overwrite them; if that copy cannot be written, saving stays off.
    const bytes = unreadable;
    // A copy that hangs is given up on for now: start-up goes on with saving off, and Try again reads again.
    const kept = await within(
      side(async () => {
        // Read before Start over (or before the marks were read another way): these bytes are forgotten, not kept.
        // Start over waiting for this read: the same (the re-read 4 of 2026-11-25). Asked again after every wait (the
        // re-read 5: a Start over during the read below had its forgotten bytes written back).
        const forgotten = () => model.b.marksLoaded || model.b.resetPending || model.b.resets !== resetsAtStart;
        try {
          if (bytes.length && !forgotten()) {
            // Added to the bytes already kept aside, never written over them (the re-read 3 of 2026-11-25: a save cut
            // off after the first copy moved the main file over the second, and the next launch's copy replaced the
            // only one that still held it). Not when Start over owes their removal: those bytes are to be forgotten.
            // A copy that is there but cannot be read: saving stays off, as for the choices themselves.
            const prev = forgetOwed ? null : await readSideFile(UNREADABLE_FILE);
            if (forgotten()) return true;
            // Compared whole, never as a part of another copy: a file cut off twice is a prefix of the first cut.
            const have = asideCopies(prev);
            const add = bytes.filter(f => !have.includes(f));
            if (add.length) await writeText(UNREADABLE_FILE, asideText([...have, ...add]));
            // This newer copy replaced the one owed a removal: the note must not remove it at the next launch. A note
            // that cannot be removed keeps saving off, or the next launch would remove the only copy of these bytes.
            await removeText(FORGET_NOTE);
            // The removal owed was for the copy this one replaced: owed no longer.
            forgetOwed = false;
          }
          // The damaged main file is moved out of the good copy's way on the Start over path too (the re-read 5 of
          // 2026-11-25: skipped there, the next write moved it over the good copy and the counts in it were lost).
          // Never once the marks are read: a save may have written a good main file since.
          if (mainBad && found && !model.b.marksLoaded) await discardMain(MARKS_FILE);
          return true;
        } catch {
          return false;
        }
      }),
      false,
    );
    if (!kept) {
      dispatch(C.marksLocked);
      return false;
    }
  }
  // The note a failed save left (re-read 8 of 2026-11-25). One that cannot be read keeps the choices locked, as the file
  // itself does; one that is damaged holds every Toss in the file.
  let hold: string[] | 'all' | undefined;
  {
    let raw: string | null;
    try {
      raw = await readSideFile(HOLD_FILE);
    } catch {
      dispatch(C.marksLocked);
      return false;
    }
    if (raw !== null) {
      holdOnDisk = true;
      try {
        const v = JSON.parse(raw) as unknown;
        hold = Array.isArray(v) && v.every(x => typeof x === 'string') ? v : 'all';
      } catch {
        hold = 'all';
      }
    }
  }
  const r = dispatch(m =>
    C.marksRead(m, { found, notice, keptAside: unreadable.length > 0, resetsAtStart, fromMain, hold }, listId, new Date()),
  );
  if (r.forget) await within(side(forgetDamagedCopy), undefined);
  return true;
}

let started = false;
export async function init() {
  if (started) return;
  started = true;
  await loadMarks(); // the saved burst frames too
  await readQuota();
  AppState.addEventListener('change', s => {
    if (s !== 'active') {
      dispatch(C.photosMayChange);
      flush();
    }
    else {
      if (model.s.marksLocked || model.s.hiddenLocked) void loadMarks();
      if (model.s.quotaUnread) void readQuota();
      else if (model.s.saveFailed) save();
      mirror();
      tick();
      void refreshAccess();
    }
  });
  tick();
  lib.onLibraryChange(() => {
    dispatch(C.photosMayChange);
    void reload();
  });
  const n = dispatch(C.accessStart);
  const access = await io(lib.checkAccess(), CHECK_MS).catch(() => 'denied' as const);
  dispatch(m => C.accessAtStart(m, n, access));
  if (C.isLive(model.s.access)) await reload();
  dispatch(C.ready);
}

// ---- the date: re-checked at midnight while open, and on every return to the app ----
let midnight: ReturnType<typeof setTimeout> | null = null;
function tick() {
  const now = new Date();
  dispatch(m => C.tick(m, quota.dayOf(now)));
  if (midnight) clearTimeout(midnight);
  const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 1);
  midnight = setTimeout(tick, Math.max(1000, next.getTime() - now.getTime()));
  // Node (tests) only: don't let this timer keep the process alive. Absent on iOS.
  (midnight as { unref?: () => void }).unref?.();
}

// ---- photo access: readings can overlap, so each is numbered and lands only if nothing newer has ----
async function refreshAccess() {
  const n = dispatch(C.accessStart);
  const access = await io(lib.checkAccess(), CHECK_MS).catch(() => null);
  dispatch(m => C.accessRefreshed(m, n, access));
}

export async function requestAccess() {
  // Numbered like a reading: an answer delivered after a newer reading landed is checked again, never applied.
  const n = dispatch(C.accessStart);
  const access = await lib.askAccess().catch(() => 'denied' as const);
  dispatch(m => C.accessAnswered(m, access, n));
  if (C.isLive(access)) await reload();
  return access;
}

// ---- the photo list ----
let reloading: Promise<void> | null = null;
let again = false;
export function reload(): Promise<void> {
  if (reloading) {
    again = true;
    return reloading;
  }
  reloading = (async () => {
    do {
      again = false;
      try {
        await loadOnce();
      } catch {
        dispatch(C.loadFailed);
      }
    } while (again);
    reloading = null;
  })();
  return reloading;
}

/** One read of the library. Every question to Photos is asked outside the writer; the answers land together in one
 *  command that throws the read away if access changed or photos were deleted meanwhile, and judges each frame and
 *  mark by whether it is still the one Photos was asked about. */
async function loadOnce() {
  const ask = C.loadAsk(model);
  // Access is read before and after: only answers given while it was full both times may remove anything.
  // Every lookup is timed (the re-read 5 of 2026-11-25: one that never answered held every later reload back).
  const accessBefore = model.s.access === 'all' ? await io(lib.checkAccess(), CHECK_MS).catch(() => null) : null;
  const items = await io(lib.loadItems(), LIST_MS);
  // The saved burst frames are checked too: one deleted, hidden away or made its burst's own photo since goes (full
  // access); only the frames shared now show (limited).
  // Frames deleted here are asked about too: one restored from Recently Deleted comes back.
  const ids = [...ask.had.keys(), ...[...ask.back.keys()].filter(id => !ask.had.has(id))];
  const frameLive = ids.length && C.isLive(ask.askedWith) ? await io(check(ids, false), CHECK_MS).catch(() => null) : undefined;
  // No lookup removes a choice (the re-read 3 of 2026-11-25): a photo not listed now keeps its mark, out of view.
  // Removing frames from the index: Photos is asked whether access is still full first (round 4).
  let accessNow: lib.Access | null | undefined;
  if (!C.loadStale(model, ask) && C.framesAfter(model, ask, frameLive).hidden !== model.s.hidden)
    accessNow = await io(lib.checkAccess(), CHECK_MS).catch(() => null);
  const out = dispatch(m => C.libraryLoaded(m, { ask, items, frameLive, accessNow, accessBefore }));
  if (out === 'again') again = true;
}

// ---- decisions ----
/** A stored day ("2026-11-03") as a Date at noon, for the allowance. Screens pass the store's `today`, so they
 *  re-render when the date moves on at midnight. */
export function dayDate(day: string): Date {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(y, m - 1, d, 12);
}

export function freeLeft(now = new Date()) {
  return quota.left(model.s.quota, now);
}

/** Returns false when the free allowance for today is used up; otherwise the day the decision was charged to
 *  (null when it cost nothing), which Undo needs so it only gives back today's swipes. */
export function decide(id: string, kind: 'keep' | 'toss', unlimited: boolean): false | C.Decided {
  return dispatch(m => C.decide(m, id, kind, unlimited, new Date()));
}

/** Undo: the photo goes back into the pile. A free swipe is given back only if it was taken from today's allowance.
 *  Given the recorded choice, undo takes back only that choice: a newer one (a rescue from the bin) stays, unrefunded. */
export function unmark(id: string, charged: string | null, kind?: SetEntry['kind'], v?: number | null): boolean | 'deleting' {
  return dispatch(m => C.unmark(m, id, charged, kind, new Date(), v));
}

/** Smart Clear: marks a whole set in one step. Only photos not yet marked are marked and charged (one each);
 *  ids are de-duplicated (first entry wins). Not enough free decisions left: nothing is marked, and the reply says
 *  how many are needed and how many are left. */
export function decideMany(entries: readonly SetEntry[], unlimited: boolean) {
  return dispatch(m => C.decideMany(m, entries, unlimited, new Date()));
}

/** Of these photos, the ones Smart Clear must not offer for the bin as Photos has them right now: made a favourite,
 *  edited, picked for their burst, hidden or deleted since the scan. Empty where Photos cannot be asked this way. */
export async function protectedNow(ids: readonly string[]): Promise<Set<string>> {
  const live = await check(ids, true);
  return new Set(live ? ids.filter(id => !binnable(live.get(id))) : []);
}

/** Smart Clear's commit: the photos chosen for the bin are checked against Photos right now, since the scan may be
 *  old. One made a favourite, edited, picked for its burst, hidden or deleted in Photos since is kept instead (a
 *  deleted one is skipped). When Photos cannot be asked, nothing is decided and the reply says so. */
export async function commitSet(
  entries: readonly SetEntry[],
  // A getter is read after Photos answers, so a purchase or refund landing meanwhile counts (M2, rule 43bc).
  unlimited: boolean | (() => boolean),
): Promise<ReturnType<typeof decideMany> | 'unchecked'> {
  const toss = [...new Set(entries.filter(e => e.kind === 'toss').map(e => e.id))];
  const resetsAtStart = model.b.resets;
  let ok: Set<string>;
  let missing = new Set<string>();
  try {
    const live = toss.length ? await check(toss, true) : new Map<string, lib.Live>();
    if (live) {
      ok = new Set(toss.filter(id => binnable(live.get(id))));
      missing = new Set(toss.filter(id => !live.has(id)));
    } else {
      // The preview's way, through the photo list's own library.
      const s = model.s;
      const listed = toss.map(id => s.byId.get(id)).filter((i): i is Item => !!i && !s.hidden.has(i.id));
      const [favs, shown] = await io(Promise.all([Promise.all(toss.map(id => lib.isFavorite(id))), lib.stillListed(listed)]), LIST_MS);
      const inList = new Set(listed.map(i => i.id));
      ok = new Set(toss.filter((id, n) => !favs[n] && (!inList.has(id) || shown.has(id))));
    }
  } catch {
    return 'unchecked';
  }
  // Rule 42w: Start over tapped while Photos was being asked: the choices made before it are dropped, not saved after.
  if (model.b.resets !== resetsAtStart) return { charged: null, ids: [] };
  return decideMany(
    entries
      .filter(e => !missing.has(e.id))
      .map(e => (e.kind === 'toss' && !ok.has(e.id) ? { id: e.id, kind: 'keep' as const } : e)),
    typeof unlimited === 'function' ? unlimited() : unlimited,
  );
}

/** Undo of a set: its photos go back, and what was charged today is given back. Photos already deleted from the
 *  phone stay deleted (and are not refunded). 'deleting': refused, some of them are being deleted by Photos now. */
export function unmarkMany(commit: SetCommit): true | 'deleting' {
  return dispatch(m => C.unmarkMany(m, commit, new Date()));
}

/** From the bin: keep it after all. 'deleting': refused, Photos is deleting it now. */
export function rescue(id: string): boolean | 'deleting' {
  return dispatch(m => C.rescue(m, id));
}

/** What a screen says when a change is refused because Photos is deleting those photos right now. */
export const DELETING_MESSAGE = 'Photos is deleting these right now. Try again once it has finished.';

/** The photos in the bin that still exist (and that we can see). */
export function binIds(s: State = model.s): string[] {
  return C.binIds(s);
}

/** Deletes everything in the bin in one go. iOS asks first. Returns how many went, 'cancelled' when the person said
 *  no to iOS, or 'failed' when iOS could not delete them. Nothing is deleted in either of the last two. */
export async function emptyBin(shown?: readonly string[]): Promise<number | 'cancelled' | 'failed'> {
  // A Toss made a moment ago may go only once the file holds it (the last gate): a save under way is waited for.
  if (writing) await within(writing, undefined);
  const d = dispatch(m => C.deleteBegin(m, shown));
  if (!d) return 0;
  let ids = d.ids;
  if (d.limited) {
    const live = await check(ids, false).catch(() => null);
    const r = dispatch(m => C.deleteChecked(m, d, live));
    if (r === 'failed' || r === 0) return r;
    ids = r;
  }
  // The list sent is made from the model right now, by identity: never the one read before the wait. Its photos are
  // frozen in the same step, until Photos answers (the request cannot be taken back).
  const send = dispatch(m => C.deleteSend(m, ids));
  if (!send.length) return 0;
  // A delete that throws instead of answering counts as failed: the bin must never stay stuck on "deleting".
  const r = await lib.deleteItems(send).catch(() => 'failed' as const);
  // Applied the moment Photos answers, with no other lookup first: one that never answered would keep these photos
  // frozen (the re-read 4 of 2026-11-25). Frames iOS did not delete are settled by the reload that follows.
  return dispatch(m => C.deleteDone(m, send, r));
}

/** "Toss these again" in the Bin: held Tosses (brought back from an older copy of the choices) become ordinary ones,
 *  deletable once saved. Returns how many, or 'deleting' while Photos is deleting them. */
export function tossAgain(ids: readonly string[]): number | 'deleting' {
  return dispatch(m => C.confirmHeld(m, ids));
}

/** The scanner's full list of burst frames the photo list leaves out (see model.setHidden). */
export function setHidden(list: readonly Item[], from?: ScanFrom) {
  dispatch(m => C.setHidden(m, list, listId, from));
}
/** Taken when a scan begins and handed back with its list (see setHidden). */
export function scanStart(): ScanFrom {
  return C.scanFrom(model);
}

/** Forgets every keep/toss mark, including the copy of a damaged save kept aside (marks.unreadable.json): "start
 *  over" must not leave old choices on the phone (blind-spot pilot, 2026-11-16). Deletes no photos. */
export function startOver(): true | 'deleting' {
  return dispatch(C.startOver);
}
