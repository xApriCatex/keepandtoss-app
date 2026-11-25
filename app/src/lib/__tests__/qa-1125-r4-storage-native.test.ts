/// <reference types="jest" />
// Codex re-read 5 of 2026-11-25 (M6), round 4: a file write that never answers held every later write of that file
// behind it for the rest of the session. Each job is now given up on after a while, and its late steps stop before
// they touch a newer job's file. Failed on 0b7ec3c.
const mockDisk: Record<string, string> = {};
const mockHang: { release: (() => void) | null } = { release: null };
/** Files there but out of reach: iOS's existence check answers no for them (the re-read 6 of 2026-11-25). */
const mockOutOfReach = new Set<string>();
const mockList = { fails: false };
jest.mock('expo-file-system', () => ({
  Paths: { document: 'doc' },
  Directory: class {
    list() {
      if (mockList.fails) throw new Error('folder busy');
      return Object.keys(mockDisk).map(name => ({ name }));
    }
  },
  File: class {
    p: string;
    constructor(_dir: string, name: string) {
      this.p = name;
    }
    get exists() {
      return this.p in mockDisk && !mockOutOfReach.has(this.p);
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

beforeEach(() => {
  jest.useFakeTimers();
  for (const k of Object.keys(mockDisk)) delete mockDisk[k];
  mockOutOfReach.clear();
  mockList.fails = false;
});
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

describe('re-read 6 2026-11-25 (each failed on e1c9436)', () => {
  it('a file there but out of reach is never read as "nothing saved", so no save writes over it (High 2)', async () => {
    mockDisk['marks.json'] = '{"v":1,"kept":["A"],"tossed":["B"]}';
    mockOutOfReach.add('marks.json');
    await expect(readText('marks.json')).rejects.toThrow();
    // Round 5 of 2026-11-25 (rule 43ev): a readable copy beside it is never read in its place.
    mockDisk['marks.json.old'] = 'older';
    await expect(readText('marks.json')).rejects.toThrow();
    mockOutOfReach.add('marks.json.old');
    delete mockDisk['marks.json'];
    expect(await readText('marks.json')).toBeNull();
    await expect(readText('marks.json.old')).rejects.toThrow();
    // A folder that cannot be listed proves nothing either.
    delete mockDisk['marks.json.old'];
    mockList.fails = true;
    await expect(readText('marks.json')).rejects.toThrow();
    // Truly not there: nothing saved yet.
    mockList.fails = false;
    expect(await readText('marks.json')).toBeNull();
  });

  it('an abandoned write that answers late leaves no temporary file with its old text (Low)', async () => {
    mockDisk['marks.json'] = 'saved';
    const hung = writeText('marks.json', 'HANG').catch(() => {});
    await jest.advanceTimersByTimeAsync(9000);
    await hung;
    await writeText('marks.json', 'reset');
    mockHang.release?.();
    await flush();
    await jest.advanceTimersByTimeAsync(100);
    expect(mockDisk['marks.json']).toBe('reset');
    expect(Object.keys(mockDisk)).toEqual(['marks.json']);
  });
});
