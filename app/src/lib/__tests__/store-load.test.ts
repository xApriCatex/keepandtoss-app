/// <reference types="jest" />
// Checklists 40p and 41, now for the one-time import of 1.1.0's files into the SQLite database (2026-11-25): the old
// choices are checked whole before anything changes. A damaged, cut-off, foreign or newer-version file is refused with
// a message and its bytes kept aside in the database; one bad entry is skipped with a notice and the rest still load.
// The old files stay on disk until a later launch finds the import committed. Cases that only existed because choices
// lived in files (a damaged file moved out of the way, a copy that could not be written aside) are named "impossible
// by design" and test what stands in their place.
import { asideCopies } from '../db';
import { diskFull, must, newPhone, relaunch, saved } from './saved-db';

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
    for (const k of [n, `${n}.old`, `${n}.tmp`, `${n}.bad`]) delete mockFiles[k];
  },
  readSecret: async (k: string) => mockFiles[`secret:${k}`] ?? null,
  writeSecret: async (k: string, v: string) => {
    mockFiles[`secret:${k}`] = v;
  },
}));

type Store = typeof import('../store');
/** The app opened: on a new phone with these files, or (keep) the same phone again, its database kept. */
function fresh(files: Record<string, string>, keep = false): Store {
  for (const k of Object.keys(mockFiles)) delete mockFiles[k];
  Object.assign(mockFiles, files);
  if (keep) relaunch();
  else newPhone();
  let s!: Store;
  jest.isolateModules(() => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    s = require('../store');
  });
  return s;
}
async function boot(files: Record<string, string>, broken: string[] = [], keep = false): Promise<Store> {
  mockBroken.clear();
  for (const k of broken) mockBroken.add(k);
  Object.assign(mockPhotos, { fav: new Set(), hidden: new Set(), fails: false });
  const s = fresh(files, keep);
  await s.init();
  return s;
}
const good = JSON.stringify({ v: 1, kept: ['a', 'b'], tossed: ['c'], deleted: 4 });
const aside = () => asideCopies(must().meta.aside ?? null);
const settle = () => new Promise(r => setTimeout(r, 0));

it('a good file is imported with no message, and kept on disk until the next launch', async () => {
  const s = await boot({ 'marks.json': good });
  const st = s.getState();
  expect([...st.kept]).toEqual(['a', 'b']);
  expect(st.tossed).toEqual(['c']);
  expect(st.deleted).toBe(4);
  expect(st.marksNotice).toBeNull();
  expect(must()).toMatchObject({ kept: ['a', 'b'], tossed: ['c'], held: [], deleted: 4, aside: false, import: 'done' });
  expect(mockFiles['marks.json']).toBe(good);
  // The next launch reads the database. A file that changed since is imported again on top (its Keeps come in, its
  // Toss never undoes a Keep, a new Toss would be held) and stays until a launch finds it unchanged (Codex SQLite
  // read 1, High 3).
  const z = JSON.stringify({ v: 1, kept: ['z'], tossed: ['a'], deleted: 0 });
  const again = await boot({ ...mockFiles, 'marks.json': z }, [], true);
  expect([...again.getState().kept].sort()).toEqual(['a', 'b', 'z']);
  expect(mockFiles['marks.json']).toBe(z);
  await boot({ ...mockFiles }, [], true);
  expect(mockFiles['marks.json']).toBeUndefined();
  expect(must().import).toBe('clean');
});

it('no 1.1.0 files at all (a new install): nothing imported, nothing to remove', async () => {
  const s = await boot({});
  expect(s.getState().kept.size).toBe(0);
  expect(s.getState().marksNotice).toBeNull();
  expect(must()).toMatchObject({ kept: [], tossed: [], deleted: 0, import: 'clean' });
});

it.each([
  ['cut off', good.slice(0, 20)],
  ['newer version', JSON.stringify({ v: 2, kept: ['a'], tossed: [], deleted: 0 })],
  ['empty object', '{}'],
  ['not ours', '[1,2,3]'],
  ['kept is not a list', JSON.stringify({ v: 1, kept: 'a', tossed: [] })],
])('%s: refused with a message, the original kept aside in the database', async (_, raw) => {
  const s = await boot({ 'marks.json': raw });
  expect(s.getState().marksNotice).toBe('unreadable');
  expect(s.getState().kept.size).toBe(0);
  expect(aside()).toEqual([raw]);
  // A later choice is saved; the unreadable bytes are still there to recover.
  expect(await s.decide('z', 'keep', true)).toBeTruthy();
  await s.retrySave();
  expect(must().kept).toEqual(['z']);
  expect(aside()).toEqual([raw]);
  s.dismissMarksNotice();
  expect(s.getState().marksNotice).toBeNull();
});

it('a damaged main file falls back to the copy a save left aside; its Tosses are held', async () => {
  const s = await boot({ 'marks.json': '{"v":1,"kept":["a"', 'marks.json.old': good });
  expect([...s.getState().kept]).toEqual(['a', 'b']);
  expect(s.getState().deleted).toBe(4);
  // Re-read 6 2026-11-25: the copy is older than the damaged file, so its Toss of c may have been undone there. Round 5
  // (rule 43ev): it is shown in the Bin but held, never deleted until tossed again, and saved as held.
  expect(s.getState().tossed).toContain('c');
  expect(s.getState().held.has('c')).toBe(true);
  // The copy carries no count (1.1.0 kept it in the keychain alone): the keychain's word stands (Codex 1.1.1 M5).
  expect(must()).toMatchObject({ kept: ['a', 'b'], tossed: ['c'], held: ['c'], deleted: 4 });
  expect(s.freeLeft()).toBe(100);
  expect(aside()).toEqual(['{"v":1,"kept":["a"']);
  expect(s.getState().marksNotice).toBe('repaired');
  expect(s.getState().marksLocked).toBe(false);
  expect(await s.emptyBin()).not.toBe('deleted');
});

it('impossible by design: a damaged main file that cannot be moved out of the way. Nothing is moved; both files stay until the import is confirmed', async () => {
  const s = await boot({ 'marks.json': '{"v":1,"kept":["a"', 'marks.json.old': good });
  expect(s.getState().marksLocked).toBe(false);
  expect(mockFiles['marks.json']).toBe('{"v":1,"kept":["a"');
  expect(mockFiles['marks.json.old']).toBe(good);
  await boot({ ...mockFiles }, [], true);
  expect(mockFiles['marks.json']).toBeUndefined();
  expect(mockFiles['marks.json.old']).toBeUndefined();
  expect(must().held).toEqual(['c']);
});

it('one bad entry is skipped with a notice and the rest load', async () => {
  const raw = JSON.stringify({ v: 1, kept: ['a', 7, null, 'b', 'a'], tossed: ['c', { x: 1 }, 'b'], deleted: 'lots' });
  const s = await boot({ 'marks.json': raw });
  const st = s.getState();
  expect([...st.kept]).toEqual(['a', 'b']);
  expect(st.tossed).toEqual(['c']);
  expect(st.deleted).toBe(0);
  expect(st.marksNotice).toBe('repaired');
  expect(aside()).toEqual([raw]);
});

it('parseMarks checks every field', async () => {
  const s = await boot({});
  expect(s.parseMarks('')).toBeNull();
  expect(s.parseMarks('null')).toBeNull();
  expect(s.parseMarks(JSON.stringify({ kept: [], tossed: [] }))).toEqual({ marks: { kept: new Set(), tossed: [], deleted: 0 }, dropped: 0 });
  expect(s.parseMarks(JSON.stringify({ v: 1, kept: [], tossed: [], deleted: -3 }))!.dropped).toBe(1);
});

it('a file that is there but cannot be read holds the import back: nothing is chosen, nothing on disk changes', async () => {
  const s = await boot({ 'marks.json': good }, ['marks.json']);
  expect(s.getState().marksLocked).toBe(true);
  expect(await s.decide('z', 'toss', true)).toBe(false);
  await s.retrySave();
  await settle();
  expect(mockFiles['marks.json']).toBe(good);
  expect(saved()?.import ?? null).toBeNull(); // nothing imported short
  // Once the file can be read again, the earlier choices load and a new one is saved with them.
  mockBroken.delete('marks.json');
  await s.retrySave();
  expect(s.getState().marksLocked).toBe(false);
  expect(await s.decide('z', 'toss', true)).toBeTruthy();
  const st = s.getState();
  expect([...st.kept]).toEqual(['a', 'b']);
  expect(st.tossed).toEqual(['c', 'z']);
  expect(st.deleted).toBe(4);
  expect(must()).toMatchObject({ kept: ['a', 'b'], tossed: ['c', 'z'], deleted: 4 });
});

it('impossible by design: a damaged file that cannot be kept aside. The copy goes in the same transaction as the import; a full disk holds both back', async () => {
  const s = fresh({ 'marks.json': '{"v":1,"kept":' });
  mockBroken.clear();
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  await (require('expo-sqlite') as { loaded: Promise<void> }).loaded;
  diskFull(true);
  await s.init();
  expect(s.getState().marksLocked).toBe(true);
  expect(await s.decide('z', 'keep', true)).toBe(false);
  expect(mockFiles['marks.json']).toBe('{"v":1,"kept":');
  diskFull(false);
  await s.retrySave();
  expect(s.getState().marksLocked).toBe(false);
  expect(aside()).toEqual(['{"v":1,"kept":']);
  expect(must().import).toBe('done');
});

it('the daily count is charged only once the choice it paid for is saved', async () => {
  const s = await boot({ 'marks.json': good });
  diskFull(true);
  expect(await s.decide('z', 'toss', false)).toBe(false);
  await settle();
  expect(s.getState().saveFailed).toBe(true);
  // The app could be closed now: the choice is not saved, so the charge must not be either.
  expect(s.getState().tossed).toEqual(['c']);
  expect(must().quota).toBeNull();
  expect(mockFiles['secret:quota']).toBeUndefined();
  diskFull(false);
  await s.retrySave();
  expect(await s.decide('z', 'toss', false)).toBeTruthy();
  await settle();
  expect(must().tossed).toEqual(['c', 'z']);
  expect(must().quota?.used).toBe(1);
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
  expect(must().tossed).toEqual(['c']);
});

it('Smart Clear: when Photos cannot be asked, nothing is decided', async () => {
  const s = await boot({});
  mockPhotos.fails = true;
  expect(await s.commitSet([{ id: 'c', kind: 'toss' }], true)).toBe('unchecked');
  expect(s.getState().tossed).toEqual([]);
  expect(s.getState().kept.size).toBe(0);
});

// Codex pilot read 2 (2026-11-16): Start over must stay over even when the old file could not be read yet.
it('impossible by design: Start over before the old choices are read (it waits for them). After the read it empties them for good', async () => {
  const s = await boot({ 'marks.json': good }, ['marks.json']);
  expect(s.getState().marksLocked).toBe(true);
  expect(await s.startOver()).toBe(false);
  mockBroken.delete('marks.json');
  await s.retrySave();
  expect(await s.startOver()).toBe(true);
  await settle();
  const st = s.getState();
  expect(st.marksLocked).toBe(false);
  expect(st.kept.size).toBe(0);
  expect(st.tossed).toEqual([]);
  expect(must()).toMatchObject({ kept: [], tossed: [] });
  const again = await boot({ ...mockFiles }, [], true);
  expect(again.getState().tossed).toEqual([]);
  expect(again.getState().kept.size).toBe(0);
});

it.each([
  ['good', good],
  ['damaged', '{"v":1,"kept":["a"'],
])('Start over during a slow first read (%s file) waits for it: then nothing old comes back and no damaged copy stays', async (_, raw) => {
  mockBroken.clear();
  let open!: () => void;
  mockReadGate = new Promise<void>(r => (open = r));
  const s = fresh({ 'marks.json': raw });
  const booting = s.init();
  const over = s.startOver();
  mockReadGate = null;
  open();
  await booting;
  expect(await over).toBe(true); // queued behind the first read, then run on what it found
  await settle();
  const st = s.getState();
  expect(st.kept.size).toBe(0);
  expect(st.tossed).toEqual([]);
  expect(st.marksNotice).toBeNull();
  expect(must()).toMatchObject({ kept: [], tossed: [], aside: false });
  // Choices made after Start over are saved and survive a later launch.
  expect(await s.decide('z', 'keep', true)).toBeTruthy();
  await boot({ ...mockFiles }, [], true);
  expect(must().kept).toEqual(['z']);
});

// Rule 42w: a damaged copy Start over could not remove in 1.1.0 left a note on disk; the import honours it.
describe('42w: the damaged copy 1.1.0 owed a removal', () => {
  const damaged = '{"v":1,"kept":["a"';

  it('a 1.1.0 note that Start over owed the removal: the copy is not imported, and both go with the old files', async () => {
    await boot({ 'marks.json': good, 'marks.unreadable.json': damaged, 'marks.forget-owed': '1' });
    expect(must().aside).toBe(false);
    await boot({ ...mockFiles }, [], true);
    expect(mockFiles['marks.unreadable.json']).toBeUndefined();
    expect(mockFiles['marks.forget-owed']).toBeUndefined();
    expect(must().aside).toBe(false);
  });

  it('an ordinary upgrade keeps a damaged copy kept aside', async () => {
    await boot({ 'marks.json': good, 'marks.unreadable.json': damaged });
    expect(aside()).toEqual([damaged]);
  });

  it('with the note, a newer damaged choices file is still kept aside (only the copy the note names is dropped)', async () => {
    const newer = '{"v":1,"kept":["z"';
    const s = await boot({ 'marks.json': newer, 'marks.unreadable.json': damaged, 'marks.forget-owed': '1' });
    expect(aside()).toEqual([newer]);
    expect(await s.decide('a', 'keep', true)).toBeTruthy();
    await boot({ ...mockFiles }, [], true);
    expect(aside()).toEqual([newer]);
    expect(must().kept).toEqual(['a']);
  });

  it('Start over forgets the copy kept aside, in the same transaction as the choices', async () => {
    const s = await boot({ 'marks.json': good, 'marks.unreadable.json': damaged });
    expect(await s.startOver()).toBe(true);
    expect(must()).toMatchObject({ kept: [], tossed: [], aside: false });
  });

  it('an old file that cannot be removed now is removed at a later launch; the import is not run again', async () => {
    await boot({ 'marks.json': good, 'marks.unreadable.json': damaged });
    mockBroken.add('remove:marks.unreadable.json');
    const s = await boot({ ...mockFiles }, ['remove:marks.unreadable.json'], true);
    expect(mockFiles['marks.unreadable.json']).toBe(damaged);
    expect(must().import).toBe('removing'); // marked before the first removal: never read again
    expect(await s.startOver()).toBe(true);
    // The leftover copy is never read back in, even though Start over has emptied the database.
    const t = await boot({ ...mockFiles }, [], true);
    expect(t.getState().kept.size).toBe(0);
    expect(must().aside).toBe(false);
    expect(mockFiles['marks.unreadable.json']).toBeUndefined();
    expect(must().import).toBe('clean');
  });
});

// Rule 42w: a Smart Clear commit still asking Photos when Start over is tapped is dropped, never saved afterwards.
it('42w: Start over while a Smart Clear commit is still asking Photos: its choices are dropped', async () => {
  const s = await boot({ 'marks.json': good });
  await s.startOver();
  await settle();
  const committing = s.commitSet([{ id: 'z', kind: 'toss' }, { id: 'c', kind: 'keep' }], true); // now asking Photos
  const over = s.startOver();
  const r = await committing;
  await over;
  expect(r).toMatchObject({ charged: null, ids: [] });
  expect(s.getState().tossed).toEqual([]);
  expect(s.getState().kept.size).toBe(0);
  expect(must()).toMatchObject({ kept: [], tossed: [] });
});
