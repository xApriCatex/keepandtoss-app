/// <reference types="jest" />
// The real store over the phone's own file adapter (storage.native.ts) on a fake disk. The second outside re-read of
// 2026-11-25 found the two disagreeing about the files a cut-off save leaves, which neither suite alone could show.
const mockDisk: Record<string, string> = {};
/** A move into this name fails (the phone full, say). */
const mockFail = { moveTo: '' };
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
      return this.name in mockDisk;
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
/** Opens the app afresh on the same disk. */
async function boot(): Promise<Store> {
  let s!: Store;
  jest.isolateModules(() => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    s = require('../store');
  });
  await s.init();
  await settle();
  return s;
}

beforeEach(() => {
  for (const k of Object.keys(mockDisk)) delete mockDisk[k];
  for (const k of Object.keys(mockSecret)) delete mockSecret[k];
  mockFail.moveTo = '';
});

it('an empty main file beside a good copy: the good copy survives a save that fails half-way (High, re-read 2)', async () => {
  mockDisk['marks.json'] = '';
  mockDisk['marks.json.old'] = JSON.stringify({ v: 1, kept: ['A'], tossed: [], deleted: 0 });
  let s = await boot();
  expect(s.getState().kept.has('A')).toBe(true);
  mockFail.moveTo = 'marks.json'; // the move that puts the new file in place fails
  s.decide('C', 'keep', true);
  await settle();
  mockFail.moveTo = '';
  s = await boot();
  expect(s.getState().kept.has('A')).toBe(true);
});

it('main file and its copy both cut off: the bytes of both are kept aside (Medium, re-read 2)', async () => {
  mockDisk['marks.json'] = '{"v":1,"kept":["A"';
  mockDisk['marks.json.old'] = '{"v":1,"kept":["B"';
  const s = await boot();
  expect(s.getState().marksNotice).toBe('unreadable');
  s.decide('C', 'keep', true);
  await settle();
  expect(s.asideCopies(mockDisk['marks.unreadable.json'])).toEqual(['{"v":1,"kept":["A"', '{"v":1,"kept":["B"']);
  expect(JSON.parse(mockDisk['marks.json']).kept).toEqual(['C']);
});

it('both cut-off copies stay kept aside when the save after them fails half-way and the app opens again (Medium, re-read 3)', async () => {
  mockDisk['marks.json'] = '{"v":1,"kept":["A"';
  mockDisk['marks.json.old'] = '{"v":1,"kept":["B"';
  let s = await boot();
  mockFail.moveTo = 'marks.json'; // the main file moves over the second copy, then the new file cannot go in place
  s.decide('C', 'keep', true);
  await settle();
  mockFail.moveTo = '';
  s = await boot(); // only the first cut-off copy is left beside the main file now
  expect(s.getState().marksNotice).toBe('unreadable');
  expect(s.asideCopies(mockDisk['marks.unreadable.json'])).toEqual(['{"v":1,"kept":["A"', '{"v":1,"kept":["B"']);
});

it('an empty main file with nothing beside it starts fresh and says so', async () => {
  mockDisk['marks.json'] = '';
  const s = await boot();
  expect(s.getState().marksNotice).toBe('unreadable');
  s.decide('C', 'keep', true);
  await settle();
  expect(JSON.parse(mockDisk['marks.json']).kept).toEqual(['C']);
});
