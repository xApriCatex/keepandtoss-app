// Unlimited on the phone: one non-consumable purchase through Apple's own sheet (StoreKit 2). No account, no server.
// The phone remembers the unlock in the keychain so it works offline from the first frame; StoreKit is the truth.
import type * as IAP from 'expo-iap';
import { useSyncExternalStore } from 'react';
import { AppState } from 'react-native';

import { readSecret, readText, removeText, writeSecret, writeText } from './storage';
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

/** The current state outside React (tests). */
export function getUnlockState(): UnlockState {
  return state;
}

function grant(): Promise<boolean> {
  changes++;
  set({ status: 'owned', busy: false, error: null });
  return remember('1');
}

// C3: the unlock is remembered in the keychain and, as a backup, in a small file, so a keychain that refuses the
// write cannot lock a buyer out after an offline restart. A refused keychain write is owed and tried again: a few
// times now, then on every return to the app.
// Rule 43bq (round 2): each copy carries a stamp ("1@<n>", n always rising), and at launch the newer copy wins, so a
// stale "bought" left in one copy (a refund whose backup write failed) can never outrank the newer "not bought" in the
// other. A backup write that fails removes the old backup, so it cannot be trusted later either.
const BACKUP = 'unlimited.txt';
let owed: string | null = null;
let paying: Promise<void> | null = null;
let lastStamp = 0;
let keyWritten: string | null = null;
/** Backup writes run one at a time, in the order asked (round 3, N1): an older write that fails can never clean up
 *  after a newer one that worked. */
let backupChain: Promise<unknown> = Promise.resolve();

type Saved = { v: '1' | '0'; n: number };
/** A saved copy: "1@<stamp>" or "0@<stamp>"; a bare "1"/"0" (builds before round 2) has stamp 0. */
export function parseSaved(raw: string | null): Saved | null {
  const m = raw ? /^([01])(?:@(\d+))?$/.exec(raw.trim()) : null;
  return m ? { v: m[1] as '1' | '0', n: m[2] ? Number(m[2]) : 0 } : null;
}

/** Of the two copies, the newer; at the same stamp (two old bare copies) "bought" counts, as before. */
export function newer(a: Saved | null, b: Saved | null): Saved | null {
  if (!a || !b) return a ?? b;
  if (a.n !== b.n) return a.n > b.n ? a : b;
  return a.v === '1' ? a : b;
}

/** Saves the entitlement to both copies. True once at least one copy is on disk, false when neither could be. */
function remember(v: '1' | '0'): Promise<boolean> {
  lastStamp = Math.max(Date.now(), lastStamp + 1);
  const saved = `${v}@${lastStamp}`;
  owed = saved;
  const stamp = lastStamp;
  const file = backupChain.then(async () => {
    try {
      await writeText(BACKUP, saved);
      return true;
    } catch {
      // A backup that says the opposite must not outlive this answer; one that already says the same is kept (C3
      // round 3: a recheck confirming "bought" whose rewrite failed deleted the only good copy).
      // A copy that cannot be read is left alone (round 4): removing it could delete the only paid copy.
      // The same goes for the ".old" copy a stopped swap left in its place, which the launch reads when the main file
      // is not there (Medium 7 of the 1.1.1 read); removeText removes both.
      try {
        const stale = (c: Saved | null) => !!c && c.v !== v && c.n <= stamp;
        const there = parseSaved(await readText(BACKUP));
        if (stale(there) || (!there && stale(parseSaved(await readText(`${BACKUP}.old`))))) await removeText(BACKUP);
      } catch {}
      return false;
    }
  });
  backupChain = file;
  const key = payOwed().then(() => keyWritten === saved);
  return new Promise(resolve => {
    let left = 2;
    const done = (ok: boolean) => {
      if (ok) resolve(true);
      else if (--left === 0) resolve(false);
    };
    void file.then(done);
    void key.then(done, () => done(false));
  });
}

function payOwed(): Promise<void> {
  if (owed !== null && !paying) paying = writeOwed().finally(() => (paying = null));
  return paying ?? Promise.resolve();
}

async function writeOwed() {
  let fails = 0;
  while (owed !== null && fails < 3) {
    const v = owed;
    try {
      await writeSecret(CACHE_KEY, v);
      keyWritten = v;
      if (owed === v) owed = null;
    } catch {
      fails++;
      if (fails < 3) await new Promise(r => setTimeout(r, 250 * fails));
    }
  }
}

/** undefined when the copy could not be read (round 4), so a launch can tell "nothing saved" from "unreadable". */
async function readSaved(read: () => Promise<string | null>): Promise<string | null | undefined> {
  try {
    return await read();
  } catch {
    return undefined;
  }
}
/** Both saved copies were read at launch and neither says "bought" (round 4). Until then a confirmed "not owned"
 *  is written to both copies even when the app was not showing Unlimited: an unreadable old "bought" would otherwise
 *  reopen Unlimited offline after a refund. */
let savedFree = false;

const NO_STORE = "Couldn't reach the App Store. Check your connection and try again.";
const WAITING = 'Waiting for approval. Unlimited opens as soon as the purchase is approved.';

// Rule 43cb: a purchase Apple has taken back (refund, revoked family share) can still be listed or reported, carrying
// the date it was revoked: it never counts as owned.
const live = (p: object) => !(p as { revocationDateIOS?: number | null }).revocationDateIOS;
/** Rule 43cc: Ask to Buy. The request is with the family organiser; nothing unlocks until Apple reports the purchase. */
const isPending = (code: unknown) =>
  !!iap && code != null && (code === iap.ErrorCode.DeferredPayment || code === iap.ErrorCode.Pending);
function waiting() {
  if (state.status !== 'owned') set({ busy: false, error: WAITING });
}

// Rule 43fc (copied from Cratebox's pro.native.ts): an App Store question that never answers counts as "no answer"
// after this long, so Unlimited is never left on "checking" or a button on "busy"; its late answer is dropped (the next
// check asks again). The purchase sheet and Restore's Apple ID sign-in have no limit: the person is answering Apple
// there (a Restore that stays stuck is dropped by its own timer, RESTORE_MS).
export const STORE_MS = 15_000;
function soon<T, F>(p: Promise<T>, fallback: F, ms = STORE_MS): Promise<T | F> {
  return new Promise<T | F>(res => {
    const t = setTimeout(() => res(fallback), ms);
    (t as { unref?: () => void }).unref?.();
    p.then(
      v => {
        clearTimeout(t);
        res(v);
      },
      () => {
        clearTimeout(t);
        res(fallback);
      },
    );
  });
}

/** Asks StoreKit whether this Apple account owns Unlimited. True/false, or null when StoreKit could not answer (or not
 *  in time, 43fc). */
async function owns(): Promise<boolean | null> {
  if (!iap) return null;
  try {
    const owned = await soon(iap.getAvailablePurchases({ onlyIncludeActiveItemsIOS: true }), null);
    if (!owned) return null;
    return owned.some(p => p.productId === SKU && p.purchaseState !== 'pending' && live(p));
  } catch {
    return null;
  }
}

// Rule 40z (as Cratebox): a check that got no answer (no signal, or none in time) is asked again in a minute while the
// app stays open, so a buyer whose first check timed out is not left waiting for the next return to the app.
let retryTimer: ReturnType<typeof setTimeout> | null = null;
function retrySoon() {
  if (retryTimer) return;
  retryTimer = setTimeout(() => {
    retryTimer = null;
    void refresh();
  }, 60_000);
  (retryTimer as { unref?: () => void }).unref?.();
}

export async function refresh() {
  const n = ++checks;
  const seen = changes;
  if (!(await connect())) {
    if (state.status === 'checking') set({ status: 'free' });
    if (iap) retrySoon();
    return;
  }
  const yes = await owns();
  if (yes === null) retrySoon();
  // A purchase or restore since this check began, or a newer check that has already answered: this one is stale.
  if (seen !== changes || n < answered) return;
  if (yes !== null) answered = n;
  if (yes) {
    set({ status: 'owned', busy: false, error: null });
    void remember('1');
  } else if (yes === false && (state.status === 'owned' || !savedFree)) {
    // A refund or revoked family share removes it from the list: only then do we lock again.
    set({ status: 'free' });
    void remember('0').then(ok => {
      if (ok && n === answered) savedFree = true;
    });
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
      if (p.purchaseState === 'pending') return waiting();
      if (!live(p)) return void refresh(); // a revoked purchase reported: ask Apple, never unlock from it
      // Finished only once the unlock is saved on the phone (C3, rule 43bq): a transaction left unfinished is handed
      // over again by StoreKit at the next launch, so a buyer whose two saves both failed is not left without it.
      if (!(await grant())) return;
      try {
        await kit.finishTransaction({ purchase: p, isConsumable: false });
      } catch {}
    });
    kit.purchaseErrorListener(e => {
      if (isPending(e.code)) return waiting();
      set({ busy: false, error: e.code === kit.ErrorCode.UserCancelled ? null : e.message || NO_STORE });
    });
  } catch {
    try {
      bought?.remove();
    } catch {}
    return false;
  }
  listening = true;
  AppState.addEventListener('change', s => {
    if (s !== 'active') return;
    void payOwed();
    void refresh();
    // H4: the price shown is the store's current one, refreshed on every return (also after a failed fetch).
    if (priceAsked) void loadPrice();
    restoreBackOnScreen();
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
        // Rule 43fc: a connection that never answers counts as failed (and is tried again by the next tap or check).
        return listen(kit) && (await soon(kit.initConnection(), false)) !== false;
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
  const [key, main] = await Promise.all([readSaved(() => readSecret(CACHE_KEY)), readSaved(() => readText(BACKUP))]);
  // A backup save stopped part way (the app killed after the old copy was moved aside, before the new one took its
  // place) leaves only "unlimited.txt.old": it is the backup then (Codex 1.1.1 read, Medium 7). Read only when the main
  // file is not there, so an older copy never outranks the one that replaced it.
  const file = main === null ? await readSaved(() => readText(`${BACKUP}.old`)) : main;
  // The newer copy counts (rule 43bq); StoreKit then confirms or takes it back.
  const k = parseSaved(key ?? null);
  const f = parseSaved(file ?? null);
  savedFree = key !== undefined && file !== undefined && k?.v !== '1' && f?.v !== '1';
  lastStamp = Math.max(lastStamp, k?.n ?? 0, f?.n ?? 0);
  if (newer(k, f)?.v === '1') set({ status: 'owned' });
  await refresh();
  await loadPrice();
}

/** Fetches the price each time the paywall opens or the app returns (H4): the storefront or the price can change
 *  while the app is open. A failed one clears the price (round 2): the buy button never carries a price the store
 *  may no longer charge. Round 3: every call starts a new fetch and the buy button is off ('loading') until it
 *  answers; only the newest fetch's answer is used, so an older one (the old storefront) never lands last. */
let priceGen = 0;
let priceAsked = false;
/** A price fetch is out (round 4): buy() refuses until it answers, so a button kept on screen from before cannot buy
 *  at a price the store may no longer charge. */
let refetching = false;
export function loadPrice(): Promise<void> {
  priceAsked = true;
  return fetchPrice(++priceGen);
}

async function fetchPrice(gen: number) {
  const mine = () => gen === priceGen;
  const failed = () => {
    if (mine()) set({ product: 'failed', price: null });
  };
  set({ product: 'loading' });
  refetching = true;
  try {
    if (!(await connect()) || !iap) return failed();
    // Rule 43fc: a price lookup that never answers ends as failed (the retry), never "getting the price" for good.
    const found = ((await soon(iap.fetchProducts({ skus: [SKU], type: 'in-app' }), null)) ?? []) as { id: string; displayPrice: string }[];
    const p = found.find(f => f.id === SKU);
    if (!p) return failed();
    if (mine()) set({ price: p.displayPrice, product: 'ready' });
  } catch {
    failed();
  } finally {
    if (mine()) refetching = false;
  }
}

/** Read fresh (not narrowed by the checks at the top of buy): a fetch may start or fail while connecting. */
const noPrice = () => refetching || (state.product as UnlockState['product']) === 'failed';
export async function buy() {
  // Round 4: no purchase while the price is being fetched again (a button kept from before could still call this).
  if (state.busy || refetching) return;
  // Re-read 4: nor after a fetch that failed (no price is shown, so none can be agreed to): the tap asks for the
  // price again instead, and the next tap buys at the price then on screen.
  if (state.product === 'failed') return loadPrice();
  set({ busy: true, error: null });
  if (!(await connect()) || !iap) {
    set({ busy: false, error: NO_STORE });
    return;
  }
  // Rule 43l: the store may take a while to connect; never open the purchase sheet once the person has left the app.
  if (AppState.currentState !== 'active' || noPrice()) {
    set({ busy: false });
    return;
  }
  try {
    await iap.requestPurchase({ request: { apple: { sku: SKU } }, type: 'in-app' });
  } catch (e) {
    // Usually also reported by purchaseErrorListener; handled here too so a failure is never silent.
    const err = e as { code?: string; message?: string };
    if (isPending(err?.code)) return waiting();
    if (state.status !== 'owned') {
      set({ busy: false, error: err?.code === iap.ErrorCode.UserCancelled ? null : err?.message || NO_STORE });
    }
  }
}

/** Restore: asks Apple to sync this account's purchases, then checks again. */
let restoring: Promise<RestoreResult> | null = null;
// Copied from Cratebox's pro.native.ts (rules 43fc/43fd; Codex 1.1.1 read, Medium 3). Apple's sign-in sheet inside a
// Restore has no time limit (the person is answering it). But a Restore still running this long with the app on screen
// (counted from the tap, or from the app coming back to the front after the sheet) is stuck: the sync or the lookup
// after the sign-in never answered. It is dropped at once, the buttons work again, and a new tap makes a fresh call.
// Anything the dropped one answers later is ignored.
export const RESTORE_MS = 60_000;
let restoreRun = 0;
let restoreClock = 0;
let restoreTimer: ReturnType<typeof setTimeout> | null = null;
let dropRestore: (() => void) | null = null;
function armRestoreTimer() {
  if (restoreTimer) clearTimeout(restoreTimer);
  restoreClock = Date.now();
  restoreTimer = setTimeout(giveUpStuckRestore, RESTORE_MS);
  (restoreTimer as { unref?: () => void }).unref?.();
}
function restoreBackOnScreen() {
  if (restoring) armRestoreTimer();
}
function giveUpStuckRestore() {
  restoreTimer = null;
  // Off screen (Apple's sheet is up, or the app is in the background): the next return to the front starts the clock again.
  if (!restoring || AppState.currentState !== 'active' || Date.now() - restoreClock < RESTORE_MS) return;
  restoreRun++;
  restoring = null;
  dropRestore?.();
  dropRestore = null;
  set({ busy: false });
  retrySoon(); // the purchase is still asked about, so a paid user is not left locked
}

export function restore(): Promise<RestoreResult> {
  // A second tap while the first is still asking Apple gets the same answer, never a false "none found".
  if (restoring) return restoring;
  const run = ++restoreRun;
  const was = isUnlimited();
  const dropped = new Promise<RestoreResult>(res => {
    dropRestore = () => res(found(was));
  });
  const p = Promise.race([doRestore(() => run !== restoreRun, was), dropped]).finally(() => {
    if (restoreRun !== run) return;
    if (restoreTimer) clearTimeout(restoreTimer);
    restoreTimer = null;
    restoring = null;
    dropRestore = null;
  });
  restoring = p;
  armRestoreTimer();
  return p;
}

/** No answer from Apple: "restored" only if Unlimited came on during this Restore (a purchase landed meanwhile).
 *  Unlimited that was already on proves nothing about this Apple account, so it is "couldn't check". */
function found(was: boolean): RestoreResult {
  return isUnlimited() && !was ? 'restored' : 'failed';
}

async function doRestore(dropped: () => boolean, was: boolean): Promise<RestoreResult> {
  set({ busy: true, error: null });
  try {
    if (!(await connect()) || !iap) return 'failed';
    let synced = true;
    try {
      await iap.restorePurchases();
    } catch {
      synced = false;
    }
    if (dropped()) return 'failed'; // given up on while it waited: a newer Restore or check decides
    // Rule 41b/43fd (Codex 1.1.1 read, Medium 4): the lookup is numbered like a check, so only the newest answer changes
    // or saves access. One overtaken while it waited (a purchase, or a newer check that answered, such as a refund's
    // "not owned") is asked again; only an answer nothing has overtaken counts.
    let n = ++checks;
    let seen = changes;
    const stale = () => seen !== changes || n < answered;
    let yes = await owns();
    if (dropped()) return 'failed';
    for (let i = 0; i < 2 && stale(); i++) {
      n = ++checks;
      seen = changes;
      yes = await owns();
      if (dropped()) return 'failed';
    }
    if (yes === null) retrySoon(); // no answer in time: asked again in a minute, so a paid user is not left locked
    if (stale()) return found(was);
    if (yes !== null) answered = n;
    if (yes) {
      void grant();
      return 'restored';
    }
    // Only say "none found" when Apple actually answered. The message and the access agree, as after a check: a
    // refund's "not owned" locks again. It is also saved when a copy that could not be read may still say "bought"
    // (the re-read of the 1.1.1 fixes): showing Free is not enough, or that old copy brings Unlimited back offline.
    if (yes === false && synced) {
      if (state.status === 'owned' || !savedFree) {
        set({ status: 'free' });
        void remember('0').then(ok => {
          if (ok && n === answered) savedFree = true;
        });
      }
      return 'none';
    }
    return found(was);
  } finally {
    if (!dropped()) set({ busy: false });
  }
}

export function clearError() {
  set({ error: null });
}
