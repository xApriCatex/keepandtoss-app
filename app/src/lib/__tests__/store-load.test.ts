/// <reference types="jest" />
// Checklists 40p and 41: the saved choices are checked whole before anything changes. A damaged, cut-off, foreign
// or newer-version file is refused with a message and kept aside, never silently overwritten; one bad entry is
// skipped with a notice and the rest still load.
const mockFiles: Record<string, string> = {};
const mockBroken = new Set<string>();
let mockReadGate: Promise<void> | null = null; // holds every read until opened (a slow first read)
// What Photos says right now, which may differ from the scan.
const mockPhotos = { fav: new Set<string>(), hidden: new Set<string>(), fails: false };
jest.mock('../library', () => ({
  checkAccess: async () => 'all',
  askAccess: async () => 'all',
  loadItems: async () =>
    ['a', 'b', 'c', 'z'].map(id => ({ id, time: 1_700_000_000_000, video: false, duration: null, screenshot: false })),
  deleteItems: async () => 'deleted',
  onLibraryChange: () => () => {},
  isFavorite: async (id: string) => {
    if (mockPhotos.fails) throw new Error('Photos busy');
    return mockPhotos.fav.has(id);
  },
  stillListed: async (items: { id: string }[]) => new Set(items.map(i => i.id).filter(id => !mockPhotos.hidden.has(id))),
}));
jest.mock('../storage', () => ({
  readText: async (n: string) => {
    const v = mockFiles[n] ?? null; // what the disk held when the read began
    if (mockReadGate) await mockReadGate;
    if (mockBroken.has(n)) throw new Error('read failed');
    return v;
  },
  writeText: async (n: string, t: string) => {
    if (mockBroken.has(`write:${n}`)) throw new Error('disk full');
    mockFiles[n] = t;
  },
  removeText: async (n: string) => {
    if (mockBroken.has(`remove:${n}`)) throw new Error('file busy');
    for (const k of [n, `${n}.old`, `${n}.tmp`]) delete mockFiles[k];
  },
  discardMain: async (n: string) => {
    if (mockBroken.has(`discard:${n}`)) throw new Error('file busy');
    if (mockFiles[`${n}.old`] !== undefined) delete mockFiles[n];
  },
  readSecret: async (k: string) => mockFiles[`secret:${k}`] ?? null,
  writeSecret: async (k: string, v: string) => {
    mockFiles[`secret:${k}`] = v;
  },
}));

type Store = typeof import('../store');
async function boot(files: Record<string, string>, broken: string[] = []): Promise<Store> {
  for (const k of Object.keys(mockFiles)) delete mockFiles[k];
  mockBroken.clear();
  for (const k of broken) mockBroken.add(k);
  Object.assign(mockPhotos, { fav: new Set(), hidden: new Set(), fails: false });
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
  expect(s.getState().deleted).toBe(4);  // Re-read 2026-11-25: the damaged bytes are kept aside too, and the damaged file moved out of the good copy's way.
  // Re-read 6 2026-11-25: the copy is older than the damaged file, so its Toss of c may have been undone there. Round 5
  // (rule 43ev): it is shown in the Bin but held, never deleted until tossed again, and saved as held.
  expect(s.getState().tossed).toContain('c');
  expect(s.getState().held.has('c')).toBe(true);
  expect(mockFiles['marks.unreadable.json']).toBe('{"v":1,"kept":["a"');
  // The repaired choices are written at once (today counted as used up: the copy's count may be behind).
  expect(JSON.parse(mockFiles['marks.json'])).toMatchObject({ kept: ['a', 'b'], tossed: [], held: ['c'], deleted: 4, quota: { used: 100 } });
  expect(s.getState().marksNotice).toBe('repaired');
  expect(s.getState().marksLocked).toBe(false);
});

it('a damaged main file that cannot be moved out of the way keeps saving off', async () => {
  const s = await boot({ 'marks.json': '{"v":1,"kept":["a"', 'marks.json.old': good }, ['discard:marks.json']);
  expect(s.getState().marksLocked).toBe(true);
  expect(mockFiles['marks.json.old']).toBe(good);
  mockBroken.clear();
  await s.retrySave();
  expect(s.getState().marksLocked).toBe(false);
  expect([...s.getState().kept]).toEqual(['a', 'b']);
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

it('a file that is there but cannot be read stops saving: nothing on disk is overwritten', async () => {
  mockBroken.add('marks.json');
  for (const k of Object.keys(mockFiles)) delete mockFiles[k];
  mockFiles['marks.json'] = good;
  let s!: Store;
  jest.isolateModules(() => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    s = require('../store');
  });
  await s.init();
  expect(s.getState().marksLocked).toBe(true);
  s.decide('z', 'toss', true);
  await s.retrySave();
  await new Promise(r => setTimeout(r, 0));
  expect(mockFiles['marks.json']).toBe(good);
  // Once the file can be read again, the earlier choices and the new one are both kept.
  mockBroken.delete('marks.json');
  await s.retrySave();
  const st = s.getState();
  expect(st.marksLocked).toBe(false);
  expect([...st.kept]).toEqual(['a', 'b']);
  expect(st.tossed).toEqual(['c', 'z']);
  expect(st.deleted).toBe(4);
  expect(JSON.parse(mockFiles['marks.json'])).toEqual({ v: 1, kept: ['a', 'b'], tossed: ['c', 'z'], deleted: 4 });
});

it('a damaged file that cannot be kept aside is not overwritten either', async () => {
  for (const k of Object.keys(mockFiles)) delete mockFiles[k];
  mockBroken.clear();
  mockBroken.add('write:marks.unreadable.json');
  mockFiles['marks.json'] = '{"v":1,"kept":';
  let s!: Store;
  jest.isolateModules(() => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    s = require('../store');
  });
  await s.init();
  expect(s.getState().marksLocked).toBe(true);
  s.decide('z', 'keep', true);
  await s.retrySave();
  expect(mockFiles['marks.json']).toBe('{"v":1,"kept":');
});

it('the daily count is charged only once the choice it paid for is saved', async () => {
  const s = await boot({ 'marks.json': good });
  mockBroken.add('write:marks.json');
  expect(s.decide('z', 'toss', false)).not.toBe(false);
  await new Promise(r => setTimeout(r, 0));
  expect(s.getState().saveFailed).toBe(true);
  // The app could be closed now: the choice is not on disk, so the charge must not be either.
  expect(mockFiles['secret:quota']).toBeUndefined();
  mockBroken.delete('write:marks.json');
  await s.retrySave();
  expect(JSON.parse(mockFiles['marks.json']).tossed).toEqual(['c', 'z']);
  expect(JSON.parse(mockFiles['secret:quota'])).toEqual(s.getState().quota);
});

it('Smart Clear: a photo made a favourite or hidden in Photos after the scan is kept, not binned', async () => {
  const s = await boot({});
  mockPhotos.fav.add('a');
  mockPhotos.hidden.add('b');
  const r = await s.commitSet(
    [
      { id: 'a', kind: 'toss' },
      { id: 'b', kind: 'toss' },
      { id: 'c', kind: 'toss' },
      { id: 'z', kind: 'keep' },
    ],
    true,
  );
  expect(r).toMatchObject({ ids: ['a', 'b', 'c', 'z'] });
  expect(s.getState().tossed).toEqual(['c']);
  expect([...s.getState().kept].sort()).toEqual(['a', 'b', 'z']);
});

it('Smart Clear: when Photos cannot be asked, nothing is decided', async () => {
  const s = await boot({});
  mockPhotos.fails = true;
  expect(await s.commitSet([{ id: 'c', kind: 'toss' }], true)).toBe('unchecked');
  expect(s.getState().tossed).toEqual([]);
  expect(s.getState().kept.size).toBe(0);
});

// Codex pilot read 2 (2026-11-16): Start over must stay over even when the old file could not be read yet.
function fresh(files: Record<string, string>): Store {
  for (const k of Object.keys(mockFiles)) delete mockFiles[k];
  Object.assign(mockFiles, files);
  let s!: Store;
  jest.isolateModules(() => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    s = require('../store');
  });
  return s;
}

it('Start over while the saved file cannot be read: the old choices do not come back once it can', async () => {
  mockBroken.clear();
  mockBroken.add('marks.json');
  const s = fresh({ 'marks.json': good });
  await s.init();
  expect(s.getState().marksLocked).toBe(true);
  s.startOver();
  mockBroken.delete('marks.json');
  await s.retrySave();
  await new Promise(r => setTimeout(r, 0));
  const st = s.getState();
  expect(st.marksLocked).toBe(false);
  expect(st.kept.size).toBe(0);
  expect(st.tossed).toEqual([]);
  expect(JSON.parse(mockFiles['marks.json'])).toMatchObject({ kept: [], tossed: [] });
});

it.each([
  ['good', good],
  ['damaged', '{"v":1,"kept":["a"'],
])('Start over during a slow first read (%s file): nothing old comes back, no damaged copy, no notice', async (_, raw) => {
  mockBroken.clear();
  let open!: () => void;
  mockReadGate = new Promise<void>(r => (open = r));
  const s = fresh({ 'marks.json': raw });
  const booting = s.init();
  s.startOver();
  mockReadGate = null;
  open();
  await booting;
  await s.retrySave();
  await new Promise(r => setTimeout(r, 0));
  const st = s.getState();
  expect(st.kept.size).toBe(0);
  expect(st.tossed).toEqual([]);
  expect(st.marksNotice).toBeNull();
  expect(mockFiles['marks.unreadable.json']).toBeUndefined();
  expect(JSON.parse(mockFiles['marks.json'])).toMatchObject({ kept: [], tossed: [] });
  // Choices made after Start over are saved and survive a later read.
  s.decide('z', 'keep', true);
  await s.retrySave();
  expect(JSON.parse(mockFiles['marks.json']).kept).toEqual(['z']);
});

// Rule 42w: a damaged copy Start over could not remove is removed at the next launch (a note on disk says so), and a
// newer damaged copy saved later under the same name is never removed by that retry.
describe('42w: the damaged copy Start over could not remove', () => {
  const damaged = '{"v":1,"kept":["a"';
  const settle = () => new Promise(r => setTimeout(r, 0));

  it('is removed at the next launch, and the note with it', async () => {
    const s = await boot({ 'marks.json': good, 'marks.unreadable.json': damaged });
    mockBroken.add('remove:marks.unreadable.json');
    s.startOver();
    await settle();
    expect(mockFiles['marks.unreadable.json']).toBe(damaged);
    expect(mockFiles['marks.forget-owed']).toBeDefined();
    mockBroken.clear();
    const next = fresh({ ...mockFiles }); // the app is closed and opened again
    await next.init();
    expect(mockFiles['marks.unreadable.json']).toBeUndefined();
    expect(mockFiles['marks.forget-owed']).toBeUndefined();
  });

  it('an ordinary launch keeps a damaged copy kept aside', async () => {
    const s = fresh({ 'marks.json': good, 'marks.unreadable.json': damaged });
    await s.init();
    expect(mockFiles['marks.unreadable.json']).toBe(damaged);
  });

  it('a newer damaged copy saved since, under the same name, is not removed by the retry', async () => {
    const s = await boot({ 'marks.json': good, 'marks.unreadable.json': damaged });
    mockBroken.add('remove:marks.unreadable.json');
    s.startOver();
    await settle();
    // Next launch: still busy, and the saved file is found damaged again, so a new copy is kept aside.
    const newer = '{"v":1,"kept":["z"';
    const second = fresh({ ...mockFiles, 'marks.json': newer });
    await second.init();
    expect(mockFiles['marks.unreadable.json']).toBe(newer);
    second.decide('a', 'keep', true); // the next save writes a good file over the damaged one
    await second.retrySave();
    expect(JSON.parse(mockFiles['marks.json']).kept).toEqual(['a']);
    mockBroken.clear();
    const third = fresh({ ...mockFiles });
    await third.init();
    expect(mockFiles['marks.unreadable.json']).toBe(newer);
  });
});

// Rule 42w: a Smart Clear commit still asking Photos when Start over is tapped is dropped, never saved afterwards.
it('42w: Start over while a Smart Clear commit is still asking Photos: its choices are dropped', async () => {
  const s = await boot({ 'marks.json': good });
  s.startOver();
  await new Promise(r => setTimeout(r, 0));
  const committing = s.commitSet([{ id: 'z', kind: 'toss' }, { id: 'c', kind: 'keep' }], true); // now asking Photos
  s.startOver();
  const r = await committing;
  expect(r).toMatchObject({ charged: null, ids: [] });
  expect(s.getState().tossed).toEqual([]);
  expect(s.getState().kept.size).toBe(0);
});
