/// <reference types="jest" />
// Tests for the changes to unlock.native.ts that the mutation run (Stryker, 2026-11-16) showed no test would notice.
// Each one is a real way the purchase could misbehave for a buyer: another product counted as Unlimited, a screen
// stuck on "checking", a second Restore answered from an old result, the App Store asked again and again.
const SKU = 'app.keepandtoss.unlimited';
const mockKit = {
  connect: true as boolean | 'throw',
  inits: 0,
  checks: 0,
  restores: 0,
  ownedIds: [] as string[],
  checkThrows: false,
  restoreGate: null as null | Promise<void>,
  buyThrows: null as null | 'after-purchase' | { code?: string; message?: string },
  purchaseListeners: 0,
  onPurchase: null as null | ((p: { productId: string }) => Promise<void>),
  onAppState: null as null | ((s: string) => void),
  /** The store module takes the purchase listener but refuses the next one (its native half is missing). */
  errorListenerThrows: false,
};
jest.mock('expo-iap', () => ({
  initConnection: async () => {
    mockKit.inits++;
    if (mockKit.connect === 'throw') throw new Error('no StoreKit');
    return mockKit.connect;
  },
  fetchProducts: async () => [{ id: SKU, displayPrice: '£4.99' }],
  requestPurchase: async () => {
    if (mockKit.buyThrows === 'after-purchase') {
      await mockKit.onPurchase!({ productId: SKU }); // Apple's purchase event lands first
      throw { code: 'unknown', message: 'Sheet closed' };
    }
    if (mockKit.buyThrows) throw mockKit.buyThrows;
  },
  restorePurchases: async () => {
    mockKit.restores++;
    if (mockKit.restoreGate) await mockKit.restoreGate;
  },
  getAvailablePurchases: async () => {
    mockKit.checks++;
    if (mockKit.checkThrows) throw new Error('StoreKit busy');
    return mockKit.ownedIds.map(productId => ({ productId }));
  },
  finishTransaction: async () => {},
  purchaseUpdatedListener: (f: (p: { productId: string }) => Promise<void>) => {
    mockKit.purchaseListeners++;
    mockKit.onPurchase = f;
    return { remove: () => void mockKit.purchaseListeners-- };
  },
  purchaseErrorListener: () => {
    if (mockKit.errorListenerThrows) throw new Error('native module missing');
    return { remove() {} };
  },
  ErrorCode: { UserCancelled: 'user-cancelled' },
}));
jest.mock('react', () => ({ useSyncExternalStore: (_s: unknown, get: () => unknown) => get() }));
jest.mock('react-native', () => ({
  AppState: {
    currentState: 'active',
    addEventListener: (_e: string, f: (s: string) => void) => {
      mockKit.onAppState = f;
      return { remove() {} };
    },
  },
}));
const mockSecrets = new Map<string, string>();
jest.mock('../storage', () => ({
  readSecret: async (k: string) => mockSecrets.get(k) ?? null,
  writeSecret: async (k: string, v: string) => {
    mockSecrets.set(k, v);
  },
}));

type Unlock = typeof import('../unlock.native');
function load(setup: Partial<typeof mockKit> = {}): Unlock {
  Object.assign(
    mockKit,
    { connect: true, inits: 0, checks: 0, restores: 0, ownedIds: [], checkThrows: false, restoreGate: null },
    { buyThrows: null, purchaseListeners: 0, onPurchase: null, onAppState: null, errorListenerThrows: false },
    setup,
  );
  mockSecrets.clear();
  let m!: Unlock;
  jest.isolateModules(() => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    m = require('../unlock.native');
  });
  return m;
}
const tick = () => new Promise(r => setTimeout(r, 0));

it('owning a different product of the same Apple account does not unlock Unlimited', async () => {
  const u = load({ ownedIds: ['app.keepandtoss.tip', 'com.other.app'] });
  await u.startUnlock();
  expect(u.isUnlimited()).toBe(false);
  expect(u.useUnlock().status).toBe('free');
  expect(await u.restore()).toBe('none');
  expect(u.isUnlimited()).toBe(false);
});

it('no App Store at launch: the screen leaves "checking" for "free" instead of spinning', async () => {
  for (const connect of [false, 'throw'] as const) {
    const u = load({ connect });
    await u.startUnlock();
    expect(u.useUnlock().status).toBe('free');
  }
});

it('the App Store connects but cannot say what is owned: "free", not stuck on "checking"', async () => {
  const u = load({ checkThrows: true });
  await u.startUnlock();
  expect(u.useUnlock().status).toBe('free');
  expect(await u.restore()).toBe('failed'); // never a false "none found"
});

it('one App Store connection is shared by the launch check, the price, buying and restoring', async () => {
  const u = load();
  await u.startUnlock();
  const checks = mockKit.checks;
  const price = u.useUnlock().price;
  await u.startUnlock(); // a second launch call does nothing: no second ownership check
  expect(mockKit.checks).toBe(checks);
  expect(u.useUnlock().price).toBe(price);
  await u.buy();
  await u.restore();
  expect(mockKit.inits).toBe(1);
  expect(mockKit.purchaseListeners).toBe(1);
});

// Rule 42w: a store that takes the purchase listener but refuses the next one leaves nothing half set up: the screen
// says "no store" (never stuck, never a connection broken for good), and a later try that works has one listener.
it('42w: a store that refuses its listeners half-way counts as no store, and a retry does not pile up listeners', async () => {
  const u = load({ errorListenerThrows: true });
  await u.startUnlock();
  expect(u.useUnlock()).toMatchObject({ status: 'free', product: 'failed' });
  expect(mockKit.inits).toBe(0);
  expect(mockKit.purchaseListeners).toBe(0);
  mockKit.errorListenerThrows = false;
  mockKit.ownedIds = [SKU];
  expect(await u.restore()).toBe('restored');
  expect(mockKit.purchaseListeners).toBe(1);
});

it('a failed connection is tried again on the next tap, without a second purchase listener', async () => {
  const u = load({ connect: false });
  await u.startUnlock();
  expect(mockKit.inits).toBeGreaterThanOrEqual(1);
  const before = mockKit.inits;
  mockKit.connect = true;
  await u.buy();
  expect(mockKit.inits).toBe(before + 1);
  expect(mockKit.purchaseListeners).toBe(1); // one purchase = one unlock, one finishTransaction
});

it('the app checks ownership again when it comes back to the front, and only then', async () => {
  const u = load();
  await u.startUnlock();
  const n = mockKit.checks;
  mockKit.onAppState!('background');
  mockKit.onAppState!('inactive');
  await tick();
  expect(mockKit.checks).toBe(n);
  mockKit.ownedIds = [SKU]; // bought on another device meanwhile
  mockKit.onAppState!('active');
  await tick();
  await tick();
  expect(mockKit.checks).toBe(n + 1);
  expect(u.isUnlimited()).toBe(true);
});

it('Restore tapped twice while waiting gets one answer; tapped again later asks Apple again', async () => {
  let open!: () => void;
  const u = load({ restoreGate: new Promise<void>(r => (open = r)) });
  await u.startUnlock();
  const a = u.restore();
  const b = u.restore();
  expect(b).toBe(a);
  open();
  expect(await a).toBe('none');
  expect(mockKit.restores).toBe(1);
  mockKit.restoreGate = null;
  mockKit.ownedIds = [SKU]; // the purchase reached this account since
  expect(await u.restore()).toBe('restored');
  expect(mockKit.restores).toBe(2);
});

it('a purchase that already went through is not shown as failed when the sheet then reports an error', async () => {
  const u = load({ buyThrows: 'after-purchase' });
  await u.startUnlock();
  await u.buy();
  expect(u.useUnlock()).toMatchObject({ status: 'owned', error: null, busy: false });
});
