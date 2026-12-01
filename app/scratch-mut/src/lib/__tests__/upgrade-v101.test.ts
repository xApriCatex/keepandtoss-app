/// <reference types="jest" />
// B4 of PLAYBOOK-blindspots.md: people update from the version they have. fixtures/saved-v1.0.1.json is what the
// live 1.0.1 code itself saved (run from its own commit, not written by hand); the new code must load all of it.
import saved from './fixtures/saved-v1.0.1.json';
import { must, sq } from './saved-db';

const mockFiles: Record<string, string> = {};
const mockSecrets: Record<string, string> = {};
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
  deleteItems: async () => 'deleted',
  onLibraryChange: () => () => {},
  isFavorite: async () => false,
  stillListed: async (items: { id: string }[]) => new Set(items.map(i => i.id)),
}));
// Hooks read their value straight away here, so the test sees what the screen would show.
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

it('choices, the bin, the deleted count, the daily count and the view saved by 1.0.1 all load in this version', async () => {
  Object.assign(mockFiles, saved.files);
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const quota = require('../quota') as typeof import('../quota');
  const q = JSON.parse(saved.secrets.quota);
  mockSecrets.quota = JSON.stringify({ ...q, day: quota.dayOf(new Date()) });

  let store!: typeof import('../store');
  let view!: typeof import('../viewPref');
  let review!: typeof import('../review');
  jest.isolateModules(() => {
    /* eslint-disable @typescript-eslint/no-require-imports */
    store = require('../store');
    view = require('../viewPref');
    review = require('../review');
    /* eslint-enable @typescript-eslint/no-require-imports */
  });
  await store.init();
  await new Promise(r => setTimeout(r, 20));
  const st = store.getState();
  expect(st.marksNotice).toBeNull();
  expect(st.marksLocked).toBe(false);
  expect([...st.kept].sort()).toEqual(['ph://ID0-AAAA/L0/001', 'ph://ID1-AAAA/L0/001', 'ph://ID5-AAAA/L0/001']);
  expect(st.tossed).toEqual(['ph://ID4-AAAA/L0/001']);
  expect(st.deleted).toBe(2);
  expect(store.freeLeft()).toBe(quota.FREE_PER_DAY - 6);

  // The first save in the new version keeps everything the old one wrote.
  const id = st.items.find(i => !st.kept.has(i.id) && !st.tossedSet.has(i.id))!.id;
  await store.decide(id, 'keep', false);
  await new Promise(r => setTimeout(r, 50));
  const after = must();
  expect(after.kept).toEqual(expect.arrayContaining(['ph://ID0-AAAA/L0/001', 'ph://ID1-AAAA/L0/001', 'ph://ID5-AAAA/L0/001', id]));
  expect(after.tossed).toEqual(['ph://ID4-AAAA/L0/001']);
  expect(after.deleted).toBe(2);
  // The saved view, last month and emptied-bin count are what the app now uses, not just still on disk.
  expect(view.useView()).toBe('list');
  expect(view.useLast()).toBe('2026-10');
  await review.noteEmptied();
  expect(mockFiles.batches).toBe('2'); // 1.0.1 had emptied once; this is the second, not a fresh first
});

// Rule 43cu: an upgrade happens once. The files 1.0.1 left are imported into the database by the first launch of this
// version, which keeps them; the next launch finds the import committed, reads choices only from the database and only
// then removes the old choice files. Both launches see the same choices; nothing else on disk changes.
it('the 1.0.1 files are imported once: the second launch sees the same choices and only then removes the old choice files', async () => {
  for (const k of Object.keys(mockFiles)) delete mockFiles[k];
  for (const k of Object.keys(mockSecrets)) delete mockSecrets[k];
  Object.assign(mockFiles, saved.files);
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const quota = require('../quota') as typeof import('../quota');
  mockSecrets.quota = JSON.stringify({ ...JSON.parse(saved.secrets.quota), day: quota.dayOf(new Date()) });
  sq().restart();
  sq().wipe();
  const launch = async () => {
    sq().restart();
    let store!: typeof import('../store');
    jest.isolateModules(() => {
      store = require('../store'); // eslint-disable-line @typescript-eslint/no-require-imports
    });
    await store.init();
    await new Promise(r => setTimeout(r, 50));
    const st = store.getState();
    return { kept: [...st.kept].sort(), tossed: st.tossed, deleted: st.deleted, left: store.freeLeft(), notice: st.marksNotice };
  };
  const first = await launch();
  const db1 = must();
  expect(db1.import).toBe('done');
  expect(mockFiles['marks.json']).toBe(saved.files['marks.json']); // kept until a later launch sees the import committed
  const others = JSON.stringify({ files: { ...mockFiles, 'marks.json': undefined }, secrets: mockSecrets });
  const second = await launch();
  expect(second).toEqual(first);
  expect(first.kept).toEqual(['ph://ID0-AAAA/L0/001', 'ph://ID1-AAAA/L0/001', 'ph://ID5-AAAA/L0/001']);
  expect(first.notice).toBeNull();
  const db2 = must();
  expect({ ...db2, import: null, meta: { ...db2.meta, import: '' } }).toEqual({ ...db1, import: null, meta: { ...db1.meta, import: '' } });
  expect(db2.import).toBe('clean');
  expect(mockFiles['marks.json']).toBeUndefined();
  expect(JSON.stringify({ files: { ...mockFiles, 'marks.json': undefined }, secrets: mockSecrets })).toBe(others);
  // A third launch changes nothing at all.
  const disk = JSON.stringify({ files: mockFiles, secrets: mockSecrets, db: must() });
  expect(await launch()).toEqual(first);
  expect(JSON.stringify({ files: mockFiles, secrets: mockSecrets, db: must() })).toBe(disk);
});
