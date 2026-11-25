// Runs the phone's scanner and keeps what it found. On the web preview (no native module) a made-up scan of the
// demo library stands in, so every Smart Clear screen can be clicked through on the PC.
import { useSyncExternalStore } from 'react';
import { AppState, Platform } from 'react-native';

import { SmartClear, type Phase, type ScanStatus, type Snapshot } from '../../../modules/smart-clear';
import * as store from '../store';
import type { Item } from '../sessions';
import { demoSnapshot } from './demo';
import type { Pair, Scored } from './types';

export type ScanState = {
  /** idle: never scanned this launch. */
  status: 'idle' | 'scanning' | ScanStatus;
  phase: Phase | null;
  done: number;
  total: number;
  scored: readonly Scored[];
  pairs: readonly Pair[];
  report: Record<string, unknown> | null;
  /** When the last scan finished (ms), or null. */
  finishedAt: number | null;
};

let state: ScanState = {
  status: 'idle',
  phase: null,
  done: 0,
  total: 0,
  scored: [],
  pairs: [],
  report: null,
  finishedAt: null,
};
const listeners = new Set<() => void>();
function set(next: Partial<ScanState>) {
  state = { ...state, ...next };
  listeners.forEach(l => l());
}
export function getScan() {
  return state;
}
export function useScan<T>(pick: (s: ScanState) => T): T {
  return useSyncExternalStore(
    l => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => pick(state),
  );
}

// ---- reading the scanner's JSON (never trusted blindly: a bad row is dropped, not crashed on) ----

const num = (v: unknown, d = 0) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const opt = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const bool = (v: unknown) => v === true;

export function parseScored(rows: unknown[] | undefined): Scored[] {
  const out: Scored[] = [];
  for (const r of rows ?? []) {
    const o = r as Record<string, unknown>;
    if (!o || typeof o.id !== 'string') continue;
    out.push({
      id: o.id,
      time: num(o.time),
      w: num(o.w),
      h: num(o.h),
      video: bool(o.video),
      duration: num(o.duration),
      fav: bool(o.fav),
      edited: typeof o.edited === 'boolean' ? o.edited : undefined,
      burst: typeof o.burst === 'string' ? o.burst : undefined,
      burstPick: typeof o.burst === 'string' ? bool(o.burstPick) : undefined,
      hidden: bool(o.hidden),
      screenshot: bool(o.screenshot),
      screenRec: bool(o.screenRec),
      depth: bool(o.depth),
      live: bool(o.live),
      slomo: bool(o.slomo),
      cloud: bool(o.cloud),
      sharp: opt(o.sharp),
      luma: opt(o.luma),
      peak: opt(o.peak),
      aes: opt(o.aes),
      utility: o.utility === true ? true : undefined,
      face: opt(o.face),
      hash: typeof o.hash === 'string' ? o.hash : undefined,
    });
  }
  return out;
}

export function parsePairs(rows: unknown[] | undefined): Pair[] {
  const out: Pair[] = [];
  for (const r of rows ?? []) {
    if (!Array.isArray(r) || r.length !== 3) continue;
    const [a, b, d] = r;
    if (typeof a === 'string' && typeof b === 'string' && typeof d === 'number' && Number.isFinite(d)) out.push([a, b, d]);
  }
  return out;
}

/** Burst frames the photo list leaves out, as photo-list items, so they can be marked and binned. */
export function hiddenItems(scored: readonly Scored[]): Item[] {
  return scored
    .filter(s => s.hidden && !s.video)
    .map(s => ({ id: s.id, time: s.time, video: false, duration: null, screenshot: s.screenshot }));
}

/** The scanner names a photo by its bare library id; the photo list (and so everything else here) by "ph://" + id. */
const listId = (id: string) => (id.startsWith('ph://') ? id : `ph://${id}`);

/** A scan from the phone, renamed to the photo list's ids. */
export function fromPhone(snap: Snapshot): { scored: Scored[]; pairs: Pair[] } {
  return {
    scored: parseScored(snap.scored).map(s => ({ ...s, id: listId(s.id) })),
    pairs: parsePairs(snap.pairs).map(([a, b, d]) => [listId(a), listId(b), d]),
  };
}

/** `from`: photo access when the scan began. A scan begun under Limited Access lists only the shared frames, even if
 *  full access came back before it finished, so the store must not take it as the whole list (re-read 2026-11-25). */
/** A scan that may not heal the frame index: its list is added, never trusted as complete. */
const NO_HEAL: store.ScanFrom = { access: null, epoch: -1, v: -1 };
function apply(snap: Snapshot, from: store.ScanFrom, phone = false) {
  if (!snap.scored) return;
  // On the phone only a snapshot that says it was made with full access may heal (the re-read 2 of 2026-11-25).
  if (phone && snap.report?.limited !== false) from = NO_HEAL;
  const { scored, pairs } = phone ? fromPhone(snap) : { scored: parseScored(snap.scored), pairs: parsePairs(snap.pairs) };
  // Only the scanner sees every frame of a burst; hand the store the ones it does not have.
  void store.setHidden(hiddenItems(scored), from); // queued and saved by the store, which shows the save warning
  set({ scored, pairs, report: snap.report ?? null });
}

// ---- running a scan ----

let resumeOnReturn = false;
/** The person pressed Stop: never start again by itself. */
let stopped = false;
let watching = false;
function watchApp() {
  if (watching) return;
  watching = true;
  AppState.addEventListener('change', s => {
    // iOS stops the scan when the app goes to the background; it carries on from its cache on return. The
    // stopped scan may still be finishing when the app comes back, so the new one waits for it.
    if (s === 'background' && running && !stopped) resumeOnReturn = true;
    if (s === 'active' && resumeOnReturn) {
      resumeOnReturn = false;
      const again = () => {
        if (!stopped) void scan();
      };
      if (running) running.then(again, again);
      else again();
    }
  });
}

let running: Promise<ScanState['status']> | null = null;

/** Starts a scan, or returns the one already running. Cached photos are not looked at again unless `force`. */
export function scan(force = false): Promise<ScanState['status']> {
  if (running) return running;
  watchApp();
  stopped = false;
  set({ status: 'scanning', phase: 'metadata', done: 0, total: 0 });
  // The made-up scan is for the PC preview only. On a phone a missing scanner is a failure, never the demo: the demo
  // would pair the owner's REAL photos as look-alikes and offer them for deletion.
  const run = SmartClear ? nativeScan(force) : Platform.OS === 'web' ? demoScan() : noScanner();
  running = run.finally(() => {
    running = null;
  });
  return running;
}

/** Counts reads of the scanner's results. Only the newest read may land: an earlier, slower one finishing after it
 *  would put an older scan's piles (and burst-frame list) back over the finished one (APP-CHECKLIST 41w). */
let loads = 0;
async function loadLatest(native: NonNullable<typeof SmartClear>, from: store.ScanFrom): Promise<void> {
  const n = ++loads;
  const snap = await native.load();
  if (n === loads) apply(snap, from, true);
}

async function nativeScan(force: boolean): Promise<ScanState['status']> {
  const native = SmartClear!;
  const from = store.scanStart();
  // Only a snapshot this scan made may heal the frame index (the re-read 2 of 2026-11-25): a scan that stops before
  // its first pass (too hot, busy) hands back the last snapshot, which may be an older one made under Limited Access.
  let made = false;
  const sub = native.addListener('onProgress', p => {
    set({ phase: p.phase, done: p.done, total: p.total });
    // Each finished pass shows its piles at once (screenshots and videos after the first second).
    if (p.finished) {
      made = true;
      loadLatest(native, from).catch(() => {});
    }
  });
  try {
    const status = await native.scan(force);
    await loadLatest(native, status === 'done' || made ? from : NO_HEAL);
    if (status === 'cancelled' && !stopped && AppState.currentState !== 'active') resumeOnReturn = true;
    set({ status, phase: null, finishedAt: status === 'done' ? Date.now() : state.finishedAt });
    return status;
  } catch {
    set({ status: 'failed', phase: null });
    return 'failed';
  } finally {
    sub.remove();
  }
}

/** Stops a running scan. What it measured so far is kept and used next time. */
export function cancel() {
  resumeOnReturn = false;
  stopped = true;
  if (SmartClear) SmartClear.cancel().catch(() => {});
  else demoCancelled = true;
}

async function noScanner(): Promise<ScanState['status']> {
  set({ status: 'failed', phase: null });
  return 'failed';
}

// ---- the web preview ----

let demoCancelled = false;
async function demoScan(): Promise<ScanState['status']> {
  demoCancelled = false;
  const from = store.scanStart();
  const items = store.getState().items;
  const snap = demoSnapshot(items);
  const steps: [Phase, number][] = [
    ['metadata', items.length],
    ['compare', items.filter(i => !i.video).length],
    ['faces', 40],
  ];
  for (const [phase, total] of steps) {
    for (let k = 1; k <= 10; k++) {
      if (demoCancelled) {
        set({ status: 'cancelled', phase: null });
        return 'cancelled';
      }
      await new Promise(r => setTimeout(r, 120));
      set({ phase, done: Math.round((total * k) / 10), total });
    }
    if (phase === 'metadata') apply({ ...snap, pairs: [] }, from);
  }
  apply(snap, from);
  set({ status: 'done', phase: null, finishedAt: Date.now() });
  return 'done';
}
