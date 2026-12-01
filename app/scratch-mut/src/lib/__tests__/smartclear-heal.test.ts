/// <reference types="jest" />
// A burst-frame index that could not be read (the second outside re-read of 2026-11-25). In 1.1.0 it was a file of
// its own, locked until a fresh full-access scan healed it. Since the database (2026-11-25) the frames are rows saved
// with the choices, so an index locked on its own is impossible by design; what is left is 1.1.0's damaged hidden.json
// at the upgrade: its frames' choices stand, its bytes are kept aside, and the frames show again once a scan lists them.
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
import { must } from './saved-db';

it('impossible by design: an index locked on its own. A damaged 1.1.0 index at the upgrade costs no choice, and a scan shows the frames again', async () => {
  mockFiles['marks.json'] = JSON.stringify({ v: 1, kept: ['K1'], tossed: ['ph://F1'], deleted: 0 });
  mockFiles['hidden.json'] = '[{"id":"ph://F1"'; // cut off: unreadable
  await store.init();
  const s = store.getState();
  expect(s.marksLocked).toBe(false);
  expect(store.saveBlocked(s)).toBe(false);
  // The frame's Toss is kept; with no picture of it the Bin cannot show it, so it cannot be sent.
  expect(must().tossed).toEqual(['ph://F1']);
  expect(must().kept).toEqual(['K1']);
  expect(store.binIds()).not.toContain('ph://F1');
  expect(must().aside).toBe(true);
  expect(must().meta.aside).toBe('[{"id":"ph://F1"');

  // The scanner reports the bare name; the store keeps the photo list's name (ph://).
  // A scan that stops at once hands back an old snapshot: it adds the frame, and takes no choice away.
  mockNative.snapshot = { scored: [{ id: 'F1', time: 1, video: false, hidden: true, burst: 'B' }], pairs: [], report: { limited: true } };
  mockNative.status = 'hot';
  await scanner.scan();
  await new Promise(r => setTimeout(r, 0));
  expect(store.getState().hidden.has('ph://F1')).toBe(true);
  expect(must().hidden).toEqual(['ph://F1']);
  expect(must().tossed).toEqual(['ph://F1']);
});
