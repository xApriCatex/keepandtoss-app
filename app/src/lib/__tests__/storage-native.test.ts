/// <reference types="jest" />
// On the phone, a saved file that is there but cannot be read must not look like "nothing saved".
const mockDisk: Record<string, string | 'unreadable'> = {};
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
  },
}));
jest.mock('expo-secure-store', () => ({}));

/* eslint-disable import/first -- the mocks above must be registered before the module loads */
import { readText } from '../storage.native';

beforeEach(() => {
  for (const k of Object.keys(mockDisk)) delete mockDisk[k];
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
