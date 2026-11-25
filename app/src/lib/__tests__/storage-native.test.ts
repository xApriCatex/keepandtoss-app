/// <reference types="jest" />
// On the phone, a saved file that is there but cannot be read must not look like "nothing saved".
const mockDisk: Record<string, string | 'unreadable'> = {};
const mockLocked = new Set<string>(); // files the phone will not let go of yet
// Rule 43ak: the disk refuses the Nth step of a save (create, write, move aside, move in), 0 = never.
const mockFail = { at: 0, step: 0 };
const mockStep = () => { if (mockFail.at && ++mockFail.step === mockFail.at) throw new Error('disk full'); };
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
      const v = mockDisk[this.name];
      if (v === 'unreadable') throw new Error('file is protected while the phone is locked');
      return v;
    }
    delete() {
      if (mockLocked.has(this.name)) throw new Error('file busy');
      delete mockDisk[this.name];
    }
    create() {
      mockStep();
      mockDisk[this.name] = '';
    }
    // Like expo-file-system 58: the write and the move finish later (rule 43d).
    async write(t: string) {
      await new Promise(r => setTimeout(r, 5));
      mockStep();
      mockDisk[this.name] = t;
    }
    async move(to: { name: string }) {
      await new Promise(r => setTimeout(r, 1));
      mockStep();
      mockDisk[to.name] = mockDisk[this.name];
      delete mockDisk[this.name];
      this.name = to.name;
    }
  },
}));
jest.mock('expo-secure-store', () => ({}));

/* eslint-disable import/first -- the mocks above must be registered before the module loads */
import { readText, removeText, writeText } from '../storage.native';

beforeEach(() => {
  for (const k of Object.keys(mockDisk)) delete mockDisk[k];
  mockLocked.clear();
  Object.assign(mockFail, { at: 0, step: 0 });
});

// Rule 43d: the save waits for the phone to finish writing before it swaps the file in.
it('43d: a save waits for the write and the moves, so the new text is what reads back, with no spare copies', async () => {
  await writeText('marks.json', 'one');
  await writeText('marks.json', 'two');
  expect(await readText('marks.json')).toBe('two');
  expect(Object.keys(mockDisk)).toEqual(['marks.json']);
});

it('no file: null', async () => {
  expect(await readText('marks.json')).toBeNull();
});

// Round 5 of 2026-11-25 (rule 43ev): the file of exactly this name, never the copy beside it, which the caller reads by
// its own name as older.
it('the file of this name only, never the copy a save leaves aside', async () => {
  mockDisk['marks.json.old'] = 'old';
  expect(await readText('marks.json')).toBeNull();
  expect(await readText('marks.json.old')).toBe('old');
  mockDisk['marks.json'] = 'new';
  expect(await readText('marks.json')).toBe('new');
});

it('a file that is there but cannot be read throws instead of returning null', async () => {
  mockDisk['marks.json'] = 'unreadable';
  mockDisk['marks.json.old'] = 'old';
  await expect(readText('marks.json')).rejects.toThrow();
});

// Rule 42w: removing a file and its copies tries each on its own; one that cannot go is reported, the rest still go.
it('42w: a removal that fails on the main file still removes the copies, and says it failed', async () => {
  for (const n of ['marks.unreadable.json', 'marks.unreadable.json.old', 'marks.unreadable.json.tmp']) mockDisk[n] = 'x';
  mockLocked.add('marks.unreadable.json');
  await expect(removeText('marks.unreadable.json')).rejects.toThrow('file busy');
  expect(Object.keys(mockDisk)).toEqual(['marks.unreadable.json']);
  mockLocked.clear();
  await removeText('marks.unreadable.json');
  expect(Object.keys(mockDisk)).toEqual([]);
});

// Rule 43ak: refusing only the first step never tests the later ones. Each step of a save is refused in turn (the
// second move, after the old file was already moved aside, is the one that matters): the old marks or the new ones
// read back whole, never a mix or nothing, the caller is told (it throws), and the next save works.
it('43ak: a save refused at any step leaves the old or the new marks whole, says so, and the next save works', async () => {
  for (let at = 1; at <= 4; at++) {
    for (const k of Object.keys(mockDisk)) delete mockDisk[k];
    await writeText('marks.json', 'one');
    Object.assign(mockFail, { at, step: 0 });
    await expect(writeText('marks.json', 'two')).rejects.toThrow('disk full');
    mockFail.at = 0;
    expect(['one', 'two']).toContain((await readText('marks.json')) ?? (await readText('marks.json.old')));
    await writeText('marks.json', 'three');
    expect(await readText('marks.json')).toBe('three');
    expect(Object.keys(mockDisk)).toEqual(['marks.json']);
  }
});

// Re-read 2026-11-25 and round 5: a damaged main choices file beside a good copy had to be moved aside, never deleted,
// until a good file was in. Choices live in the database now, so no choices file is written again; what is left is the
// clean-up once the import has committed: the file and every copy 1.1.0 left beside it go, missing ones are fine.
it('impossible by design: a damaged choices file beside a good copy (choices are in the database); the old files and their copies are removed whole', async () => {
  mockDisk['marks.json'] = '{"v":1,"kept":["a"';
  mockDisk['marks.json.old'] = 'good';
  mockDisk['marks.json.bad'] = 'bad';
  await removeText('marks.json');
  expect(Object.keys(mockDisk)).toEqual([]);
  await removeText('marks.json');
  expect(Object.keys(mockDisk)).toEqual([]);
});
