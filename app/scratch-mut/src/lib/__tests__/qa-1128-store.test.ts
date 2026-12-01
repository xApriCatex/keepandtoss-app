/// <reference types="jest" />
// Codex read of the 1.1.1 update, 2026-11-28 (codex/runs/20261128-071941-kt-1.1.1-update-read.md.last.txt): the store
// side, findings 1, 2, 5 and 6. Seeded from what the live 1.1.0 saved (fixtures/saved-v1.1.0.json), as
// upgrade-v110.test.ts. Each test failed on 5d778f8, before its fix.
import saved from './fixtures/saved-v1.1.0.json';
import { diskFull, must, newPhone, relaunch, sq } from './saved-db';

const mockFiles: Record<string, string> = {};
const mockSecrets: Record<string, string> = {};
const mockDeleted: string[][] = [];
const FRAME1 = 'ph://FRAME1-BBBB/L0/001';
const FRAME2 = 'ph://FRAME2-BBBB/L0/001';
const id = (i: number) => `ph://ID${i}-AAAA/L0/001`;
/** What the phone's Photos library holds now; `kill`: a delete removes the photos, then the app is killed before the
 *  answer reaches it (the promise never settles). */
const mockLib = { photos: new Set<string>(), kill: false };
jest.mock('../library', () => ({
  checkAccess: async () => 'all',
  askAccess: async () => 'all',
  loadItems: async () =>
    Array.from({ length: 12 }, (_, i) => `ph://ID${i}-AAAA/L0/001`)
      .filter(i => mockLib.photos.has(i))
      .map(i => ({ id: i, time: new Date(2026, 9, 1 + Number(i.slice(7, -12))).getTime(), video: false, duration: null, screenshot: false })),
  deleteItems: async (ids: string[]) => {
    mockDeleted.push([...ids]);
    for (const i of ids) mockLib.photos.delete(i);
    if (mockLib.kill) return new Promise(() => {});
    return 'deleted';
  },
  onLibraryChange: () => () => {},
  check: async (ids: readonly string[]) =>
    new Map(
      ids.filter(i => mockLib.photos.has(i)).map(i => [i, { id: i, fav: false, away: false, pick: false, frame: i.includes('FRAME'), edited: false }]),
    ),
  isFavorite: async () => false,
  stillListed: async (items: { id: string }[]) => new Set(items.map(i => i.id)),
}));
jest.mock('react', () => ({ ...jest.requireActual('react'), useSyncExternalStore: (_s: unknown, get: () => unknown) => get() }));
jest.mock('expo-store-review', () => ({ isAvailableAsync: async () => false, requestReview: async () => {} }));
jest.mock('../storage', () => ({
  readText: async (n: string) => mockFiles[n] ?? null,
  writeText: async (n: string, t: string) => {
    mockFiles[n] = t;
  },
  removeText: async (n: string) => {
    delete mockFiles[n];
  },
  readSecret: async (k: string) => mockSecrets[k] ?? null,
  writeSecret: async (k: string, v: string) => {
    mockSecrets[k] = v;
  },
}));

type Store = typeof import('../store');
jest.setTimeout(30000);
const wait = (ms = 50) => new Promise(r => setTimeout(r, ms));
// eslint-disable-next-line @typescript-eslint/no-require-imports
const quota = require('../quota') as typeof import('../quota');
const today = () => quota.dayOf(new Date());

function phone(change?: (f: Record<string, string>) => void, used = 7) {
  for (const k of Object.keys(mockFiles)) delete mockFiles[k];
  for (const k of Object.keys(mockSecrets)) delete mockSecrets[k];
  mockDeleted.length = 0;
  mockLib.photos = new Set([...Array.from({ length: 12 }, (_, i) => id(i)), FRAME1, FRAME2]);
  mockLib.kill = false;
  Object.assign(mockFiles, saved.files);
  change?.(mockFiles);
  mockSecrets.quota = JSON.stringify({ ...JSON.parse(saved.secrets.quota), day: today(), used });
  newPhone();
}
function load(): Store {
  relaunch();
  let store!: Store;
  jest.isolateModules(() => {
    store = require('../store'); // eslint-disable-line @typescript-eslint/no-require-imports
  });
  return store;
}
async function launch(): Promise<Store> {
  const store = load();
  await store.init();
  await wait();
  return store;
}

it('H1: a Keep from the Bin that could not be saved is never deleted by the Delete that follows', async () => {
  phone();
  const store = await launch();
  expect(store.binIds().sort()).toEqual([FRAME1, id(4)].sort());
  // The person taps Keep while saving fails, then Delete once saving works again (the Bin still shows it).
  diskFull(true);
  expect(await store.rescue(id(4))).toBe(false);
  diskFull(false);
  expect(store.getState().tossedSet.has(id(4))).toBe(true); // still a Toss: the Keep was not saved
  expect(await store.emptyBin([FRAME1, id(4)])).toBe(1);
  expect(mockDeleted.flat()).toEqual([FRAME1]);
  expect(must().tossed).toEqual([id(4)]);
  // A later Delete still leaves it: the person asked to keep it.
  expect(await store.emptyBin([id(4)])).toBe(0);
  expect(mockDeleted.flat()).toEqual([FRAME1]);
  // Keep again, now that saving works: it is kept.
  expect(await store.rescue(id(4))).toBe(true);
  expect(must().kept).toContain(id(4));
});

it('M5: choices recovered from the 1.1.0 backup copy keep the free count the keychain holds (no count in the file)', async () => {
  phone(f => {
    f['marks.json.old'] = f['marks.json'];
    delete f['marks.json'];
  }, 3);
  const store = await launch();
  expect([...store.getState().held].sort()).toEqual([FRAME1, id(4)].sort()); // its Tosses held, as before
  expect([...store.getState().kept].sort()).toEqual([id(0), id(1), id(5)]);
  expect(store.freeLeft()).toBe(quota.FREE_PER_DAY - 3);
  expect(must().quota).toMatchObject({ day: today(), used: 3 });
});

it('M6: Photos deleted them but the app was killed before hearing back: the next launch counts them and drops the Tosses; one later restored comes back unsorted', async () => {
  phone();
  const first = await launch();
  mockLib.kill = true;
  void first.emptyBin([FRAME1, id(4)]);
  await wait();
  expect(mockDeleted.flat().sort()).toEqual([FRAME1, id(4)].sort());
  expect(must().pending.sort()).toEqual([FRAME1, id(4)].sort());
  mockLib.kill = false;
  // The app is opened again: Photos no longer has them.
  const second = await launch();
  await wait();
  expect(must()).toMatchObject({ tossed: [], held: [], pending: [], deleted: 4 });
  expect(second.getState().deleted).toBe(4);
  expect(second.binIds()).toEqual([]);
  // Restored from Recently Deleted: a photo to sort again, never a held Toss in the Bin.
  mockLib.photos.add(id(4));
  const third = await launch();
  await wait();
  expect(third.getState().tossedSet.has(id(4))).toBe(false);
  expect(third.getState().held.size).toBe(0);
  expect(must()).toMatchObject({ tossed: [], held: [], deleted: 4 });
});

it('M6: one Photos still has (restored before the app was opened again) stays held, never sent unasked', async () => {
  phone();
  const first = await launch();
  mockLib.kill = true;
  void first.emptyBin([FRAME1, id(4)]);
  await wait();
  mockLib.kill = false;
  mockLib.photos.add(id(4));
  const second = await launch();
  await wait();
  expect(must().tossed).toEqual([id(4)]);
  expect(must().held).toEqual([id(4)]);
  expect(must().deleted).toBe(3);
  expect(await second.emptyBin()).toBe(0);
});

// Last in the file: its stalled transaction is never answered.
it('H2: the first launch after the upgrade, with the save of the keychain count stalled: the app still opens, with the save warning', async () => {
  phone();
  const store = load();
  // Every write of the daily count stalls (iOS holding the database).
  sq().gate = (_n, sql) => (/charge/i.test(sql) && /^\s*(INSERT|UPDATE|REPLACE)/i.test(sql) ? new Promise<void>(() => {}) : undefined);
  jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'] });
  try {
    let started = false;
    void store.init().then(() => (started = true));
    for (let i = 0; i < 60 && !started; i++) await jest.advanceTimersByTimeAsync(1_000);
    expect(started).toBe(true);
    const st = store.getState();
    expect(st.ready).toBe(true);
    expect(st.saveFailed).toBe(true);
    expect([...st.kept].sort()).toEqual([id(0), id(1), id(5)]);
    expect(store.freeLeft()).toBe(quota.FREE_PER_DAY - 7);
    // A change the person makes is refused while it is stuck, never shown as saved.
    expect(await store.decide(id(7), 'toss', true)).toBe(false);
  } finally {
    jest.useRealTimers();
  }
});
