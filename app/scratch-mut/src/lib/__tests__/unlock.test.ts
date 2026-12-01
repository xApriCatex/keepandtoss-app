/// <reference types="jest" />
// The purchase layer against a fake StoreKit: a failed connection is retried, and two Restore taps share one answer.
const mockKit = {
  connectResults: [] as (boolean | Error)[],
  connectCalls: 0,
  owned: false,
  restoreGate: null as null | (() => void),
};

jest.mock('expo-iap', () => ({
  initConnection: async () => {
    mockKit.connectCalls++;
    const r = mockKit.connectResults.shift() ?? true;
    if (r instanceof Error) throw r;
    return r;
  },
  restorePurchases: () => new Promise<void>(res => (mockKit.restoreGate = res)),
  getAvailablePurchases: async () => (mockKit.owned ? [{ productId: 'app.keepandtoss.unlimited' }] : []),
  fetchProducts: async () => [],
  purchaseUpdatedListener: () => ({ remove() {} }),
  purchaseErrorListener: () => ({ remove() {} }),
  ErrorCode: { UserCancelled: 'user-cancelled' },
}));
jest.mock('../storage', () => ({
  readSecret: async () => null,
  writeSecret: async () => {},
}));

/* eslint-disable import/first -- the mocks above must be registered before the module loads */
import { loadPrice, restore } from '../unlock.native';
/* eslint-enable import/first */

it('a connection that returns false is not remembered as connected', async () => {
  mockKit.connectResults = [false, new Error('offline'), true];
  await loadPrice();
  await loadPrice();
  await loadPrice();
  expect(mockKit.connectCalls).toBe(3);
});

it('a second Restore tap while the first is pending gets the same answer, not "none"', async () => {
  mockKit.owned = true;
  const first = restore();
  const second = restore();
  expect(second).toBe(first);
  await new Promise(r => setTimeout(r, 0));
  mockKit.restoreGate?.();
  expect(await first).toBe('restored');
  expect(await second).toBe('restored');
});
