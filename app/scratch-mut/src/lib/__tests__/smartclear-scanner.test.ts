/// <reference types="jest" />
// The app side of the scanner: bad JSON is dropped not crashed on, hidden burst frames reach the store, the web
// preview's scan fills every pile, and a scan cut off by the app going to the background starts again on return.
import type { Item } from '../sessions';

const mockItems: Item[] = Array.from({ length: 260 }, (_, i) => {
  const video = i % 13 === 5;
  return {
    id: `p${i}`,
    time: new Date(2026, 9, 28).getTime() - Math.floor(i * 0.45) * 86_400_000 - (i % 7) * 3_600_000,
    video,
    duration: video ? 8 + ((i * 37) % 300) : null,
    screenshot: !video && i % 9 === 2,
  };
});
const mockFiles: Record<string, string> = {};
jest.mock('../library', () => ({
  checkAccess: async () => 'all',
  askAccess: async () => 'all',
  loadItems: async () => mockItems,
  deleteItems: async () => 'deleted',
  onLibraryChange: () => () => {},
}));
jest.mock('../storage', () => ({
  readText: async (n: string) => mockFiles[n] ?? null,
  writeText: async (n: string, t: string) => {
    mockFiles[n] = t;
  },
  readSecret: async () => null,
  writeSecret: async () => {},
}));

type Listener = (p: { phase: string; done: number; total: number; finished: boolean }) => void;
type MockNative = {
  on: boolean;
  listeners: Listener[];
  snapshot: Record<string, unknown>;
  nextStatus: string;
  scans: number;
  scan: (force: boolean) => Promise<string>;
  cancel: () => Promise<void>;
  load: () => Promise<Record<string, unknown>>;
  addListener: (e: string, cb: Listener) => { remove: () => void };
};
const mockNative: MockNative = {
  on: false,
  listeners: [] as Listener[],
  snapshot: {} as Record<string, unknown>,
  nextStatus: 'done',
  scans: 0,
  scan: jest.fn(async (_force: boolean): Promise<string> => {
    mockNative.scans++;
    mockNative.listeners.forEach((l: Listener) => l({ phase: 'compare', done: 5, total: 10, finished: false }));
    return mockNative.nextStatus;
  }),
  cancel: jest.fn(async () => {}),
  load: jest.fn(async () => mockNative.snapshot),
  addListener: (_e: string, cb: Listener) => {
    mockNative.listeners.push(cb);
    return { remove: () => (mockNative.listeners = mockNative.listeners.filter((l: Listener) => l !== cb)) };
  },
};
jest.mock('../../../modules/smart-clear', () => ({
  get SmartClear() {
    return mockNative.on ? mockNative : null;
  },
}));
let mockAppState: { current: string; cb: ((s: string) => void) | null } = { current: 'active', cb: null };
let mockOS = 'web';
jest.mock('react-native', () => ({
  Platform: {
    get OS() {
      return mockOS;
    },
  },
  AppState: {
    get currentState() {
      return mockAppState.current;
    },
    addEventListener: (_: string, cb: (s: string) => void) => {
      mockAppState.cb = cb;
      return { remove: () => {} };
    },
  },
}));

/* eslint-disable import/first -- the mocks above must be registered first */
import * as store from '../store';
import * as scanner from '../smartclear/scanner';
import { buildPiles } from '../smartclear/piles';

beforeAll(async () => {
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
  await store.init();
});

// Rule 43fj: a one-off fake a test queued but never used (a test that failed half-way) is dropped, so it can never
// answer in the next test. The file's own default fakes stay.
afterEach(() => {
  for (const fn of [mockNative.scan, mockNative.load] as jest.Mock[]) {
    const usual = fn.getMockImplementation();
    fn.mockReset();
    if (usual) fn.mockImplementation(usual);
  }
});

it('drops malformed rows and pairs instead of crashing', async () => {
  const s = scanner.parseScored([
    null,
    { id: 3 },
    { id: 'a', time: 'x', w: NaN, video: 'yes', sharp: Infinity, burstPick: true },
    { id: 'b', time: 5, w: 10, h: 20, video: false, burst: 'B', burstPick: true, hidden: true, sharp: 12.5, hash: 'ff' },
  ]);
  expect(s.map(x => x.id)).toEqual(['a', 'b']);
  expect(s[0]).toMatchObject({ time: 0, w: 0, video: false, sharp: undefined, burstPick: undefined });
  expect(s[1]).toMatchObject({ time: 5, burst: 'B', burstPick: true, hidden: true, sharp: 12.5, hash: 'ff' });
  expect(
    scanner.parsePairs([['a', 'b', 0.1], ['a', 'b'], ['a', 2, 0.1], ['a', 'b', NaN], 'x', ['c', 'd', 0.2]]),
  ).toEqual([
    ['a', 'b', 0.1],
    ['c', 'd', 0.2],
  ]);
});

it('on a phone without the native scanner the scan fails instead of running the made-up preview scan', async () => {
  mockOS = 'ios';
  const r = await scanner.scan();
  mockOS = 'web';
  expect(r).toBe('failed');
  expect(scanner.getScan().status).toBe('failed');
  expect(scanner.getScan().scored).toHaveLength(0);
  expect(scanner.getScan().pairs).toHaveLength(0);
});

it('the web preview scan fills every kind of pile and hands hidden burst frames to the store', async () => {
  const done = scanner.scan();
  await jest.advanceTimersByTimeAsync(10_000);
  expect(await done).toBe('done');
  const s = scanner.getScan();
  expect(s.status).toBe('done');
  const r = buildPiles(s.scored, s.pairs, { kept: new Set(), tossed: new Set() });
  const kinds = r.piles.map(p => p.kind).sort();
  expect(kinds).toEqual(['bigVideos', 'blurry', 'bursts', 'copies', 'dark', 'recordings', 'screenshots', 'similar']);
  // Hidden frames are markable, binnable photos, never in the month sessions.
  const hidden = s.scored.filter(x => x.hidden);
  expect(hidden.length).toBe(15);
  const st = store.getState();
  expect(hidden.every(h => st.byId.has(h.id) && st.hidden.has(h.id))).toBe(true);
  expect(st.items.some(i => i.id.includes('-b'))).toBe(false);
  // Every burst pile set keeps its picked frame.
  const bursts = r.piles.find(p => p.kind === 'bursts')!;
  for (const g of bursts.groups) expect(g.keepers.some(id => !id.includes('-b'))).toBe(true);
});

it('a scan cancelled by going to the background starts again on return; a second call joins the running one', async () => {
  mockNative.on = true;
  mockNative.snapshot = {
    scored: [
      { id: 'p0', time: 1, video: false },
      { id: 'h1', time: 2, video: false, hidden: true, burst: 'B' },
    ],
    pairs: [['p0', 'h1', 0.1]],
    report: { photos: 1 },
  };
  mockNative.nextStatus = 'cancelled';
  mockAppState.current = 'background';
  const a = scanner.scan();
  const b = scanner.scan();
  expect(a).toBe(b);
  expect(await a).toBe('cancelled');
  expect(mockNative.scans).toBe(1);
  expect(scanner.getScan().status).toBe('cancelled');
  // The frames show once they are saved (one transaction after the piles).
  await jest.advanceTimersByTimeAsync(1);
  expect(store.getState().hidden.has('ph://h1')).toBe(true);
  // Round 4 (rule 43bt): a scan only adds to the frame index; the demo's frames leave it only on Photos' word (this
  // mock store cannot ask), never because a newer scan left them out.
  expect(store.getState().hidden.size).toBeGreaterThan(1);

  mockNative.nextStatus = 'done';
  mockAppState.current = 'active';
  mockAppState.cb!('active');
  await jest.advanceTimersByTimeAsync(10_000);
  expect(mockNative.scans).toBe(2);
  expect(scanner.getScan().status).toBe('done');
  expect(scanner.getScan().pairs).toEqual([['ph://p0', 'ph://h1', 0.1]]);

  // A cancel the person asked for is not restarted.
  mockNative.nextStatus = 'cancelled';
  mockAppState.current = 'background';
  const c = scanner.scan();
  scanner.cancel();
  await c;
  mockAppState.cb!('active');
  await jest.advanceTimersByTimeAsync(10_000);
  expect(mockNative.scans).toBe(3);
});

it('41w: a slow read of an earlier pass that lands after the finished scan does not put the older piles back', async () => {
  mockNative.on = true;
  mockAppState.current = 'active';
  const older = { scored: [{ id: 'old1', time: 1, video: false }], pairs: [], report: { pass: 1 } };
  const newer = {
    scored: [
      { id: 'new1', time: 1, video: false },
      { id: 'new2', time: 2, video: false },
    ],
    pairs: [['new1', 'new2', 0.1]],
    report: { pass: 2 },
  };
  let releaseOlder: (s: Record<string, unknown>) => void = () => {};
  (mockNative.load as jest.Mock)
    .mockImplementationOnce(() => new Promise<Record<string, unknown>>(r => (releaseOlder = r)))
    .mockImplementationOnce(async () => newer);
  (mockNative.scan as jest.Mock).mockImplementationOnce(async () => {
    mockNative.scans++;
    // The first pass finishes: its read starts, and is slow.
    mockNative.listeners.forEach((l: Listener) => l({ phase: 'compare', done: 10, total: 10, finished: true }));
    return 'done';
  });
  expect(await scanner.scan()).toBe('done');
  expect(scanner.getScan().scored.map(s => s.id)).toEqual(['ph://new1', 'ph://new2']);
  releaseOlder(older);
  await jest.advanceTimersByTimeAsync(10);
  expect(scanner.getScan().scored.map(s => s.id)).toEqual(['ph://new1', 'ph://new2']);
  expect(scanner.getScan().report).toEqual({ pass: 2 });
});
