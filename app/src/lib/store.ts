// App state: the photo list, the person's keep/toss marks, the bin and the daily allowance.
import { useSyncExternalStore } from 'react';
import { AppState } from 'react-native';

import * as lib from './library';
import * as quota from './quota';
import { buildSessions, type Item, type Session } from './sessions';
import { readSecret, readText, writeSecret, writeText } from './storage';

export type State = {
  ready: boolean;
  access: lib.Access | null;
  items: readonly Item[];
  byId: ReadonlyMap<string, Item>;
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
};

const MARKS_FILE = 'marks.json';
const QUOTA_KEY = 'quota';

let state: State = {
  ready: false,
  access: null,
  items: [],
  byId: new Map(),
  kept: new Set(),
  tossed: [],
  tossedSet: new Set(),
  deleted: 0,
  quota: null,
  deleting: false,
  today: quota.dayOf(new Date()),
  loadFailed: false,
  saveFailed: false,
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
let writing: Promise<void> | null = null;
let pending = false;
function save() {
  pending = true;
  if (writing) return;
  writing = (async () => {
    while (pending) {
      pending = false;
      try {
        await writeText(MARKS_FILE, JSON.stringify({ v: 1, kept: [...state.kept], tossed: state.tossed, deleted: state.deleted }));
        if (state.saveFailed && !pending) set({ saveFailed: false });
      } catch {
        if (!state.saveFailed) set({ saveFailed: true });
        break;
      }
    }
    writing = null;
  })();
}
/** Try again to save the marks (after a failed save). */
export function retrySave() {
  save();
  return writing;
}
const flush = save;

// ---- start-up ----
let started = false;
export async function init() {
  if (started) return;
  started = true;
  try {
    const raw = await readText(MARKS_FILE);
    if (raw) {
      const m = JSON.parse(raw);
      set({
        kept: new Set(Array.isArray(m.kept) ? m.kept : []),
        tossed: Array.isArray(m.tossed) ? m.tossed : [],
        deleted: Number.isFinite(m.deleted) ? m.deleted : 0,
      });
    }
  } catch {}
  set({ quota: quota.parse(await readSecret(QUOTA_KEY)) });
  AppState.addEventListener('change', s => {
    if (s !== 'active') flush();
    else {
      if (state.saveFailed) save();
      tick();
      refreshAccess();
    }
  });
  tick();
  lib.onLibraryChange(() => reload());
  const access = await lib.checkAccess().catch(() => 'denied' as const);
  set({ access });
  if (access === 'all' || access === 'limited') await reload();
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

async function refreshAccess() {
  const access = await lib.checkAccess().catch(() => state.access);
  if (access !== state.access) {
    // Access taken away in Settings: forget what we could see, so no stale photo stays on screen or can be sorted.
    if (access === 'all' || access === 'limited') set({ access });
    else set({ access, items: [], byId: new Map() });
    if (access === 'all' || access === 'limited') reload();
  }
}

export async function requestAccess() {
  const access = await lib.askAccess().catch(() => 'denied' as const);
  set({ access });
  if (access === 'all' || access === 'limited') await reload();
  return access;
}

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
        const askedWith = state.access;
        const items = await lib.loadItems();
        // Access changed while reading (limited to full, or taken away): this result is stale, read again.
        if (state.access !== askedWith) {
          again = state.access === 'all' || state.access === 'limited';
          continue;
        }
        const byId = new Map(items.map(i => [i.id, i]));
        const next: Partial<State> = { items, byId };
        // With full access, a mark for a photo that no longer exists can go. With limited access the
        // photo may just be hidden from us, so the mark stays.
        if (state.access === 'all') {
          const kept = new Set([...state.kept].filter(id => byId.has(id)));
          const tossed = state.tossed.filter(id => byId.has(id));
          if (kept.size !== state.kept.size) next.kept = kept;
          if (tossed.length !== state.tossed.length) next.tossed = tossed;
        }
        set({ ...next, loadFailed: false });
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
    if (freeLeft() <= 0) return false;
    const q = quota.spend(state.quota, new Date());
    charged = q.day;
    set({ quota: q });
    writeSecret(QUOTA_KEY, JSON.stringify(q));
  }
  if (kind === 'keep') set({ kept: new Set(state.kept).add(id) });
  else set({ tossed: [...state.tossed, id] });
  save();
  return { charged };
}

/** Undo: the photo goes back into the pile. A free swipe is given back only if it was taken from today's allowance. */
export function unmark(id: string, charged: string | null) {
  const wasMarked = state.kept.has(id) || state.tossedSet.has(id);
  if (!wasMarked) return;
  const kept = new Set(state.kept);
  kept.delete(id);
  set({ kept, tossed: state.tossed.filter(t => t !== id) });
  if (charged && charged === quota.dayOf(new Date())) {
    const q = quota.refund(state.quota, new Date());
    set({ quota: q });
    writeSecret(QUOTA_KEY, JSON.stringify(q));
  }
  save();
}

/** From the bin: keep it after all. */
export function rescue(id: string) {
  // While iOS is deleting, the bin's list is already on its way out: changing it now would not save the photo.
  if (state.deleting || !state.tossedSet.has(id)) return;
  set({ tossed: state.tossed.filter(t => t !== id), kept: new Set(state.kept).add(id) });
  save();
}

/** The photos in the bin that still exist (and that we can see). */
export function binIds(s: State = state): string[] {
  return s.tossed.filter(id => s.byId.has(id));
}

/** Deletes everything in the bin in one go. iOS asks first. Returns how many went, 'cancelled' when the person said
 *  no to iOS, or 'failed' when iOS could not delete them. Nothing is deleted in either of the last two. */
export async function emptyBin(): Promise<number | 'cancelled' | 'failed'> {
  const ids = binIds();
  if (!ids.length || state.deleting) return 0;
  set({ deleting: true });
  const r = await lib.deleteItems(ids);
  if (r !== 'deleted') {
    set({ deleting: false });
    return r;
  }
  const gone = new Set(ids);
  const items = state.items.filter(i => !gone.has(i.id));
  set({
    deleting: false,
    deleted: state.deleted + ids.length,
    tossed: state.tossed.filter(id => !gone.has(id)),
    items,
    byId: new Map(items.map(i => [i.id, i])),
  });
  flush();
  return ids.length;
}

/** Forgets every keep/toss mark. Deletes nothing. */
export function startOver() {
  set({ kept: new Set(), tossed: [] });
  flush();
}
