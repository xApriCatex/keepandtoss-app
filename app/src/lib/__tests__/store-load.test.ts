/// <reference types="jest" />
// Checklists 40p and 41: the saved choices are checked whole before anything changes. A damaged, cut-off, foreign
// or newer-version file is refused with a message and kept aside, never silently overwritten; one bad entry is
// skipped with a notice and the rest still load.
const mockFiles: Record<string, string> = {};
jest.mock('../library', () => ({
  checkAccess: async () => 'all',
  askAccess: async () => 'all',
  loadItems: async () =>
    ['a', 'b', 'c', 'z'].map(id => ({ id, time: 1_700_000_000_000, video: false, duration: null, screenshot: false })),
  deleteItems: async () => 'deleted',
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

type Store = typeof import('../store');
async function boot(files: Record<string, string>): Promise<Store> {
  for (const k of Object.keys(mockFiles)) delete mockFiles[k];
  Object.assign(mockFiles, files);
  let store!: Store;
  jest.isolateModules(() => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    store = require('../store');
  });
  await store.init();
  return store;
}
const good = JSON.stringify({ v: 1, kept: ['a', 'b'], tossed: ['c'], deleted: 4 });

it('a good file loads with no message', async () => {
  const s = await boot({ 'marks.json': good });
  const st = s.getState();
  expect([...st.kept]).toEqual(['a', 'b']);
  expect(st.tossed).toEqual(['c']);
  expect(st.deleted).toBe(4);
  expect(st.marksNotice).toBeNull();
  expect(mockFiles['marks.unreadable.json']).toBeUndefined();
});

it.each([
  ['cut off', good.slice(0, 20)],
  ['newer version', JSON.stringify({ v: 2, kept: ['a'], tossed: [], deleted: 0 })],
  ['empty object', '{}'],
  ['not ours', '[1,2,3]'],
  ['kept is not a list', JSON.stringify({ v: 1, kept: 'a', tossed: [] })],
])('%s: refused with a message, the original kept aside', async (_, raw) => {
  const s = await boot({ 'marks.json': raw });
  expect(s.getState().marksNotice).toBe('unreadable');
  expect(s.getState().kept.size).toBe(0);
  expect(mockFiles['marks.unreadable.json']).toBe(raw);
  // A later save writes the new choices; the unreadable bytes are still there to recover.
  s.decide('z', 'keep', true);
  await s.retrySave();
  expect(mockFiles['marks.unreadable.json']).toBe(raw);
  s.dismissMarksNotice();
  expect(s.getState().marksNotice).toBeNull();
});

it('a damaged main file falls back to the copy a save leaves aside', async () => {
  const s = await boot({ 'marks.json': '{"v":1,"kept":["a"', 'marks.json.old': good });
  expect([...s.getState().kept]).toEqual(['a', 'b']);
  expect(s.getState().deleted).toBe(4);
});

it('one bad entry is skipped with a notice and the rest load', async () => {
  const raw = JSON.stringify({ v: 1, kept: ['a', 7, null, 'b', 'a'], tossed: ['c', { x: 1 }, 'b'], deleted: 'lots' });
  const s = await boot({ 'marks.json': raw });
  const st = s.getState();
  expect([...st.kept]).toEqual(['a', 'b']);
  expect(st.tossed).toEqual(['c']);
  expect(st.deleted).toBe(0);
  expect(st.marksNotice).toBe('repaired');
  expect(mockFiles['marks.unreadable.json']).toBe(raw);
});

it('parseMarks checks every field', async () => {
  const s = await boot({});
  expect(s.parseMarks('')).toBeNull();
  expect(s.parseMarks('null')).toBeNull();
  expect(s.parseMarks(JSON.stringify({ kept: [], tossed: [] }))).toEqual({ marks: { kept: new Set(), tossed: [], deleted: 0 }, dropped: 0 });
  expect(s.parseMarks(JSON.stringify({ v: 1, kept: [], tossed: [], deleted: -3 }))!.dropped).toBe(1);
});
