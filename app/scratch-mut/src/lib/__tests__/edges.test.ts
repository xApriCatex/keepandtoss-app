/// <reference types="jest" />
// Edge cases found in the outside review: honest counts for videos, the day rolling over at midnight
// while the app stays open, and a failed library read shown as a failure rather than an empty library.
import { countOf, type Item } from '../sessions';

const mockLib = { fail: false };
const mockItems: Item[] = [
  { id: 'a', time: 1, video: false, duration: null, screenshot: false },
  { id: 'b', time: 2, video: true, duration: 17, screenshot: false },
];
jest.mock('../library', () => ({
  checkAccess: async () => 'all',
  askAccess: async () => 'all',
  loadItems: async () => {
    if (mockLib.fail) throw new Error('no library');
    return mockItems;
  },
  deleteItems: async () => 'deleted',
  onLibraryChange: () => () => {},
}));
jest.mock('../storage', () => ({
  readText: async () => null,
  writeText: async () => {},
  readSecret: async () => null,
  writeSecret: async () => {},
}));

/* eslint-disable import/first -- the mocks above must be registered before the store loads */
import * as store from '../store';

describe('countOf', () => {
  const byId = new Map(mockItems.map(i => [i.id, i]));
  it('says photos, videos, or both', async () => {
    expect(countOf(['a'], byId)).toBe('1 photo');
    expect(countOf(['b'], byId)).toBe('1 video');
    expect(countOf(['a', 'b'], byId)).toBe('2 photos and videos');
    expect(countOf([], byId)).toBe('0 photos');
  });
});

describe('dayDate', () => {
  it('turns a stored day into that local day', async () => {
    const d = store.dayDate('2026-11-03');
    expect([d.getFullYear(), d.getMonth(), d.getDate()]).toEqual([2026, 10, 3]);
  });
});

describe('the store', () => {
  beforeAll(() => {
    jest.useFakeTimers({ now: new Date(2026, 10, 3, 23, 59, 0) });
  });
  afterAll(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
  });

  it('moves on to the next day at midnight while open', async () => {
    await store.init();
    expect(store.getState().today).toBe('2026-11-03');
    jest.advanceTimersByTime(2 * 60 * 1000);
    expect(store.getState().today).toBe('2026-11-04');
  });

  it('reports a failed library read, and clears it on a good one', async () => {
    mockLib.fail = true;
    await store.reload();
    expect(store.getState().loadFailed).toBe(true);
    expect(store.getState().items).toHaveLength(2);
    mockLib.fail = false;
    await store.reload();
    expect(store.getState().loadFailed).toBe(false);
  });
});
