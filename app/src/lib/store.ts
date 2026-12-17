// App state: the photo list, the person's keep/toss marks, the bin and the daily allowance.
// One writer (docs/save-layer-playbook.md): the model changes only inside the serial queue, by the pure commands in
// model.ts, one at a time. Every change to what is saved is one database transaction (db.ts), written before the change
// shows: a choice is on screen only once it is committed. Everything that waits on Photos or the delete prompt waits
// outside the queue and hands its answer to a command that checks it is still true before applying it.
import { useSyncExternalStore } from 'react';
import { AppState } from 'react-native';

import * as db from './db';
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
export const asideCopies = db.asideCopies;

/** One state for "something saved could not be read or written" (rule 43bm): the save warning and its Try again show
 *  on every screen whenever this is true. */
export function saveBlocked(s: State): boolean {
  return s.saveFailed || s.marksLocked || s.quotaUnread;
}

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

// ---- calls to Photos and the keychain are timed (round 4 of 2026-11-25) ----
/** One that has not answered in this long is abandoned: it counts as failed and its late answer is ignored. The
 *  database's reads are timed too (LOAD_MS, readDb). Its writes are timed only at start-up (SAVE_MS, write): later, a
 *  transaction that has not answered may still commit, so the queue waits for it (the save warning shows after
 *  STALL_MS meanwhile). */
const IO_MS = 10_000;
const CHECK_MS = 15_000;
const LIST_MS = 60_000;
/** What a call that ran out of time rejects with. */
const LATE = new Error('timed out');
function io<T>(p: Promise<T>, ms = IO_MS): Promise<T> {
  return new Promise<T>((res, rej) => {
    let done = false;
    const t = setTimeout(() => {
      done = true;
      rej(LATE);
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
const readSecret = (k: string) => call(() => disk.readSecret(k));
const writeSecret = (k: string, v: string) => call(() => disk.writeSecret(k, v));

// ---- the one writer: a serial queue ----
let model: C.Model = C.initial(quota.dayOf(new Date()));
const listeners = new Set<() => void>();
const repo = db.repo(listId);
/** What the database holds, as of its last commit; null until it has been read. */
let saved: db.Snap | null = null;
/** A write threw and the database could not be read back: it may have committed. The next write reads what the
 *  database holds and merges (db.merge), and a change the person makes waits until that has worked. */
let unsure = false;
/** The database turned out to hold something the model did not know (a write reported as failed had committed): the
 *  model takes it, on top of its own changes since `base`, once the command running now has applied (catchUp). */
let drift: { base: db.Snap; now: db.Snap } | null = null;
/** The last write failed and its change is still owed. */
let writeFailed = false;
/** A database call has been out longer than STALL_MS. */
let stalled = false;
/** A change not committed this long after its transaction began shows the save warning: a write that hangs must never
 *  look like a save. */
const STALL_MS = 3000;
/** How long a read of the database waits before it counts as failed (see readDb). */
const LOAD_MS = 15_000;
/** How long a write at start-up waits before the queue moves on without it (rule 43fc; see write). */
const SAVE_MS = 15_000;
/** A write that ran past SAVE_MS and has not answered yet. */
let hung: Promise<unknown> | null = null;

type Job = () => void | Promise<void>;
const jobs: Job[] = [];
let running = false;
let pumping = false;
/** Runs `job` once every job queued before it has finished. A job that finishes without waiting runs at once, so a
 *  change that writes nothing shows straight away. */
function enqueue<R>(job: () => R | Promise<R>): Promise<R> {
  return new Promise<R>((res, rej) => {
    jobs.push(() => {
      let v: R | Promise<R>;
      try {
        v = job();
      } catch (e) {
        rej(e);
        return;
      }
      if (v instanceof Promise) return v.then(res, rej);
      res(v);
    });
    pump();
  });
}
function pump() {
  if (pumping) return;
  pumping = true;
  try {
    while (!running && jobs.length) {
      const p = (jobs.shift() as Job)();
      if (p) {
        running = true;
        void p.finally(() => {
          running = false;
          pump();
        });
      }
    }
  } finally {
    pumping = false;
  }
}

let last: State | null = null;
/** Shows the model as it is now, with the save warning worked out afresh. */
function publish() {
  model = C.setSaveFailed(model, writeFailed || stalled).m;
  if (model.s !== last) {
    last = model.s;
    listeners.forEach(l => l());
  }
}
function apply<R>(r: C.Step<R>): R {
  model = r.m;
  publish();
  for (const f of r.fx ?? []) {
    if (f === 'reload') void reload();
    else void refreshAccess();
  }
  return r.out;
}

/** One database call, with the stall warning on while it is out. */
async function timed<T>(f: () => Promise<T>): Promise<T> {
  const t = setTimeout(() => {
    stalled = true;
    publish();
  }, STALL_MS);
  (t as { unref?: () => void }).unref?.();
  try {
    return await f();
  } finally {
    clearTimeout(t);
    stalled = false;
  }
}
/** Writes what the model now holds, in one transaction. True when it committed. */
async function write(want: db.Snap, src: string): Promise<boolean> {
  if (!saved) return false;
  // One still out after SAVE_MS: a new transaction would only wait behind it, so the change stays owed until it answers.
  if (hung) {
    writeFailed = true;
    return false;
  }
  const base = saved;
  const check = unsure;
  let got: db.Snap;
  const p = repo.save(base, want, Date.now(), src, check);
  // Timed only before the app has opened: once it is open, a write that hangs is waited for with the save warning on
  // (a commit is never given up on half-way, re-read 5 M6), but until then it would hold the splash screen up.
  const limited = !model.s.ready;
  try {
    got = await timed(() => (limited ? io(p, SAVE_MS) : p));
  } catch (e) {
    writeFailed = true;
    // Not answered in time (Codex 1.1.1 read, H2: a stalled save kept the first launch on its splash screen): the
    // queue moves on, the save warning shows with Try again. It may still commit, so it counts as unsure, and the
    // next write reads what the database holds and merges. Once it answers, what is owed is written.
    if (e === LATE) {
      unsure = true;
      hung = p;
      const done = () => {
        hung = null;
        void flush();
      };
      p.then(done, done);
      return false;
    }
    if (!(await readBack(base, want))) return false;
    got = want;
  }
  saved = got;
  unsure = false;
  writeFailed = false;
  if (got !== want && !db.same(got, want)) drift = { base, now: got };
  mirror();
  return true;
}
/** A transaction threw. It may have committed all the same (iOS can fail one after its COMMIT, closing its
 *  connection: Codex SQLite read 1, High 1), so the database is read again at once. True: it holds `want`, the write
 *  landed. Otherwise what it holds is what is saved, and the model takes what it did not know (drift). Unreadable:
 *  unsure, and the next write merges. */
async function readBack(base: db.Snap, want: db.Snap): Promise<boolean> {
  let now: db.Snap;
  try {
    now = await timed(() => io(repo.read(), LOAD_MS));
  } catch {
    unsure = true;
    return false;
  }
  unsure = false;
  saved = now;
  if (db.same(now, want)) return true;
  if (!db.same(now, base)) drift = { base, now };
  return false;
}
/** The model takes what the database turned out to hold, keeping its own changes since then (db.merge). */
function catchUp() {
  if (!drift) return;
  const m = db.merge(drift.base, C.persisted(model), drift.now, new Date());
  drift = null;
  if (!db.same(m, C.persisted(model))) apply({ m: C.adopt(model, m), out: undefined });
}
/** After a write that could not be read back: the next transaction reads what the database holds and merges, before
 *  anything the person does is worked out from the screen. False: still unsure. */
async function resync(): Promise<boolean> {
  if (!unsure) return true;
  await write(C.persisted(model), 'save');
  catchUp();
  return !unsure;
}
const writable = () => !!saved && !model.s.marksLocked;

/** A change that follows from Photos, the clock or a read (it happened whatever we save): written first, then shown
 *  either way. One that could not be written is owed: the save warning shows, and the next change or Try again
 *  writes it. Before the database is read nothing is written; the first write after the read includes it. */
function dispatch<R>(cmd: (m: C.Model) => C.Step<R>, src = 'app'): Promise<R> {
  return enqueue(() => {
    const r = cmd(model);
    const want = C.persisted(r.m);
    if (r.m === model || !writable() || db.same(saved as db.Snap, want)) return apply(r);
    return write(want, src).then(() => {
      const out = apply(r);
      catchUp();
      return out;
    });
  });
}
/** A change the person makes: shown only once it is committed. Refused (`fail`) when the database is unread, or the
 *  transaction did not commit: the screen shows what is saved, and the save warning says why. */
function decided<R>(cmd: (m: C.Model) => C.Step<R>, fail: R, src: string, before?: (m: C.Model) => C.Step): Promise<R> {
  return enqueue(async () => {
    if (!writable()) return fail;
    if (!(await resync())) {
      publish();
      return fail;
    }
    let r = cmd(model);
    if (r.m === model) return r.out;
    const hold = before?.(model);
    if (hold && hold.m !== model) {
      // Commit the hold in the same queue job, so Delete cannot get between the two writes.
      if (!(await write(C.persisted(hold.m), 'rescue hold'))) {
        catchUp();
        publish();
        return fail;
      }
      apply(hold);
      catchUp();
      r = cmd(model);
      if (r.m === model) return r.out;
    }
    const want = C.persisted(r.m);
    if (db.same(saved as db.Snap, want)) return apply(r);
    if (!(await write(want, src))) {
      catchUp();
      publish();
      return fail;
    }
    const out = apply(r);
    catchUp();
    return out;
  });
}

/** Writes anything owed. */
function flush(): Promise<void> {
  return enqueue(async () => {
    if (!writable()) return;
    const want = C.persisted(model);
    if (db.same(saved as db.Snap, want) && !unsure) writeFailed = false;
    else await write(want, 'save');
    catchUp();
    publish();
  });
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

export function dismissMarksNotice() {
  void dispatch(C.dismissNotice);
  // The notice of what the import found stays in the database until it has been seen (it survives a kill).
  void enqueue(() => repo.seen()).catch(() => {});
}
/** Try again: reads what could not be read, then writes what is owed. */
export async function retrySave() {
  if (model.s.marksLocked || !model.b.marksLoaded) await loadDb();
  if (model.s.quotaUnread || C.keyUnread(model)) await readQuota();
  await flush();
  mirror(); // a mirror write that failed earlier is tried again too
}

// ---- the keychain mirror (round 4 of 2026-11-25): after each commit, best effort, never waited for ----
// It holds the highest count per day the database has held, so a reinstall (which removes the database) does not
// refill today's free swipes. A failure is only logged: the next commit tries again.
let mirroring = false;
let mirrorAgain = false;
function mirror() {
  if (mirroring) {
    mirrorAgain = true;
    return;
  }
  const text = C.mirrorTarget(model, saved?.quota ?? null, new Date());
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
    quotaAgain = true; // as loadDb: a read asked for during a failing one follows it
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
    await dispatch(C.quotaFailed);
    return;
  }
  await dispatch(m => C.quotaRead(m, raw, new Date()), 'keychain');
  // The commit above ran before the read was applied, when no mirror could be worked out yet (a damaged or missing
  // record is written over with the database's count now, not at the next commit).
  mirror();
}

// ---- start-up: the database is read (and, the first time, 1.1.0's files imported) ----
// 42t: one read at a time. Two taps on Try again share the same read; one asked for while a failing read is out gets
// a read of its own after it.
let loading: Promise<void> | null = null;
let loadAgain = false;
function loadDb(): Promise<void> {
  if (loading) {
    loadAgain = true;
    return loading;
  }
  loading = (async () => {
    do {
      loadAgain = false;
      await enqueue(readDb);
    } while (!model.b.marksLoaded && loadAgain);
    // What changed while it was unread (frames a scan found, today's count from the keychain) is written now.
    if (model.b.marksLoaded) await flush();
  })().finally(() => (loading = null));
  return loading;
}
async function readDb(): Promise<void> {
  if (model.b.marksLoaded) return;
  let r: db.Loaded;
  try {
    r = await timed(() => io(repo.load(Date.now()), LOAD_MS));
  } catch {
    // Could not be opened or read (the phone still locked after a restart): never "nothing saved". Nothing that would
    // change it is made until a read works; Try again and the return to the app read again. A read that has not
    // answered by LOAD_MS counts as failed, so the app never stays on its splash screen: it opens locked. Abandoning it
    // is safe: nothing is written while locked, and a late commit of its import is found by the next read.
    apply(C.marksLocked(model));
    return;
  }
  saved = r.snap;
  unsure = false;
  unanswered = r.unanswered ?? [];
  apply(C.loaded(model, r.snap, r.notice, listId, new Date()));
}
/** See db.Loaded: asked about once per launch, after start-up. */
let unanswered: readonly string[] = [];
/** Deletes an earlier run handed to Photos and never heard back about (Codex 1.1.1 read, M6): the photos Photos no longer
 *  has, with full access before and after, are counted as deleted and their Tosses go (model.healUnanswered). Any
 *  failure leaves them held, and the next launch asks again. */
async function healUnanswered() {
  const ids = unanswered.filter(id => model.s.held.has(id));
  unanswered = [];
  if (!ids.length || !lib.check || model.s.access !== 'all') return;
  try {
    if ((await io(lib.checkAccess(), CHECK_MS)) !== 'all') return;
    const live = await check(ids, false);
    if (!live || (await io(lib.checkAccess(), CHECK_MS)) !== 'all') return;
    await dispatch(m => C.healUnanswered(m, ids, live), 'photos');
  } catch {
    // left held; asked again at the next launch
  }
}

let started = false;
export async function init() {
  if (started) return;
  started = true;
  await loadDb();
  await readQuota();
  AppState.addEventListener('change', s => {
    if (s !== 'active') {
      void dispatch(C.photosMayChange);
      void flush();
    } else {
      if (model.s.marksLocked) void loadDb();
      if (model.s.quotaUnread || C.keyUnread(model)) void readQuota();
      if (!model.s.quotaUnread && model.s.saveFailed) void flush();
      mirror();
      tick();
      void refreshAccess();
    }
  });
  tick();
  lib.onLibraryChange(() => {
    void dispatch(C.photosMayChange);
    void reload();
  });
  const n = await dispatch(C.accessStart);
  const access = await io(lib.checkAccess(), CHECK_MS).catch(() => 'denied' as const);
  await dispatch(m => C.accessAtStart(m, n, access));
  if (C.isLive(model.s.access)) await reload();
  await dispatch(C.ready);
  void healUnanswered();
}

// ---- the date: re-checked at midnight while open, and on every return to the app ----
let midnight: ReturnType<typeof setTimeout> | null = null;
function tick() {
  const now = new Date();
  void dispatch(m => C.tick(m, quota.dayOf(now)));
  if (midnight) clearTimeout(midnight);
  const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 1);
  midnight = setTimeout(tick, Math.max(1000, next.getTime() - now.getTime()));
  // Node (tests) only: don't let this timer keep the process alive. Absent on iOS.
  (midnight as { unref?: () => void }).unref?.();
}

// ---- photo access: readings can overlap, so each is numbered and lands only if nothing newer has ----
async function refreshAccess() {
  const n = await dispatch(C.accessStart);
  const access = await io(lib.checkAccess(), CHECK_MS).catch(() => null);
  await dispatch(m => C.accessRefreshed(m, n, access));
}

export async function requestAccess() {
  // Numbered like a reading: an answer delivered after a newer reading landed is checked again, never applied.
  const n = await dispatch(C.accessStart);
  const access = await lib.askAccess().catch(() => 'denied' as const);
  await dispatch(m => C.accessAnswered(m, access, n));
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
        await dispatch(C.loadFailed);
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
  // access); only the frames shared now show (limited). Frames deleted here are asked about too: one restored from
  // Recently Deleted comes back.
  const ids = [...ask.had.keys(), ...[...ask.back.keys()].filter(id => !ask.had.has(id))];
  const frameLive = ids.length && C.isLive(ask.askedWith) ? await io(check(ids, false), CHECK_MS).catch(() => null) : undefined;
  // No lookup removes a choice (the re-read 3 of 2026-11-25): a photo not listed now keeps its mark, out of view.
  // Removing frames from the index: Photos is asked whether access is still full first (round 4).
  let accessNow: lib.Access | null | undefined;
  if (!C.loadStale(model, ask) && C.framesAfter(model, ask, frameLive).hidden !== model.s.hidden)
    accessNow = await io(lib.checkAccess(), CHECK_MS).catch(() => null);
  const out = await dispatch(m => C.libraryLoaded(m, { ask, items, frameLive, accessNow, accessBefore }), 'photos');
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

/** False when the free allowance for today is used up, or the choice could not be saved (it then does not show);
 *  otherwise the day the decision was charged to (null when it cost nothing), which Undo needs so it only gives back
 *  today's swipes. */
export function decide(id: string, kind: 'keep' | 'toss', unlimited: boolean): Promise<false | C.Decided> {
  return decided(m => C.decide(m, id, kind, unlimited, new Date()), false, kind).then(r => {
    if (r !== false) keeping.delete(id);
    return r;
  });
}

/** Undo: the photo goes back into the pile. A free swipe is given back only if it was taken from today's allowance.
 *  Given the recorded choice, undo takes back only that choice: a newer one (a rescue from the bin) stays, unrefunded.
 *  False also when the Undo could not be saved (the choice stays, on screen and in the database). */
export function unmark(id: string, charged: string | null, kind?: SetEntry['kind'], v?: number | null): Promise<boolean | 'deleting'> {
  return decided(m => C.unmark(m, id, charged, kind, new Date(), v), false, 'undo').then(r => {
    if (r === true) keeping.delete(id);
    return r;
  });
}

/** Smart Clear: marks a whole set in one step. Only photos not yet marked are marked and charged (one each);
 *  ids are de-duplicated (first entry wins). Not enough free decisions left: nothing is marked, and the reply says
 *  how many are needed and how many are left. False: not allowed now, or not saved. */
export function decideMany(entries: readonly SetEntry[], unlimited: boolean, resetsAtStart?: number) {
  return decided(
    m =>
      // Rule 42w, checked in the queue, after anything queued before it (a Start over tapped while Photos was being
      // asked, or one found committed by a read-back): the set worked out before it is dropped, not saved after
      // (Codex SQLite read 2, High 4).
      resetsAtStart !== undefined && m.b.resets !== resetsAtStart
        ? { m, out: { charged: null, ids: [] } }
        : C.decideMany(m, entries, unlimited, new Date()),
    false as const,
    'smart',
  ).then(r => {
    if (r && 'ids' in r) for (const id of r.ids) keeping.delete(id);
    return r;
  });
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
): Promise<Awaited<ReturnType<typeof decideMany>> | 'unchecked'> {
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
    resetsAtStart,
  );
}

/** Undo of a set: its photos go back, and what was charged today is given back. Photos already deleted from the
 *  phone stay deleted (and are not refunded). 'deleting': refused, some of them are being deleted by Photos now.
 *  False: not saved, so nothing was taken back. */
export function unmarkMany(commit: SetCommit): Promise<true | 'deleting' | false> {
  return decided<true | 'deleting' | false>(m => C.unmarkMany(m, commit, new Date()), false, 'undo');
}

/** From the bin: keep it after all. 'deleting': refused, Photos is deleting it now. False: the Keep did not save. */
export function rescue(id: string): Promise<boolean | 'deleting'> {
  keeping.set(id, ++rescues);
  return decided(m => C.rescue(m, id), false, 'rescue', m => C.holdForRescue(m, id)).then(r => {
    if (r === true) keeping.delete(id);
    return r;
  });
}
/** Protects a rescue while it is queued and for this run if even its hold could not be saved. Once committed, a hold
 *  protects the photo from Delete across restarts until the Keep saves or the person makes a new choice. */
const keeping = new Map<string, number>();
let rescues = 0;
/** Toss again asked for these while their rescue guard stood, and its save reported failure (Codex 1.1.2 read, 1): the
 *  save may have landed. Once a read of the database shows the hold gone, the guard is lifted, unless a newer Keep was
 *  asked for since; otherwise Delete would skip the photo for the rest of the session with no Toss again to offer. */
const tossedAgain = new Map<string, number | undefined>();
function settleTossAgain() {
  for (const [id, asked] of tossedAgain) {
    if (model.s.held.has(id)) continue;
    tossedAgain.delete(id);
    if (keeping.get(id) === asked) keeping.delete(id);
  }
}

/** What a screen says when a change is refused because Photos is deleting those photos right now. */
export const DELETING_MESSAGE = 'Photos is deleting these right now. Try again once it has finished.';
/** What a screen says when a change could not be saved, so it was not made. */
export const UNSAVED_MESSAGE = "That change couldn't be saved, so nothing changed. Tap Try again on the warning, then try it once more.";

/** The photos in the bin that still exist (and that we can see). */
export function binIds(s: State = model.s): string[] {
  return C.binIds(s);
}

/** Deletes everything in the bin in one go. iOS asks first. Returns how many went, 'cancelled' when the person said
 *  no to iOS, or 'failed' when iOS could not delete them. Nothing is deleted in either of the last two. */
export async function emptyBin(shown?: readonly string[]): Promise<number | 'cancelled' | 'failed'> {
  const d = await enqueue(() => {
    if (!writable()) return null;
    const step = C.deleteBegin(model, shown);
    if (step.out || !unsure) return apply(step);
    // A held photo's Keep may have landed despite reporting failure. Read it back even if the hold leaves no list.
    return resync().then(() => apply(C.deleteBegin(model, shown)));
  });
  if (!d) return 0;
  let ids = d.ids;
  if (d.limited) {
    const live = await check(ids, false).catch(() => null);
    const r = await dispatch(m => C.deleteChecked(m, d, live));
    if (r === 'failed' || r === 0) return r;
    ids = r;
  }
  // The last gate. In one transaction: the database takes, of the photos the model would send now, only those it holds
  // as Tosses, not held and not already out with Photos, and records them as out (frozen) before anything is sent. A
  // photo rescued, undone or forgotten meanwhile is not sent; nor is one whose choice never reached the database.
  const send = await enqueue(async (): Promise<string[] | null> => {
    // A write that could not be read back is settled first, so a rescue that committed while reported as failed is
    // what the gate works from (Codex SQLite read 1, High 1).
    if (writable() && !(await resync())) {
      apply(C.deleteEnd(model));
      return null;
    }
    settleTossAgain();
    const list = C.deleteList(model, ids).filter(id => !keeping.has(id));
    if (!list.length || !writable()) {
      apply(C.deleteSend(model, []));
      return [];
    }
    const to = C.persisted(model);
    const base = saved as db.Snap;
    let granted: string[];
    try {
      granted = await timed(() => repo.claim(base, to, list, Date.now()));
    } catch {
      // Nothing is sent. If it did commit, the photos it marked as out were never sent: they are freed at once (left,
      // the next launch would hold them). The database is read back first, and the model takes what it holds.
      writeFailed = true;
      await readBack(base, to);
      apply(C.deleteEnd(model));
      catchUp();
      if (unsure) await resync();
      else if (saved && !db.same(saved, C.persisted(model))) await write(C.persisted(model), 'save');
      catchUp();
      return null;
    }
    saved = { ...to, pending: new Set([...to.pending, ...granted]) };
    unsure = false;
    writeFailed = false;
    return apply(C.deleteSend(model, granted));
  });
  if (send === null) return 'failed';
  if (!send.length) return 0;
  // A delete that throws instead of answering counts as failed: the bin must never stay stuck on "deleting".
  const r = await lib.deleteItems(send).catch(() => 'failed' as const);
  // Applied the moment Photos answers, by identity, in its own transaction. Frames iOS did not delete are settled by
  // the reload that follows.
  return dispatch(m => C.deleteDone(m, send, r), 'photos');
}

/** "Toss these again" in the Bin: held Tosses (brought back from an older copy of the choices) become ordinary ones,
 *  deletable once saved. Returns how many (0 also when it could not be saved), or 'deleting' while Photos is deleting
 *  them. */
export function tossAgain(ids: readonly string[]): Promise<number | 'deleting'> {
  // The session's guard on a rescue ends with the hold it stood in for, unless a newer rescue has been asked for since
  // (one queued behind this must stay guarded if its own hold cannot be saved).
  const asked = new Map((ids ?? []).map(id => [id, keeping.get(id)]));
  let confirmed: string[] = [];
  return decided(
    m => {
      confirmed = (ids ?? []).filter(id => m.s.held.has(id));
      return C.confirmHeld(m, ids);
    },
    0,
    'toss again',
  ).then(r => {
    if (typeof r === 'number' && r > 0) for (const id of confirmed) if (keeping.get(id) === asked.get(id)) keeping.delete(id);
    if (r === 0) for (const id of confirmed) if (keeping.has(id)) tossedAgain.set(id, asked.get(id));
    return r;
  });
}

/** The scanner's full list of burst frames the photo list leaves out (see model.setHidden). */
export function setHidden(list: readonly Item[], from?: ScanFrom): Promise<void> {
  return dispatch(m => C.setHidden(m, list, listId, from), 'scan');
}
/** Taken when a scan begins and handed back with its list (see setHidden). */
export function scanStart(): ScanFrom {
  return C.scanFrom(model);
}

/** Forgets every keep/toss mark, including the copy of a damaged save kept aside: "start over" must not leave old
 *  choices on the phone (blind-spot pilot, 2026-11-16). Deletes no photos. False: not saved, so nothing was forgotten. */
export function startOver(): Promise<true | 'deleting' | false> {
  return decided<true | 'deleting' | false>(C.startOver, false, db.START_OVER).then(r => {
    if (r === true) {
      keeping.clear();
      tossedAgain.clear();
      void enqueue(() => repo.seen()).catch(() => {});
    }
    return r;
  });
}
