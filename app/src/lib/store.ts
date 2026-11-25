// App state: the photo list, the person's keep/toss marks, the bin and the daily allowance.
import { useSyncExternalStore } from 'react';
import { AppState } from 'react-native';

import * as lib from './library';
import * as quota from './quota';
import { buildSessions, type Item, type Session } from './sessions';
import { readSecret, readText, removeText, writeSecret, writeText } from './storage';

export type State = {
  ready: boolean;
  access: lib.Access | null;
  items: readonly Item[];
  /** Every photo the app can sort or bin: `items` plus `hidden`. */
  byId: ReadonlyMap<string, Item>;
  /** Burst frames the photo list leaves out (iOS shows only the picked frame). The Smart Clear scanner finds them, so a
   *  burst's spare frames can be binned; they never appear in the month sessions. */
  hidden: ReadonlyMap<string, Item>;
  kept: ReadonlySet<string>;
  /** Oldest first. */
  tossed: readonly string[];
  tossedSet: ReadonlySet<string>;
  /** Photos moved to Recently Deleted through the app, all time. */
  deleted: number;
  quota: quota.Quota | null;
  deleting: boolean;
  /** The phone's local date; moves on at midnight and whenever the app comes back, so the free allowance refills. */
  today: string;
  /** The last photo-library read failed (and nothing was loaded yet, or it may be out of date). */
  loadFailed: boolean;
  /** The last save of the marks failed (a full phone, say). Kept and retried on the next change or return. */
  saveFailed: boolean;
  /** 'unreadable': the saved choices could not be read (damaged, cut off, or from a newer version), so sorting
   *  starts fresh. 'repaired': a few damaged entries were skipped and the rest loaded. Either way the file was kept
   *  aside as marks.unreadable.json, and Home says so until it is dismissed. */
  marksNotice: 'unreadable' | 'repaired' | null;
  /** The saved choices are there but could not be read (the phone still locked after a restart, say), or their
   *  damaged bytes could not be kept aside. Saving stays off so nothing on disk is overwritten; choices made
   *  meanwhile are kept in memory and merged in when a later read works (on return to the app, or Try again). */
  marksLocked: boolean;
  /** The saved burst-frame index (hidden.json) is there but could not be read, or is damaged. Decided per file (C1,
   *  round 2): ordinary choices still save; the index is not written over, and no mark is dropped as "gone" while
   *  it is unread. Cleared by a read that works, or by a full-access scan, which lists every frame afresh. */
  hiddenLocked: boolean;
  /** Today's free count could not be read from the keychain (rule 40b). Free decisions pause until it is read. */
  quotaUnread: boolean;
};

/** One state for "something saved could not be read or written" (rule 43bm): the save warning and its Try again show
 *  on every screen whenever this is true, whichever file it is. */
export function saveBlocked(s: State): boolean {
  return s.saveFailed || s.marksLocked || s.hiddenLocked || s.quotaUnread;
}

const MARKS_FILE = 'marks.json';
const UNREADABLE_FILE = 'marks.unreadable.json';
// Rule 42w: written before Start over removes the damaged copy, and removed once it has gone, so a removal that fails
// (the phone locked, the file busy) is finished at the next launch.
const FORGET_NOTE = 'marks.forget-owed';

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
const MARKS_VERSION = 1;

/** The saved choices, or null when the file is damaged, cut off, not ours, or from a newer version. A bad entry
 *  inside an otherwise good file is skipped and counted in `dropped`, never a reason to lose the rest. */
export function parseMarks(raw: string): { marks: Pick<State, 'kept' | 'tossed' | 'deleted'>; dropped: number } | null {
  let m: unknown;
  try {
    m = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!m || typeof m !== 'object' || Array.isArray(m)) return null;
  const o = m as { v?: unknown; kept?: unknown; tossed?: unknown; deleted?: unknown };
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
  let deleted = 0;
  if (typeof o.deleted === 'number' && Number.isFinite(o.deleted) && o.deleted >= 0) deleted = Math.floor(o.deleted);
  else if (o.deleted !== undefined) dropped++;
  return { marks: { kept, tossed, deleted }, dropped };
}
const HIDDEN_FILE = 'hidden.json';

/** Saved burst frames not shared with the app right now (limited access). They stay in `hidden`, the saved index,
 *  with their marks, but are left out of `byId`, so the Bin neither shows nor counts nor deletes them (H2). */
let unshared: ReadonlySet<string> = new Set();

/** The photos the app can see: the photo list, plus the hidden burst frames it does not already hold. */
function indexOf(items: readonly Item[], hidden: ReadonlyMap<string, Item>): Map<string, Item> {
  const m = new Map(unshared.size ? [...hidden].filter(([id]) => !unshared.has(id)) : hidden);
  for (const i of items) m.set(i.id, i);
  return m;
}

/** A saved date outside what a Date can hold (a damaged row, 1e20) becomes "no date" instead of crashing a screen (C4). */
const MAX_TIME = 8.64e15;
function cleanItem(i: Item): Item {
  return Number.isFinite(i.time) && Math.abs(i.time) <= MAX_TIME ? i : { ...i, time: 0 };
}
const QUOTA_KEY = 'quota';

/** Photos' own word on these photos right now (burst frames included), or null where it cannot be asked this way
 *  (the browser preview). A photo that is gone has no entry. */
function check(ids: readonly string[], deep: boolean): Promise<Map<string, lib.Live> | null> {
  return lib.check ? lib.check(ids, deep) : Promise.resolve(null);
}
const listId = (id: string) => (lib.listId ? lib.listId(id) : id);
/** Still fair game for the bin: there, and not a favourite, hidden away, a burst's pick or edited. */
const binnable = (l: lib.Live | undefined) => !!l && !l.fav && !l.away && !l.pick && l.edited !== true;

let state: State = {
  ready: false,
  access: null,
  items: [],
  byId: new Map(),
  hidden: new Map(),
  kept: new Set(),
  tossed: [],
  tossedSet: new Set(),
  deleted: 0,
  quota: null,
  deleting: false,
  today: quota.dayOf(new Date()),
  loadFailed: false,
  saveFailed: false,
  marksNotice: null,
  marksLocked: false,
  hiddenLocked: false,
  quotaUnread: false,
};
const listeners = new Set<() => void>();

function set(next: Partial<State>) {
  state = { ...state, ...next };
  if (next.tossed) state.tossedSet = new Set(next.tossed);
  listeners.forEach(l => l());
}

export function getState() {
  return state;
}

export function subscribe(l: () => void) {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}

export function useStore<T>(pick: (s: State) => T): T {
  return useSyncExternalStore(subscribe, () => pick(state), () => pick(state));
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

// ---- saving marks: written straight away after every change, one write at a time (a newer state replaces any
// waiting one), so killing the app loses at most the change being written. The file write itself is atomic.
// A failed write is not dropped: the screen says so, and the next change, a return to the app or Try again saves again.
// The daily count is written to the keychain only after the marks it paid for are on disk: a failed save never
// leaves a charge for a decision the app has forgotten.
let writing: Promise<void> | null = null;
let pending = false;
let storedQuota: string | null = null;
// Rule 40b: while the keychain could not be read (state.quotaUnread) the count is not written (it would replace the
// real one) and free decisions pause. Round 2 (rule 43bn): one read at a time, and each read lands only if no other
// read has landed since it began (`quotaGen`), so an older empty snapshot can never reset a newer count. A read that
// works after a failed one adds whatever was spent meanwhile to the stored count (never the larger of the two).
let quotaGen = 0;
let quotaReading: Promise<void> | null = null;
function readQuota(): Promise<void> {
  if (!quotaReading) quotaReading = doReadQuota().finally(() => (quotaReading = null));
  return quotaReading;
}
async function doReadQuota(): Promise<void> {
  const gen = quotaGen;
  let raw: string | null;
  try {
    raw = await readSecret(QUOTA_KEY);
  } catch {
    if (gen === quotaGen && !state.quotaUnread) set({ quotaUnread: true });
    return;
  }
  if (gen !== quotaGen) return; // a newer read has landed: this snapshot is older
  quotaGen++;
  const now = new Date();
  // A record that is there but cut off or damaged is not "nothing used today" (round 3, rule 43bn): today counts as
  // used up (tomorrow starts fresh as usual), and the record is written over with that.
  // Round 4: an empty record, a made-up day or a negative count are damaged too.
  const damaged = raw !== null && !quota.parse(raw);
  const stored = damaged ? { day: quota.dayOf(now), used: quota.FREE_PER_DAY } : quota.parse(raw);
  const wasUnread = state.quotaUnread;
  storedQuota = raw && !damaged && stored ? JSON.stringify(stored) : null;
  const merged = wasUnread ? quota.addSpent(stored, state.quota, now) : stored;
  set({ quota: merged, quotaUnread: false });
  // The damaged record is replaced at once, not only behind a marks save (round 4): with the marks file locked it
  // stayed damaged, and the next day's launch read it as used up again.
  if (damaged && merged) {
    const q = JSON.stringify(merged);
    writeSecret(QUOTA_KEY, q).then(
      () => {
        if (storedQuota === null) storedQuota = q;
      },
      () => {},
    );
  }
  if (wasUnread || damaged) save();
}
// Set by Start over until the emptied marks are on disk: a read of the old file (one that was locked, or one already
// running when Start over was tapped) must not bring the forgotten choices back.
let resetPending = false;
let resets = 0; // counts Start overs, so a read that began before one is thrown away
/** The burst-frame index has changes not on disk yet. Written by the save loop, before the marks, so a frame's
 *  mark is never on disk without the frame in the index (C2, round 2). */
let hiddenDirty = false;
// Decided per file: a locked marks file stops only the marks; an unread index stops only the index. The marks are
// never written before the saved ones are read (the empty start would replace them), except Start over's empty list.
const canWriteHidden = () => hiddenDirty && hiddenRead;
const canWriteMarks = () => !state.marksLocked && (marksLoaded || resetPending);
function save() {
  pending = true;
  // Checked before the loop starts: a loop that ended at once would clear `writing` before it was even set.
  if (writing || (!canWriteHidden() && !canWriteMarks())) return;
  writing = (async () => {
    // An index write that failed is not tried again in this run (Try again does), but the ordinary choices carry on.
    let indexFailed = false;
    while (pending) {
      pending = false;
      const writeHidden = canWriteHidden() && !indexFailed;
      const writeMarks = canWriteMarks();
      if (!writeHidden && !writeMarks) break;
      // One snapshot for the whole pass, taken before any write (round 3, rule 43bp): the index, the marks and the
      // daily count on disk always come from the same moment, so a frame tossed while the index was being written
      // never reaches the marks file without its index entry.
      const q = state.quota ? JSON.stringify(state.quota) : null;
      const hiddenText = writeHidden ? JSON.stringify([...state.hidden.values()]) : '';
      const marksText = writeMarks
        ? JSON.stringify({ v: 1, kept: [...state.kept], tossed: state.tossed, deleted: state.deleted })
        : '';
      const afterReset = resetPending;
      let failed = false;
      if (writeHidden) {
        hiddenDirty = false;
        try {
          await writeText(HIDDEN_FILE, hiddenText);
        } catch {
          hiddenDirty = true;
          indexFailed = true;
          if (!state.saveFailed) set({ saveFailed: true });
        }
      }
      // Each file on its own (round 3): an index that could not be written never stops the ordinary choices.
      if (writeMarks) {
        try {
          await writeText(MARKS_FILE, marksText);
          if (afterReset) resetPending = false;
          // Remembered as stored only once the keychain took it: a refused write is tried again with the next save
          // (M1, 2026-11-24: marking it stored first gave the swipe back after a restart).
          if (q !== null && q !== storedQuota && !state.quotaUnread) {
            await writeSecret(QUOTA_KEY, q);
            storedQuota = q;
          }
        } catch {
          failed = true;
        }
      }
      if (failed) {
        if (!state.saveFailed) set({ saveFailed: true });
        break;
      }
      if (state.saveFailed && !pending && !indexFailed) set({ saveFailed: false });
    }
    writing = null;
  })();
}
/** Try again to save the marks (after a failed save). */
export function dismissMarksNotice() {
  set({ marksNotice: null });
}
export async function retrySave() {
  if (state.marksLocked || state.hiddenLocked) await loadMarks();
  if (state.quotaUnread) await readQuota();
  save();
  return writing;
}
const flush = save;

// ---- start-up ----
// 42t (H3, 2026-11-24): one read of the saved choices at a time. Two taps on Try again (or a tap and a return to the
// app) share the same read, so its deletion count is merged once, not once per tap.
let marksRead: Promise<boolean> | null = null;
function loadMarks(): Promise<boolean> {
  if (!marksRead) marksRead = readMarks().finally(() => (marksRead = null));
  return marksRead;
}

/** The saved burst frames have been read (or there were none). Until then the index is not written over and no
 *  mark is dropped as belonging to a photo that is gone (41a): a frame's mark would look like one. */
let hiddenRead = false;
/** The saved choices have been read (or there were none): a second read (Try again for the index) must not merge
 *  them, and their deletion count, in twice. */
let marksLoaded = false;

/** Reads the saved burst-frame index. A file that cannot be read, or that is cut off or damaged (`[`), is
 *  unreadable, never "no frames" (C2, round 2): hiddenLocked, until a read works or a full-access scan heals it. */
async function readHidden(): Promise<void> {
  if (hiddenRead) return;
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
  if (hiddenRead) return; // a full-access scan listed every frame meanwhile: this older copy is not needed
  // A row that is not a whole frame (a missing field) means the file is damaged too (round 3): dropping the row would
  // drop that frame's decision.
  if (!Array.isArray(list) || !list.every(validItem)) {
    // Round 4: the whole rows of a file with a damaged one still show (the file stays locked: never written over, no
    // mark dropped), so one bad row does not hide its healthy neighbours.
    const good = Array.isArray(list) ? list.filter(validItem) : [];
    if (good.length) adoptHidden(good);
    if (!state.hiddenLocked) set({ hiddenLocked: true });
    return;
  }
  hiddenRead = true;
  adoptHidden(list);
  if (state.hiddenLocked) set({ hiddenLocked: false });
}

/** Reads the saved choices, checked whole before anything changes: the main file first, then the copy a save leaves
 *  aside on the phone. A file that is there but cannot be read is not "no saved choices": saving stays off
 *  (marksLocked) until a read works, and choices made meanwhile are merged in (the newer choice wins). */
async function readMarks(): Promise<boolean> {
  const resetsAtStart = resets;
  // A damaged copy an earlier Start over could not remove goes first, before a newer copy could take its name.
  try {
    if ((await readText(FORGET_NOTE)) !== null) await forgetDamagedCopy();
  } catch {}
  // The saved burst frames first (C2). Their own lock (hiddenLocked) never stops the ordinary choices from saving.
  await readHidden();
  if (marksLoaded) return true;
  let unreadable: string | null = null;
  let notice: State['marksNotice'] = null;
  let found: ReturnType<typeof parseMarks> = null;
  for (const name of [MARKS_FILE, `${MARKS_FILE}.old`]) {
    let raw: string | null;
    try {
      raw = await readText(name);
    } catch {
      if (!state.marksLocked) set({ marksLocked: true });
      return false;
    }
    if (!raw) continue;
    const m = parseMarks(raw);
    if (m) {
      found = m;
      if (m.dropped) {
        unreadable = raw;
        notice = 'repaired';
      } else unreadable = null;
      break;
    }
    unreadable ??= raw;
    notice = 'unreadable';
  }
  if (unreadable !== null) {
    // Keep the damaged bytes before any save can overwrite them; if that copy cannot be written, saving stays off.
    try {
      await writeText(UNREADABLE_FILE, unreadable);
      // This newer copy replaced the one owed a removal: the note must not remove it at the next launch.
      await removeText(FORGET_NOTE).catch(() => {});
    } catch {
      if (!state.marksLocked) set({ marksLocked: true });
      return false;
    }
  }
  if (resetPending || resets !== resetsAtStart) {
    // Start over was tapped while the old file was locked or being read: forget what was read, damaged copy included.
    if (unreadable !== null) await forgetDamagedCopy();
    if (found) set({ deleted: found.marks.deleted + state.deleted });
    found = null;
    notice = null;
  }
  const madeMeanwhile = state.kept.size > 0 || state.tossed.length > 0;
  const renamedOnRead = !!found && [...found.marks.kept, ...found.marks.tossed].some(id => nameOf(id) !== id);
  if (found) {
    // Old burst-frame names are renamed before the merge (round 3), so a choice made here under the new name is newer
    // than the file's choice under the old one, and wins.
    const f = {
      kept: new Set([...found.marks.kept].map(nameOf)),
      tossed: [] as string[],
      deleted: found.marks.deleted,
    };
    // Inside the one file, a photo saved as kept under one name and tossed under the other stays kept (round 4).
    f.tossed = [...new Set(found.marks.tossed.map(nameOf))].filter(id => !f.kept.has(id));
    const memKept = state.kept;
    const memTossed = new Set(state.tossed);
    const kept = new Set([...f.kept].filter(id => !memTossed.has(id)));
    for (const id of memKept) kept.add(id);
    const tossed = [...f.tossed.filter(id => !memKept.has(id) && !memTossed.has(id)), ...state.tossed];
    set({ kept, tossed, deleted: f.deleted + state.deleted });
  }
  marksLoaded = true;
  // Marks read late (the first read failed) may still carry burst frames' old names.
  const named = renameMarks();
  const wasLocked = state.marksLocked;
  set({ marksLocked: false, ...(notice ? { marksNotice: notice } : {}) });
  if (wasLocked || named || renamedOnRead || madeMeanwhile || resetPending) save();
  return true;
}

let started = false;
export async function init() {
  if (started) return;
  started = true;
  await loadMarks(); // the saved burst frames too
  await readQuota();
  AppState.addEventListener('change', s => {
    if (s !== 'active') flush();
    else {
      if (state.marksLocked || state.hiddenLocked) void loadMarks();
      if (state.quotaUnread) void readQuota();
      else if (state.saveFailed) save();
      tick();
      void refreshAccess();
    }
  });
  tick();
  lib.onLibraryChange(() => reload());
  const n = ++accessReads;
  const access = await lib.checkAccess().catch(() => 'denied' as const);
  // A newer reading (a return to the app, the permission prompt) has already landed: keep it.
  if (n > accessLanded) {
    accessLanded = n;
    if (access !== state.access) accessEpoch++;
    set({ access });
  }
  if (state.access === 'all' || state.access === 'limited') await reload();
  set({ ready: true });
}

// ---- the date: re-checked at midnight while open, and on every return to the app ----
let midnight: ReturnType<typeof setTimeout> | null = null;
function tick() {
  const now = new Date();
  const today = quota.dayOf(now);
  if (today !== state.today) set({ today });
  if (midnight) clearTimeout(midnight);
  const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 1);
  midnight = setTimeout(tick, Math.max(1000, next.getTime() - now.getTime()));
  // Node (tests) only: don't let this timer keep the process alive. Absent on iOS.
  (midnight as { unref?: () => void }).unref?.();
}

// 42t: readings of photo access can overlap (start-up, every return to the app, the permission prompt), so each
// is numbered when it starts and lands only if nothing started later has landed already: a slow early "denied"
// cannot wipe the library after a newer "all", and the prompt's answer is not undone by a check begun under it.
let accessReads = 0;
let accessLanded = 0;
/** Goes up with every change of access or of the shared selection (round 4): a library read begun before one is
 *  stale even when both say "limited" (limited, then full, then limited with another selection). */
let accessEpoch = 0;

async function refreshAccess() {
  const n = ++accessReads;
  const access = await lib.checkAccess().catch(() => state.access);
  if (n < accessLanded) return;
  accessLanded = n;
  if (access !== state.access) {
    accessEpoch++;
    // Access taken away in Settings: forget what we could see, so no stale photo stays on screen or can be sorted.
    if (access === 'all') set({ access });
    // Limited now: nothing from the full list shows until the limited list and Photos' answer are in (fails closed,
    // H2 rounds 2 and 3): neither a saved frame nor an ordinary photo that may not be shared.
    else if (access === 'limited') hideAllFrames({ access, items: [] });
    // The saved frame index stays (C2): emptied here, the next full-access read would drop the frames' marks.
    else set({ access, items: [], byId: new Map() });
    if (access === 'all' || access === 'limited') void reload();
  }
}

export async function requestAccess() {
  const access = await lib.askAccess().catch(() => 'denied' as const);
  // The person's answer is the newest word: it outranks every check begun while the prompt was open.
  accessLanded = ++accessReads;
  accessEpoch++; // the selection may have changed even when the access did not
  if (access === 'limited' && state.access !== 'limited') hideAllFrames({ access, items: [] });
  else set({ access });
  if (access === 'all' || access === 'limited') await reload();
  return access;
}

let reloading: Promise<void> | null = null;
let again = false;
/** Goes up each time photos are deleted here, so a reading of the library begun before that is thrown away. */
let deletions = 0;
export function reload(): Promise<void> {
  if (reloading) {
    again = true;
    return reloading;
  }
  reloading = (async () => {
    do {
      again = false;
      try {
        const askedWith = state.access;
        const epoch = accessEpoch;
        const before = deletions;
        const items = await lib.loadItems();
        // The saved burst frames are checked too: one deleted, hidden away or made its burst's own photo since goes.
        // Only with full access: with limited access a frame we cannot see may simply not be shared with us.
        const had = state.hidden;
        let hidden = had;
        let hide: ReadonlySet<string> = new Set();
        if (had.size && askedWith === 'all') {
          const live = await check([...had.keys()], false).catch(() => null);
          if (state.hidden !== had) hidden = state.hidden;
          else if (live) {
            const still = new Map(
              [...had].filter(([id]) => {
                const l = live.get(id);
                return !!l && l.frame && !l.away;
              }),
            );
            if (still.size !== had.size) hidden = still;
          }
        } else if (had.size && askedWith === 'limited') {
          // H2: the index and its marks stay, but only the frames shared now are shown. Photos could not be asked,
          // or there is no way to ask (null): none is shown (better a frame missing from the Bin for now than one
          // the person did not share). Fails closed (rule 43bo).
          const live = await check([...had.keys()], false).catch(() => null);
          // The index changed meanwhile: its own update already put any unconfirmed frame out of view.
          if (state.hidden !== had) hide = unshared;
          else if (!live) hide = new Set(had.keys());
          else hide = new Set([...had.keys()].filter(id => !live.get(id)?.frame || live.get(id)!.away));
        }
        // Access changed while reading (limited to full, taken away, or another selection): stale, read again.
        if (accessEpoch !== epoch || state.access !== askedWith) {
          again = state.access === 'all' || state.access === 'limited';
          continue;
        }
        // The bin was emptied while reading: this list may still hold the deleted photos, read again.
        if (deletions !== before) {
          again = true;
          continue;
        }
        unshared = hide;
        const byId = indexOf(items, hidden);
        const next: Partial<State> = { items, byId };
        let gone: Set<string> | null = null;
        // The marks as they were when Photos was asked: a mark made after the question is newer than its answer.
        let asked: { kept: ReadonlySet<string>; tossed: ReadonlySet<string> } | null = null;
        if (hidden !== state.hidden) next.hidden = hidden;
        // With full access, a mark for a photo that no longer exists can go. With limited access the
        // photo may just be hidden from us, so the mark stays; and while the frame index is unread a frame's mark
        // looks like one for a gone photo, so it stays too (41a).
        // Round 3 (rule 43bp): only a photo Photos itself says is gone loses its mark. A burst frame missing from the
        // index (a damaged or older index, a scan cut short) is still on the phone, so its mark stays for the next
        // scan to show it again. Photos could not be asked: nothing goes this time.
        if (state.access === 'all' && hiddenRead) {
          const missing = [...new Set([...state.kept, ...state.tossed])].filter(id => !byId.has(id));
          if (missing.length) {
            const hiddenAsked = state.hidden;
            asked = { kept: state.kept, tossed: new Set(state.tossed) };
            const live = await check(missing, false).catch(() => undefined);
            // Access changed, photos were deleted or a newer frame list arrived while asking: read again rather than
            // prune (or write the index) on an old answer (round 4).
            if (accessEpoch !== epoch || state.access !== 'all' || deletions !== before || state.hidden !== hiddenAsked) {
              again = state.access === 'all' || state.access === 'limited';
              continue;
            }
            // No way to ask (live null) or no answer: nothing is removed (rule 43bt).
            if (live) {
              gone = new Set(missing.filter(id => !live.has(id)));
              if (gone.size) next.kept = next.tossed = undefined; // worked out again below, from the marks of that moment
            }
          }
        }
        // Removing frames or marks: Photos is asked whether access is still full first (round 4). Changed to limited in
        // Settings before the app heard, the limited list makes every unshared photo look gone.
        if (next.hidden || gone?.size) {
          const now = await lib.checkAccess().catch(() => null);
          if (now !== 'all' || accessEpoch !== epoch || state.hidden !== (next.hidden ? had : state.hidden)) {
            delete next.hidden;
            delete next.kept;
            delete next.tossed;
            next.byId = indexOf(items, state.hidden);
            if (now && now !== 'all') void refreshAccess();
            gone = null;
            if (accessEpoch !== epoch) {
              again = state.access === 'all' || state.access === 'limited';
              continue;
            }
          }
        }
        // Round 4 re-read: the marks are taken as they are now, after the last wait, minus only what Photos said is
        // gone. Built before the wait, a photo rescued meanwhile went back into the Bin (and to delete).
        delete next.kept;
        delete next.tossed;
        if (gone?.size && asked) {
          // Only a mark that was already there when Photos answered goes: a photo restored and rescued meanwhile keeps
          // its new Keep (round 5 re-read).
          const g = gone;
          const a = asked;
          const kept = new Set([...state.kept].filter(id => !(g.has(id) && a.kept.has(id))));
          const tossed = state.tossed.filter(id => !(g.has(id) && a.tossed.has(id)));
          if (kept.size !== state.kept.size) next.kept = kept;
          if (tossed.length !== state.tossed.length) next.tossed = tossed;
        }
        // A newer frame list arrived during the wait: the Bin is drawn from it, not from the one read before.
        if (!next.hidden && state.hidden !== hidden) next.byId = indexOf(items, state.hidden);
        set({ ...next, loadFailed: false });
        if (next.hidden) saveHidden();
        if (next.kept || next.tossed) save();
      } catch {
        set({ loadFailed: true });
      }
    } while (again);
    reloading = null;
  })();
  return reloading;
}

// ---- decisions ----
/** A stored day ("2026-11-03") as a Date at noon, for the allowance. Screens pass the store's `today`, so they
 *  re-render when the date moves on at midnight. */
export function dayDate(day: string): Date {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(y, m - 1, d, 12);
}

export function freeLeft(now = new Date()) {
  return quota.left(state.quota, now);
}

/** Returns false when the free allowance for today is used up; otherwise the day the decision was charged to
 *  (null when it cost nothing), which Undo needs so it only gives back today's swipes. */
export function decide(id: string, kind: 'keep' | 'toss', unlimited: boolean): false | { charged: string | null } {
  if (state.kept.has(id) || state.tossedSet.has(id)) return { charged: null };
  if (state.access !== 'all' && state.access !== 'limited') return { charged: null };
  let charged: string | null = null;
  if (!unlimited) {
    // Today's count unread: how many are left is unknown, so no free decision is offered (rule 43bn).
    if (state.quotaUnread) return false;
    // One reading of the clock for the check and the charge (rule 43t): midnight between them cannot split them.
    const now = new Date();
    if (freeLeft(now) <= 0) return false;
    const q = quota.spend(state.quota, now);
    charged = q.day;
    set({ quota: q });
  }
  if (kind === 'keep') set({ kept: new Set(state.kept).add(id) });
  else set({ tossed: [...state.tossed, id] });
  noteFrames([id]);
  save();
  return { charged };
}

/** A burst frame that gets a mark has its index written with the mark (C2, round 2): a frame found by a scan while
 *  the index could not be read would otherwise have a saved mark and no saved frame, and vanish on restart. */
function noteFrames(ids: readonly string[]) {
  if (ids.some(id => state.hidden.has(id))) hiddenDirty = true;
}

/** The photo still carries the choice that was recorded for it (rule 43cg): one rescued from the bin since is kept. */
const stillMarked = (id: string, kind: SetEntry['kind']) => (kind === 'keep' ? state.kept : state.tossedSet).has(id);

/** Undo: the photo goes back into the pile. A free swipe is given back only if it was taken from today's allowance.
 *  Given the recorded choice, undo takes back only that choice: a newer one (a rescue from the bin) stays, unrefunded. */
export function unmark(id: string, charged: string | null, kind?: SetEntry['kind']): boolean {
  const wasMarked = kind ? stillMarked(id, kind) : state.kept.has(id) || state.tossedSet.has(id);
  if (!wasMarked) return false;
  const kept = new Set(state.kept);
  kept.delete(id);
  set({ kept, tossed: state.tossed.filter(t => t !== id) });
  const now = new Date(); // one reading for the check and the refund (rule 43t)
  if (charged && charged === quota.dayOf(now)) {
    const q = quota.refund(state.quota, now);
    set({ quota: q });
  }
  save();
  return true;
}

export type SetEntry = { id: string; kind: 'keep' | 'toss' };
/** `toss`: the ids this set put in the bin (the rest it kept), so its undo takes back only those choices. */
export type SetCommit = { charged: string | null; ids: string[]; toss?: string[] };

/** Smart Clear: marks a whole set in one step. Only photos not yet marked are marked and charged (one each);
 *  ids are de-duplicated (first entry wins). Not enough free decisions left: nothing is marked, and the reply says
 *  how many are needed and how many are left. */
export function decideMany(
  entries: readonly SetEntry[],
  unlimited: boolean,
): false | { need: number; left: number } | SetCommit {
  if (state.access !== 'all' && state.access !== 'limited') return false;
  const seen = new Set<string>();
  const fresh: SetEntry[] = [];
  for (const e of entries) {
    if (seen.has(e.id)) continue;
    seen.add(e.id);
    if (!state.byId.has(e.id) || state.kept.has(e.id) || state.tossedSet.has(e.id)) continue;
    fresh.push(e);
  }
  if (!fresh.length) return { charged: null, ids: [] };
  let charged: string | null = null;
  if (!unlimited) {
    if (state.quotaUnread) return false; // rule 43bn: the count is unknown, so nothing free is decided
    const now = new Date(); // one reading for the check and the charge (rule 43t)
    const left = freeLeft(now);
    if (left < fresh.length) return { need: fresh.length, left };
    const q = quota.spendN(state.quota, now, fresh.length);
    charged = q.day;
    set({ quota: q });
  }
  const kept = new Set(state.kept);
  const toss: string[] = [];
  for (const e of fresh) {
    if (e.kind === 'keep') kept.add(e.id);
    else toss.push(e.id);
  }
  set({ kept, tossed: [...state.tossed, ...toss] });
  noteFrames(fresh.map(e => e.id));
  save();
  return { charged, ids: fresh.map(e => e.id), toss };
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
  const resetsAtStart = resets;
  let ok: Set<string>;
  let missing = new Set<string>();
  try {
    const live = toss.length ? await check(toss, true) : new Map<string, lib.Live>();
    if (live) {
      ok = new Set(toss.filter(id => binnable(live.get(id))));
      missing = new Set(toss.filter(id => !live.has(id)));
    } else {
      // The preview's way, through the photo list's own library.
      const listed = toss.map(id => state.byId.get(id)).filter((i): i is Item => !!i && !state.hidden.has(i.id));
      const [favs, shown] = await Promise.all([Promise.all(toss.map(id => lib.isFavorite(id))), lib.stillListed(listed)]);
      const inList = new Set(listed.map(i => i.id));
      ok = new Set(toss.filter((id, n) => !favs[n] && (!inList.has(id) || shown.has(id))));
    }
  } catch {
    return 'unchecked';
  }
  // Rule 42w: Start over tapped while Photos was being asked: the choices made before it are dropped, not saved after.
  if (resets !== resetsAtStart) return { charged: null, ids: [] };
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
  const toss = commit.toss && new Set(commit.toss);
  const ids = commit.ids.filter(id =>
    toss ? stillMarked(id, toss.has(id) ? 'toss' : 'keep') : state.kept.has(id) || state.tossedSet.has(id),
  );
  if (!ids.length || state.deleting) return;
  const drop = new Set(ids);
  const kept = new Set(state.kept);
  for (const id of ids) kept.delete(id);
  set({ kept, tossed: state.tossed.filter(t => !drop.has(t)) });
  const now = new Date(); // one reading for the check and the refund (rule 43t)
  if (commit.charged && commit.charged === quota.dayOf(now)) {
    const q = quota.refundN(state.quota, now, ids.length);
    set({ quota: q });
  }
  save();
}

/** From the bin: keep it after all. */
export function rescue(id: string) {
  // While iOS is deleting, the bin's list is already on its way out: changing it now would not save the photo.
  if (state.deleting || !state.tossedSet.has(id)) return;
  set({ tossed: state.tossed.filter(t => t !== id), kept: new Set(state.kept).add(id) });
  noteFrames([id]);
  save();
}

/** The photos in the bin that still exist (and that we can see). */
export function binIds(s: State = state): string[] {
  return s.tossed.filter(id => s.byId.has(id));
}

/** Deletes everything in the bin in one go. iOS asks first. Returns how many went, 'cancelled' when the person said
 *  no to iOS, or 'failed' when iOS could not delete them. Nothing is deleted in either of the last two. */
export async function emptyBin(): Promise<number | 'cancelled' | 'failed'> {
  let ids = binIds();
  if (!ids.length || state.deleting) return 0;
  set({ deleting: true });
  // With limited access, Photos is asked again right before deleting (round 3, rule 43bo): the Bin may still show a
  // photo taken out of the selection a moment ago. Only what Photos confirms now is sent; a burst frame needs Photos
  // to say it is a frame, and with no way to ask none is sent.
  if (state.access === 'limited') {
    const epoch = accessEpoch;
    const live = await check(ids, false).catch(() => undefined);
    // No answer, or no way to ask (round 4: an ordinary photo taken out of the selection would be sent), or the access
    // changed meanwhile: nothing is sent.
    if (!live || accessEpoch !== epoch || state.access !== 'limited') {
      set({ deleting: false });
      return 'failed';
    }
    const ok = (id: string) => {
      const l = live.get(id);
      return !!l && (!state.hidden.has(id) || (l.frame && !l.away));
    };
    // Only what is still in the Bin now (a newer reload may have taken a photo out while Photos was asked), and
    // what Photos confirms. Frames it did not confirm leave view at once (round 4), not at the next reload.
    const still = new Set(binIds());
    const refused = ids.filter(id => !ok(id));
    ids = ids.filter(id => still.has(id) && ok(id));
    const frames = refused.filter(id => state.hidden.has(id));
    if (frames.length) {
      unshared = new Set([...unshared, ...frames]);
      set({ byId: indexOf(state.items, state.hidden) });
    }
    if (refused.length) void reload();
    if (!ids.length) {
      set({ deleting: false });
      return 0;
    }
  }
  // A delete that throws instead of answering counts as failed: the bin must never stay stuck on "deleting".
  const r = await lib.deleteItems(ids).catch(() => 'failed' as const);
  if (r === 'cancelled' || r === 'failed') {
    set({ deleting: false });
    return r;
  }
  // Only what Photos really deleted counts. A burst frame it did not delete was not there to delete any more (or
  // has been hidden away in Photos): it leaves the bin without being counted. Any other photo left over is settled
  // by the reload below.
  const gone = new Set(r === 'deleted' ? ids : r);
  deletions++;
  const out = new Set([...gone, ...ids.filter(id => state.hidden.has(id))]);
  const items = state.items.filter(i => !gone.has(i.id));
  const hidden = new Map([...state.hidden].filter(([id]) => !out.has(id)));
  const hiddenChanged = hidden.size !== state.hidden.size;
  set({
    deleting: false,
    deleted: state.deleted + gone.size,
    tossed: state.tossed.filter(id => !out.has(id)),
    items,
    hidden,
    byId: indexOf(items, hidden),
  });
  flush();
  if (hiddenChanged) saveHidden();
  if (gone.size < ids.length) void reload();
  return gone.size;
}

function validItem(i: unknown): i is Item {
  const o = i as Item;
  return !!o && typeof o.id === 'string' && typeof o.time === 'number' && typeof o.video === 'boolean';
}

/** The saved burst frames. Builds 13 to 16 saved them, and the choices made on them, under the scanner's bare names;
 *  here they take the photo list's names, so those choices are not lost (keep wins a clash). */
const renamed = new Map<string, string>();

/** Gives marks saved under a burst frame's old name its new one. True if any changed. Either name is accepted until
 *  both files are rewritten (rule 43bp): an upgrade cut off after the index was rewritten but before the marks still
 *  finds each frame's choice under its photo-list name. */
function nameOf(id: string): string {
  // Round 4: renamed whether or not the frame is in the index now (a partial scan may have left it out), so a choice
  // under the old name always meets a newer one under the new name, and the newer wins.
  return renamed.get(id) ?? listId(id);
}
/** A choice already under the new name is the newer one (made after the upgrade) and wins over the old name's. */
function renameMarks(): boolean {
  const to = nameOf;
  if (![...state.kept, ...state.tossed].some(id => to(id) !== id)) return false;
  const direct = new Set([...state.kept, ...state.tossed].filter(id => to(id) === id));
  const kept = new Set<string>();
  for (const id of state.kept) if (to(id) === id || !direct.has(to(id))) kept.add(to(id));
  const tossed: string[] = [];
  for (const id of state.tossed) {
    const n = to(id);
    if ((n === id || !direct.has(n)) && !kept.has(n) && !tossed.includes(n)) tossed.push(n);
  }
  set({ kept, tossed });
  return true;
}

/** Every saved frame out of view until Photos has said which are shared (limited access fails closed, rule 43bo). */
function hideAllFrames(next: Partial<State>) {
  unshared = new Set(state.hidden.keys());
  set({ ...next, byId: indexOf(next.items ?? state.items, state.hidden) });
}

function adoptHidden(list: Item[]) {
  const hidden = new Map<string, Item>();
  for (const raw of list) {
    const i = cleanItem(raw);
    const id = listId(i.id);
    if (id !== i.id) renamed.set(i.id, id);
    hidden.set(id, id === i.id ? i : { ...i, id });
  }
  // Read late (the first read failed): frames a scan found meanwhile are newer and win.
  const scanned = state.hidden;
  for (const [id, i] of scanned) hidden.set(id, i);
  // Without full access a frame from the file stays out of view until Photos says it is shared (rule 43bo): it can be
  // neither seen nor sent to delete before then. Frames a limited scan saw are shared already.
  if (state.access !== 'all') {
    const seen = new Set([...scanned.keys()].filter(id => !unshared.has(id)));
    unshared = new Set([...hidden.keys()].filter(id => !seen.has(id)));
  }
  // The Bin is rebuilt at once (round 2): no library reload needed to show what was read.
  set({ hidden, byId: indexOf(state.items, hidden) });
  // Frames found while the index was unread, or renamed, are written now (rule 43bp).
  if (scanned.size || renamed.size) saveHidden();
  if (renameMarks()) save();
  // The frames read are checked against Photos like the rest (once access is known; init does its own reload).
  if (state.access === 'all' || state.access === 'limited') void reload();
}

function saveHidden() {
  // Written by the save loop, never over a saved list that has not been read yet (41a); a failed write shows the
  // save warning and is tried again like the marks.
  hiddenDirty = true;
  save();
}

/** The scanner's full list of burst frames the photo list leaves out. With full access it replaces the last list: a
 *  frame no longer in it is gone from the phone, so its mark goes too (as in `reload`). With limited access the scan
 *  sees only what is shared, so it adds to the saved list and the frames it did not see are only kept out of view
 *  (C2, H2). */
export function setHidden(list: readonly Item[]) {
  const found = new Map(list.filter(validItem).map(i => [i.id, cleanItem(i)]));
  // A full-access scan lists every frame on the phone, so it heals an index that could not be read or was damaged:
  // its list replaces the file, and a read of the older copy still running is not used.
  if (!hiddenRead && state.access === 'all') {
    hiddenRead = true;
    hiddenDirty = true;
    if (state.hiddenLocked) set({ hiddenLocked: false });
  }
  // Round 4 (rule 43bt): a scan only adds to the index. It may have been made with less access than now (a limited
  // scan delivered after full access came back), so a frame it left out stays; a frame leaves the index only when
  // Photos says it is gone or no longer a frame (the full-access reload asks).
  const hidden = new Map([...state.hidden, ...found]);
  let hide: ReadonlySet<string> = new Set();
  if (state.access !== 'all') {
    // Round 3 (rule 43bo): a scan may be older than the current selection (one made with full access, delivered
    // now), so no frame shows until Photos has said it is shared; the reload below asks.
    hide = new Set(hidden.keys());
  }
  const sameSet = (a: ReadonlySet<string> | ReadonlyMap<string, unknown>, b: ReadonlySet<string> | ReadonlyMap<string, unknown>) =>
    a.size === b.size && [...a.keys()].every(id => b.has(id));
  if (sameSet(hidden, state.hidden) && sameSet(hide, unshared)) {
    if (hiddenDirty) save();
    return;
  }
  unshared = hide;
  const byId = indexOf(state.items, hidden);
  const next: Partial<State> = { hidden, byId };
  // A scan never removes a mark itself (round 3), nor a frame (round 4).
  set(next);
  renameMarks();
  saveHidden();
  if (state.access === 'limited' && hide.size) void reload();
}

/** Forgets every keep/toss mark, including the copy of a damaged save kept aside (marks.unreadable.json): "start
 *  over" must not leave old choices on the phone (blind-spot pilot, 2026-11-16). Deletes no photos. */
export function startOver() {
  resetPending = true;
  resets++;
  set({ kept: new Set(), tossed: [], marksNotice: null });
  flush();
  void forgetDamagedCopy();
}
