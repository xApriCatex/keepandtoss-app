// Browser preview only: a pretend store, so the locked and unlocked screens can both be checked on the PC.
// ?unlimited=1 in the address starts unlocked.
import { useSyncExternalStore } from 'react';

import type { RestoreResult, UnlockState } from './unlock-common';

export { PRIVACY, SITE, SKU, type RestoreResult, type UnlockState } from './unlock-common';

const start = typeof location !== 'undefined' && new URLSearchParams(location.search).get('unlimited') === '1';
let state: UnlockState = { status: start ? 'owned' : 'free', price: '$4.99', product: 'ready', busy: false, error: null };
const listeners = new Set<() => void>();

function set(next: Partial<UnlockState>) {
  state = { ...state, ...next };
  listeners.forEach(l => l());
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}

export function useUnlock() {
  const s = useSyncExternalStore(subscribe, () => state, () => state);
  return { ...s, unlimited: s.status === 'owned' };
}

export function isUnlimited() {
  return state.status === 'owned';
}

export async function startUnlock() {}
export async function loadPrice() {}
export async function refresh() {}

export async function buy() {
  set({ status: 'owned' });
}

export async function restore(): Promise<RestoreResult> {
  return state.status === 'owned' ? 'restored' : 'none';
}

export function clearError() {
  set({ error: null });
}
