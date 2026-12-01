/// <reference types="jest" />
// Rule 42v: the burst-frame fix (delete and check through Smart Clear, photos named the photo list's way) changed both
// the phone's library file and the browser preview's. Every other test replaces the library with a stand-in, so each
// file has a test of its own here: breaking either one fails.
const mockSmart = { on: true, remove: jest.fn(), check: jest.fn() };
jest.mock('../../../modules/smart-clear', () => ({
  get SmartClear() {
    return mockSmart.on ? mockSmart : null;
  },
}));
const mockAssetDelete = jest.fn();
/** What the photo list's library lists, one answer per query (the last one repeats). */
const mockListed: { id: string }[][] = [];
/** Which listing (counted from 1) throws or never answers (the after-check of a delete, the re-read 5 of 2026-11-25). */
const mockQuery = { calls: 0, failAt: 0, hangAt: 0 };
/** Photos asked for one photo by its id (hidden ones included): the ones it still has (the re-read 6 of 2026-11-25). */
const mockById = new Set<string>();
jest.mock('expo-media-library', () => ({
  AssetField: { MEDIA_TYPE: 'mediaType', CREATION_TIME: 'creationTime' },
  MediaType: { IMAGE: 'image', VIDEO: 'video' },
  MediaSubtype: { SCREENSHOT: 'screenshot' },
  Query: class {
    within() {
      return this;
    }
    orderBy() {
      return this;
    }
    async exeForMetadata() {
      mockQuery.calls++;
      if (mockQuery.calls === mockQuery.failAt) throw new Error('photos busy');
      if (mockQuery.calls === mockQuery.hangAt) return new Promise(() => {});
      const rows = mockListed.length > 1 ? mockListed.shift() : mockListed[0];
      return (rows ?? []).map(r => ({ ...r, creationTime: 1, mediaType: 'image' }));
    }
  },
  Asset: Object.assign(
    Object.assign(
      function Asset(this: { uri: string }, uri: string) {
        this.uri = uri;
      },
      {
        prototype: {
          async getCreationTime(this: { uri: string }) {
            if (!mockById.has(this.uri.replace('ph://', ''))) throw new Error(`Asset not found: ${this.uri}`);
            return 1;
          },
        },
      },
    ),
    { delete: (a: { uri: string }[]) => mockAssetDelete(a.map(x => x.uri)) },
  ),
}));

// The test runner plays an iPhone, so each file is named in full.
const phone = jest.requireActual('../library.native') as typeof import('../library.native');
const web = jest.requireActual('../library.ts') as typeof import('../library');

beforeEach(() => {
  mockSmart.on = true;
  mockSmart.remove.mockReset();
  mockSmart.check.mockReset();
  mockAssetDelete.mockReset();
  mockListed.length = 0;
  Object.assign(mockQuery, { calls: 0, failAt: 0, hangAt: 0 });
  mockById.clear();
});

describe('42v phone: Photos is asked through Smart Clear, burst frames included', () => {
  it('a delete reports exactly the photos that went, a no as cancelled, and a failure as failed', async () => {
    mockSmart.remove.mockResolvedValueOnce({ status: 'deleted', ids: ['a', 'f1'] });
    expect(await phone.deleteItems(['a', 'f1', 'gone'])).toEqual(['a', 'f1']);
    expect(mockSmart.remove).toHaveBeenLastCalledWith(['a', 'f1', 'gone']);
    mockSmart.remove.mockResolvedValueOnce({ status: 'cancelled', ids: [] });
    expect(await phone.deleteItems(['a'])).toBe('cancelled');
    mockSmart.remove.mockRejectedValueOnce(new Error('boom'));
    expect(await phone.deleteItems(['a'])).toBe('failed');
    expect(mockAssetDelete).not.toHaveBeenCalled();
    expect(await phone.deleteItems([])).toBe('deleted');
  });

  it('without Smart Clear the photo list library deletes, and a "Don\'t Allow" reads as cancelled', async () => {
    mockSmart.on = false;
    mockAssetDelete.mockResolvedValueOnce(undefined);
    // Only what was listed before is asked for (the re-read 4 of 2026-11-25), and nothing counts as proven deleted (the
    // re-read 7: "not found" also means out of view); the reload that follows takes the ones that went.
    mockListed.push([{ id: 'a' }, { id: 'b' }], [{ id: 'b' }]);
    expect(await phone.deleteItems(['a', 'b', 'gone'])).toEqual([]);
    expect(mockAssetDelete).toHaveBeenLastCalledWith(['ph://a', 'ph://b']);
    mockListed.length = 0;
    mockListed.push([{ id: 'a' }]);
    mockAssetDelete.mockRejectedValueOnce(new Error('PHPhotosErrorDomain 3072'));
    expect(await phone.deleteItems(['a'])).toBe('cancelled');
    mockAssetDelete.mockRejectedValueOnce(new Error('disk'));
    expect(await phone.deleteItems(['a'])).toBe('failed');
  });

  it('without Smart Clear, an after-check that fails or never answers reports nothing deleted (M7: fails closed)', async () => {
    mockSmart.on = false;
    mockListed.push([{ id: 'a' }]); // 'b' left Photos before the delete was asked
    mockAssetDelete.mockResolvedValue(undefined);
    mockQuery.failAt = 2;
    expect(await phone.deleteItems(['a', 'b'])).toEqual([]);
    jest.useFakeTimers();
    try {
      Object.assign(mockQuery, { calls: 0, failAt: 0, hangAt: 2 });
      const r = phone.deleteItems(['a', 'b']);
      await jest.advanceTimersByTimeAsync(31_000);
      expect(await r).toEqual([]);
    } finally {
      jest.useRealTimers();
    }
  });

  it('without Smart Clear, a photo only out of view after the delete keeps its Toss (re-read 6 2026-11-25, Medium; failed on e1c9436)', async () => {
    mockSmart.on = false;
    mockAssetDelete.mockResolvedValue(undefined);
    mockListed.push([{ id: 'a' }, { id: 'b' }], []); // b drops out of the listing too, but Photos still has it
    mockById.add('b');
    expect(await phone.deleteItems(['a', 'b'])).toEqual([]);
  });

  it('without Smart Clear, a photo Photos calls "not found" only because it is out of view keeps its Toss (re-read 7 2026-11-25, Medium; failed on 87a0400)', async () => {
    mockSmart.on = false;
    mockAssetDelete.mockResolvedValue(undefined);
    // b went out of a Limited choice (or into a locked Hidden album): gone from the listing, and "not found" by its id.
    mockListed.push([{ id: 'a' }, { id: 'b' }], []);
    expect(await phone.deleteItems(['a', 'b'])).toEqual([]);
  });

  it('without Smart Clear, a first listing that never answers gives up as failed, nothing sent (re-read 6 2026-11-25, Medium; failed on e1c9436)', async () => {
    mockSmart.on = false;
    jest.useFakeTimers();
    try {
      mockQuery.hangAt = 1;
      const r = phone.deleteItems(['a']);
      await jest.advanceTimersByTimeAsync(31_000);
      expect(await r).toBe('failed');
      expect(mockAssetDelete).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it('a check gives each photo Photos still has, nothing for one gone, and null without Smart Clear', async () => {
    const row = { id: 'a', fav: true, away: false, pick: false, frame: true };
    mockSmart.check.mockResolvedValueOnce([row]);
    const m = await phone.check(['a', 'gone'], true);
    expect(mockSmart.check).toHaveBeenLastCalledWith(['a', 'gone'], true);
    expect(m && [...m]).toEqual([['a', row]]);
    expect(await phone.check([], false)).toEqual(new Map());
    mockSmart.on = false;
    expect(await phone.check(['a'], false)).toBeNull();
  });

  it('the photo list names a photo "ph://" and its id, once', () => {
    expect(phone.listId('ABC/L0/001')).toBe('ph://ABC/L0/001');
    expect(phone.listId('ph://ABC/L0/001')).toBe('ph://ABC/L0/001');
  });
});

describe('42v browser preview: the made-up library answers the same questions', () => {
  it('a delete removes the photos from the library and tells listeners; a no at the question deletes nothing', async () => {
    const before = (await web.loadItems()).map(i => i.id);
    let told = 0;
    const off = web.onLibraryChange(() => told++);
    expect(await web.deleteItems([before[0], before[1]])).toBe('deleted');
    expect((await web.loadItems()).map(i => i.id)).toEqual(before.slice(2));
    expect(told).toBe(1);
    (globalThis as { confirm?: unknown }).confirm = () => false;
    try {
      expect(await web.deleteItems([before[2]])).toBe('cancelled');
      expect((await web.loadItems()).map(i => i.id)).toEqual(before.slice(2));
    } finally {
      delete (globalThis as { confirm?: unknown }).confirm;
      off();
    }
  });

  it('cannot ask Photos (null, never an empty answer that reads as "all gone"), and names photos by their own id', async () => {
    expect(await web.check(['p1'], true)).toBeNull();
    expect(web.listId('p1')).toBe('p1');
  });
});
