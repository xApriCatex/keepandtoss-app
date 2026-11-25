/// <reference types="jest" />
// Smart Clear set commits against a fake library: one charge per new photo, all-or-nothing, undo refunds.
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

it('charges one per newly marked photo, de-duplicated, and skips photos already marked', async () => {
  expect(await store.decide('p0', 'keep', false)).toBeTruthy();
  const r = await store.decideMany(
    [
      { id: 'p0', kind: 'toss' },
      { id: 'p1', kind: 'keep' },
      { id: 'p2', kind: 'toss' },
      { id: 'p2', kind: 'keep' },
      { id: 'nope', kind: 'toss' },
    ],
    false,
  );
  expect(r).toMatchObject({ charged: dayOf(new Date()), ids: ['p1', 'p2'], toss: ['p2'] });
  expect(store.freeLeft()).toBe(FREE_PER_DAY - 3);
  const s = store.getState();
  expect(s.kept.has('p0')).toBe(true);
  expect(s.tossedSet.has('p0')).toBe(false);
  expect(s.kept.has('p1')).toBe(true);
  expect(s.tossedSet.has('p2')).toBe(true);
});

it('a double commit costs nothing the second time', async () => {
  const left = store.freeLeft();
  expect(await store.decideMany([{ id: 'p1', kind: 'keep' }, { id: 'p2', kind: 'toss' }], false)).toMatchObject({ charged: null, ids: [] });
  expect(store.freeLeft()).toBe(left);
});

it('undo of a set gives back exactly what it charged', async () => {
  const left = store.freeLeft();
  const r = await store.decideMany([{ id: 'p3', kind: 'keep' }, { id: 'p4', kind: 'toss' }, { id: 'p5', kind: 'toss' }], false);
  expect(r && 'ids' in r).toBe(true);
  expect(store.freeLeft()).toBe(left - 3);
  if (r && 'ids' in r) await store.unmarkMany(r);
  expect(store.freeLeft()).toBe(left);
  const s = store.getState();
  for (const id of ['p3', 'p4', 'p5']) expect(s.kept.has(id) || s.tossedSet.has(id)).toBe(false);
});

it('an undo charged on another day refunds nothing', async () => {
  const r = await store.decideMany([{ id: 'p6', kind: 'toss' }], false);
  const left = store.freeLeft();
  if (r && 'ids' in r) await store.unmarkMany({ ...r, charged: '2000-01-01' });
  expect(store.freeLeft()).toBe(left);
  expect(store.getState().tossedSet.has('p6')).toBe(false);
});

it('a set bigger than what is left marks nothing and says need and left', async () => {
  const left = store.freeLeft();
  const entries = Array.from({ length: left + 2 }, (_, i) => ({ id: `p${10 + i}`, kind: 'toss' as const }));
  expect(await store.decideMany(entries, false)).toEqual({ need: left + 2, left });
  const s = store.getState();
  expect(entries.some(e => s.tossedSet.has(e.id))).toBe(false);
  expect(store.freeLeft()).toBe(left);
  // Unlimited marks it all and charges nothing.
  const r = await store.decideMany(entries, true);
  expect(r).toMatchObject({ charged: null, ids: entries.map(e => e.id), toss: entries.map(e => e.id) });
  expect(store.freeLeft()).toBe(left);
});

it('hidden burst frames can be marked, binned and deleted, never appear in sessions, and survive a reload', async () => {
  const frame = (id: string): Item => ({ id, time: mockItems[5].time, video: false, duration: null, screenshot: false });
  await store.setHidden([frame('b1'), frame('b2')]);
  expect(store.getState().byId.has('b1')).toBe(true);
  expect(store.getState().items.some(i => i.id === 'b1')).toBe(false);
  expect(await store.decideMany([{ id: 'b1', kind: 'toss' }, { id: 'b2', kind: 'keep' }], true)).toBeTruthy();
  await store.reload();
  expect(store.getState().tossedSet.has('b1')).toBe(true);
  expect(store.binIds()).toContain('b1');
  expect(JSON.parse(mockFiles['hidden.json']).map((i: Item) => i.id)).toEqual(['b1', 'b2']);
  // The scanner no longer reports b2: neither its frame nor its mark goes on the scan's word (rules 43bt, round 4);
  // this mock cannot ask Photos, so both stay.
  await store.setHidden([frame('b1')]);
  await store.reload();
  expect(store.getState().kept.has('b2')).toBe(true);
  expect(store.getState().hidden.has('b2')).toBe(true);
  const before = store.binIds().length;
  mockLib.allow = true;
  const n = await store.emptyBin();
  expect(n).toBe(before);
  expect(store.getState().hidden.has('b1')).toBe(false);
  expect(store.getState().byId.has('b1')).toBe(false);
});
