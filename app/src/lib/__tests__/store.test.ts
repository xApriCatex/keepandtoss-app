/// <reference types="jest" />
// The store against a fake photo library: the daily cap, undo, the bin, and a refused delete.
import type { Item } from '../sessions';
import { diskFull, must } from './saved-db';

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
    mockFiles[n] = t;
  },
  removeText: async (n: string) => {
    delete mockFiles[n];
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

it('stops a free user at the daily cap, and undo gives a swipe back', async () => {
  let last: Awaited<ReturnType<typeof store.decide>> = false;
  for (let i = 0; i < FREE_PER_DAY; i++) {
    last = await store.decide(`p${i}`, i % 2 ? 'keep' : 'toss', false);
    expect(last).toBeTruthy();
  }
  expect(store.freeLeft()).toBe(0);
  expect(await store.decide('p100', 'keep', false)).toBe(false);
  expect(store.getState().kept.has('p100')).toBe(false);

  expect(last && last.charged).toBe(dayOf(new Date()));
  await store.unmark('p99', last ? last.charged : null);
  expect(store.freeLeft()).toBe(1);
  expect(await store.decide('p99', 'toss', false)).toBeTruthy();
  expect(store.freeLeft()).toBe(0);
});

it('lets Unlimited past the cap without counting', async () => {
  expect(await store.decide('p100', 'keep', true)).toMatchObject({ charged: null });
  expect(store.freeLeft()).toBe(0);
});

it('deciding the same photo twice costs nothing', async () => {
  const before = store.getState().quota;
  expect(await store.decide('p0', 'keep', false)).toMatchObject({ charged: null });
  expect(store.getState().quota).toBe(before);
});

it('undoing a swipe charged on an earlier day gives nothing back today', async () => {
  const left = store.freeLeft();
  await store.unmark('p98', '2000-01-01');
  expect(store.freeLeft()).toBe(left);
  expect(store.getState().kept.has('p98') || store.getState().tossed.includes('p98')).toBe(false);
  await store.decide('p98', 'keep', true);
});

it('a choice shows only once it is saved', async () => {
  const p = store.decide('p101', 'toss', true);
  expect(store.getState().tossed).not.toContain('p101');
  await p;
  expect(store.getState().tossed).toContain('p101');
  expect(must().tossed).toContain('p101');
});

it('rescue moves a photo from the bin to kept', async () => {
  const n = store.binIds().length;
  await store.rescue('p0');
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
  expect(must().deleted).toBe(n);
  expect(must().tossed).toEqual([]);
  expect(must().pending).toEqual([]);
  expect(mockLib.deleted).toHaveLength(n);
});

it('start over forgets marks but deletes nothing', async () => {
  const count = store.getState().items.length;
  expect(await store.startOver()).toBe(true);
  expect(must()).toMatchObject({ kept: [], tossed: [], aside: false });
  expect(store.getState().kept.size).toBe(0);
  expect(store.getState().tossed).toHaveLength(0);
  expect(store.getState().items).toHaveLength(count);
});

it('a choice that cannot be saved is refused and shown as not saved; the next try works', async () => {
  diskFull(true);
  expect(await store.decide('p110', 'keep', true)).toBe(false);
  expect(store.getState().saveFailed).toBe(true);
  expect(store.getState().kept.has('p110')).toBe(false);
  expect(must().kept).not.toContain('p110');
  diskFull(false);
  await store.retrySave();
  expect(store.getState().saveFailed).toBe(false);
  expect(await store.decide('p110', 'keep', true)).toBeTruthy();
  expect(must().kept).toContain('p110');
});
