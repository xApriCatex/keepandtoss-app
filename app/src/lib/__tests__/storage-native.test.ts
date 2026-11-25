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
import { discardMain, readText, removeText, writeText } from '../storage.native';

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

// Re-read 2026-11-25: a damaged main file beside a good copy. Moved out of the way first, a save that fails half-way
// leaves the good copy, never the damaged file in its place.
it('a damaged main file moved out of the way keeps the good copy through a save that fails half-way', async () => {
  mockDisk['marks.json'] = '{"v":1,"kept":["a"';
  mockDisk['marks.json.old'] = 'good';
  await discardMain('marks.json');
  expect(await readText('marks.json')).toBeNull();
  expect(await readText('marks.json.old')).toBe('good');
  // Round 5 of 2026-11-25: moved aside, never deleted, until a good file is in.
  expect(mockDisk['marks.json.bad']).toBe('{"v":1,"kept":["a"');
  mockFail.at = 3; // create, write, then the move in fails (no main file to move aside now)
  await expect(writeText('marks.json', 'new')).rejects.toThrow();
  expect(await readText('marks.json.old')).toBe('good');
  expect(mockDisk['marks.json.bad']).toBe('{"v":1,"kept":["a"');
  mockFail.at = 0;
  await writeText('marks.json', 'new');
  expect(Object.keys(mockDisk)).toEqual(['marks.json']);
});

it('with no copy beside it, the main file is not removed', async () => {
  mockDisk['marks.json'] = 'only';
  await discardMain('marks.json');
  expect(mockDisk['marks.json']).toBe('only');
});
