/// <reference types="jest" />
// Codex re-read 2026-11-24, round 3 (N1): two overlapping saves of one file shared its ".tmp" and ".old", so one
// could fail or remove the other's work. Failed on 5c28054.
const mockDisk: Record<string, string> = {};
jest.mock('expo-file-system', () => ({
  Paths: { document: 'doc' },
  // The folder's own list (the re-read 6 of 2026-11-25): readText asks it before it calls a file "not there".
  Directory: class {
    list() {
      return Object.keys(mockDisk).map(name => ({ name }));
    }
  },
  File: class {
    p: string;
    constructor(_dir: string, name: string) {
      this.p = name;
    }
    get exists() {
      return this.p in mockDisk;
    }
    create() {
      mockDisk[this.p] = '';
    }
    delete() {
      if (!(this.p in mockDisk)) throw new Error('no such file');
      delete mockDisk[this.p];
    }
    async write(t: string) {
      await new Promise(r => setTimeout(r, 5));
      if (!(this.p in mockDisk)) throw new Error('file went away');
      mockDisk[this.p] = t;
    }
    async move(to: { p: string }) {
      await Promise.resolve();
      if (!(this.p in mockDisk)) throw new Error('nothing to move');
      mockDisk[to.p] = mockDisk[this.p];
      delete mockDisk[this.p];
      this.p = to.p;
    }
    async text() {
      return mockDisk[this.p];
    }
  },
}));
jest.mock('expo-secure-store', () => ({ setItemAsync: async () => {}, getItemAsync: async () => null }));

/* eslint-disable import/first -- the mocks above must be registered before the module loads */
import { readText, removeText, writeText } from '../storage.native';

it('two overlapping writes of one file both finish, and the newer text is what is saved', async () => {
  mockDisk['unlimited.txt'] = '1@1';
  await expect(Promise.all([writeText('unlimited.txt', '1@2'), writeText('unlimited.txt', '0@3')])).resolves.toBeDefined();
  expect(await readText('unlimited.txt')).toBe('0@3');
  expect(Object.keys(mockDisk)).toEqual(['unlimited.txt']);
});

it('a removal asked after a write waits for it, so the write cannot bring the file back', async () => {
  const w = writeText('marks.json', 'x');
  const r = removeText('marks.json');
  await Promise.all([w, r]);
  expect(await readText('marks.json')).toBeNull();
});
