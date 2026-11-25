/// <reference types="jest" />
// The rules behind each persona walk (tools/kt-personas.js), checked at their limits against a fresh store per test:
// the free limit and its turnovers, Home's year groups and "Sorted" fold, the bin and undo, that nothing is deleted
// without iOS asking, and that an interrupted session comes back.
import { homeSections } from '../home';
import * as quota from '../quota';
import { buildSessions, type Item } from '../sessions';
import { kindOf } from '../smartclear/view';

type Lib = { access: string; items: Item[]; deleteCalls: number; deleteResult: 'deleted' | 'cancelled' | 'failed' | 'throw' };
const mockLib: Lib = { access: 'all', items: [], deleteCalls: 0, deleteResult: 'deleted' };
const mockFiles: Record<string, string> = {};

jest.mock('../library', () => ({
  checkAccess: async () => mockLib.access,
  askAccess: async () => mockLib.access,
  loadItems: async () => mockLib.items.slice(),
  deleteItems: async (ids: string[]) => {
    mockLib.deleteCalls++;
    if (mockLib.deleteResult === 'throw') throw new Error('PHPhotosErrorDomain -1');
    if (mockLib.deleteResult === 'deleted') mockLib.items = mockLib.items.filter(i => !ids.includes(i.id));
    return mockLib.deleteResult;
  },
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
  readSecret: async (k: string) => mockFiles[`secret:${k}`] ?? null,
  writeSecret: async (k: string, v: string) => {
    mockFiles[`secret:${k}`] = v;
  },
}));

const photo = (id: string, time: number, extra: Partial<Item> = {}): Item => ({
  id,
  time,
  video: false,
  duration: null,
  screenshot: false,
  ...extra,
});
const oct = (i: number) => photo(`p${i}`, new Date(2026, 9, 1 + (i % 28), 12).getTime());
const settle = () => new Promise(r => setTimeout(r, 20));

/** A cold start: on a fresh install with these files (1.1.0's, imported at the first launch), or, with `keepFiles`,
 *  on the same phone as the last one (its database too). */
async function fresh(setup: Partial<Lib> = {}, files: Record<string, string> = {}, keepFiles = false) {
  const g = globalThis as { __sqlite?: { wipe(): void; restart(): void } };
  g.__sqlite?.restart();
  if (!keepFiles) g.__sqlite?.wipe();
  Object.assign(mockLib, { access: 'all', items: [], deleteCalls: 0, deleteResult: 'deleted' }, setup);
  if (!keepFiles) for (const k of Object.keys(mockFiles)) delete mockFiles[k];
  Object.assign(mockFiles, files);
  let store!: typeof import('../store');
  jest.isolateModules(() => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    store = require('../store');
  });
  await store.init();
  return store;
}

afterEach(() => jest.useRealTimers());

describe('free limit at its edges', () => {
  it('99 used: one left; the 100th is allowed; the 101st is refused and marks nothing', async () => {
    const day = quota.dayOf(new Date());
    const store = await fresh({ items: Array.from({ length: 120 }, (_, i) => oct(i)) }, { 'secret:quota': JSON.stringify({ day, used: 99 }) });
    expect(store.freeLeft()).toBe(1);
    expect(await store.decide('p0', 'keep', false)).toMatchObject({ charged: day });
    expect(store.freeLeft()).toBe(0);
    expect(await store.decide('p1', 'toss', false)).toBe(false);
    expect(store.getState().tossedSet.has('p1')).toBe(false);
    expect(store.freeLeft()).toBe(0);
  });

  it('a saved count above the cap still shows 0 left, never negative', async () => {
    const now = new Date(2026, 10, 7, 9);
    expect(quota.left({ day: quota.dayOf(now), used: 250 }, now)).toBe(0);
  });

  it.each([
    ['midnight', new Date(2026, 10, 7, 23, 59), new Date(2026, 10, 8, 0, 0, 1)],
    ['month end', new Date(2026, 9, 31, 23, 59), new Date(2026, 10, 1, 0, 0, 1)],
    ['year end', new Date(2026, 11, 31, 23, 59), new Date(2027, 0, 1, 0, 0, 1)],
    ['leap day', new Date(2028, 1, 28, 23, 59), new Date(2028, 1, 29, 0, 0, 1)],
  ])('used up before %s, full again after', (_, before, after) => {
    const q = { day: quota.dayOf(before), used: quota.FREE_PER_DAY };
    expect(quota.left(q, before)).toBe(0);
    expect(quota.left(q, after)).toBe(quota.FREE_PER_DAY);
  });

  it('setting the clock back to a used-up day gives nothing extra; forward again keeps the new day', async () => {
    const d1 = new Date(2026, 10, 7, 12);
    const d2 = new Date(2026, 10, 8, 12);
    let q = quota.spendN(null, d1, quota.FREE_PER_DAY);
    q = quota.spendN(q, d2, 30);
    expect(quota.left(q, d1)).toBe(0);
    q = quota.current(q, d1);
    expect(quota.left(q, d2)).toBe(quota.FREE_PER_DAY - 30);
  });

  it('a buyer swipes past 100 without the count moving; if the purchase is later refunded, the day is not reset', async () => {
    const day = quota.dayOf(new Date());
    const store = await fresh({ items: Array.from({ length: 150 }, (_, i) => oct(i)) }, { 'secret:quota': JSON.stringify({ day, used: 100 }) });
    for (let i = 0; i < 130; i++) expect(await store.decide(`p${i}`, 'keep', true)).toMatchObject({ charged: null });
    expect(store.getState().quota?.used).toBe(100);
    // Refunded: back to free, still capped today, and Undo of an Unlimited swipe gives nothing extra.
    await store.unmark('p0', null);
    expect(store.freeLeft()).toBe(0);
    expect(await store.decide('p140', 'keep', false)).toBe(false);
  });
});

describe('Home: year groups and the Sorted fold', () => {
  const items = [
    photo('a', new Date(2026, 9, 3).getTime()),
    photo('b', new Date(2026, 9, 9).getTime()),
    photo('c', new Date(2026, 8, 1).getTime()),
    photo('d', new Date(2025, 11, 25).getTime(), { screenshot: true }),
    photo('e', 0),
    photo('v', new Date(2025, 0, 2).getTime(), { video: true, duration: 30 }),
  ];
  const sessions = buildSessions(items);
  const marks = (kept: string[], tossed: string[] = []) => ({ kept: new Set(kept), tossed: new Set(tossed) });

  it('nothing sorted: quick sorts, then years newest first, undated last, nothing folded', async () => {
    const { groups, sorted } = homeSections(sessions, marks([]));
    expect(groups.map(g => g.title)).toEqual(['Quick sorts', '2026', '2025', 'No date']);
    expect(groups[1].tiles.map(t => t.name)).toEqual(['October', 'September']);
    expect(groups[0].tiles.map(t => t.name)).toEqual(['Screenshots', 'Longest videos']);
    expect(groups[3].tiles[0].name).toBe('Photos with no date');
    expect(sorted).toEqual([]);
  });

  it('one short of done stays up; the last one folds it, with its year in the name', async () => {
    expect(homeSections(sessions, marks(['a'])).sorted).toEqual([]);
    const { groups, sorted } = homeSections(sessions, marks(['a'], ['b']));
    expect(sorted.map(t => t.name)).toEqual(['October 2026']);
    expect(groups.find(g => g.title === '2026')!.tiles.map(t => t.name)).toEqual(['September']);
  });

  it('a year with every month sorted loses its heading; a finished quick sort folds under its own name', async () => {
    const { groups, sorted } = homeSections(sessions, marks(['d', 'v']));
    expect(groups.map(g => g.title)).toEqual(['2026', 'No date']);
    expect(sorted.map(t => t.name)).toEqual(['Screenshots', 'Longest videos', 'December 2025', 'January 2025']);
  });

  it('a sorted month that gains a new photo comes back up', async () => {
    const more = buildSessions([...items, photo('new', new Date(2026, 9, 20).getTime())]);
    const { groups, sorted } = homeSections(more, marks(['a', 'b']));
    expect(sorted.map(t => t.s.key)).not.toContain('2026-10');
    expect(groups.find(g => g.title === '2026')!.tiles[0]).toMatchObject({ name: 'October', done: 2 });
  });

  it('everything sorted: no groups at all, every set folded', async () => {
    const { groups, sorted } = homeSections(sessions, marks(['a', 'b', 'c', 'd', 'e', 'v']));
    expect(groups).toEqual([]);
    expect(sorted).toHaveLength(sessions.length);
  });
});

describe('the bin and the delete confirmation', () => {
  it('nothing but Delete ever asks iOS to delete: sorting, undo, rescue, start over and reloads never do', async () => {
    const store = await fresh({ items: Array.from({ length: 10 }, (_, i) => oct(i)) });
    for (let i = 0; i < 10; i++) await store.decide(`p${i}`, 'toss', true);
    await store.unmark('p0', null);
    await store.rescue('p1');
    await store.reload();
    await store.setHidden([]);
    expect(mockLib.deleteCalls).toBe(0);
    expect(store.binIds()).toEqual(['p2', 'p3', 'p4', 'p5', 'p6', 'p7', 'p8', 'p9']);
    await store.startOver();
    expect(store.binIds()).toEqual([]);
    expect(mockLib.deleteCalls).toBe(0);
    expect(mockLib.items).toHaveLength(10);
  });

  it('kept photos never go to iOS; only the bin does, in one request', async () => {
    const store = await fresh({ items: Array.from({ length: 6 }, (_, i) => oct(i)) });
    await store.decide('p0', 'keep', true);
    await store.decide('p1', 'toss', true);
    await store.decide('p2', 'keep', true);
    await store.decide('p3', 'toss', true);
    expect(await store.emptyBin()).toBe(2);
    expect(mockLib.deleteCalls).toBe(1);
    expect(mockLib.items.map(i => i.id)).toEqual(['p0', 'p2', 'p4', 'p5']);
    expect(store.getState().deleted).toBe(2);
  });

  it('a delete that throws instead of answering leaves the bin as it was and Delete usable again', async () => {
    const store = await fresh({ items: [oct(0), oct(1)], deleteResult: 'throw' });
    await store.decide('p0', 'toss', true);
    expect(await store.emptyBin()).toBe('failed');
    expect(store.getState().deleting).toBe(false);
    expect(store.binIds()).toEqual(['p0']);
    mockLib.deleteResult = 'deleted';
    expect(await store.emptyBin()).toBe(1);
  });

  it('"Don\'t Allow" keeps the bin and the counter as they were', async () => {
    const store = await fresh({ items: [oct(0)], deleteResult: 'cancelled' });
    await store.decide('p0', 'toss', true);
    expect(await store.emptyBin()).toBe('cancelled');
    expect(store.binIds()).toEqual(['p0']);
    expect(store.getState().deleted).toBe(0);
  });
});

describe('undo', () => {
  it('fifty undos in a row put every photo back and refund every free swipe', async () => {
    const store = await fresh({ items: Array.from({ length: 60 }, (_, i) => oct(i)) });
    const charges: (string | null)[] = [];
    for (let i = 0; i < 50; i++) {
      const r = await store.decide(`p${i}`, i % 3 ? 'keep' : 'toss', false);
      if (!r) throw new Error('refused');
      charges.push(r.charged);
    }
    expect(store.freeLeft()).toBe(50);
    for (let i = 49; i >= 0; i--) await store.unmark(`p${i}`, charges[i]);
    expect(store.freeLeft()).toBe(quota.FREE_PER_DAY);
    expect(store.getState().kept.size).toBe(0);
    expect(store.getState().tossed).toEqual([]);
  });

  it('undo of a photo already deleted from the phone does nothing and refunds nothing', async () => {
    const store = await fresh({ items: [oct(0), oct(1)] });
    const r = await store.decide('p0', 'toss', false);
    await store.emptyBin();
    await store.unmark('p0', r ? r.charged : null);
    expect(store.freeLeft()).toBe(quota.FREE_PER_DAY - 1);
  });
});

describe('interrupted and coming back', () => {
  it('killed mid-month: the marks, the bin and the day\'s count come back after a cold start', async () => {
    const items = Array.from({ length: 30 }, (_, i) => oct(i));
    let store = await fresh({ items });
    for (let i = 0; i < 12; i++) await store.decide(`p${i}`, i < 4 ? 'toss' : 'keep', false);
    await settle();
    store = await fresh({ items }, {}, true);
    expect(store.getState().kept.size).toBe(8);
    expect(store.binIds()).toEqual(['p0', 'p1', 'p2', 'p3']);
    expect(store.freeLeft()).toBe(quota.FREE_PER_DAY - 12);
  });

  it('a half-written save file is dropped cleanly: the app starts, nothing is marked, nothing is deleted', async () => {
    const store = await fresh({ items: [oct(0)] }, { 'marks.json': '{"v":1,"kept":["p0"],"tos' });
    expect(store.getState().ready).toBe(true);
    expect(store.getState().kept.size).toBe(0);
    expect(mockLib.deleteCalls).toBe(0);
  });
});

describe('links to piles that do not exist', () => {
  it('only real pile names count, never built-in object names', async () => {
    expect(kindOf('smart-blurry')).toBe('blurry');
    expect(kindOf('smart-constructor')).toBeNull();
    expect(kindOf('smart-toString')).toBeNull();
    expect(kindOf('smart-__proto__')).toBeNull();
    expect(kindOf('2026-10')).toBeNull();
  });
});
