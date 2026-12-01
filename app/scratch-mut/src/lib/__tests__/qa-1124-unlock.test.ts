/// <reference types="jest" />
// Codex QA sweep 2026-11-24, purchase findings C3 and H4: each test failed before its fix.
const SKU = 'app.keepandtoss.unlimited';
const mockKit = {
  owned: false as boolean | 'throw',
  price: '$4.99',
  onPurchase: null as null | ((p: { productId: string }) => Promise<void> | void),
};
const mockSecrets: Record<string, string> = {};
const mockFiles: Record<string, string> = {};
const mockStore = { keychainBroken: false };
const mockApp = { active: [] as ((s: string) => void)[] };

jest.mock('expo-iap', () => ({
  initConnection: async () => true,
  restorePurchases: async () => {},
  getAvailablePurchases: async () => {
    if (mockKit.owned === 'throw') throw new Error('offline');
    return mockKit.owned ? [{ productId: 'app.keepandtoss.unlimited' }] : [];
  },
  fetchProducts: async () => [{ id: 'app.keepandtoss.unlimited', displayPrice: mockKit.price }],
  requestPurchase: async () => {},
  finishTransaction: async () => {},
  purchaseUpdatedListener: (f: (p: { productId: string }) => void) => {
    mockKit.onPurchase = f;
    return { remove() {} };
  },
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
  readSecret: async (k: string) => mockSecrets[k] ?? null,
  writeSecret: async (k: string, v: string) => {
    if (mockStore.keychainBroken) throw new Error('keychain refused');
    mockSecrets[k] = v;
  },
  readText: async (n: string) => mockFiles[n] ?? null,
  writeText: async (n: string, t: string) => {
    mockFiles[n] = t;
  },
  removeText: async (n: string) => {
    delete mockFiles[n];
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
function wipe() {
  for (const o of [mockSecrets, mockFiles]) for (const k of Object.keys(o)) delete o[k];
  Object.assign(mockKit, { owned: false, price: '$4.99', onPurchase: null });
  mockStore.keychainBroken = false;
}
const settle = (ms = 30) => new Promise(r => setTimeout(r, ms));

describe('C3: a purchase whose keychain write failed stays Unlimited', () => {
  beforeEach(wipe);

  it('across an offline restart', async () => {
    const u = load();
    await u.startUnlock();
    expect(u.isUnlimited()).toBe(false);
    mockStore.keychainBroken = true;
    await mockKit.onPurchase!({ productId: SKU });
    await settle(1500); // every retry of the keychain write fails
    expect(u.isUnlimited()).toBe(true);
    // Restart with the keychain still refusing and StoreKit unable to answer.
    mockKit.owned = 'throw';
    const again = load();
    await again.startUnlock();
    expect(again.isUnlimited()).toBe(true);
  });

  it('the keychain write is retried when the app comes back, once the keychain works', async () => {
    const u = load();
    await u.startUnlock();
    mockStore.keychainBroken = true;
    await mockKit.onPurchase!({ productId: SKU });
    await settle(1500);
    expect(mockSecrets.unlimited).toBeUndefined();
    mockStore.keychainBroken = false;
    mockKit.owned = 'throw';
    for (const f of mockApp.active) f('active');
    await settle(100);
    expect(mockSecrets.unlimited?.split('@')[0]).toBe('1');
  });

  it('a failed keychain write never throws out of the purchase listener', async () => {
    const u = load();
    await u.startUnlock();
    mockStore.keychainBroken = true;
    await expect(Promise.resolve(mockKit.onPurchase!({ productId: SKU }))).resolves.toBeUndefined();
    await settle(1500);
  });
});

it('H4: reopening the paywall shows the store’s current price, not the first one loaded', async () => {
  wipe();
  const u = load();
  await u.startUnlock();
  expect(u.useUnlock().price).toBe('$4.99');
  mockKit.price = '£3.99'; // storefront changed while the app was in the background
  await u.loadPrice(); // the paywall opens again
  expect(u.useUnlock()).toMatchObject({ price: '£3.99', product: 'ready' });
  // A return to the app refreshes it too.
  mockKit.price = '€4.49';
  for (const f of mockApp.active) f('active');
  await settle(50);
  expect(u.useUnlock().price).toBe('€4.49');
});
