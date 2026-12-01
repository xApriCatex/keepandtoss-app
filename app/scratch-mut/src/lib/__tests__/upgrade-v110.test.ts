/// <reference types="jest" />
// B4 of PLAYBOOK-blindspots.md for the move to the database: fixtures/saved-v1.1.0.json is what the live 1.1.0 code
// itself saved (build 18, commit a944e03, run from its own code, not written by hand). Every choice, the burst frame in
// the Bin, the deleted count and the daily count must come across into the database; the files go only on a later
// launch; a damaged or backup-only file still loses nothing and sends nothing to delete unasked.
import saved from './fixtures/saved-v1.1.0.json';
import { must, newPhone, relaunch } from './saved-db';

const mockFiles: Record<string, string> = {};
const mockSecrets: Record<string, string> = {};
const mockDeleted: string[][] = [];
const FRAME1 = 'ph://FRAME1-BBBB/L0/001';
const FRAME2 = 'ph://FRAME2-BBBB/L0/001';
const id = (i: number) => `ph://ID${i}-AAAA/L0/001`;
jest.mock('../library', () => ({
  checkAccess: async () => 'all',
  askAccess: async () => 'all',
  loadItems: async () =>
    Array.from({ length: 12 }, (_, i) => ({
      id: `ph://ID${i}-AAAA/L0/001`,
      time: new Date(2026, 9, 1 + i).getTime(),
      video: i === 3,
      duration: i === 3 ? 12 : null,
      screenshot: i === 5,
    })),
  deleteItems: async (ids: string[]) => {
    mockDeleted.push([...ids]);
    return 'deleted';
  },
  onLibraryChange: () => () => {},
  // Photos' own word on each photo (a phone always has one): the burst frames are frames, nothing is a favourite.
  check: async (ids: readonly string[]) =>
    new Map(ids.map(i => [i, { id: i, fav: false, away: false, pick: false, frame: i.includes('FRAME'), edited: false }])),
  isFavorite: async () => false,
  stillListed: async (items: { id: string }[]) => new Set(items.map(i => i.id)),
}));
jest.mock('react', () => ({ ...jest.requireActual('react'), useSyncExternalStore: (_s: unknown, get: () => unknown) => get() }));
jest.mock('expo-store-review', () => ({ isAvailableAsync: async () => false, requestReview: async () => {} }));
/** A 1.1.0 file read that never answers (iOS stuck on the file). */
const mockHang = { read: false };
jest.mock('../storage', () => ({
  readText: (n: string) => (mockHang.read ? new Promise<string | null>(() => {}) : Promise.resolve(mockFiles[n] ?? null)),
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
// The kill loop reopens the app at every statement: a busy PC can take it past jest's 5 s; a hang still fails.
jest.setTimeout(30000);
const wait = (ms = 50) => new Promise(r => setTimeout(r, ms));
// eslint-disable-next-line @typescript-eslint/no-require-imports
const quota = require('../quota') as typeof import('../quota');
const today = () => quota.dayOf(new Date());

/** The phone as 1.1.0 left it, with `change` applied to its files. */
function phone(change?: (f: Record<string, string>) => void) {
  for (const k of Object.keys(mockFiles)) delete mockFiles[k];
  for (const k of Object.keys(mockSecrets)) delete mockSecrets[k];
  mockDeleted.length = 0;
  Object.assign(mockFiles, saved.files);
  change?.(mockFiles);
  mockSecrets.quota = JSON.stringify({ ...JSON.parse(saved.secrets.quota), day: today() });
  newPhone();
}
async function launch(): Promise<Store> {
  relaunch();
  let store!: Store;
  jest.isolateModules(() => {
    store = require('../store'); // eslint-disable-line @typescript-eslint/no-require-imports
  });
  await store.init();
  await wait();
  return store;
}
const KEPT = [id(0), id(1), id(5)];

it('everything 1.1.0 saved comes across: choices, the burst frame in the Bin, the deleted count and the daily count', async () => {
  phone();
  const store = await launch();
  const st = store.getState();
  expect(st.marksNotice).toBeNull();
  expect(st.marksLocked).toBe(false);
  expect([...st.kept].sort()).toEqual(KEPT);
  expect([...st.tossed].sort()).toEqual([FRAME1, id(4)].sort());
  expect(st.held.size).toBe(0);
  expect(st.deleted).toBe(2);
  expect(store.freeLeft()).toBe(quota.FREE_PER_DAY - 7);
  expect(st.hidden.has(FRAME1) && st.hidden.has(FRAME2)).toBe(true);
  expect(store.binIds().sort()).toEqual([FRAME1, id(4)].sort());
  const db = must();
  expect(db).toMatchObject({ kept: KEPT, deleted: 2, import: 'done', held: [], pending: [] });
  expect(db.tossed.sort()).toEqual([FRAME1, id(4)].sort());
  expect(db.hidden).toEqual([FRAME1, FRAME2]);
  expect(db.quota).toMatchObject({ day: today(), used: 7 });
  // Kept until a later launch sees the import committed.
  expect(mockFiles['marks.json']).toBe(saved.files['marks.json']);
  expect(mockFiles['hidden.json']).toBe(saved.files['hidden.json']);

  // Emptying the Bin sends exactly the two Tosses, the burst frame among them, and nothing kept.
  expect(await store.emptyBin()).toBe(2);
  expect(mockDeleted).toEqual([[FRAME1, id(4)].sort()].map(a => expect.arrayContaining(a)));
  expect(mockDeleted.flat().some(x => KEPT.includes(x))).toBe(false);
  await wait();
  expect(must()).toMatchObject({ deleted: 4, tossed: [], pending: [] });
});

it('the second launch reads only the database, then removes the old choice files; the view files stay; a third changes nothing', async () => {
  phone();
  const look = (s: Store) => {
    const st = s.getState();
    return { kept: [...st.kept].sort(), tossed: [...st.tossed].sort(), deleted: st.deleted, left: s.freeLeft(), bin: s.binIds().sort() };
  };
  const first = look(await launch());
  const second = look(await launch());
  expect(second).toEqual(first);
  expect(must().import).toBe('clean');
  expect(mockFiles['marks.json']).toBeUndefined();
  expect(mockFiles['hidden.json']).toBeUndefined();
  expect(mockFiles).toMatchObject({ view: 'list', last: '2026-10', batches: '1', showSorted: '1' });
  const disk = JSON.stringify({ files: mockFiles, secrets: mockSecrets, db: must() });
  expect(look(await launch())).toEqual(first);
  expect(JSON.stringify({ files: mockFiles, secrets: mockSecrets, db: must() })).toBe(disk);
});

it('a cut-off main file beside 1.1.0 backup copy: the copy comes across, its Tosses stay in the Bin but held, and Empty Bin sends none of them', async () => {
  phone(f => {
    f['marks.json.old'] = f['marks.json'];
    f['marks.json'] = f['marks.json'].slice(0, 30);
  });
  const store = await launch();
  const st = store.getState();
  expect(st.marksNotice).toBe('repaired');
  expect([...st.kept].sort()).toEqual(KEPT);
  expect([...st.held].sort()).toEqual([FRAME1, id(4)].sort());
  // 1.1.0 kept the daily count in the keychain alone, untouched by the file's damage: its count stands (Codex 1.1.1 M5).
  expect(store.freeLeft()).toBe(quota.FREE_PER_DAY - 7);
  const r = await store.emptyBin();
  expect(r).toBe(0);
  expect(mockDeleted).toEqual([]);
  expect(must().held.sort()).toEqual([FRAME1, id(4)].sort());
});

it('a damaged burst frame index: its frames stay chosen and its bytes are kept aside, nothing kept is lost', async () => {
  phone(f => {
    f['hidden.json'] = f['hidden.json'].slice(0, 40);
  });
  const store = await launch();
  expect([...store.getState().kept].sort()).toEqual(KEPT);
  const db = must();
  expect(db.tossed.sort()).toEqual([FRAME1, id(4)].sort());
  expect(db.meta.aside).toBe(saved.files['hidden.json'].slice(0, 40));
});

it('a kill part-way through the first launch import leaves the 1.1.0 files alone, and the next launch imports them whole', async () => {
  phone();
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { sq } = require('./saved-db') as typeof import('./saved-db');
  let at = 1;
  for (; ; at++) {
    phone();
    relaunch();
    sq().killAt = at;
    let store!: Store;
    jest.isolateModules(() => {
      store = require('../store'); // eslint-disable-line @typescript-eslint/no-require-imports
    });
    // Waits until this launch was killed or finished, so none of it runs on after the test (or into the next launch).
    // On a test clock that is dropped afterwards: a killed launch's own time limits never fire, so it never wakes up
    // later (on a phone it is gone) and cannot run on into the next launch or the next test file.
    let finished = false;
    jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'] });
    try {
      void store.init().then(() => (finished = true));
      for (let i = 0; i < 500 && !finished && !sq().dead; i++) await jest.advanceTimersByTimeAsync(10);
    } finally {
      jest.useRealTimers();
    }
    const reached = sq().dead;
    expect(reached || finished).toBe(true);
    expect(mockFiles['marks.json']).toBe(saved.files['marks.json']);
    expect(mockFiles['hidden.json']).toBe(saved.files['hidden.json']);
    const again = await launch();
    expect([...again.getState().kept].sort()).toEqual(KEPT);
    expect(must()).toMatchObject({ kept: KEPT, deleted: 2 });
    // 'clean' when the kill came after the import had committed: this launch then removed the files, as it should.
    expect(['done', 'clean']).toContain(must().import);
    expect(must().tossed.sort()).toEqual([FRAME1, id(4)].sort());
    if (!reached) break; // the first launch finished before statement `at`: every statement has been killed once
  }
  expect(at).toBeGreaterThan(10); // the import really ran through many statements, each one a kill point
}, 120_000);

it('a 1.1.0 file read that never answers: the app leaves its splash screen locked (nothing chosen can be lost), and Try again imports it all', async () => {
  phone();
  relaunch();
  mockHang.read = true;
  jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'] });
  try {
    let store!: Store;
    jest.isolateModules(() => {
      store = require('../store'); // eslint-disable-line @typescript-eslint/no-require-imports
    });
    let started = false;
    void store.init().then(() => (started = true));
    for (let i = 0; i < 30 && !started; i++) await jest.advanceTimersByTimeAsync(1_000);
    expect(started).toBe(true);
    expect(store.getState().marksLocked).toBe(true);
    expect(await store.decide(id(7), 'toss', true)).toBe(false);
    expect(must().import).toBeNull();
    expect(mockFiles['marks.json']).toBe(saved.files['marks.json']);
    mockHang.read = false;
    const again = store.retrySave();
    for (let i = 0; i < 5; i++) await jest.advanceTimersByTimeAsync(1_000);
    await again;
    expect(store.getState().marksLocked).toBe(false);
    expect([...store.getState().kept].sort()).toEqual(KEPT);
    expect(must()).toMatchObject({ kept: KEPT, deleted: 2, import: 'done' });
  } finally {
    mockHang.read = false;
    jest.useRealTimers();
  }
});
