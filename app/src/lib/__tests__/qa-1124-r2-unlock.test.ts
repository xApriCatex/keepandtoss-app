/// <reference types="jest" />
// Codex re-read 2026-11-24 (round 2), purchase cache and price: each test failed before its fix (rule 43bq).
const SKU = 'app.keepandtoss.unlimited';
const mockKit = {
  owned: false as boolean | 'throw',
  price: '$4.99',
  onPurchase: null as null | ((p: { productId: string }) => Promise<void> | void),
  finished: 0,
  priceFails: false,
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
    if (mockKit.priceFails) throw new Error('storefront changed');
    return [{ id: 'app.keepandtoss.unlimited', displayPrice: mockKit.price }];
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
  Object.assign(mockKit, { owned: false, price: '$4.99', onPurchase: null, finished: 0, priceFails: false });
  Object.assign(mockStore, { keychainBroken: false, backupBroken: false, backupGate: null });
}
const settle = (ms = 30) => new Promise(r => setTimeout(r, ms));

beforeEach(wipe);

it('a confirmed refund whose backup write failed stays Free after an offline restart', async () => {
  mockKit.owned = true;
  const u = load();
  await u.startUnlock();
  await settle();
  expect(u.isUnlimited()).toBe(true);
  expect(mockFiles['unlimited.txt']?.[0]).toBe('1');
  // Refund: StoreKit says not owned; only the backup file refuses the write.
  mockStore.backupBroken = true;
  mockKit.owned = false;
  await u.refresh();
  await settle();
  expect(u.isUnlimited()).toBe(false);
  expect(mockSecrets.unlimited?.[0]).toBe('0');
  // Offline restart: the stale backup must not reopen Unlimited.
  mockStore.backupBroken = false;
  mockKit.owned = 'throw';
  const again = load();
  await again.startUnlock();
  expect(again.isUnlimited()).toBe(false);
});

it('an old stamped "bought" backup loses to a newer "not bought" in the keychain, and the reverse', () => {
  const u = load();
  expect(u.newer(u.parseSaved('0@20'), u.parseSaved('1@10'))?.v).toBe('0');
  expect(u.newer(u.parseSaved('0@10'), u.parseSaved('1@20'))?.v).toBe('1');
  // Copies from builds before the stamp: either "bought" still counts, as before.
  expect(u.newer(u.parseSaved('0'), u.parseSaved('1'))?.v).toBe('1');
  expect(u.newer(u.parseSaved(null), u.parseSaved('1@5'))?.v).toBe('1');
  expect(u.parseSaved('junk')).toBeNull();
});

it('a purchase is finished only after a copy of the unlock is saved', async () => {
  const u = load();
  await u.startUnlock();
  mockStore.keychainBroken = true;
  let open!: () => void;
  mockStore.backupGate = new Promise<void>(r => (open = r));
  const handled = Promise.resolve(mockKit.onPurchase!({ productId: SKU }));
  await settle(900); // every keychain try has failed; the backup write is still pending
  expect(u.isUnlimited()).toBe(true);
  expect(mockKit.finished).toBe(0);
  open();
  mockStore.backupGate = null;
  await handled;
  expect(mockFiles['unlimited.txt']?.[0]).toBe('1');
  expect(mockKit.finished).toBe(1);
});

it('a purchase neither copy could save is left unfinished, so StoreKit hands it over again', async () => {
  const u = load();
  await u.startUnlock();
  mockStore.keychainBroken = true;
  mockStore.backupBroken = true;
  await mockKit.onPurchase!({ productId: SKU });
  expect(mockKit.finished).toBe(0);
});

it('H4: a rejected price fetch clears the price, and a return to the app fetches it again', async () => {
  const u = load();
  await u.startUnlock();
  expect(u.useUnlock()).toMatchObject({ price: '$4.99', product: 'ready' });
  mockKit.priceFails = true;
  await u.loadPrice();
  expect(u.useUnlock()).toMatchObject({ price: null, product: 'failed' });
  mockKit.priceFails = false;
  mockKit.price = '£3.99';
  for (const f of mockApp.active) f('active');
  await settle(50);
  expect(u.useUnlock()).toMatchObject({ price: '£3.99', product: 'ready' });
});
