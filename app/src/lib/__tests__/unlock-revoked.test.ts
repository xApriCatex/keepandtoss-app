/// <reference types="jest" />
// Rules 43cb/43cc: a purchase Apple has taken back (it carries a revocation date) never counts as owned, in the list
// of purchases and in the live listener alike; an Ask to Buy request still waiting for the family organiser never
// unlocks and is shown as waiting, not as a raw store error.
type P = { productId: string; purchaseState?: string; revocationDateIOS?: number | null };
const mockKit = {
  list: [] as P[],
  onPurchase: null as null | ((p: P) => Promise<void>),
  onError: null as null | ((e: { code: string; message?: string }) => void),
  buyThrows: null as null | { code: string; message: string },
  finished: 0,
};
const SKU = 'app.keepandtoss.unlimited';

jest.mock('expo-iap', () => ({
  initConnection: async () => true,
  restorePurchases: async () => {},
  getAvailablePurchases: async () => mockKit.list,
  fetchProducts: async () => [{ id: 'app.keepandtoss.unlimited', displayPrice: '$4.99' }],
  requestPurchase: async () => {
    if (mockKit.buyThrows) throw mockKit.buyThrows;
  },
  finishTransaction: async () => {
    mockKit.finished++;
  },
  purchaseUpdatedListener: (f: (p: P) => Promise<void>) => {
    mockKit.onPurchase = f;
    return { remove() {} };
  },
  purchaseErrorListener: (f: (e: { code: string }) => void) => {
    mockKit.onError = f;
    return { remove() {} };
  },
  ErrorCode: { UserCancelled: 'user-cancelled', DeferredPayment: 'deferred-payment', Pending: 'pending' },
}));
jest.mock('react-native', () => ({
  AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) },
}));
jest.mock('../storage', () => ({
  readSecret: async () => null,
  writeSecret: async () => {},
  readText: async () => null,
  writeText: async () => {},
  removeText: async () => {},
}));

type Unlock = typeof import('../unlock.native');
function load(list: P[]): Unlock {
  Object.assign(mockKit, { list, onPurchase: null, onError: null, buyThrows: null, finished: 0 });
  let m!: Unlock;
  jest.isolateModules(() => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    m = require('../unlock.native');
  });
  return m;
}

it('a refunded purchase still listed with its revocation date does not unlock, nor does Restore', async () => {
  const u = load([{ productId: SKU, purchaseState: 'purchased', revocationDateIOS: 1_700_000_000_000 }]);
  await u.startUnlock();
  expect(u.isUnlimited()).toBe(false);
  expect(await u.restore()).toBe('none');
  expect(u.isUnlimited()).toBe(false);
});

it('a pending purchase in the list does not unlock', async () => {
  const u = load([{ productId: SKU, purchaseState: 'pending' }]);
  await u.startUnlock();
  expect(u.isUnlimited()).toBe(false);
});

it('the live listener never unlocks from a revoked purchase, and leaves it unfinished', async () => {
  const u = load([]);
  await u.startUnlock();
  await mockKit.onPurchase!({ productId: SKU, purchaseState: 'purchased', revocationDateIOS: 1_700_000_000_000 });
  await new Promise(r => setImmediate(r));
  expect(u.isUnlimited()).toBe(false);
  expect(mockKit.finished).toBe(0);
});

it('Ask to Buy: a pending update does not unlock, and says it is waiting for approval', async () => {
  const u = load([]);
  await u.startUnlock();
  await mockKit.onPurchase!({ productId: SKU, purchaseState: 'pending' });
  expect(u.isUnlimited()).toBe(false);
  expect(mockKit.finished).toBe(0);
  expect(u.getUnlockState().busy).toBe(false);
  expect(u.getUnlockState().error).toMatch(/approv/i);
});

it('Ask to Buy reported as a deferred payment error shows waiting, not the raw error', async () => {
  const u = load([]);
  await u.startUnlock();
  mockKit.onError!({ code: 'deferred-payment', message: 'SKErrorDomain 1234' });
  expect(u.getUnlockState().error).toMatch(/approv/i);
  mockKit.buyThrows = { code: 'pending', message: 'raw pending' };
  await u.buy();
  expect(u.getUnlockState().error).toMatch(/approv/i);
  expect(u.isUnlimited()).toBe(false);
});

it('an approved purchase arriving later still unlocks', async () => {
  const u = load([]);
  await u.startUnlock();
  await mockKit.onPurchase!({ productId: SKU, purchaseState: 'pending' });
  await mockKit.onPurchase!({ productId: SKU, purchaseState: 'purchased' });
  expect(u.isUnlimited()).toBe(true);
  expect(u.getUnlockState().error).toBeNull();
});
