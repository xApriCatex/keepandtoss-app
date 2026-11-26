/// <reference types="jest" />
// Codex re-read 3, 2026-11-24, round 4 (C3, H4, N1): purchase copies and the buy button. Each test failed on b2d809c.
const mockKit = {
  owned: false as boolean | 'throw',
  price: '$4.99',
  onPurchase: null as null | ((p: { productId: string }) => Promise<void> | void),
  finished: 0,
  priceFails: false,
  priceGates: [] as (Promise<void> | null)[], // one per fetch, in order; null answers at once
  fetches: 0,
  purchases: 0,
};
const mockSecrets: Record<string, string> = {};
const mockFiles: Record<string, string> = {};
const mockStore = {
  keychainBroken: false,
  backupBroken: false,
  backupGate: null as Promise<void> | null,
  readBroken: false, // the backup cannot be read
  secretReadBroken: false, // the keychain cannot be read
};
const mockApp = { active: [] as ((s: string) => void)[] };

jest.mock('expo-iap', () => ({
  initConnection: async () => true,
  restorePurchases: async () => {},
  getAvailablePurchases: async () => {
    if (mockKit.owned === 'throw') throw new Error('offline');
    return mockKit.owned ? [{ productId: 'app.keepandtoss.unlimited' }] : [];
  },
  fetchProducts: async () => {
    mockKit.fetches++;
    const price = mockKit.price;
    const g = mockKit.priceGates.shift();
    if (g) await g;
    if (mockKit.priceFails) throw new Error('storefront changed');
    return [{ id: 'app.keepandtoss.unlimited', displayPrice: price }];
  },
  requestPurchase: async () => {
    mockKit.purchases++;
  },
  finishTransaction: async () => {
    mockKit.finished++;
  },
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
  readSecret: async (k: string) => {
    if (mockStore.secretReadBroken) throw new Error('keychain locked');
    return mockSecrets[k] ?? null;
  },
  writeSecret: async (k: string, v: string) => {
    if (mockStore.keychainBroken) throw new Error('keychain refused');
    mockSecrets[k] = v;
  },
  readText: async (n: string) => {
    if (mockStore.readBroken) throw new Error('read failed');
    return mockFiles[n] ?? null;
  },
  writeText: async (n: string, t: string) => {
    if (mockStore.backupGate) await mockStore.backupGate;
    if (mockStore.backupBroken) throw new Error('disk full');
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
  Object.assign(mockKit, { owned: false, price: '$4.99', onPurchase: null, finished: 0, priceFails: false, priceGates: [], fetches: 0, purchases: 0 });
  Object.assign(mockStore, { keychainBroken: false, backupBroken: false, backupGate: null, readBroken: false, secretReadBroken: false });
}
const settle = (ms = 30) => new Promise(r => setTimeout(r, ms));

beforeEach(wipe);

function gate(): [Promise<void>, () => void] {
  let open!: () => void;
  const p = new Promise<void>(r => (open = r));
  return [p, open];
}

it('C3: a failed backup rewrite never removes a backup it could not read (it may be the only paid copy)', async () => {
  mockKit.owned = true;
  mockStore.keychainBroken = true; // the keychain copy never saves: the backup is the only paid copy
  const u = load();
  await u.startUnlock();
  await settle();
  expect(mockFiles['unlimited.txt']?.[0]).toBe('1');
  mockStore.backupBroken = true;
  mockStore.readBroken = true;
  await u.refresh();
  await settle();
  expect(mockFiles['unlimited.txt']?.[0]).toBe('1');
  // Reads work again; an offline restart still opens Unlimited.
  Object.assign(mockStore, { backupBroken: false, readBroken: false });
  mockKit.owned = 'throw';
  const again = load();
  await again.startUnlock();
  expect(again.isUnlimited()).toBe(true);
});

it('N1: an old "bought" that could not be read at launch is overwritten once the App Store says not owned', async () => {
  mockSecrets.unlimited = '1@100';
  mockStore.secretReadBroken = true;
  const u = load();
  await u.startUnlock();
  // The keychain write follows on its own; a busy PC can take longer than one short pause.
  for (let i = 0; i < 100 && mockSecrets.unlimited?.[0] !== '0'; i++) await settle();
  expect(u.isUnlimited()).toBe(false);
  expect(mockSecrets.unlimited?.[0]).toBe('0');
  // Next launch offline, with the keychain readable again: still Free.
  mockStore.secretReadBroken = false;
  mockKit.owned = 'throw';
  const again = load();
  await again.startUnlock();
  expect(again.isUnlimited()).toBe(false);
});

it('H4: a buy button kept on screen from before cannot buy while the price is being fetched again', async () => {
  const u = load();
  await u.startUnlock();
  expect(u.useUnlock().product).toBe('ready');
  const [held, open] = gate();
  mockKit.priceGates.push(held);
  const p = u.loadPrice();
  await settle(5);
  await u.buy();
  expect(mockKit.purchases).toBe(0);
  open();
  await p;
  await u.buy();
  expect(mockKit.purchases).toBe(1);
});

// ---- Codex re-read 4; failed on d276be6 ----
it('H4 re-read 4: a buy button kept from before cannot buy after the price fetch failed; the tap asks for the price', async () => {
  const u = load();
  await u.startUnlock();
  mockKit.priceFails = true;
  await u.loadPrice();
  expect(u.useUnlock()).toMatchObject({ product: 'failed', price: null });
  const before = mockKit.fetches;
  mockKit.priceFails = false;
  await u.buy();
  expect(mockKit.purchases).toBe(0);
  expect(mockKit.fetches).toBe(before + 1);
  expect(u.useUnlock()).toMatchObject({ product: 'ready', price: '$4.99' });
  await u.buy();
  expect(mockKit.purchases).toBe(1);
});
