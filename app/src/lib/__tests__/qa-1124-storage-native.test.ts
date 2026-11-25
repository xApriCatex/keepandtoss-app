/// <reference types="jest" />
// Codex QA sweep 2026-11-24, C3 and M1: the phone's keychain wrapper reports a failed write instead of hiding it,
// so the daily count and the Unlimited cache are retried (rules 40q, 41d).
const mockKeychain = { refuse: false, readFails: 0, reads: 0, saved: {} as Record<string, string> };
jest.mock('expo-file-system', () => ({
  Paths: { document: 'doc' },
  File: class {},
  Directory: class {
    list() {
      return [];
    }
  },
}));
jest.mock('expo-secure-store', () => ({
  setItemAsync: async (k: string, v: string) => {
    if (mockKeychain.refuse) throw new Error('errSecInteractionNotAllowed');
    mockKeychain.saved[k] = v;
  },
  getItemAsync: async (k: string) => {
    mockKeychain.reads++;
    if (mockKeychain.readFails > 0) {
      mockKeychain.readFails--;
      throw new Error('errSecInteractionNotAllowed');
    }
    return mockKeychain.saved[k] ?? null;
  },
}));

/* eslint-disable import/first -- the mocks above must be registered before the module loads */
import { readSecret, writeSecret } from '../storage.native';

it('a keychain write that fails throws, so the caller can try again', async () => {
  mockKeychain.refuse = true;
  await expect(writeSecret('quota', '{"day":"2026-11-24","used":1}')).rejects.toThrow();
  mockKeychain.refuse = false;
  await writeSecret('quota', 'x');
  expect(await readSecret('quota')).toBe('x');
});

it('40b: a keychain read that keeps failing throws after three tries instead of saying "nothing stored"', async () => {
  mockKeychain.saved.quota = 'y';
  mockKeychain.reads = 0;
  mockKeychain.readFails = 5;
  await expect(readSecret('quota')).rejects.toThrow();
  expect(mockKeychain.reads).toBe(3);
  mockKeychain.reads = 0;
  mockKeychain.readFails = 1;
  expect(await readSecret('quota')).toBe('y');
  expect(mockKeychain.reads).toBe(2);
});
