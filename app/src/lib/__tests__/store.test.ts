/// <reference types="jest" />
// The store against a fake photo library: the daily cap, undo, the bin, and a refused delete.
import type { Item } from '../sessions';

const mockItems: Item[] = Array.from({ length: 120 }, (_, i) => ({
  id: `p${i}`,
  time: new Date(2026, 9, 1 + (i % 28), 12).getTime(),
  video: false,
  duration: null,
  screenshot: false,
}));
const mockLib = {
  allow: true,
  deleted: [] as string[],
  diskFull: false,
};
const mockFiles: Record<string, string> = {};

jest.mock('../library', () => ({
  checkAccess: async () => 'all',
  askAccess: async () => 'all',
  loadItems: async () => mockItems.filter(i => !mockLib.deleted.includes(i.id)),
  deleteItems: async (ids: string[]) => {
    if (!mockLib.allow) return 'cancelled';
    mockLib.deleted.push(...ids);
    return 'deleted';
  },
  onLibraryChange: () => () => {},
}));
jest.mock('../storage', () => ({
  readText: async (n: string) => mockFiles[n] ?? null,
  writeText: async (n: string, t: string) => {
    if (mockLib.diskFull) throw new Error('disk full');
    mockFiles[n] = t;
  },
  readSecret: async (k: string) => mockFiles[`secret:${k}`] ?? null,
  writeSecret: async (k: string, v: string) => {
    mockFiles[`secret:${k}`] = v;
  },
}));

/* eslint-disable import/first -- the mocks above must be registered before the store loads */
import * as store from '../store';
import { FREE_PER_DAY, dayOf } from '../quota';

beforeAll(async () => {
  await store.init();
});

it('loads the library', () => {
  expect(store.getState().ready).toBe(true);
  expect(store.getState().items).toHaveLength(120);
});

it('stops a free user at the daily cap, and undo gives a swipe back', () => {
  let last: ReturnType<typeof store.decide> = false;
  for (let i = 0; i < FREE_PER_DAY; i++) {
    last = store.decide(`p${i}`, i % 2 ? 'keep' : 'toss', false);
    expect(last).toBeTruthy();
  }
  expect(store.freeLeft()).toBe(0);
  expect(store.decide('p100', 'keep', false)).toBe(false);
  expect(store.getState().kept.has('p100')).toBe(false);

  expect(last && last.charged).toBe(dayOf(new Date()));
  store.unmark('p99', last ? last.charged : null);
  expect(store.freeLeft()).toBe(1);
  expect(store.decide('p99', 'toss', false)).toBeTruthy();
  expect(store.freeLeft()).toBe(0);
});

it('lets Unlimited past the cap without counting', () => {
  expect(store.decide('p100', 'keep', true)).toEqual({ charged: null });
  expect(store.freeLeft()).toBe(0);
});

it('deciding the same photo twice costs nothing', () => {
  const before = store.getState().quota;
  expect(store.decide('p0', 'keep', false)).toEqual({ charged: null });
  expect(store.getState().quota).toBe(before);
});

it('undoing a swipe charged on an earlier day gives nothing back today', () => {
  const left = store.freeLeft();
  store.unmark('p98', '2000-01-01');
  expect(store.freeLeft()).toBe(left);
  expect(store.getState().kept.has('p98') || store.getState().tossed.includes('p98')).toBe(false);
  store.decide('p98', 'keep', true);
});

it('every choice is saved straight away', async () => {
  store.decide('p101', 'toss', true);
  await new Promise(r => setTimeout(r, 0));
  expect(JSON.parse(mockFiles['marks.json']).tossed).toContain('p101');
});

it('rescue moves a photo from the bin to kept', () => {
  const n = store.binIds().length;
  store.rescue('p0');
  expect(store.binIds()).toHaveLength(n - 1);
  expect(store.getState().kept.has('p0')).toBe(true);
});

it('a refused delete keeps everything in the bin', async () => {
  mockLib.allow = false;
  const n = store.binIds().length;
  expect(await store.emptyBin()).toBe('cancelled');
  expect(store.binIds()).toHaveLength(n);
  expect(store.getState().deleting).toBe(false);
});

it('an allowed delete empties the bin, counts, and saves', async () => {
  mockLib.allow = true;
  const n = store.binIds().length;
  expect(await store.emptyBin()).toBe(n);
  expect(store.binIds()).toHaveLength(0);
  expect(store.getState().deleted).toBe(n);
  expect(store.getState().items).toHaveLength(120 - n);
  expect(JSON.parse(mockFiles['marks.json']).deleted).toBe(n);
  expect(mockLib.deleted).toHaveLength(n);
});

it('start over forgets marks but deletes nothing', () => {
  const count = store.getState().items.length;
  store.startOver();
  expect(store.getState().kept.size).toBe(0);
  expect(store.getState().tossed).toHaveLength(0);
  expect(store.getState().items).toHaveLength(count);
});

it('a failed save is shown, kept, and saved on the next try', async () => {
  mockLib.diskFull = true;
  store.decide('p110', 'keep', true);
  await new Promise(r => setTimeout(r, 0));
  expect(store.getState().saveFailed).toBe(true);
  expect(JSON.parse(mockFiles['marks.json']).kept).not.toContain('p110');
  mockLib.diskFull = false;
  await store.retrySave();
  expect(store.getState().saveFailed).toBe(false);
  expect(JSON.parse(mockFiles['marks.json']).kept).toContain('p110');
});

it('the daily count is charged only once the choice it paid for is saved', async () => {
  const before = mockFiles['secret:quota'] ?? null;
  const id = store.getState().items.find(i => !store.getState().kept.has(i.id) && !store.getState().tossedSet.has(i.id))!.id;
  mockLib.diskFull = true;
  expect(store.decide(id, 'toss', false)).not.toBe(false);
  await new Promise(r => setTimeout(r, 0));
  expect(store.getState().saveFailed).toBe(true);
  // The app could be closed now: the choice is not on disk, so the charge must not be either.
  expect(mockFiles['secret:quota'] ?? null).toBe(before);
  mockLib.diskFull = false;
  await store.retrySave();
  expect(JSON.parse(mockFiles['marks.json']).tossed).toContain(id);
  expect(JSON.parse(mockFiles['secret:quota'])).toEqual(store.getState().quota);
});
