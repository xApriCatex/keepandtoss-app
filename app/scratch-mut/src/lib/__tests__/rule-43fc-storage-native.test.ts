/// <reference types="jest" />
// APP-CHECKLIST 43fc (2026-11-28): every keychain and file read has its own time limit, and a call that ran out
// never acts later. Before: a keychain read the phone never answered held the purchase check at launch for good, and
// a keychain write that answered late could land over a newer one.
const mockKeys: Record<string, string> = {};
const mockHold: { get: boolean; set: (() => void)[]; text: boolean } = { get: false, set: [], text: false };
const mockSent: string[] = [];
jest.mock('expo-file-system', () => ({
  Paths: { document: 'doc' },
  Directory: class {
    list() {
      return [{ name: 'f.json' }];
    }
  },
  File: class {
    exists = true;
    text() {
      return mockHold.text ? new Promise<string>(() => {}) : Promise.resolve('saved');
    }
  },
}));
jest.mock('expo-secure-store', () => ({
  getItemAsync: (k: string) => (mockHold.get ? new Promise<string>(() => {}) : Promise.resolve(mockKeys[k] ?? null)),
  setItemAsync: (k: string, v: string) => {
    mockSent.push(v);
    // A held write stays out until the test lets it go, then lands.
    return new Promise<void>(r =>
      mockHold.set.push(() => {
        mockKeys[k] = v;
        r();
      }),
    );
  },
}));

/* eslint-disable import/first -- the mocks above must be registered before the module loads */
import { readSecret, readText, writeSecret } from '../storage.native';

const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

beforeEach(() => {
  jest.useFakeTimers();
  for (const k of Object.keys(mockKeys)) delete mockKeys[k];
  mockHold.get = false;
  mockHold.text = false;
  mockHold.set = [];
  mockSent.length = 0;
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

test('a keychain read that never answers throws within its limit (never "nothing saved")', async () => {
  mockHold.get = true;
  const r = readSecret('quota');
  const seen = jest.fn();
  r.then(() => seen('value'), () => seen('error'));
  await jest.advanceTimersByTimeAsync(9000);
  expect(seen).toHaveBeenCalledWith('error');
});

test('a file read that never answers throws within its limit', async () => {
  mockHold.text = true;
  const r = readText('f.json');
  const seen = jest.fn();
  r.then(() => seen('value'), () => seen('error'));
  await jest.advanceTimersByTimeAsync(9000);
  expect(seen).toHaveBeenCalledWith('error');
});

test('a keychain write that ran out is reported as not kept, and its late answer never lands over a newer write', async () => {
  const first = writeSecret('k', 'old');
  const firstSeen = jest.fn();
  first.then(() => firstSeen('kept'), () => firstSeen('not kept'));
  await jest.advanceTimersByTimeAsync(9000);
  expect(firstSeen).toHaveBeenCalledWith('not kept');

  const second = writeSecret('k', 'new');
  await flush();
  // The newer value is not sent while the older write is still out with the keychain.
  expect(mockSent).toEqual(['old']);
  mockHold.set.shift()!(); // the old write finally lands
  await flush();
  expect(mockSent).toEqual(['old', 'new']);
  mockHold.set.shift()!();
  await expect(second).resolves.toBeUndefined();
  expect(mockKeys.k).toBe('new');
});

test('a write that answers in time is kept as before', async () => {
  const w = writeSecret('k', 'v');
  await flush();
  mockHold.set.shift()!();
  await expect(w).resolves.toBeUndefined();
  expect(mockKeys.k).toBe('v');
});
