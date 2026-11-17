/// <reference types="jest" />
// On the phone, a saved file that is there but cannot be read must not look like "nothing saved".
const mockDisk: Record<string, string | 'unreadable'> = {};
const mockLocked = new Set<string>(); // files the phone will not let go of yet
jest.mock('expo-file-system', () => ({
  Paths: { document: 'doc' },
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
      mockDisk[this.name] = '';
    }
    // Like expo-file-system 58: the write and the move finish later (rule 43d).
    async write(t: string) {
      await new Promise(r => setTimeout(r, 5));
      mockDisk[this.name] = t;
    }
    async move(to: { name: string }) {
      await new Promise(r => setTimeout(r, 1));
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

it('the main file, else the copy a save leaves aside', async () => {
  mockDisk['marks.json.old'] = 'old';
  expect(await readText('marks.json')).toBe('old');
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
