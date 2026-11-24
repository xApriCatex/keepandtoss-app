/// <reference types="jest" />
// Codex re-read 2026-11-24, round 3 (C3, H4, N1): purchase copies and the price. Each test failed on 5c28054.
const SKU = 'app.keepandtoss.unlimited';
const mockKit = {
  owned: false as boolean | 'throw',
  price: '$4.99',
  onPurchase: null as null | ((p: { productId: string }) => Promise<void> | void),
  finished: 0,
  priceFails: false,
  priceGates: [] as (Promise<void> | null)[], // one per fetch, in order; null answers at once
  fetches: 0,
};
const mockSecrets: Record<string, string> = {};
const mockFiles: Record<string, string> = {};
const mockStore = { keychainBroken: false, backupBroken: false, backupGate: null as Promise<void> | null };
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
  requestPurchase: async () => {},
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
  readSecret: async (k: string) => mockSecrets[k] ?? null,
  writeSecret: async (k: string, v: string) => {
    if (mockStore.keychainBroken) throw new Error('keychain refused');
    mockSecrets[k] = v;
  },
  readText: async (n: string) => mockFiles[n] ?? null,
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
  Object.assign(mockKit, { owned: false, price: '$4.99', onPurchase: null, finished: 0, priceFails: false, priceGates: [], fetches: 0 });
  Object.assign(mockStore, { keychainBroken: false, backupBroken: false, backupGate: null });
}
const settle = (ms = 30) => new Promise(r => setTimeout(r, ms));

beforeEach(wipe);

function gate(): [Promise<void>, () => void] {
  let open!: () => void;
  const p = new Promise<void>(r => (open = r));
  return [p, open];
}

it('C3: a recheck that confirms Unlimited but cannot rewrite the backup keeps the good backup', async () => {
  mockKit.owned = true;
  const u = load();
  await u.startUnlock();
  await settle();
  expect(mockFiles['unlimited.txt']?.[0]).toBe('1');
  mockStore.backupBroken = true;
  await u.refresh();
  await settle();
  expect(mockFiles['unlimited.txt']?.[0]).toBe('1');
  // The keychain copy is lost too; an offline restart still opens Unlimited from the backup.
  delete mockSecrets.unlimited;
  mockStore.backupBroken = false;
  mockKit.owned = 'throw';
  const again = load();
  await again.startUnlock();
  expect(again.isUnlimited()).toBe(true);
});

it('N1: an older backup write that finishes late never removes the newer "not bought"', async () => {
  mockKit.owned = true;
  const u = load();
  await u.startUnlock();
  await settle();
  // A recheck writes "bought" (held), then a refund writes "not bought".
  const [held, open] = gate();
  mockStore.backupGate = held;
  const first = u.refresh();
  await settle(5);
  mockStore.backupGate = null;
  mockKit.owned = false;
  const second = u.refresh();
  await settle(5);
  open();
  await Promise.all([first, second]);
  await settle();
  expect(u.isUnlimited()).toBe(false);
  expect(mockFiles['unlimited.txt']?.[0]).toBe('0');
});

it('H4: while a new price is being fetched the old price and its buy button are not offered', async () => {
  const u = load();
  await u.startUnlock();
  expect(u.useUnlock()).toMatchObject({ price: '$4.99', product: 'ready' });
  const [held, open] = gate();
  mockKit.priceGates.push(held);
  const p = u.loadPrice();
  await settle(5);
  expect(u.useUnlock().product).toBe('loading');
  open();
  await p;
  expect(u.useUnlock()).toMatchObject({ price: '$4.99', product: 'ready' });
});

it('H4: an older fetch (the old storefront) that answers last never replaces the newer price', async () => {
  const u = load();
  await u.startUnlock();
  const [held, open] = gate();
  mockKit.priceGates.push(held, null);
  mockKit.price = '$4.99';
  const old = u.loadPrice();
  await settle(5);
  mockKit.price = '£3.99'; // the storefront changed; a return to the app asks again
  for (const f of mockApp.active) f('active');
  await settle(30);
  expect(u.useUnlock()).toMatchObject({ price: '£3.99', product: 'ready' });
  open();
  await old;
  await settle();
  expect(u.useUnlock()).toMatchObject({ price: '£3.99', product: 'ready' });
});
