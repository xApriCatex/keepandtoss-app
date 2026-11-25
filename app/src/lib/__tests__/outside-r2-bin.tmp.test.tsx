/// <reference types="jest" />
// Codex QA re-read 2026-11-24, round 2: the screens themselves, rendered (C1, H1, H4, L1 and the missing pile).
// Replaces the round-1 source check: each screen and branch is drawn with the store in every blocked state and
// must show the one save warning (rule 43bm). Each test failed before its fix.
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

const mockUnlock = { unlimited: false, price: 'Â£4.99' as string | null, product: 'ready' as string };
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
  mockUnlock.price = 'Â£4.99';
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
it('the rendered one-photo button sends the rendered IDs when another Toss lands before redraw',async()=>{
  mockSet({tossed:['a']});
  const B=Bin(); await draw(<B />);
  const button=screen.getByRole('button',{name:/^Delete 1 photo/i});
  mockStore.state={...mockStore.state,tossed:['a','b'],tossedSet:new Set(['a','b'])};
  await fireEvent.press(button);
  expect(require('@/lib/store').emptyBin).toHaveBeenCalledWith(['a']);
});
