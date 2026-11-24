/// <reference types="jest" />
// Codex QA sweep 2026-11-24, C3 and M1: the phone's keychain wrapper reports a failed write instead of hiding it,
// so the daily count and the Unlimited cache are retried (rules 40q, 41d).
const mockKeychain = { refuse: false, saved: {} as Record<string, string> };
jest.mock('expo-file-system', () => ({ Paths: { document: 'doc' }, File: class {} }));
jest.mock('expo-secure-store', () => ({
  setItemAsync: async (k: string, v: string) => {
    if (mockKeychain.refuse) throw new Error('errSecInteractionNotAllowed');
    mockKeychain.saved[k] = v;
  },
  getItemAsync: async (k: string) => mockKeychain.saved[k] ?? null,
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
