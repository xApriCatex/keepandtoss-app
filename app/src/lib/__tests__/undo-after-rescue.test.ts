/// <reference types="jest" />
// Rule 43cg: undo takes back only the choice it recorded. A photo rescued from the bin (or otherwise re-marked) since
// keeps its newer choice, and no free swipe is given back for a choice undo did not take back.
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

beforeAll(async () => {
  await store.init();
});

it('undoing a toss after the photo was rescued from the bin keeps the rescue and refunds nothing', async () => {
  const r = await store.decide('p1', 'toss', false);
  expect(r && r.charged).toBeTruthy();
  await store.rescue('p1');
  const left = store.freeLeft();
  await store.unmark('p1', r ? r.charged : null, 'toss');
  expect(store.getState().kept.has('p1')).toBe(true);
  expect(store.freeLeft()).toBe(left);
});

it('undoing a toss still in the bin takes it back and refunds it', async () => {
  const r = await store.decide('p2', 'toss', false);
  const left = store.freeLeft();
  await store.unmark('p2', r ? r.charged : null, 'toss');
  expect(store.getState().tossedSet.has('p2')).toBe(false);
  expect(store.freeLeft()).toBe(left + 1);
});

it('undoing a Smart Clear set leaves a photo rescued since, and refunds only what it took back', async () => {
  const c = await store.decideMany(
    [
      { id: 'p3', kind: 'toss' },
      { id: 'p4', kind: 'toss' },
      { id: 'p5', kind: 'keep' },
    ],
    false,
  );
  if (!c || !('ids' in c)) throw new Error('not committed');
  await store.rescue('p3');
  const left = store.freeLeft();
  await store.unmarkMany(c);
  const s = store.getState();
  expect(s.kept.has('p3')).toBe(true);
  expect(s.tossedSet.has('p4')).toBe(false);
  expect(s.kept.has('p5')).toBe(false);
  expect(store.freeLeft()).toBe(left + 2);
});
