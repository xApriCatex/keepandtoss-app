// Small things remembered between launches: how Home shows the months, and the set last being sorted.
import { useSyncExternalStore } from 'react';
import { useWindowDimensions } from 'react-native';

import { readText, writeText } from './storage';

export type View = 'grid' | 'list';

let view: View = 'grid';
const listeners = new Set<() => void>();
// Rule 43cc: a choice the person makes before the saved one is read wins; the late read changes nothing.
let viewChosen = false;
let sortedChosen = false;

readText('view')
  .then(v => {
    if ((v === 'grid' || v === 'list') && !viewChosen) setView(v, false);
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
  if (save) viewChosen = true;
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
    if (v === '1' && !sortedChosen) setShowSorted(true, false);
  })
  .catch(() => {});

export function setShowSorted(v: boolean, save = true) {
  if (save) sortedChosen = true;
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

/** The layout Home really shows: large text always gets the list (rule 40v, L1), whatever was saved. */
export function viewOf(chosen: View, fontScale: number): View {
  return fontScale >= 1.35 ? 'list' : chosen;
}

/** The shown layout, for Home and its header switch alike, so VoiceOver reports what is on screen. */
/** `forced` is true whenever large text fixes the layout, even when the saved choice is the list too (L1, round 2):
 *  the switch is then off, so a tap can never change the saved choice behind a layout that does not move. */
export function useShownView(): { view: View; chosen: View; forced: boolean } {
  const chosen = useView();
  const { fontScale } = useWindowDimensions();
  const view = viewOf(chosen, fontScale);
  return { view, chosen, forced: fontScale >= 1.35 };
}
