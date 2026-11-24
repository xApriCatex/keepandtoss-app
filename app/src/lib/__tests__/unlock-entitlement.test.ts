/// <reference types="jest" />
// Who gets Unlimited when the App Store is slow, offline or says no: a buyer is never locked out by a failed check,
// and a free user never gets Unlimited from one.
type Owned = boolean | 'throw' | (() => Promise<boolean>);
const mockKit = {
  connect: true as boolean | 'throw',
  owned: false as Owned,
  onPurchase: null as null | ((p: { productId: string }) => void),
  buyThrows: null as null | { code: string; message: string },
};
const mockCalls = { buy: 0, restore: 0 };
const mockSecrets: Record<string, string> = {};
const SKU = 'app.keepandtoss.unlimited';

jest.mock('expo-iap', () => ({
  initConnection: async () => {
    if (mockKit.connect === 'throw') throw new Error('offline');
    return mockKit.connect;
  },
  restorePurchases: async () => {
    mockCalls.restore++;
  },
  getAvailablePurchases: async () => {
    const o = mockKit.owned;
    if (o === 'throw') throw new Error('StoreKit busy');
    const yes = typeof o === 'function' ? await o() : o;
    return yes ? [{ productId: 'app.keepandtoss.unlimited' }] : [];
  },
  fetchProducts: async () => [{ id: 'app.keepandtoss.unlimited', displayPrice: '$4.99' }],
  requestPurchase: async () => {
    mockCalls.buy++;
    if (mockKit.buyThrows) throw mockKit.buyThrows;
  },
  finishTransaction: async () => {},
  purchaseUpdatedListener: (f: (p: { productId: string }) => void) => {
    mockKit.onPurchase = f;
    return { remove() {} };
  },
  purchaseErrorListener: () => ({ remove() {} }),
  ErrorCode: { UserCancelled: 'user-cancelled' },
}));
const mockApp = { active: [] as ((s: string) => void)[], current: 'active' };
jest.mock('react-native', () => ({
  AppState: {
    get currentState() {
      return mockApp.current;
    },
    addEventListener: (_: string, f: (s: string) => void) => {
      mockApp.active.push(f);
      return { remove() {} };
    },
  },
}));
jest.mock('../storage', () => ({
  readSecret: async (k: string) => mockSecrets[k] ?? null,
  writeSecret: async (k: string, v: string) => {
    mockSecrets[k] = v;
  },
  // The backup file of a fresh install: nothing there (round 4: an unreadable copy now counts as "may say bought").
  readText: async () => null,
  writeText: async () => {},
  removeText: async () => {},
}));

type Unlock = typeof import('../unlock.native');
function load(setup: Partial<typeof mockKit>, cache: string | null): Unlock {
  Object.assign(mockKit, { connect: true, owned: false, onPurchase: null, buyThrows: null }, setup);
  for (const k of Object.keys(mockSecrets)) delete mockSecrets[k];
  if (cache !== null) mockSecrets.unlimited = cache;
  let m!: Unlock;
  jest.isolateModules(() => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    m = require('../unlock.native');
  });
  return m;
}

it.each([
  ['offline', { connect: 'throw' as const }],
  ['StoreKit cannot answer', { owned: 'throw' as const }],
  ['the connection says no', { connect: false }],
])('a buyer stays Unlimited when the check fails (%s)', async (_, setup) => {
  const u = load(setup, '1');
  await u.startUnlock();
  expect(u.isUnlimited()).toBe(true);
  expect(mockSecrets.unlimited?.split('@')[0]).toBe('1');
});

it('a refund (StoreKit says not owned) locks again and remembers that', async () => {
  const u = load({ owned: false }, '1');
  await u.startUnlock();
  expect(u.isUnlimited()).toBe(false);
  expect(mockSecrets.unlimited?.split('@')[0]).toBe('0');
});

it.each([
  ['offline', { connect: 'throw' as const }],
  ['StoreKit cannot answer', { owned: 'throw' as const }],
  ['not owned', { owned: false }],
])('a free user is never given Unlimited by a failed check (%s), and the screen leaves "checking"', async (_, setup) => {
  const u = load(setup, null);
  await u.startUnlock();
  expect(u.isUnlimited()).toBe(false);
  expect(mockSecrets.unlimited).toBeUndefined();
});

it('an old "0" in the cache never blocks someone StoreKit says owns it', async () => {
  const u = load({ owned: true }, '0');
  await u.startUnlock();
  expect(u.isUnlimited()).toBe(true);
  expect(mockSecrets.unlimited?.split('@')[0]).toBe('1');
});

it('a purchase that fails or is cancelled gives nothing', async () => {
  const u = load({ buyThrows: { code: 'user-cancelled', message: 'cancelled' } }, null);
  await u.startUnlock();
  await u.buy();
  expect(u.isUnlimited()).toBe(false);
  mockKit.buyThrows = { code: 'network', message: 'Payment failed' };
  await u.buy();
  expect(u.isUnlimited()).toBe(false);
  expect(mockSecrets.unlimited).toBeUndefined();
});

it('no purchase sheet opens once the person has left the app (rule 43l)', async () => {
  const u = load({}, null);
  await u.startUnlock();
  const before = mockCalls.buy;
  mockApp.current = 'background';
  try {
    await u.buy();
  } finally {
    mockApp.current = 'active';
  }
  expect(mockCalls.buy).toBe(before);
  await u.buy(); // not left stuck as busy: back in the app, Buy works

  expect(mockCalls.buy).toBe(before + 1);
});

it('a check that started before a purchase does not undo it', async () => {
  let answer!: (v: boolean) => void;
  const u = load({ owned: () => new Promise<boolean>(r => (answer = r)) }, null);
  const starting = u.startUnlock();
  await new Promise(r => setTimeout(r, 0));
  mockKit.onPurchase?.({ productId: SKU });
  expect(u.isUnlimited()).toBe(true);
  answer(false); // the stale "not owned" from before the purchase
  await starting;
  expect(u.isUnlimited()).toBe(true);
  expect(mockSecrets.unlimited?.split('@')[0]).toBe('1');
});

it('another app\'s purchase event does not unlock this one', async () => {
  const u = load({}, null);
  await u.startUnlock();
  mockKit.onPurchase?.({ productId: 'something.else' });
  expect(u.isUnlimited()).toBe(false);
});

it('Restore: owned is restored; not owned says "none"; offline says "failed", never "none"', async () => {
  let u = load({ owned: true }, null);
  expect(await u.restore()).toBe('restored');
  expect(u.isUnlimited()).toBe(true);
  u = load({ owned: false }, null);
  expect(await u.restore()).toBe('none');
  u = load({ connect: 'throw' }, null);
  expect(await u.restore()).toBe('failed');
  u = load({ owned: 'throw' }, null);
  expect(await u.restore()).toBe('failed');
});

// Checklist 40z: a buyer whose first check failed (offline at launch, a new phone with no cached unlock) gets
// Unlimited as soon as the app comes back to the front with the App Store reachable, without a restart.
it('access is re-checked on return to the app once the App Store is reachable', async () => {
  mockApp.active = [];
  const u = load({ connect: 'throw', owned: true }, null);
  await u.startUnlock();
  expect(u.isUnlimited()).toBe(false);
  mockKit.connect = true;
  expect(mockApp.active.length).toBeGreaterThan(0);
  mockApp.active.forEach(f => f('active'));
  await new Promise(r => setTimeout(r, 0));
  expect(u.isUnlimited()).toBe(true);
  expect(mockSecrets.unlimited?.split('@')[0]).toBe('1');
});

// Checklist 40x: a double tap on Get Unlimited opens Apple's sheet once; a double tap on Restore asks Apple once.
it('a double tap buys and restores once', async () => {
  const u = load({ owned: false }, null);
  await u.startUnlock();
  mockCalls.buy = 0;
  mockCalls.restore = 0;
  await Promise.all([u.buy(), u.buy()]);
  expect(mockCalls.buy).toBe(1);
  const [a, b] = await Promise.all([u.restore(), u.restore()]);
  expect(mockCalls.restore).toBe(1);
  expect(a).toBe(b);
});

it('a slow "not owned" answer that arrives after a successful Restore does not lock the user out', async () => {
  let answerFirst!: (v: boolean) => void;
  let calls = 0;
  const u = load(
    {
      owned: () => {
        calls++;
        // The first check (on launch) hangs and later says "not owned"; the Restore check says "owned".
        return calls === 1 ? new Promise<boolean>(r => (answerFirst = r)) : Promise.resolve(true);
      },
    },
    null,
  );
  const launch = u.startUnlock();
  await new Promise(r => setTimeout(r, 0));
  expect(await u.restore()).toBe('restored');
  expect(u.isUnlimited()).toBe(true);
  answerFirst(false);
  await launch;
  expect(u.isUnlimited()).toBe(true);
  expect(mockSecrets.unlimited?.split('@')[0]).toBe('1');
});

// 42t: two ownership checks overlap (launch, then a return to the app); the older one finishes last.
function overlapping(first: boolean, second: boolean) {
  const answers: ((v: boolean) => void)[] = [];
  let calls = 0;
  const owned = () => {
    calls++;
    return calls === 1 ? new Promise<boolean>(r => answers.push(r)) : Promise.resolve(second);
  };
  return { owned, answerFirst: () => answers[0](first) };
}

it('42t: an older "owned" finishing after a newer "not owned" does not land', async () => {
  const o = overlapping(true, false);
  const u = load({ owned: o.owned }, null);
  const launch = u.startUnlock();
  await new Promise(r => setTimeout(r, 0));
  mockApp.active.at(-1)!('active');
  await new Promise(r => setTimeout(r, 0));
  expect(u.isUnlimited()).toBe(false);
  o.answerFirst();
  await launch;
  expect(u.isUnlimited()).toBe(false);
});

it('42t: an older "not owned" answering first does not throw away a newer "owned" still on its way', async () => {
  let answers = 0;
  const pending: ((v: boolean) => void)[] = [];
  const u = load(
    { owned: () => new Promise<boolean>(r => pending.push(r)) },
    '1',
  );
  const launch = u.startUnlock();
  await new Promise(r => setTimeout(r, 0));
  mockApp.active.at(-1)!('active');
  await new Promise(r => setTimeout(r, 0));
  expect(pending).toHaveLength(2);
  pending[0](false); // the launch check: a stale "not owned"
  answers++;
  await new Promise(r => setTimeout(r, 0));
  pending[1](true); // the newer check: owned
  answers++;
  await launch;
  await new Promise(r => setTimeout(r, 0));
  expect(answers).toBe(2);
  expect(u.isUnlimited()).toBe(true);
  expect(mockSecrets.unlimited?.split('@')[0]).toBe('1');
});
