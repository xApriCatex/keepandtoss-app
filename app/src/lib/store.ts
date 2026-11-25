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
import { discardMain, readSecret, readText, removeText, writeSecret, writeText } from './storage';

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
const QUOTA_KEY = 'quota';

/** Photos' own word on these photos right now (burst frames included), or null where it cannot be asked this way
 *  (the browser preview). A photo that is gone has no entry. */
function check(ids: readonly string[], deep: boolean): Promise<Map<string, lib.Live> | null> {
  return lib.check ? lib.check(ids, deep) : Promise.resolve(null);
}
const listId = (id: string) => (lib.listId ? lib.listId(id) : id);
/** Still fair game for the bin: there, and not a favourite, hidden away, a burst's pick or edited. */
const binnable = (l: lib.Live | undefined) => !!l && !l.fav && !l.away && !l.pick && l.edited !== true;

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
  sideChain = p.catch(() => {});
  return p;
}
/** Removes the damaged copy kept aside, noting it on disk first so a removal that fails is tried again at launch. */
async function forgetDamagedCopy() {
  try {
    await writeText(FORGET_NOTE, '1');
  } catch {}
  try {
    await removeText(UNREADABLE_FILE);
    await removeText(FORGET_NOTE);
  } catch {
    // The note stays: the next launch tries again.
  }
}

// ---- saving: one loop, one snapshot per pass ----
// Written straight away after every change, one pass at a time (a newer state is picked up by the next pass), so
// killing the app loses at most the change being written. Each file write is atomic. A failed write is not dropped:
// the screen says so, and the next change, a return to the app or Try again saves again. The daily count is written
// only after the marks it paid for are on disk (or already were): a failed save never leaves a charge for a decision
// the app has forgotten. Each pass reports what it wrote back as a command, by version, so a change made during the
// write stays owed.
let writing: Promise<void> | null = null;
let pending = false;
/** Counts Try again taps: one tapped while a pass is writing earns another pass even if that one fails. */
let retries = 0;
/** A write that has not finished after this long shows the save warning (the re-read of 2026-11-25): a write that
 *  hangs must never look like a save while the choices made after it wait in memory. */
const STALL_MS = 3000;
function watched<T>(p: Promise<T>): Promise<T> {
  const t = setTimeout(() => dispatch(m => C.setSaveFailed(m, true)), STALL_MS);
  (t as { unref?: () => void }).unref?.();
  return p.finally(() => clearTimeout(t));
}
function save() {
  pending = true;
  // Checked before the loop starts: a loop that ended at once would clear `writing` before it was even set.
  if (writing || !C.saveDue(model)) return;
  writing = (async () => {
    // An index write that failed is not tried again in this run (Try again does), but the ordinary choices carry on.
    let indexFailed = false;
    let seen = retries;
    while (pending) {
      pending = false;
      if (retries !== seen) {
        seen = retries;
        indexFailed = false;
      }
      const p = C.planSave(model, indexFailed);
      if (!p) break;
      let failed = false;
      if (p.hidden !== null) {
        try {
          await watched(writeText(HIDDEN_FILE, p.hidden));
          dispatch(m => C.savedHidden(m, p.hiddenV));
        } catch {
          indexFailed = true;
          dispatch(m => C.setSaveFailed(m, true));
        }
      }
      // Each file on its own (round 3): an index that could not be written never stops the ordinary choices.
      let marksOnDisk = p.marks === null;
      if (p.marks !== null) {
        try {
          await watched(writeText(MARKS_FILE, p.marks));
          dispatch(m => C.savedMarks(m, p.marksV, p.resets));
          marksOnDisk = true;
        } catch {
          failed = true;
        }
      }
      if (!failed && p.q !== null && marksOnDisk) {
        // A keychain read landed during the writes: this count is older than the one read, so plan again.
        if (model.b.quotaGen !== p.quotaGen || model.s.quotaUnread) pending = true;
        else if (p.q !== model.b.storedQuota) {
          const q = p.q;
          try {
            await watched(writeSecret(QUOTA_KEY, q));
            // Remembered as stored only once the keychain took it (M1).
            dispatch(m => C.savedQuota(m, q, p.quotaGen));
          } catch {
            failed = true;
          }
        }
      }
      if (!failed && p.repair !== null) {
        const q = p.repair;
        try {
          await watched(writeSecret(QUOTA_KEY, q));
          dispatch(m => C.savedRepair(m, q));
        } catch {
          // The damaged count could not be written over: say so (Try again), never carry on as if it were.
          failed = true;
        }
      }
      if (failed) {
        dispatch(m => C.setSaveFailed(m, true));
        // Try again tapped while this pass was writing: it gets its own pass, never swallowed by this failure.
        if (retries !== seen) {
          pending = true;
          continue;
        }
        break;
      }
      if (model.s.saveFailed && !pending && !indexFailed) dispatch(m => C.setSaveFailed(m, false));
    }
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
  if (model.s.marksLocked || model.s.hiddenLocked) await loadMarks();
  if (model.s.quotaUnread) await readQuota();
  save();
  return writing;
}

// ---- the daily count (rule 40b, 43bn): one read at a time; an older read never replaces a newer count ----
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
  const gen = model.b.quotaGen;
  let raw: string | null;
  try {
    raw = await readSecret(QUOTA_KEY);
  } catch {
    dispatch(m => C.quotaFailed(m, gen));
    return;
  }
  dispatch(m => C.quotaRead(m, gen, raw, new Date()));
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
    const raw = await readText(HIDDEN_FILE);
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

/** Reads the saved choices, checked whole before anything changes: the main file first, then the copy a save leaves
 *  aside on the phone. A file that is there but cannot be read is not "no saved choices": saving them stays off
 *  (marksLocked) until a read works, and choices made meanwhile are merged in (the newer choice wins). */
async function readMarks(): Promise<boolean> {
  const resetsAtStart = model.b.resets;
  // A damaged copy an earlier Start over could not remove goes first, before a newer copy could take its name.
  await side(async () => {
    try {
      if ((await readText(FORGET_NOTE)) !== null) await forgetDamagedCopy();
    } catch {}
  });
  await readHidden(); // its own lock never stops the ordinary choices from saving
  if (model.b.marksLoaded) return true;
  let unreadable: string | null = null;
  let notice: State['marksNotice'] = null;
  let found: ReturnType<typeof parseMarks> = null;
  // The main file is there but damaged, and the copy beside it is good (the re-read of 2026-11-25): its bytes are
  // kept aside too, and it is moved out of the way, or the next save would push the good copy out to make room.
  let mainBad = false;
  for (const name of [MARKS_FILE, `${MARKS_FILE}.old`]) {
    let raw: string | null;
    try {
      raw = await readText(name);
    } catch {
      dispatch(C.marksLocked);
      return false;
    }
    if (!raw) continue;
    const m = parseMarks(raw);
    if (m) {
      found = m;
      if (m.dropped) {
        unreadable = unreadable === null ? raw : `${unreadable}\n${raw}`;
        notice = 'repaired';
      } else if (unreadable !== null) notice = 'repaired';
      break;
    }
    unreadable ??= raw;
    if (name === MARKS_FILE) mainBad = true;
    notice = 'unreadable';
  }
  if (unreadable !== null) {
    // Keep the damaged bytes before any save can overwrite them; if that copy cannot be written, saving stays off.
    const bytes = unreadable;
    const kept = await side(async () => {
      // Read before Start over (or before the marks were read another way): these bytes are forgotten, not kept.
      if (model.b.marksLoaded || model.b.resets !== resetsAtStart) return true;
      try {
        await writeText(UNREADABLE_FILE, bytes);
        // This newer copy replaced the one owed a removal: the note must not remove it at the next launch. A note
        // that cannot be removed keeps saving off, or the next launch would remove the only copy of these bytes.
        await removeText(FORGET_NOTE);
        if (mainBad && found) await discardMain(MARKS_FILE);
        return true;
      } catch {
        return false;
      }
    });
    if (!kept) {
      dispatch(C.marksLocked);
      return false;
    }
  }
  const r = dispatch(m => C.marksRead(m, { found, notice, keptAside: unreadable !== null, resetsAtStart }, listId, new Date()));
  if (r.forget) await side(forgetDamagedCopy);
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
  const access = await lib.checkAccess().catch(() => 'denied' as const);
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
  const access = await lib.checkAccess().catch(() => null);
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
  const accessBefore = model.s.access === 'all' ? await lib.checkAccess().catch(() => null) : null;
  const items = await lib.loadItems();
  // The saved burst frames are checked too: one deleted, hidden away or made its burst's own photo since goes (full
  // access); only the frames shared now show (limited).
  const frameLive = ask.had.size && C.isLive(ask.askedWith) ? await check([...ask.had.keys()], false).catch(() => null) : undefined;
  let gone: Set<string> | null = null;
  let askedSeq: Map<string, number | undefined> | null = null;
  // With full access, a mark for a photo Photos itself says is gone can go (rule 43bp). Not while the frame index is
  // unread: a frame's mark would look like one for a gone photo (41a). Photos could not be asked: nothing goes.
  if (!C.loadStale(model, ask) && model.s.access === 'all' && model.b.hiddenRead) {
    const after = C.framesAfter(model, ask, frameLive);
    const seen = C.indexOf('all', items, after.hidden, after.unshared);
    const missing = [...new Set([...model.s.kept, ...model.s.tossed])].filter(id => !seen.has(id));
    if (missing.length) {
      const seq = model.b.seq;
      askedSeq = new Map(missing.map(id => [id, seq.get(id)]));
      const live = await check(missing, false).catch(() => undefined);
      if (live) gone = new Set(missing.filter(id => !live.has(id)));
    }
  }
  // Removing frames or marks: Photos is asked whether access is still full first (round 4).
  let accessNow: lib.Access | null | undefined;
  if (!C.loadStale(model, ask) && (C.framesAfter(model, ask, frameLive).hidden !== model.s.hidden || gone?.size))
    accessNow = await lib.checkAccess().catch(() => null);
  const out = dispatch(m => C.libraryLoaded(m, { ask, items, frameLive, gone, askedSeq, accessNow, accessBefore }));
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
export function unmark(id: string, charged: string | null, kind?: SetEntry['kind'], v?: number | null): boolean {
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
      const [favs, shown] = await Promise.all([Promise.all(toss.map(id => lib.isFavorite(id))), lib.stillListed(listed)]);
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
 *  phone stay deleted (and are not refunded). */
export function unmarkMany(commit: SetCommit) {
  dispatch(m => C.unmarkMany(m, commit, new Date()));
}

/** From the bin: keep it after all. */
export function rescue(id: string) {
  dispatch(m => C.rescue(m, id));
}

/** The photos in the bin that still exist (and that we can see). */
export function binIds(s: State = model.s): string[] {
  return C.binIds(s);
}

/** Deletes everything in the bin in one go. iOS asks first. Returns how many went, 'cancelled' when the person said
 *  no to iOS, or 'failed' when iOS could not delete them. Nothing is deleted in either of the last two. */
export async function emptyBin(shown?: readonly string[]): Promise<number | 'cancelled' | 'failed'> {
  const d = dispatch(m => C.deleteBegin(m, shown));
  if (!d) return 0;
  let ids = d.ids;
  if (d.limited) {
    const live = await check(ids, false).catch(() => null);
    const r = dispatch(m => C.deleteChecked(m, d, live));
    if (r === 'failed' || r === 0) return r;
    ids = r;
  }
  // The list sent is made from the model right now, by identity: never the one read before the wait.
  const send = C.deleteList(model, ids);
  if (!send.length) {
    dispatch(C.deleteEnd);
    return 0;
  }
  // A delete that throws instead of answering counts as failed: the bin must never stay stuck on "deleting".
  const r = await lib.deleteItems(send).catch(() => 'failed' as const);
  // Burst frames iOS did not delete: Photos is asked about them again, then whether access is still full.
  let proof: C.StuckProof = null;
  if (Array.isArray(r) && !d.limited) {
    const stuck = send.filter(id => !r.includes(id) && model.s.hidden.has(id));
    if (stuck.length) {
      const live = await check(stuck, false).catch(() => null);
      const accessNow = await lib.checkAccess().catch(() => null);
      proof = { live, accessNow };
    }
  }
  return dispatch(m => C.deleteDone(m, send, r, d, proof));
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
export function startOver() {
  dispatch(C.startOver);
}
