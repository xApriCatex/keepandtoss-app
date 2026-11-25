/// <reference types="jest" />
// Codex re-read 5 of 2026-11-25 (M6), round 4: a file write that never answers held every later write of that file
// behind it for the rest of the session. Each job is now given up on after a while, and its late steps stop before
// they touch a newer job's file. Failed on 0b7ec3c.
const mockDisk: Record<string, string> = {};
const mockHang: { release: (() => void) | null } = { release: null };
jest.mock('expo-file-system', () => ({
  Paths: { document: 'doc' },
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
      // "HANG" stands for a write the phone never answers, until the test lets it go.
      if (t === 'HANG') await new Promise<void>(r => (mockHang.release = r));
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
import { readText, writeText } from '../storage.native';

const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

it('a write that never answers is given up on, the next write of the file goes ahead, and the late one changes nothing', async () => {
  mockDisk['marks.json'] = 'saved';
  const hung = writeText('marks.json', 'HANG');
  const hungResult = hung.then(
    () => 'ok',
    () => 'failed',
  );
  let next: string | null = null;
  void writeText('marks.json', 'newer').then(
    () => (next = 'ok'),
    () => (next = 'failed'),
  );
  await flush();
  expect(next).toBeNull(); // still waiting its turn
  await jest.advanceTimersByTimeAsync(9000);
  await flush();
  expect(await hungResult).toBe('failed');
  expect(next).toBe('ok');
  expect(await readText('marks.json')).toBe('newer');
  // The abandoned write finally answers: it stops at its next step and never moves its text in.
  mockHang.release?.();
  await flush();
  await jest.advanceTimersByTimeAsync(100);
  expect(await readText('marks.json')).toBe('newer');
  expect(mockDisk['marks.json.old']).toBeUndefined();
  // A later write still works and leaves only the file behind (and the abandoned job's temporary file at most).
  await writeText('marks.json', 'latest');
  expect(await readText('marks.json')).toBe('latest');
  expect(Object.keys(mockDisk).filter(k => k !== 'marks.json' && k !== 'marks.json.tmp')).toEqual([]);
});
