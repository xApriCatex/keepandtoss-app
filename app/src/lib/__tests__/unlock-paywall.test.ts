/// <reference types="jest" />
// What the paywall shows when the App Store is slow, empty or says no (B3, 2026-11-16: mutation testing found no test
// watching these). App Review's most common in-app purchase rejection is a product that loads in TestFlight but not
// for the reviewer: the screen must then say "failed" (with Try again), never spin forever or show no price.
const SKU = 'app.keepandtoss.unlimited';
const mockKit = {
  connect: true as boolean,
  products: [{ id: SKU, displayPrice: '£4.99' }] as { id: string; displayPrice: string }[] | null | 'throw',
  fetches: 0,
  buyThrows: null as null | 'nothing' | { code?: string; message?: string },
  buyRequest: null as unknown,
  finished: [] as unknown[],
  restoreThrows: false,
  owned: false,
  onPurchase: null as null | ((p: { productId: string }) => Promise<void>),
  onError: null as null | ((e: { code?: string; message?: string }) => void),
};
jest.mock('expo-iap', () => ({
  initConnection: async () => mockKit.connect,
  fetchProducts: async () => {
    mockKit.fetches++;
    if (mockKit.products === 'throw') throw new Error('StoreKit busy');
    return mockKit.products;
  },
  requestPurchase: async (r: unknown) => {
    mockKit.buyRequest = r;
    if (mockKit.buyThrows === 'nothing') throw undefined; // a rejection carrying no value at all
    if (mockKit.buyThrows) throw mockKit.buyThrows;
  },
  restorePurchases: async () => {
    if (mockKit.restoreThrows) throw new Error('no');
  },
  getAvailablePurchases: async (opts: { onlyIncludeActiveItemsIOS?: boolean }) =>
    mockKit.owned && opts?.onlyIncludeActiveItemsIOS === true ? [{ productId: SKU }] : [],
  finishTransaction: async (a: unknown) => {
    mockKit.finished.push(a);
  },
  purchaseUpdatedListener: (f: (p: { productId: string }) => Promise<void>) => {
    mockKit.onPurchase = f;
    return { remove() {} };
  },
  purchaseErrorListener: (f: (e: { code?: string; message?: string }) => void) => {
    mockKit.onError = f;
    return { remove() {} };
  },
  ErrorCode: { UserCancelled: 'user-cancelled' },
}));
// The screen reads the state through React's store hook; here the hook just reads it, so tests see what the screen sees.
const mockHook = { sub: null as null | ((l: () => void) => () => void) };
jest.mock('react', () => ({
  useSyncExternalStore: (sub: (l: () => void) => () => void, get: () => unknown, server: () => unknown) => {
    mockHook.sub = sub;
    expect(server()).toBe(get());
    return get();
  },
}));
jest.mock('react-native', () => ({ AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) } }));
// The keychain is a real little store here, so a test can see the cached "owned" note change.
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
    { connect: true, products: [{ id: SKU, displayPrice: '£4.99' }], fetches: 0, buyThrows: null, buyRequest: null },
    { finished: [], restoreThrows: false, owned: false, onPurchase: null, onError: null },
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
const view = (u: Unlock) => u.useUnlock();
const NO_STORE = "Couldn't reach the App Store. Check your connection and try again.";

it('a fresh start shows "checking" and "loading", not free or a price', () => {
  const u = load();
  expect(view(u)).toMatchObject({ status: 'checking', price: null, product: 'loading', busy: false, error: null });
  expect(view(u).unlimited).toBe(false);
});

it('the screen is told about every change until it stops listening', async () => {
  const u = load();
  view(u);
  let calls = 0;
  const stop = mockHook.sub!(() => calls++);
  await u.loadPrice();
  const seen = calls;
  expect(seen).toBeGreaterThan(0);
  stop();
  await u.buy();
  expect(calls).toBe(seen);
});

it('the price shows when the App Store answers; overlapping loads share one fetch (a later open fetches again, H4)', async () => {
  const u = load();
  await Promise.all([u.loadPrice(), u.loadPrice()]);
  expect(view(u)).toMatchObject({ price: '£4.99', product: 'ready' });
  expect(mockKit.fetches).toBe(1);
});

it.each([
  ['offline', { connect: false }],
  ['an empty product list (the reviewer case)', { products: [] }],
  ['no list at all', { products: null }],
  ['another product only', { products: [{ id: 'other', displayPrice: '£1' }] }],
  ['StoreKit throws', { products: 'throw' as const }],
])('the paywall says failed, with no price, when %s', async (_, setup) => {
  const u = load(setup);
  await u.loadPrice();
  expect(view(u)).toMatchObject({ price: null, product: 'failed' });
});

it('Try again after a failed load gets the price once the App Store answers', async () => {
  const u = load({ products: [] });
  await u.loadPrice();
  mockKit.products = [{ id: SKU, displayPrice: '£4.99' }];
  const p = u.loadPrice();
  expect(view(u).product).toBe('loading');
  await p;
  expect(view(u)).toMatchObject({ price: '£4.99', product: 'ready' });
});

it('buying asks for this product as a one-time purchase', async () => {
  const u = load();
  await u.buy();
  expect(mockKit.buyRequest).toEqual({ request: { apple: { sku: SKU } }, type: 'in-app' });
  expect(view(u).busy).toBe(true); // waits for the App Store's answer
});

it.each([
  ['offline', { connect: false }, NO_STORE],
  ['cancelled', { buyThrows: { code: 'user-cancelled', message: 'x' } }, null],
  ['refused with a reason', { buyThrows: { code: 'e', message: 'Payment declined' } }, 'Payment declined'],
  ['refused with no reason', { buyThrows: { code: 'e' } }, NO_STORE],
  ['rejected with no value at all', { buyThrows: 'nothing' as const }, NO_STORE],
])('a purchase that does not go through (%s) frees the button and shows the right message', async (_, setup, msg) => {
  const u = load(setup);
  await u.buy();
  expect(view(u)).toMatchObject({ busy: false, error: msg });
  expect(u.isUnlimited()).toBe(false);
});

it('the App Store\'s error event frees the button: cancel says nothing, other errors say why', async () => {
  const u = load();
  await u.buy();
  mockKit.onError!({ code: 'user-cancelled', message: 'x' });
  expect(view(u)).toMatchObject({ busy: false, error: null });
  await u.buy();
  mockKit.onError!({ code: 'e', message: 'Not allowed' });
  expect(view(u)).toMatchObject({ busy: false, error: 'Not allowed' });
  u.clearError();
  expect(view(u).error).toBeNull();
  mockKit.onError!({ code: 'e' });
  expect(view(u).error).toBe(NO_STORE);
});

it('a finished purchase unlocks, frees the button and is closed with Apple as non-consumable', async () => {
  const u = load();
  await u.buy();
  await mockKit.onPurchase!({ productId: SKU });
  expect(view(u)).toMatchObject({ status: 'owned', busy: false, error: null, unlimited: true });
  expect(u.isUnlimited()).toBe(true);
  expect(mockKit.finished).toEqual([{ purchase: { productId: SKU }, isConsumable: false }]);
});

it('Restore shows busy while asking and frees the button after, whatever the answer', async () => {
  const u = load({ owned: true });
  const p = u.restore();
  expect(view(u)).toMatchObject({ busy: true, error: null });
  expect(await p).toBe('restored');
  expect(view(u).busy).toBe(false);

  const v = load({ restoreThrows: true });
  expect(await v.restore()).toBe('failed'); // Apple did not sync: never "none found"
  expect(view(v).busy).toBe(false);

  const w = load({ connect: false });
  expect(await w.restore()).toBe('failed');
  expect(view(w).busy).toBe(false);
});

it('only active purchases count (a refunded one is not listed as owned)', async () => {
  const u = load({ owned: true });
  await u.refresh();
  expect(u.isUnlimited()).toBe(true);
  expect([...mockSecrets.values()].map(v => v.split('@')[0])).toEqual(['1']);
  // Apple refunds it: the next check finds it gone, locks again and clears the cached note.
  mockKit.owned = false;
  await u.refresh();
  expect(u.isUnlimited()).toBe(false);
  expect(view(u).status).toBe('free');
  expect([...mockSecrets.values()].map(v => v.split('@')[0])).toEqual(['0']);
});

it('a refunded purchase stays locked after a restart (the cached note does not reopen it)', async () => {
  const u = load({ owned: true });
  await u.refresh();
  mockKit.owned = false;
  await u.refresh();
  const saved = new Map(mockSecrets);
  const again = load({ owned: false });
  for (const [k, v] of saved) mockSecrets.set(k, v);
  await again.startUnlock();
  expect(again.isUnlimited()).toBe(false);
});
