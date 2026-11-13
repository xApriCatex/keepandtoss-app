// Small things remembered between launches: how Home shows the months, and the set last being sorted.
import { useSyncExternalStore } from 'react';

import { readText, writeText } from './storage';

export type View = 'grid' | 'list';

let view: View = 'grid';
const listeners = new Set<() => void>();

readText('view')
  .then(v => {
    if (v === 'grid' || v === 'list') setView(v, false);
  })
  .catch(() => {});

// Called just before the view changes, while the old layout is still on screen, so Home can note its place.
const before = new Set<() => void>();
export function onBeforeView(fn: () => void): () => void {
  before.add(fn);
  return () => {
    before.delete(fn);
  };
}

export function setView(v: View, save = true) {
  if (v === view) return;
  before.forEach(f => f());
  view = v;
  listeners.forEach(l => l());
  if (save) writeText('view', v).catch(() => {});
}

export function useView(): View {
  return useSyncExternalStore(
    l => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => view,
  );
}

// The set the person was last sorting, so Home can offer "Continue". Remembered between launches.
let last: string | null = null;
const lastListeners = new Set<() => void>();

readText('last')
  .then(v => {
    if (v && last === null) setLast(v, false);
  })
  .catch(() => {});

export function setLast(key: string, save = true) {
  if (key === last) return;
  last = key;
  lastListeners.forEach(l => l());
  if (save) writeText('last', key).catch(() => {});
}

export function useLast(): string | null {
  return useSyncExternalStore(
    l => {
      lastListeners.add(l);
      return () => lastListeners.delete(l);
    },
    () => last,
  );
}

// Whether Home's folded "Sorted" section is open. Closed by default, remembered between launches.
let showSorted = false;
const sortedListeners = new Set<() => void>();

readText('showSorted')
  .then(v => {
    if (v === '1') setShowSorted(true, false);
  })
  .catch(() => {});

export function setShowSorted(v: boolean, save = true) {
  if (v === showSorted) return;
  showSorted = v;
  sortedListeners.forEach(l => l());
  if (save) writeText('showSorted', v ? '1' : '0').catch(() => {});
}

export function useShowSorted(): boolean {
  return useSyncExternalStore(
    l => {
      sortedListeners.add(l);
      return () => sortedListeners.delete(l);
    },
    () => showSorted,
  );
}
