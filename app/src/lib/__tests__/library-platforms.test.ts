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
jest.mock('expo-media-library', () => ({
  Asset: Object.assign(
    function Asset(this: { uri: string }, uri: string) {
      this.uri = uri;
    },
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
    expect(await phone.deleteItems(['a'])).toBe('deleted');
    expect(mockAssetDelete).toHaveBeenLastCalledWith(['ph://a']);
    mockAssetDelete.mockRejectedValueOnce(new Error('PHPhotosErrorDomain 3072'));
    expect(await phone.deleteItems(['a'])).toBe('cancelled');
    mockAssetDelete.mockRejectedValueOnce(new Error('disk'));
    expect(await phone.deleteItems(['a'])).toBe('failed');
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
