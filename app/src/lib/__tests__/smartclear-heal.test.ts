/// <reference types="jest" />
// Only a snapshot the scan just made, with full access, may heal a burst-frame index that could not be read (the
// second outside re-read of 2026-11-25): a scan stopped before its first pass (too hot) hands back the last snapshot,
// which may be an older one made under Limited Access, listing only the frames shared then.
const mockFiles: Record<string, string> = {};
jest.mock('../library', () => ({
  checkAccess: async () => 'all',
  askAccess: async () => 'all',
  loadItems: async () => [],
  deleteItems: async () => 'deleted',
  onLibraryChange: () => () => {},
}));
jest.mock('../storage', () => ({
  readText: async (n: string) => mockFiles[n] ?? null,
  writeText: async (n: string, t: string) => {
    mockFiles[n] = t;
  },
  removeText: async (n: string) => {
    delete mockFiles[n];
  },
  discardMain: async () => {},
  readSecret: async () => null,
  writeSecret: async () => {},
}));
const mockNative = {
  snapshot: {} as Record<string, unknown>,
  status: 'done',
  scan: async () => mockNative.status,
  cancel: async () => {},
  load: async () => mockNative.snapshot,
  addListener: () => ({ remove: () => {} }),
};
jest.mock('../../../modules/smart-clear', () => ({
  get SmartClear() {
    return mockNative;
  },
}));
jest.mock('react-native', () => ({
  Platform: { OS: 'ios' },
  AppState: { currentState: 'active', addEventListener: () => ({ remove: () => {} }) },
}));

/* eslint-disable import/first -- the mocks above must be registered first */
import * as store from '../store';
import * as scanner from '../smartclear/scanner';

it('a scan that stops at once hands back an old Limited snapshot: the unreadable index stays locked', async () => {
  mockFiles['hidden.json'] = '[{"id":"F1"'; // cut off: unreadable, never "no frames"
  await store.init();
  expect(store.getState().hiddenLocked).toBe(true);

  mockNative.snapshot = { scored: [], pairs: [], report: { limited: true } };
  mockNative.status = 'hot';
  await scanner.scan();
  expect(store.getState().hiddenLocked).toBe(true);

  // A scan that finished, with full access, does heal it.
  mockNative.snapshot = { scored: [], pairs: [], report: { limited: false } };
  mockNative.status = 'done';
  await scanner.scan(true);
  expect(store.getState().hiddenLocked).toBe(false);
});
