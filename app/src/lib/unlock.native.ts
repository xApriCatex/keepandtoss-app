// Unlimited on the phone: one non-consumable purchase through Apple's own sheet (StoreKit 2). No account, no server.
// The phone remembers the unlock in the keychain so it works offline from the first frame; StoreKit is the truth.
import type * as IAP from 'expo-iap';
import { useSyncExternalStore } from 'react';
import { AppState } from 'react-native';

import { readSecret, writeSecret } from './storage';
import { SKU, type RestoreResult, type UnlockState } from './unlock-common';

export { PRIVACY, SITE, SKU, type RestoreResult, type UnlockState } from './unlock-common';

// Bumped on every change of entitlement (a purchase, a restore, a revoke), so an ownership check that started
// earlier cannot undo a newer answer: a slow "not owned" arriving after a Restore must not lock the user out.
let changes = 0;
// 42t: ownership checks overlap (launch, every return to the app). Each is numbered when it starts; only one newer
// than the last that answered may land, so an older "owned" cannot undo a newer "not owned" (or the reverse), and
// one check's answer never throws away a newer check still on its way.
let checks = 0;
let answered = 0;

let iap: typeof IAP | null = null;
try {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  iap = require('expo-iap');
} catch {}

const CACHE_KEY = 'unlimited';
let state: UnlockState = { status: 'checking', price: null, product: 'loading', busy: false, error: null };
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

function grant() {
  changes++;
  set({ status: 'owned', busy: false, error: null });
  void writeSecret(CACHE_KEY, '1');
}

const NO_STORE = "Couldn't reach the App Store. Check your connection and try again.";

/** Asks StoreKit whether this Apple account owns Unlimited. True/false, or null when StoreKit could not answer. */
async function owns(): Promise<boolean | null> {
  if (!iap) return null;
  try {
    const owned = await iap.getAvailablePurchases({ onlyIncludeActiveItemsIOS: true });
    return owned.some(p => p.productId === SKU);
  } catch {
    return null;
  }
}


export async function refresh() {
  const n = ++checks;
  const seen = changes;
  if (!(await connect())) {
    if (state.status === 'checking') set({ status: 'free' });
    return;
  }
  const yes = await owns();
  // A purchase or restore since this check began, or a newer check that has already answered: this one is stale.
  if (seen !== changes || n < answered) return;
  if (yes !== null) answered = n;
  if (yes) {
    set({ status: 'owned', busy: false, error: null });
    void writeSecret(CACHE_KEY, '1');
  } else if (yes === false && state.status === 'owned') {
    // A refund or revoked family share removes it from the list: only then do we lock again.
    set({ status: 'free' });
    void writeSecret(CACHE_KEY, '0');
  } else if (state.status === 'checking') set({ status: 'free' });
}

// One shared connection attempt: buy, restore and the price all wait for it. A failed attempt can be retried.
let connecting: Promise<boolean> | null = null;
let listening = false;

/** Registers the store listeners once. False when the store module refused them (its native half is missing). */
function listen(kit: typeof IAP): boolean {
  if (listening) return true;
  // Rule 42w: if the second listener fails after the first took, the first is taken back, so each retry starts clean
  // instead of adding another purchase listener (one purchase would then be handled twice).
  let bought: { remove(): void } | undefined;
  try {
    bought = kit.purchaseUpdatedListener(async p => {
      if (p.productId !== SKU) return;
      grant();
      try {
        await kit.finishTransaction({ purchase: p, isConsumable: false });
      } catch {}
    });
    kit.purchaseErrorListener(e =>
      set({ busy: false, error: e.code === kit.ErrorCode.UserCancelled ? null : e.message || NO_STORE }),
    );
  } catch {
    try {
      bought?.remove();
    } catch {}
    return false;
  }
  listening = true;
  AppState.addEventListener('change', s => {
    if (s === 'active') void refresh();
  });
  return true;
}

function connect(): Promise<boolean> {
  const kit = iap;
  if (!kit) return Promise.resolve(false);
  if (!connecting) {
    const attempt = (async () => {
      try {
        // A store that refuses its listeners counts as no store (never a connection that stays broken for good).
        return listen(kit) && (await kit.initConnection()) !== false;
      } catch {
        return false;
      }
    })();
    connecting = attempt;
    // A failed connection is not remembered: the next tap tries again. Forgotten only once it is stored, since a
    // failure with nothing to wait for finishes before the line above runs.
    void attempt.then(ok => {
      if (!ok && connecting === attempt) connecting = null;
    });
  }
  return connecting;
}

let startedOnce = false;
export async function startUnlock() {
  if (startedOnce) return;
  startedOnce = true;
  if ((await readSecret(CACHE_KEY)) === '1') set({ status: 'owned' });
  await refresh();
  await loadPrice();
}

export async function loadPrice() {
  if (state.price) return;
  set({ product: 'loading' });
  if (!(await connect()) || !iap) {
    set({ product: 'failed' });
    return;
  }
  try {
    const found = ((await iap.fetchProducts({ skus: [SKU], type: 'in-app' })) ?? []) as { id: string; displayPrice: string }[];
    const p = found.find(f => f.id === SKU);
    set(p ? { price: p.displayPrice, product: 'ready' } : { product: 'failed' });
  } catch {
    set({ product: 'failed' });
  }
}

export async function buy() {
  if (state.busy) return;
  set({ busy: true, error: null });
  if (!(await connect()) || !iap) {
    set({ busy: false, error: NO_STORE });
    return;
  }
  // Rule 43l: the store may take a while to connect; never open the purchase sheet once the person has left the app.
  if (AppState.currentState !== 'active') {
    set({ busy: false });
    return;
  }
  try {
    await iap.requestPurchase({ request: { apple: { sku: SKU } }, type: 'in-app' });
  } catch (e) {
    // Usually also reported by purchaseErrorListener; handled here too so a failure is never silent.
    const err = e as { code?: string; message?: string };
    if (state.status !== 'owned') {
      set({ busy: false, error: err?.code === iap.ErrorCode.UserCancelled ? null : err?.message || NO_STORE });
    }
  }
}

/** Restore: asks Apple to sync this account's purchases, then checks again. */
let restoring: Promise<RestoreResult> | null = null;
export function restore(): Promise<RestoreResult> {
  // A second tap while the first is still asking Apple gets the same answer, never a false "none found".
  if (!restoring) restoring = doRestore().finally(() => (restoring = null));
  return restoring;
}

async function doRestore(): Promise<RestoreResult> {
  set({ busy: true, error: null });
  try {
    if (!(await connect()) || !iap) return 'failed';
    let synced = true;
    try {
      await iap.restorePurchases();
    } catch {
      synced = false;
    }
    const yes = await owns();
    if (yes) {
      grant();
      return 'restored';
    }
    // Only say "none found" when Apple actually answered.
    return yes === false && synced ? 'none' : 'failed';
  } finally {
    set({ busy: false });
  }
}

export function clearError() {
  set({ error: null });
}
