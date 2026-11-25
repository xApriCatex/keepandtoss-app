/// <reference types="jest" />
// The store against a phone-like library: burst frames the photo list cannot see, choices saved by builds 13 to 16
// under the scanner's bare names, a bin whose delete only partly happens, and photos changed in Photos after the scan.
import type { Item } from '../sessions';
import { must } from './saved-db';

const mockPh = (n: number) => `ph://${String(n).padStart(8, '0')}-AAAA/L0/001`;
const mockBare = (id: string) => id.replace(/^ph:\/\//, '');
const mockItems: Item[] = Array.from({ length: 40 }, (_, i) => ({
  id: mockPh(i),
  time: new Date(2026, 9, 1 + (i % 28), 12).getTime(),
  video: false,
  duration: null,
  screenshot: false,
}));
/** Burst frames: in Photos, but not in the photo list. */
const mockFrames: Item[] = [100, 101, 102, 103].map(n => ({ ...mockItems[0], id: mockPh(n) }));
type MockLive = { id: string; fav: boolean; away: boolean; pick: boolean; frame: boolean; edited?: boolean };
const mockLib = {
  gone: new Set<string>(),
  live: {} as Record<string, Partial<MockLive>>,
  askedToDelete: [] as string[][],
  access: 'all' as 'all' | 'limited',
};
const mockFiles: Record<string, string> = {
  // What build 16 left behind: bare names for the frames, and a choice made on two of them.
  'hidden.json': JSON.stringify(mockFrames.map(f => ({ ...f, id: mockBare(f.id) }))),
  'marks.json': JSON.stringify({ v: 1, kept: [mockBare(mockPh(100))], tossed: [mockBare(mockPh(101)), mockPh(5)], deleted: 0 }),
};

jest.mock('../library', () => ({
  checkAccess: async () => mockLib.access,
  askAccess: async () => mockLib.access,
  loadItems: async () => mockItems.filter(i => !mockLib.gone.has(i.id)),
  listId: (id: string) => (id.startsWith('ph://') ? id : `ph://${id}`),
  check: async (ids: string[], deep: boolean) =>
    new Map(
      ids
        .filter(id => !mockLib.gone.has(id))
        .map(id => {
          const frame = mockFrames.some(f => f.id === id);
          const row: MockLive = { id, fav: false, away: false, pick: false, frame, ...(deep ? { edited: false } : {}), ...mockLib.live[id] };
          return [id, row] as const;
        }),
    ),
  // Like Photos: what is not there, or is in the Hidden album, is not deleted and not reported.
  deleteItems: async (ids: string[]) => {
    mockLib.askedToDelete.push(ids);
    const went = ids.filter(id => !mockLib.gone.has(id) && !mockLib.live[id]?.away);
    went.forEach(id => mockLib.gone.add(id));
    return went;
  },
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

/* eslint-disable import/first -- the mocks above must be registered before the store loads */
import * as store from '../store';

const tick = () => new Promise(r => setTimeout(r, 0));

it('choices saved under the scanner’s bare names are carried over to the photo list’s names, not lost', async () => {
  await store.init();
  await store.reload();
  const s = store.getState();
  expect([...s.hidden.keys()].sort()).toEqual(mockFrames.map(f => f.id).sort());
  expect(s.kept.has(mockPh(100))).toBe(true);
  expect(s.tossedSet.has(mockPh(101))).toBe(true);
  expect(s.tossedSet.has(mockPh(5))).toBe(true);
  expect([...s.kept, ...s.tossed].every(id => id.startsWith('ph://'))).toBe(true);
  await tick();
  expect(must().hidden.length).toBeGreaterThan(0);
  expect(must().hidden.every(id => id.startsWith('ph://'))).toBe(true);
  expect(must().tossed).toContain(mockPh(101));
});

it('a set commit keeps what Photos now protects: favourite, edited, picked for its burst, hidden or gone', async () => {
  mockLib.live[mockPh(10)] = { fav: true };
  mockLib.live[mockPh(11)] = { edited: true };
  mockLib.live[mockPh(102)] = { pick: true };
  mockLib.live[mockPh(12)] = { away: true };
  mockLib.gone.add(mockPh(13));
  const ids = [10, 11, 102, 12, 13, 14].map(mockPh);
  expect([...(await store.protectedNow(ids))].sort()).toEqual([10, 11, 102, 12, 13].map(mockPh).sort());
  const r = await store.commitSet(ids.map(id => ({ id, kind: 'toss' as const })), true);
  expect(r).not.toBe('unchecked');
  const s = store.getState();
  expect(s.tossedSet.has(mockPh(14))).toBe(true);
  for (const n of [10, 11, 102, 12]) {
    expect(s.tossedSet.has(mockPh(n))).toBe(false);
    expect(s.kept.has(mockPh(n))).toBe(true);
  }
  // One that is gone is left out altogether: not kept, not binned, not charged.
  expect(s.kept.has(mockPh(13))).toBe(false);
  expect(s.tossedSet.has(mockPh(13))).toBe(false);
  mockLib.live = {};
  mockLib.gone.delete(mockPh(13));
});

it('limited access does not forget burst frames it cannot see, nor the choices made on them', async () => {
  mockLib.access = 'limited';
  mockLib.gone.add(mockPh(101));
  await store.requestAccess();
  expect(store.getState().hidden.has(mockPh(101))).toBe(true);
  mockLib.access = 'all';
  mockLib.gone.delete(mockPh(101));
  await store.requestAccess();
  expect(store.getState().hidden.has(mockPh(101))).toBe(true);
  expect(store.getState().tossedSet.has(mockPh(101))).toBe(true);
});

it('a saved burst frame that has gone from Photos, or been hidden there, is dropped on the next reload', async () => {
  mockLib.gone.add(mockPh(103));
  await store.reload();
  expect(store.getState().hidden.has(mockPh(103))).toBe(false);
  expect(store.getState().hidden.has(mockPh(101))).toBe(true);
  expect(store.getState().byId.has(mockPh(103))).toBe(false);
});

it('emptying the bin counts only what Photos really deleted; a frame it skipped because it is hidden keeps its Toss', async () => {
  // In the bin: 5, 14 (listed) and 101 (a burst frame). 101 is hidden away in Photos before the bin is emptied.
  expect(store.binIds().sort()).toEqual([mockPh(5), mockPh(14), mockPh(101)].sort());
  mockLib.live[mockPh(101)] = { away: true };
  const before = store.getState().deleted;
  const n = await store.emptyBin();
  expect(mockLib.askedToDelete.at(-1)!.sort()).toEqual([mockPh(5), mockPh(14), mockPh(101)].sort());
  expect(n).toBe(2);
  const s = store.getState();
  expect(s.deleted).toBe(before + 2);
  // Re-read 2026-11-25: a frame hidden away still exists; unhidden later it must come back tossed, not undecided.
  expect(s.tossed).toEqual([mockPh(101)]);
  expect(s.hidden.has(mockPh(101))).toBe(true);
  expect(store.binIds()).toEqual([]);
  expect(s.byId.has(mockPh(5))).toBe(false);
  expect(s.items.some(i => i.id === mockPh(14))).toBe(false);
});
