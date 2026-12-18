/// <reference types="jest" />
// Codex QA re-read 2026-11-24, round 2: the screens themselves, rendered (C1, H1, H4, L1 and the missing pile).
// Replaces the round-1 source check: each screen and branch is drawn with the store in every blocked state and
// must show the one save warning (rule 43bm). Each test failed before its fix.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react-native';
import type { ReactElement } from 'react';
import { AppState } from 'react-native';

import type { State } from '../store';
// The first render of each screen compiles it, which can pass 5 s on a busy PC.
jest.setTimeout(30000);

// ---- a store whose state the test sets; the real selector `saveBlocked` and the real pure helpers stay.
const mockStore = {
  state: null as unknown as State,
  listeners: new Set<() => void>(),
  sessions: [] as { key: string; title: string; ids: string[]; extra: boolean }[],
  check: null as null | (() => Promise<ReadonlySet<string>>),
};
// The newest card's swipe callback, so a test can finish a swipe already on its way (round 3).
const mockCard = {
  onDecide: null as null | ((id: string, k: string) => void),
  seen: (f: (id: string, k: string) => void) => {
    mockCard.onDecide = f;
  },
};
const mockItem = (id: string) => ({ id, time: new Date(2026, 9, 5, 12).getTime(), video: false, duration: null, screenshot: false });
function mockSet(next: Partial<State>) {
  mockStore.state = { ...mockStore.state, ...next };
  if (next.tossed) mockStore.state = { ...mockStore.state, tossedSet: new Set(next.tossed) };
  mockStore.listeners.forEach(l => l());
}

jest.mock('../library', () => ({
  checkAccess: async () => 'all',
  askAccess: async () => 'all',
  loadItems: async () => [],
  deleteItems: async () => 'deleted',
  onLibraryChange: () => () => {},
  listId: (id: string) => id,
  check: async () => new Map(),
  isFavorite: async () => false,
  stillListed: async () => new Set(),
  chooseMore: () => {},
  openSettings: () => {},
  imageUri: (id: string) => `file://${id}`,
}));
jest.mock('../storage', () => ({
  readText: async () => null,
  writeText: async () => {},
  removeText: async () => {},
  readSecret: async () => null,
  writeSecret: async () => {},
}));
jest.mock('@/lib/store', () => {
  const real = jest.requireActual('@/lib/store');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { useSyncExternalStore } = require('react');
  const useStore = (pick: (s: State) => unknown) =>
    useSyncExternalStore(
      (l: () => void) => {
        mockStore.listeners.add(l);
        return () => mockStore.listeners.delete(l);
      },
      () => pick(mockStore.state),
    );
  return {
    ...real,
    useStore,
    getState: () => mockStore.state,
    useSessions: () => mockStore.sessions,
    decide: jest.fn(async () => ({ charged: null })),
    decideMany: jest.fn(async () => false),
    commitSet: jest.fn(async () => false),
    rescue: jest.fn(async () => true),
    emptyBin: jest.fn(async () => 'cancelled'),
    tossAgain: jest.fn(async () => 0),
    startOver: jest.fn(async () => true),
    retrySave: jest.fn(async () => {}),
    reload: jest.fn(async () => {}),
    dismissMarksNotice: jest.fn(),
    unmark: jest.fn(async () => true),
    unmarkMany: jest.fn(async () => true),
    protectedNow: jest.fn(() => (mockStore.check ? mockStore.check() : Promise.resolve(new Set()))),
  };
});

const mockRouter = { back: jest.fn(), push: jest.fn(), replace: jest.fn() };
const mockParams: Record<string, string> = {};
jest.mock('expo-router', () => ({
  useRouter: () => mockRouter,
  useLocalSearchParams: () => mockParams,
  useIsFocused: () => true,
}));
jest.mock('expo-router/react-navigation', () => ({ useHeaderHeight: () => 0 }));
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock('expo-web-browser', () => ({ openBrowserAsync: async () => {} }));

const mockUnlock = { unlimited: false, price: '£4.99' as string | null, product: 'ready' as string };
jest.mock('@/lib/unlock', () => ({
  useUnlock: () => ({ unlimited: mockUnlock.unlimited, price: mockUnlock.price, busy: false, product: mockUnlock.product, error: null }),
  isUnlimited: () => mockUnlock.unlimited,
  buy: jest.fn(),
  loadPrice: jest.fn(async () => {}),
  clearError: jest.fn(),
  restore: jest.fn(),
  PRIVACY: 'https://example.invalid/privacy',
  SITE: 'https://example.invalid/',
}));

const mockScan = { status: 'done' as string, scored: [] as unknown[], pairs: [] as unknown[] };
const mockResults = { piles: [] as unknown[] };
jest.mock('@/lib/smartclear/scanner', () => ({
  useScan: (pick: (s: unknown) => unknown) => pick(mockScan),
  getScan: () => mockScan,
  scan: async () => 'done',
  cancel: () => {},
}));
jest.mock('@/lib/smartclear/results', () => ({
  useResults: (enabled = true) => (enabled ? { ...mockResults, count: 0, bytes: 0, cloud: 0, checked: 0, checkable: 0 } : { piles: [], count: 0, bytes: 0, cloud: 0, checked: 0, checkable: 0 }),
}));

jest.mock('@/ui/Icon', () => ({ Icon: () => null }));
jest.mock('@/ui/DoneArt', () => ({ DoneArt: () => null }));
jest.mock('@/ui/Thumb', () => ({ Thumb: () => null, useShown: () => [undefined, () => {}] }));
jest.mock('@/ui/LookPhoto', () => ({ LookPhoto: () => null }));
jest.mock('@/ui/Welcome', () => ({ Welcome: () => null }));
jest.mock('expo-image', () => ({ Image: () => null }));
jest.mock('@/ui/SwipeCard', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { forwardRef } = require('react');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { Text } = require('react-native');
  const SwipeCard = forwardRef(({ item, onDecide }: { item: { id: string }; onDecide: (id: string, k: string) => void }, _r: unknown) => {
    mockCard.seen(onDecide);
    return <Text>card {item.id}</Text>;
  });
  SwipeCard.displayName = 'SwipeCard';
  return { SwipeCard };
});

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { READ_LOCKED, QUOTA_UNREAD, SAVE_FAILED } = require('@/ui/SaveBanner') as typeof import('@/ui/SaveBanner');

function base(): State {
  const items = ['a', 'b', 'c'].map(mockItem);
  return {
    ready: true,
    access: 'all',
    items,
    byId: new Map(items.map(i => [i.id, i])),
    hidden: new Map(),
    kept: new Set(),
    tossed: [],
    tossedSet: new Set(),
    held: new Set(),
    deleted: 0,
    quota: null,
    deleting: false,
    today: '2026-11-24',
    loadFailed: false,
    saveFailed: false,
    marksNotice: null,
    marksLocked: false,
    quotaUnread: false,
  } as State;
}

beforeEach(() => {
  mockStore.state = base();
  mockStore.sessions = [{ key: '2026-10', title: 'October 2026', ids: ['a', 'b', 'c'], extra: false }];
  mockStore.check = null;
  mockUnlock.unlimited = false;
  mockUnlock.price = '£4.99';
  mockUnlock.product = 'ready';
  mockCard.onDecide = null;
  Object.assign(mockScan, { status: 'done', scored: [], pairs: [] });
  mockResults.piles = [];
  for (const k of Object.keys(mockParams)) delete mockParams[k];
});

// Rule 43co: each screen is loaded once here, at the top, never inside a test's time limit.
/* eslint-disable @typescript-eslint/no-require-imports */
const HomeScreen = require('@/app/index').default;
const BinScreen = require('@/app/bin').default;
const SettingsScreen = require('@/app/settings').default;
const SetReviewScreen = require('@/app/smart/[pile]').default;
const SwipeScreen = require('@/app/swipe/[key]').default;
const UnlockScreen = require('@/app/unlock').default;
/* eslint-enable @typescript-eslint/no-require-imports */
const Home = () => HomeScreen;
const Bin = () => BinScreen;
const Settings = () => SettingsScreen;
const SetReview = () => SetReviewScreen;
const Swipe = () => SwipeScreen;

async function draw(el: ReactElement) {
  await act(async () => {
    render(el);
  });
  await act(async () => {
    await Promise.resolve();
  });
}

afterEach(() => cleanup());

const BLOCKS: [string, Partial<State>, string][] = [
  ['a failed save', { saveFailed: true }, SAVE_FAILED],
  ['unread choices', { marksLocked: true }, READ_LOCKED],
  ['an unread free count', { quotaUnread: true }, QUOTA_UNREAD],
];
const hasWarning = (msg: string) => screen.queryAllByText(new RegExp(msg.slice(0, 30).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))).length > 0;

// Each branch: how to draw it, and the state that puts it on screen.
const BRANCHES: [string, () => ReactElement, () => void][] = [
  ['Home', () => { const H = Home(); return <H />; }, () => {}],
  ['Bin (full)', () => { const B = Bin(); return <B />; }, () => mockSet({ tossed: ['a'] })],
  ['Bin (empty)', () => { const B = Bin(); return <B />; }, () => {}],
  ['Settings', () => { const S = Settings(); return <S />; }, () => {}],
  [
    'Smart Clear set (a set showing)',
    () => { const S = SetReview(); return <S />; },
    () => {
      mockParams.pile = 'similar';
      mockResults.piles = [{ kind: 'similar', groups: [{ key: 'g1', kind: 'similar', ids: ['a', 'b'], keepers: ['a'], reason: 'sharpest', why: {}, bin: ['b'] }] }];
    },
  ],
  ['Smart Clear set (completion screen)', () => { const S = SetReview(); return <S />; }, () => { mockParams.pile = 'similar'; }],
  ['Smart Clear set (no access)', () => { const S = SetReview(); return <S />; }, () => { mockParams.pile = 'similar'; mockSet({ access: 'denied' }); }],
  ['Smart Clear set (unknown pile)', () => { const S = SetReview(); return <S />; }, () => { mockParams.pile = 'nope'; }],
  ['Swipe (a month)', () => { const S = Swipe(); return <S />; }, () => { mockParams.key = '2026-10'; }],
  ['Swipe (missing pile)', () => { const S = Swipe(); return <S />; }, () => { mockParams.key = 'smart-blurry'; }],
];

describe('43bm: every screen and branch shows the one save warning, whatever could not be read or written', () => {
  for (const [name, el, setup] of BRANCHES)
    for (const [why, st, msg] of BLOCKS)
      it(`${name}: ${why}`, async () => {
        setup();
        mockSet(st);
        await draw(el());
        expect(hasWarning(msg)).toBe(true);
        expect(screen.getAllByText(/Try again/).length).toBeGreaterThan(0);
      });
  it('and nothing shows when nothing is blocked', async () => {
    const H = Home();
    await draw(<H />);
    for (const [, , msg] of BLOCKS) expect(hasWarning(msg)).toBe(false);
  });
});

describe('43bn: free decisions pause while today’s count is unread', () => {
  it('the swipe screen offers no Toss or Keep and says why', async () => {
    mockParams.key = '2026-10';
    mockSet({ quotaUnread: true });
    const S = Swipe();
    await draw(<S />);
    expect(screen.getByText('Free swipes are paused')).toBeTruthy();
    expect(screen.getByTestId('btn-toss').props.accessibilityState.disabled).toBe(true);
    expect(screen.getByTestId('btn-keep').props.accessibilityState.disabled).toBe(true);
  });
  it('Unlimited carries on while the count is unread', async () => {
    mockParams.key = '2026-10';
    mockSet({ quotaUnread: true });
    mockUnlock.unlimited = true;
    const S = Swipe();
    await draw(<S />);
    expect(screen.queryByText('Free swipes are paused')).toBeNull();
    expect(screen.getByTestId('btn-toss').props.accessibilityState.disabled).toBeFalsy();
  });
  it('the Smart Clear set’s buttons are off and the count says paused', async () => {
    mockParams.pile = 'similar';
    mockResults.piles = [{ kind: 'similar', groups: [{ key: 'g1', kind: 'similar', ids: ['a', 'b'], keepers: ['a'], reason: 'sharpest', why: {}, bin: [] }] }];
    mockSet({ quotaUnread: true });
    const S = SetReview();
    await draw(<S />);
    expect(screen.getByText(/Free decisions are paused/)).toBeTruthy();
    const keep = screen.getByRole('button', { name: /^Keep all 2/ });
    expect(keep.props.accessibilityState.disabled).toBe(true);
  });
});

it('H1 / 41c: back from the background, a Smart Clear pile’s cards stay off until Photos has answered again', async () => {
  const subs: ((s: string) => void)[] = [];
  const spy = jest.spyOn(AppState, 'addEventListener').mockImplementation(((_t: string, fn: (s: string) => void) => {
    subs.push(fn);
    return { remove: () => {} };
  }) as never);
  mockParams.key = 'smart-blurry';
  mockResults.piles = [{ kind: 'blurry', ids: ['a', 'b'] }];
  const S = Swipe();
  await draw(<S />);
  const toss = () => screen.getByTestId('btn-toss').props.accessibilityState.disabled;

  expect(toss()).toBeFalsy();
  let answer!: (s: ReadonlySet<string>) => void;
  mockStore.check = () => new Promise(r => (answer = r));
  await act(async () => subs.forEach(f => f('background')));
  expect(toss()).toBe(true);
  await act(async () => subs.forEach(f => f('active')));
  expect(toss()).toBe(true); // asked, not answered yet
  await act(async () => answer(new Set()));
  expect(toss()).toBeFalsy();
  spy.mockRestore();
});

describe('Missing Smart Clear pile: a message and Back once the library is ready, never a blank screen', () => {
  it('says "Nothing left here" with Back', async () => {
    mockParams.key = 'smart-blurry';
    const S = Swipe();
    await draw(<S />);
    expect(screen.getByText('Nothing left here')).toBeTruthy();
    fireEvent.press(screen.getByRole('button', { name: 'Back' }));
    expect(mockRouter.back).toHaveBeenCalled();
  });
  it('waits quietly while a scan is still running', async () => {
    mockParams.key = 'smart-blurry';
    mockScan.status = 'scanning';
    const S = Swipe();
    await draw(<S />);
    expect(screen.queryByText('Nothing left here')).toBeNull();
  });
});

// ---- round 3 (Codex re-read 2, reports/qa-sweep-2026-11-24-keepandtoss-reread2.md); each failed on 5c28054 ----
describe('H1 / 43br, round 3: the cards stay off until the newest recheck has answered', () => {
  function listen() {
    const subs: ((s: string) => void)[] = [];
    const spy = jest.spyOn(AppState, 'addEventListener').mockImplementation(((_t: string, fn: (s: string) => void) => {
      subs.push(fn);
      return { remove: () => {} };
    }) as never);
    return { send: (s: string) => subs.forEach(f => f(s)), spy };
  }
  async function pile() {
    mockParams.key = 'smart-blurry';
    mockResults.piles = [{ kind: 'blurry', ids: ['a', 'b'] }];
    const S = Swipe();
    await draw(<S />);
    return () => screen.getByTestId('btn-toss').props.accessibilityState.disabled;
  }
  const asks: ((s: ReadonlySet<string>) => void)[] = [];
  beforeEach(() => {
    asks.length = 0;
  });
  const holdAnswers = () => {
    mockStore.check = () => new Promise(r => asks.push(r));
  };

  it('two trips to the background: the first answer does not turn the cards back on', async () => {
    const app = listen();
    const toss = await pile();
    holdAnswers();
    await act(async () => app.send('background'));
    await act(async () => app.send('active'));
    await act(async () => app.send('background'));
    await act(async () => app.send('active'));
    expect(asks).toHaveLength(2);
    await act(async () => asks[0](new Set()));
    expect(toss()).toBe(true);
    await act(async () => asks[1](new Set()));
    expect(toss()).toBeFalsy();
    app.spy.mockRestore();
  });

  it('a return with no "left" event before it still waits for the answer', async () => {
    const app = listen();
    const toss = await pile();
    holdAnswers();
    await act(async () => app.send('active'));
    expect(toss()).toBe(true);
    await act(async () => asks[0](new Set()));
    expect(toss()).toBeFalsy();
    app.spy.mockRestore();
  });

  it('a swipe already on its way when the app leaves the front is dealt back, not decided', async () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const store = require('@/lib/store') as { decide: jest.Mock };
    store.decide.mockClear();
    const app = listen();
    await pile();
    // Give the card stage its size, so the cards are drawn.
    await act(async () => {
      fireEvent(screen.getByTestId('swipe-stage'), 'layout', { nativeEvent: { layout: { x: 0, y: 0, width: 400, height: 700 } } });
    });
    expect(screen.queryAllByText(/^card /).length).toBeGreaterThan(0);
    holdAnswers();
    const finish = mockCard.onDecide!;
    await act(async () => {
      app.send('background');
      finish('a', 'toss'); // lands before the screen has redrawn
    });
    expect(store.decide).not.toHaveBeenCalled();
    app.spy.mockRestore();
  });
});

describe('H4 / 43bq, round 3: no buy button for a price being fetched again', () => {
  const Unlock = () => UnlockScreen;

  it('a price still on screen while the new one loads shows no "Get Unlimited" with it', async () => {
    mockUnlock.product = 'loading';
    const U = Unlock();
    await draw(<U />);
    expect(screen.queryByText(/Get Unlimited · £4.99/)).toBeNull();
    expect(screen.queryByText(/£4.99, once/)).toBeNull();
  });

  it('the price and button show once the fetch has answered', async () => {
    const U = Unlock();
    await draw(<U />);
    expect(screen.getByText(/Get Unlimited · £4.99/)).toBeTruthy();
  });
});

it('round 3: a failed save is named first, even while the saved choices are also unreadable', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { saveMessage } = require('@/ui/SaveBanner') as typeof import('@/ui/SaveBanner');
  expect(saveMessage({ ...base(), saveFailed: true, marksLocked: true })).toBe(SAVE_FAILED);
  expect(saveMessage({ ...base(), marksLocked: true })).toBe(READ_LOCKED);
});

it('re-read 8 High 1: "Toss these again" names only the held photos the Bin shows (failed on fa9fdf3)', async () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const store = require('@/lib/store') as { tossAgain: jest.Mock };
  store.tossAgain.mockClear();
  // "z" is held but out of view (outside a Limited choice): it is not in the photo list.
  mockSet({ tossed: ['a', 'z'], held: new Set(['a', 'z']) });
  const B = BinScreen;
  await draw(<B />);
  await act(async () => {
    fireEvent.press(screen.getByText('Toss these again'));
  });
  expect(store.tossAgain).toHaveBeenCalledTimes(1);
  expect(store.tossAgain).toHaveBeenCalledWith(['a']);
});
