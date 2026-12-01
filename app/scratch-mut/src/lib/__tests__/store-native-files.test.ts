/// <reference types="jest" />
// The real store over the phone's own file adapter (storage.native.ts) on a fake disk, importing the files 1.1.0 left
// into the database (SQLite, 2026-11-25). The second outside re-read of 2026-11-25 found the store and the adapter
// disagreeing about the files a cut-off save leaves, which neither suite alone could show; the import now reads those
// same leftovers through the same adapter.
import { asideCopies } from '../db';
import { diskFull, must, newPhone, relaunch } from './saved-db';

const mockDisk: Record<string, string> = {};
/** A move into this name fails (the phone full, say). */
const mockFail = { moveTo: '' };
/** Files iOS cannot get at just now: listed in the folder, but "not there" to the file's own check. */
const mockAway = new Set<string>();
jest.mock('expo-file-system', () => ({
  Paths: { document: 'doc' },
  // The folder's own list (the re-read 6 of 2026-11-25): readText asks it before it calls a file "not there".
  Directory: class {
    list() {
      return Object.keys(mockDisk).map(name => ({ name }));
    }
  },
  File: class {
    name: string;
    constructor(_dir: string, name: string) {
      this.name = name;
    }
    get exists() {
      return this.name in mockDisk && !mockAway.has(this.name);
    }
    async text() {
      return mockDisk[this.name];
    }
    delete() {
      delete mockDisk[this.name];
    }
    create() {
      mockDisk[this.name] = '';
    }
    async write(t: string) {
      mockDisk[this.name] = t;
    }
    async move(to: { name: string }) {
      if (to.name === mockFail.moveTo) throw new Error('disk full');
      mockDisk[to.name] = mockDisk[this.name];
      delete mockDisk[this.name];
      this.name = to.name;
    }
  },
}));
const mockSecret: Record<string, string> = {};
jest.mock('expo-secure-store', () => ({
  getItemAsync: async (k: string) => mockSecret[k] ?? null,
  setItemAsync: async (k: string, v: string) => {
    mockSecret[k] = v;
  },
}));
jest.mock('../storage', () => jest.requireActual('../storage.native'));
jest.mock('../library', () => ({
  checkAccess: async () => 'all',
  askAccess: async () => 'all',
  loadItems: async () => ['A', 'B', 'C'].map(id => ({ id, time: 1, video: false, duration: null, screenshot: false })),
  deleteItems: async () => 'deleted',
  onLibraryChange: () => () => {},
}));
jest.mock('react-native', () => ({
  Platform: { OS: 'ios' },
  AppState: { currentState: 'active', addEventListener: () => ({ remove: () => {} }) },
}));

type Store = typeof import('../store');
const tick = () => new Promise<void>(r => setImmediate(r));
async function settle(n = 40) {
  for (let i = 0; i < n; i++) await tick();
}
/** Opens the app: on this phone again (its database kept), or on a new one. */
async function boot(again = true, before?: () => void): Promise<Store> {
  if (again) relaunch();
  else newPhone();
  before?.();
  let s!: Store;
  jest.isolateModules(() => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    s = require('../store');
  });
  await s.init();
  await settle();
  return s;
}
const aside = () => asideCopies(must().meta.aside ?? null);

beforeEach(() => {
  for (const k of Object.keys(mockDisk)) delete mockDisk[k];
  for (const k of Object.keys(mockSecret)) delete mockSecret[k];
  mockFail.moveTo = '';
  mockAway.clear();
});

it('an empty main file beside a good copy: the copy is imported, a choice after it is saved, and both survive the next launch (High, re-read 2)', async () => {
  mockDisk['marks.json'] = '';
  mockDisk['marks.json.old'] = JSON.stringify({ v: 1, kept: ['A'], tossed: ['B'], deleted: 0 });
  let s = await boot(false);
  expect(s.getState().kept.has('A')).toBe(true);
  expect(s.getState().held.has('B')).toBe(true); // the copy is older than the main file: its Tosses are held
  mockFail.moveTo = 'marks.json'; // a file move failing no longer matters: no choice is saved in a file
  expect(await s.decide('C', 'keep', true)).toBeTruthy();
  await settle();
  mockFail.moveTo = '';
  s = await boot();
  expect([...s.getState().kept].sort()).toEqual(['A', 'C']);
  expect(must()).toMatchObject({ kept: ['A', 'C'], tossed: ['B'], held: ['B'], import: 'clean' });
  expect(mockDisk['marks.json']).toBeUndefined();
  expect(mockDisk['marks.json.old']).toBeUndefined();
});

it('main file and its copy both cut off: the bytes of both are kept aside in the database (Medium, re-read 2)', async () => {
  mockDisk['marks.json'] = '{"v":1,"kept":["A"';
  mockDisk['marks.json.old'] = '{"v":1,"kept":["B"';
  const s = await boot(false);
  expect(s.getState().marksNotice).toBe('unreadable');
  expect(await s.decide('C', 'keep', true)).toBeTruthy();
  await settle();
  expect(aside()).toEqual(['{"v":1,"kept":["A"', '{"v":1,"kept":["B"']);
  expect(must().kept).toEqual(['C']);
});

it('impossible by design: a save that fails half-way leaving only one cut-off copy. A full phone holds the whole import back; both copies are kept aside once it goes in (Medium, re-read 3)', async () => {
  mockDisk['marks.json'] = '{"v":1,"kept":["A"';
  mockDisk['marks.json.old'] = '{"v":1,"kept":["B"';
  let s = await boot(false, () => diskFull(true));
  expect(s.getState().marksLocked).toBe(true);
  expect(await s.decide('C', 'keep', true)).toBe(false);
  expect(mockDisk['marks.json']).toBe('{"v":1,"kept":["A"');
  expect(mockDisk['marks.json.old']).toBe('{"v":1,"kept":["B"');
  s = await boot(); // room again
  expect(s.getState().marksNotice).toBe('unreadable');
  expect(aside()).toEqual(['{"v":1,"kept":["A"', '{"v":1,"kept":["B"']);
});

it('an empty main file with nothing beside it starts fresh and says so', async () => {
  mockDisk['marks.json'] = '';
  const s = await boot(false);
  expect(s.getState().marksNotice).toBe('unreadable');
  expect(await s.decide('C', 'keep', true)).toBeTruthy();
  await settle();
  expect(must().kept).toEqual(['C']);
});

it('a 1.1.0 file iOS cannot get at just now is never imported as "nothing saved"; it is imported once it can be read', async () => {
  mockDisk['marks.json'] = JSON.stringify({ v: 1, kept: ['A'], tossed: ['B'], deleted: 2 });
  mockAway.add('marks.json');
  const s = await boot(false);
  expect(s.getState().marksLocked).toBe(true);
  expect(await s.decide('C', 'toss', true)).toBe(false);
  expect(must().import).toBeNull();
  mockAway.clear();
  await s.retrySave();
  await settle();
  expect(s.getState().marksLocked).toBe(false);
  expect(must()).toMatchObject({ kept: ['A'], tossed: ['B'], held: [], deleted: 2, import: 'done' });
});
