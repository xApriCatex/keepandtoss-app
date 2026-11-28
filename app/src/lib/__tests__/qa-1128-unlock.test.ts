/// <reference types="jest" />
// Codex read of the 1.1.1 update, 2026-11-28 (codex/runs/20261128-071941-kt-1.1.1-update-read.md.last.txt): the
// purchase side, findings 3, 4 and 7. Each test failed on 5d778f8, before its fix.
const never = () => new Promise<never>(() => {});
const mockKit = {
  owned: false as boolean | 'throw',
  connectHangs: false,
  syncHangs: false,
  priceHangs: false,
  /** Gates for the next lookups, in order; each answers what was owned when it was asked (an old answer). */
  lookupGates: [] as (Promise<void> | 'never')[],
  syncs: 0,
  connects: 0,
};
const mockSecrets: Record<string, string> = {};
const mockFiles: Record<string, string> = {};
const mockStore = { secretReadBroken: false };
const mockApp = { active: [] as ((s: string) => void)[] };

jest.mock('expo-iap', () => ({
  initConnection: () => {
    mockKit.connects++;
    return mockKit.connectHangs ? never() : Promise.resolve(true);
  },
  restorePurchases: () => {
    mockKit.syncs++;
    return mockKit.syncHangs ? never() : Promise.resolve();
  },
  getAvailablePurchases: async () => {
    const owned = mockKit.owned;
    const g = mockKit.lookupGates.shift();
    if (g === 'never') return never();
    if (g) await g;
    if (owned === 'throw') throw new Error('offline');
    return owned ? [{ productId: 'app.keepandtoss.unlimited' }] : [];
  },
  fetchProducts: () => (mockKit.priceHangs ? never() : Promise.resolve([{ id: 'app.keepandtoss.unlimited', displayPrice: '$4.99' }])),
  requestPurchase: async () => {},
  finishTransaction: async () => {},
  purchaseUpdatedListener: () => ({ remove() {} }),
  purchaseErrorListener: () => ({ remove() {} }),
  ErrorCode: { UserCancelled: 'user-cancelled' },
}));
jest.mock('react', () => ({
  useSyncExternalStore: (_sub: unknown, get: () => unknown) => get(),
}));
jest.mock('react-native', () => ({
  AppState: {
    currentState: 'active',
    addEventListener: (_: string, f: (s: string) => void) => {
      mockApp.active.push(f);
      return { remove() {} };
    },
  },
}));
jest.mock('../storage', () => ({
  readSecret: async (k: string) => {
    if (mockStore.secretReadBroken) throw new Error('keychain locked');
    return mockSecrets[k] ?? null;
  },
  writeSecret: async (k: string, v: string) => {
    mockSecrets[k] = v;
  },
  readText: async (n: string) => mockFiles[n] ?? null,
  writeText: async (n: string, t: string) => {
    mockFiles[n] = t;
  },
  removeText: async (n: string) => {
    for (const k of [n, `${n}.old`, `${n}.tmp`]) delete mockFiles[k];
  },
}));

type Unlock = typeof import('../unlock.native');
function load(): Unlock {
  mockApp.active.length = 0;
  let m!: Unlock;
  jest.isolateModules(() => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    m = require('../unlock.native');
  });
  return m;
}
beforeEach(() => {
  for (const o of [mockSecrets, mockFiles]) for (const k of Object.keys(o)) delete o[k];
  Object.assign(mockKit, { owned: false, connectHangs: false, syncHangs: false, priceHangs: false, lookupGates: [], syncs: 0, connects: 0 });
  mockStore.secretReadBroken = false;
  jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'] });
});
afterEach(() => jest.useRealTimers());
/** Moves the clock on `s` seconds, a second at a time, letting each answer land. */
async function after(s: number) {
  for (let i = 0; i < s; i++) await jest.advanceTimersByTimeAsync(1_000);
}
function gate(): [Promise<void>, () => void] {
  let open!: () => void;
  const p = new Promise<void>(r => (open = r));
  return [p, open];
}
/** Resolves `p`'s answer into `box` once it lands. */
function watch<T>(p: Promise<T>) {
  const box: { done: boolean; v?: T } = { done: false };
  void p.then(v => Object.assign(box, { done: true, v }));
  return box;
}

it('M3: a StoreKit connection that never answers: launch finishes as free with no price, and Restore works once the store answers', async () => {
  mockKit.connectHangs = true;
  const u = load();
  const start = watch(u.startUnlock());
  await after(40);
  expect(start.done).toBe(true);
  expect(u.getUnlockState()).toMatchObject({ status: 'free', product: 'failed', busy: false });
  mockKit.connectHangs = false;
  mockKit.owned = true;
  const r = watch(u.restore());
  await after(1);
  expect(r).toMatchObject({ done: true, v: 'restored' });
  expect(u.isUnlimited()).toBe(true);
});

it('M3: a lookup and a price fetch that never answer end as "no answer" (not stuck on checking or loading), and the check is asked again in a minute', async () => {
  mockKit.lookupGates = ['never'];
  mockKit.priceHangs = true;
  const u = load();
  const start = watch(u.startUnlock());
  await after(35);
  expect(start.done).toBe(true);
  expect(u.getUnlockState()).toMatchObject({ status: 'free', product: 'failed' });
  // The retry a minute later finds the purchase.
  mockKit.owned = true;
  await after(65);
  expect(u.isUnlimited()).toBe(true);
});

it('M3: a Restore stuck on the App Store is dropped after its time limit; a new tap asks afresh, and the old one answering late changes nothing', async () => {
  const u = load();
  await u.startUnlock();
  mockKit.syncHangs = true;
  const first = watch(u.restore());
  await after(1);
  expect(u.getUnlockState().busy).toBe(true);
  await after(61);
  expect(first).toMatchObject({ done: true, v: 'failed' });
  expect(u.getUnlockState().busy).toBe(false);
  // A new tap is a fresh call, answered "none" by Apple.
  mockKit.syncHangs = false;
  const second = watch(u.restore());
  await after(1);
  expect(mockKit.syncs).toBe(2);
  expect(second).toMatchObject({ done: true, v: 'none' });
  expect(u.isUnlimited()).toBe(false);
});

it('M4: an older Restore "owned" landing after a newer check said "not owned" (a refund) never unlocks or saves Unlimited', async () => {
  mockKit.owned = true;
  const u = load();
  await u.startUnlock();
  await after(1);
  expect(u.isUnlimited()).toBe(true);
  // Restore's lookup is asked while it is still owned, and held.
  const [held, release] = gate();
  mockKit.lookupGates = [held];
  const r = watch(u.restore());
  await after(1);
  // Refunded; a newer check (the app coming back) answers first.
  mockKit.owned = false;
  await u.refresh();
  await after(1);
  expect(u.isUnlimited()).toBe(false);
  release();
  await after(2);
  expect(r.done).toBe(true);
  expect(r.v).not.toBe('restored');
  expect(u.isUnlimited()).toBe(false);
  expect(mockSecrets.unlimited?.[0]).toBe('0');
  expect(mockFiles['unlimited.txt']?.[0]).toBe('0');
});

it('M7: a backup swap stopped part way leaves only unlimited.txt.old; with the keychain locked and no signal, the buyer still opens Unlimited', async () => {
  mockFiles['unlimited.txt.old'] = `1@${Date.now()}`;
  mockStore.secretReadBroken = true;
  mockKit.owned = 'throw';
  const u = load();
  const start = watch(u.startUnlock());
  await after(1);
  expect(start.done).toBe(true);
  expect(u.isUnlimited()).toBe(true);
});

it('M7: the .old copy never outranks a main backup that is there', async () => {
  mockFiles['unlimited.txt'] = `0@${Date.now()}`;
  mockFiles['unlimited.txt.old'] = `1@${Date.now() + 5}`;
  mockStore.secretReadBroken = true;
  mockKit.owned = 'throw';
  const u = load();
  await u.startUnlock();
  expect(u.isUnlimited()).toBe(false);
});

it('Re-read: a Restore that finds no purchase also saves "not owned" over a paid copy the keychain could not read at launch', async () => {
  mockSecrets.unlimited = `1@${Date.now() - 1000}`; // the old paid record of a refunded purchase
  mockStore.secretReadBroken = true;
  mockKit.owned = 'throw'; // offline
  const u = load();
  await u.startUnlock();
  expect(u.isUnlimited()).toBe(false);
  // Back online; Restore before the minute's retry: Apple says none.
  mockKit.owned = false;
  const r = watch(u.restore());
  await after(1);
  expect(r).toMatchObject({ done: true, v: 'none' });
  expect(mockSecrets.unlimited[0]).toBe('0');
  // Opened again offline with the keychain readable: still free.
  mockStore.secretReadBroken = false;
  mockKit.owned = 'throw';
  const again = load();
  await again.startUnlock();
  expect(again.isUnlimited()).toBe(false);
});
