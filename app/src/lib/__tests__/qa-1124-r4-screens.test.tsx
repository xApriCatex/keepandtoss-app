/// <reference types="jest" />
// Codex QA re-read 3, 2026-11-24, round 4: the swipe screen's recheck hold and the free-limit price. Mocks reused
// from round 2's screen tests. Each test failed on b2d809c, before its fix.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react-native';
import type { ReactElement } from 'react';
import { AppState } from 'react-native';

import type { State } from '../store';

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
    decide: jest.fn(() => ({ charged: null })),
    decideMany: jest.fn(() => false),
    commitSet: jest.fn(async () => false),
    rescue: jest.fn(),
    emptyBin: jest.fn(async () => 'cancelled'),
    startOver: jest.fn(),
    retrySave: jest.fn(async () => {}),
    reload: jest.fn(async () => {}),
    dismissMarksNotice: jest.fn(),
    unmark: jest.fn(),
    unmarkMany: jest.fn(),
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
    deleted: 0,
    quota: null,
    deleting: false,
    today: '2026-11-24',
    loadFailed: false,
    saveFailed: false,
    marksNotice: null,
    marksLocked: false,
    hiddenLocked: false,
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

/* eslint-disable @typescript-eslint/no-require-imports */
// const Home = () => require('@/app/index').default;
// const Bin = () => require('@/app/bin').default;
// const Settings = () => require('@/app/settings').default;
// const SetReview = () => require('@/app/smart/[pile]').default;
const Swipe = () => require('@/app/swipe/[key]').default;
/* eslint-enable @typescript-eslint/no-require-imports */

async function draw(el: ReactElement) {
  await act(async () => {
    render(el);
  });
  await act(async () => {
    await Promise.resolve();
  });
}

afterEach(() => cleanup());

// Drawing the swipe screen the first time (cold cache) can pass jest's 5 s default.
jest.setTimeout(30000);

// ---- round 4 (Codex re-read 3, reports/qa-sweep-2026-11-24-keepandtoss-reread3.md); each failed on b2d809c ----
describe('H1 / 43br, round 4: leaving again outdates a pending answer; a swipe begun before never lands on a protected card', () => {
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
    await act(async () => {
      fireEvent(screen.getByTestId('swipe-stage'), 'layout', { nativeEvent: { layout: { x: 0, y: 0, width: 400, height: 700 } } });
    });
    return () => screen.getByTestId('btn-toss').props.accessibilityState.disabled;
  }
  const asks: ((s: ReadonlySet<string>) => void)[] = [];
  const fails: ((e: Error) => void)[] = [];
  beforeEach(() => {
    asks.length = 0;
    fails.length = 0;
  });
  const holdAnswers = () => {
    mockStore.check = () =>
      new Promise((r, j) => {
        asks.push(r);
        fails.push(j);
      });
  };
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const store = () => require('@/lib/store') as { decide: jest.Mock };

  it('an answer that arrives after the app has left again does not turn the cards on', async () => {
    store().decide.mockClear();
    const app = listen();
    const toss = await pile();
    holdAnswers();
    await act(async () => app.send('background'));
    await act(async () => app.send('active'));
    const finish = mockCard.onDecide!;
    await act(async () => app.send('background'));
    await act(async () => asks[0](new Set()));
    expect(toss()).toBe(true);
    await act(async () => finish('a', 'toss'));
    expect(store().decide).not.toHaveBeenCalled();
    await act(async () => app.send('active'));
    await act(async () => asks[1](new Set()));
    expect(toss()).toBeFalsy();
    app.spy.mockRestore();
  });

  it('a swipe begun before leaving, finished after Photos says the photo is protected, is not decided', async () => {
    store().decide.mockClear();
    const app = listen();
    await pile();
    holdAnswers();
    const finish = mockCard.onDecide!;
    await act(async () => app.send('background'));
    await act(async () => app.send('active'));
    await act(async () => asks[0](new Set(['a'])));
    await act(async () => finish('a', 'toss'));
    expect(store().decide).not.toHaveBeenCalled();
    app.spy.mockRestore();
  });

  it('the same swipe finished after the recheck failed is not decided either', async () => {
    store().decide.mockClear();
    const app = listen();
    await pile();
    holdAnswers();
    const finish = mockCard.onDecide!;
    await act(async () => app.send('background'));
    await act(async () => app.send('active'));
    await act(async () => fails[0](new Error('Photos busy')));
    await act(async () => finish('a', 'toss'));
    expect(store().decide).not.toHaveBeenCalled();
    app.spy.mockRestore();
  });
});

it('H4 / 43bq, round 4: the free-limit panel shows no price while it is being fetched again', async () => {
  mockStore.state = { ...base(), quota: { day: '2026-11-24', used: 100 } } as State;
  mockParams.key = '2026-10';
  mockUnlock.product = 'loading';
  const S = Swipe();
  await draw(<S />);
  expect(screen.getByText(/free swipes at midnight/)).toBeTruthy();
  expect(screen.queryByText(/£4\.99/)).toBeNull();
});

// ---- Codex re-read 4; each failed on d276be6 ----
describe('re-read 4: the swipe screen', () => {
  it('a kept photo Photos now protects cannot be brought back by Undo and tossed', async () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const store = require('@/lib/store') as { decide: jest.Mock };
    store.decide.mockClear();
    const subs: ((s: string) => void)[] = [];
    const spy = jest.spyOn(AppState, 'addEventListener').mockImplementation(((_t: string, fn: (s: string) => void) => {
      subs.push(fn);
      return { remove: () => {} };
    }) as never);
    mockParams.key = 'smart-blurry';
    mockResults.piles = [{ kind: 'blurry', ids: ['a', 'b'] }];
    const S = Swipe();
    await draw(<S />);
    await act(async () => {
      fireEvent(screen.getByTestId('swipe-stage'), 'layout', { nativeEvent: { layout: { x: 0, y: 0, width: 400, height: 700 } } });
    });
    const finish = mockCard.onDecide!;
    mockStore.state = { ...mockStore.state, kept: new Set(['a']) }; // A was kept, then favourited in Photos meanwhile
    let answer!: (s: ReadonlySet<string>) => void;
    mockStore.check = () => new Promise(r => (answer = r));
    await act(async () => subs.forEach(f => f('background')));
    await act(async () => subs.forEach(f => f('active')));
    await act(async () => answer(new Set(['a'])));
    mockStore.state = { ...mockStore.state, kept: new Set() }; // Undo
    await act(async () => finish('a', 'toss'));
    expect(store.decide).not.toHaveBeenCalled();
    expect(screen.queryByText('card a')).toBeNull();
    spy.mockRestore();
  });

  it('a swipe begun before a purchase uses Unlimited as it is now, not as last drawn', async () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const store = require('@/lib/store') as { decide: jest.Mock };
    store.decide.mockClear();
    mockParams.key = '2026-10';
    const S = Swipe();
    await draw(<S />);
    await act(async () => {
      fireEvent(screen.getByTestId('swipe-stage'), 'layout', { nativeEvent: { layout: { x: 0, y: 0, width: 400, height: 700 } } });
    });
    const finish = mockCard.onDecide!;
    mockUnlock.unlimited = true; // bought while the card was on its way; the screen has not redrawn
    await act(async () => finish('a', 'toss'));
    expect(store.decide).toHaveBeenCalledWith('a', 'toss', true);
  });
});

// ---- Codex round-5 read; failed on 27ea069 ----
it('the pile count never moves back when Photos protects a photo already kept', async () => {
  const subs: ((s: string) => void)[] = [];
  const spy = jest.spyOn(AppState, 'addEventListener').mockImplementation(((_t: string, fn: (s: string) => void) => {
    subs.push(fn);
    return { remove: () => {} };
  }) as never);
  mockParams.key = 'smart-blurry';
  mockResults.piles = [{ kind: 'blurry', ids: ['a', 'b', 'c'] }];
  const S = Swipe();
  await draw(<S />);
  await act(async () => {
    fireEvent(screen.getByTestId('swipe-stage'), 'layout', { nativeEvent: { layout: { x: 0, y: 0, width: 400, height: 700 } } });
  });
  mockStore.state = { ...mockStore.state, kept: new Set(['a']) };
  let answer!: (s: ReadonlySet<string>) => void;
  mockStore.check = () => new Promise(r => (answer = r));
  await act(async () => subs.forEach(f => f('background')));
  await act(async () => subs.forEach(f => f('active')));
  expect(screen.getByText('2 of 3')).toBeTruthy();
  await act(async () => answer(new Set(['a'])));
  expect(screen.getByText('2 of 3')).toBeTruthy();
  spy.mockRestore();
});
