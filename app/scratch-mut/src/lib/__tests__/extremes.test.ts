/// <reference types="jest" />
// Unusual situations, each against a fresh store: broken save files, no access, limited access, an empty library,
// photos vanishing, the clock moving, overlapping deletes and reloads, and very large libraries.
import { buildSessions, countOf, deck, formatDate, formatDuration, monthTitle, type Item } from '../sessions';
import * as quota from '../quota';
import { must, sq } from './saved-db';

type Lib = {
  access: string;
  items: Item[];
  deleteResult: 'deleted' | 'cancelled' | 'failed';
  deleteCalls: number;
  loadCalls: number;
  loadDelay: number;
  fail: boolean;
};
const mockLib: Lib = { access: 'all', items: [], deleteResult: 'deleted', deleteCalls: 0, loadCalls: 0, loadDelay: 0, fail: false };
const mockFiles: Record<string, string> = {};
let mockWrites = 0;

jest.mock('../library', () => ({
  checkAccess: async () => mockLib.access,
  askAccess: async () => mockLib.access,
  loadItems: async () => {
    mockLib.loadCalls++;
    if (mockLib.loadDelay) await new Promise(r => setTimeout(r, mockLib.loadDelay));
    if (mockLib.fail) throw new Error('no library');
    return mockLib.items.slice();
  },
  deleteItems: async (ids: string[]) => {
    mockLib.deleteCalls++;
    await new Promise(r => setTimeout(r, 5));
    if (mockLib.deleteResult === 'deleted') mockLib.items = mockLib.items.filter(i => !ids.includes(i.id));
    return mockLib.deleteResult;
  },
  onLibraryChange: () => () => {},
}));
jest.mock('../storage', () => ({
  readText: async (n: string) => mockFiles[n] ?? null,
  writeText: async (n: string, t: string) => {
    mockWrites++;
    await new Promise(r => setTimeout(r, 1));
    mockFiles[n] = t;
  },
  readSecret: async (k: string) => mockFiles[`secret:${k}`] ?? null,
  writeSecret: async (k: string, v: string) => {
    mockFiles[`secret:${k}`] = v;
  },
}));

const photo = (id: string, time = new Date(2026, 9, 5).getTime(), extra: Partial<Item> = {}): Item => ({
  id,
  time,
  video: false,
  duration: null,
  screenshot: false,
  ...extra,
});
const many = (n: number) => Array.from({ length: n }, (_, i) => photo(`p${i}`, new Date(2026, 9, 1 + (i % 28)).getTime()));

/** A brand-new store module, as after a cold start: on a fresh install with these files (1.1.0's, imported at the
 *  first launch), or, with `keep`, on the same phone as the last one. */
async function fresh(setup: Partial<Lib> = {}, files: Record<string, string> = {}, keep = false) {
  const g = globalThis as { __sqlite?: { wipe(): void; restart(): void } };
  g.__sqlite?.restart();
  if (!keep) g.__sqlite?.wipe();
  Object.assign(mockLib, { access: 'all', items: [], deleteResult: 'deleted', deleteCalls: 0, loadCalls: 0, loadDelay: 0, fail: false }, setup);
  for (const k of Object.keys(mockFiles)) delete mockFiles[k];
  Object.assign(mockFiles, files);
  let store!: typeof import('../store');
  jest.isolateModules(() => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    store = require('../store');
  });
  await store.init();
  return store;
}

describe('starting up with odd saved data', () => {
  it('a corrupt save file starts clean instead of crashing', async () => {
    const s = await fresh({ items: many(3) }, { 'marks.json': '{"kept": [ broken' });
    expect(s.getState().ready).toBe(true);
    expect(s.getState().kept.size).toBe(0);
    expect(s.getState().items).toHaveLength(3);
  });

  it('a save file with the wrong shapes is ignored field by field', async () => {
    const s = await fresh({ items: many(3) }, { 'marks.json': JSON.stringify({ kept: 'p0', tossed: { a: 1 }, deleted: 'x' }) });
    expect(s.getState().kept.size).toBe(0);
    expect(s.getState().tossed).toEqual([]);
    expect(s.getState().deleted).toBe(0);
  });

  it('a corrupt free-swipe count counts today as used up (round 3, 43bn), never a crash, a negative or a fresh 100', async () => {
    const s = await fresh({ items: many(3) }, { 'secret:quota': 'garbage' });
    expect(s.freeLeft()).toBe(0);
    const t = await fresh({ items: many(3) }, { 'secret:quota': JSON.stringify({ day: quota.dayOf(new Date()), used: 5000 }) });
    expect(t.freeLeft()).toBe(0);
  });
});

describe('photo access', () => {
  it('no access: ready, nothing read, nothing to delete', async () => {
    const s = await fresh({ access: 'denied', items: many(5) });
    expect(s.getState().ready).toBe(true);
    expect(mockLib.loadCalls).toBe(0);
    expect(s.getState().items).toHaveLength(0);
    expect(await s.emptyBin()).toBe(0);
  });

  it('access not asked yet: does not read the library until asked', async () => {
    const s = await fresh({ access: 'undetermined', items: many(5) });
    expect(s.getState().items).toHaveLength(0);
    mockLib.access = 'all';
    expect(await s.requestAccess()).toBe('all');
    expect(s.getState().items).toHaveLength(5);
  });

  it('access refused when asked: stays empty and says denied', async () => {
    const s = await fresh({ access: 'undetermined', items: many(5) });
    mockLib.access = 'denied';
    expect(await s.requestAccess()).toBe('denied');
    expect(s.getState().items).toHaveLength(0);
  });

  it('limited access with nothing picked: an empty library, no crash', async () => {
    const s = await fresh({ access: 'limited', items: [] });
    expect(s.getState().items).toHaveLength(0);
    expect(s.sessionsOf(s.getState().items)).toEqual([]);
  });

  it('limited access keeps marks for photos it cannot see; full access drops marks for photos that are gone', async () => {
    const s = await fresh({ access: 'limited', items: many(3) });
    await s.decide('p0', 'toss', true);
    await s.decide('p1', 'keep', true);
    mockLib.items = [photo('p2')];
    await s.reload();
    expect(s.getState().tossed).toEqual(['p0']);
    expect(s.binIds()).toEqual([]); // hidden photos are never sent to delete
    // Full access after a cold start with no way to ask Photos (this mock): marks for photos missing from the list
    // stay (rule 43bt, round 4: only Photos' own word removes one) but show nowhere and are never sent to delete.
    const t = await fresh({ access: 'all', items: [photo('p2')] }, { 'marks.json': JSON.stringify({ v: 1, kept: ['p1'], tossed: ['p0'], deleted: 0 }) });
    expect(t.getState().tossed).toEqual(['p0']);
    expect(t.binIds()).toEqual([]);
  });
});

describe('the library changing underneath', () => {
  it('a failed read on start shows a failure, not an empty library, and recovers', async () => {
    const s = await fresh({ fail: true, items: many(4) });
    expect(s.getState().loadFailed).toBe(true);
    mockLib.fail = false;
    await s.reload();
    expect(s.getState().loadFailed).toBe(false);
    expect(s.getState().items).toHaveLength(4);
  });

  it('reloads that overlap end with the newest library, and read it at most twice', async () => {
    const s = await fresh({ items: many(2) });
    mockLib.loadDelay = 10;
    mockLib.loadCalls = 0;
    mockLib.items = many(3);
    const a = s.reload();
    mockLib.items = many(4);
    const b = s.reload();
    const c = s.reload();
    await Promise.all([a, b, c]);
    expect(mockLib.loadCalls).toBe(2);
    expect(s.getState().items).toHaveLength(4);
  });

  it('a tossed photo deleted in the Photos app leaves the bin, and Delete never sends it', async () => {
    const s = await fresh({ items: many(3) });
    await s.decide('p0', 'toss', true);
    await s.decide('p1', 'toss', true);
    mockLib.items = mockLib.items.filter(i => i.id !== 'p0');
    await s.reload();
    expect(s.binIds()).toEqual(['p1']);
    expect(await s.emptyBin()).toBe(1);
  });
});

describe('the bin', () => {
  it('an empty bin does not ask iOS anything', async () => {
    const s = await fresh({ items: many(3) });
    expect(await s.emptyBin()).toBe(0);
    expect(mockLib.deleteCalls).toBe(0);
  });

  it('a double tap on Delete asks iOS once', async () => {
    const s = await fresh({ items: many(3) });
    await s.decide('p0', 'toss', true);
    const [a, b] = await Promise.all([s.emptyBin(), s.emptyBin()]);
    expect([a, b].sort()).toEqual([0, 1]);
    expect(mockLib.deleteCalls).toBe(1);
  });

  it('when iOS fails to delete, everything stays in the bin and Delete can be tried again', async () => {
    const s = await fresh({ items: many(3), deleteResult: 'failed' });
    await s.decide('p0', 'toss', true);
    expect(await s.emptyBin()).toBe('failed');
    expect(s.binIds()).toEqual(['p0']);
    expect(s.getState().deleting).toBe(false);
    mockLib.deleteResult = 'deleted';
    expect(await s.emptyBin()).toBe(1);
    expect(s.getState().deleted).toBe(1);
  });

  it('5,000 photos in the bin go in one request', async () => {
    const s = await fresh({ items: many(5000) });
    for (let i = 0; i < 5000; i++) await s.decide(`p${i}`, 'toss', true);
    expect(await s.emptyBin()).toBe(5000);
    expect(mockLib.deleteCalls).toBe(1);
    expect(s.getState().items).toHaveLength(0);
  }, 120_000);

  it('rescuing something not in the bin, or undoing something never sorted, changes nothing', async () => {
    const s = await fresh({ items: many(3) });
    const before = s.getState();
    await s.rescue('p0');
    await s.unmark('p1', quota.dayOf(new Date()));
    expect(s.getState()).toBe(before);
    expect(s.freeLeft()).toBe(quota.FREE_PER_DAY);
  });
});

describe('the clock', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it('a swipe at 23:59 undone at 00:01 gives nothing back on the new day, and the new day is full', async () => {
    jest.useFakeTimers({ now: new Date(2026, 10, 3, 23, 59), doNotFake: ['setImmediate', 'nextTick'] });
    const s = await fresh({ items: many(3) });
    const r = await s.decide('p0', 'toss', false);
    expect(r && r.charged).toBe('2026-11-03');
    jest.setSystemTime(new Date(2026, 10, 4, 0, 1));
    expect(s.freeLeft()).toBe(quota.FREE_PER_DAY);
    await s.unmark('p0', r ? r.charged : null);
    expect(s.freeLeft()).toBe(quota.FREE_PER_DAY);
    expect(s.getState().tossed).toEqual([]);
  });

  it('a day never seen before starts a fresh count', async () => {
    const q = { day: '2026-11-05', used: 100 };
    expect(quota.left(q, new Date(2026, 10, 4, 12))).toBe(quota.FREE_PER_DAY);
  });

  it('moving the date forward and back gives nothing extra for a day already used up', async () => {
    const today = new Date(2026, 10, 4, 12);
    const tomorrow = new Date(2026, 10, 5, 12);
    let q: quota.Quota | null = null;
    for (let i = 0; i < quota.FREE_PER_DAY; i++) q = quota.spend(q, today);
    q = quota.spend(q, tomorrow);
    expect(quota.left(q, tomorrow)).toBe(quota.FREE_PER_DAY - 1);
    expect(quota.left(q, today)).toBe(0);
    q = quota.current(q, today);
    expect(quota.left(q, tomorrow)).toBe(quota.FREE_PER_DAY - 1);
    const back = quota.parse(JSON.stringify(q));
    expect(quota.left(back, today)).toBe(0);
  });

  it('only the last 14 other days are remembered', async () => {
    let q: quota.Quota | null = null;
    for (let d = 1; d <= 30; d++) q = quota.spend(q, new Date(2026, 9, d, 12));
    expect(Object.keys(q!.past ?? {}).length).toBe(14);
  });

  it('the count never goes below zero or above the cap', async () => {
    let q: quota.Quota | null = null;
    const now = new Date(2026, 10, 4, 12);
    for (let i = 0; i < 150; i++) q = quota.spend(q, now);
    expect(quota.left(q, now)).toBe(0);
    for (let i = 0; i < 300; i++) q = quota.refund(q, now);
    expect(quota.left(q, now)).toBe(quota.FREE_PER_DAY);
  });
});

describe('saving', () => {
  it('a burst of 500 swipes is all saved, one transaction each, never two at once', async () => {
    const s = await fresh({ items: many(500) });
    sq().log = [];
    mockWrites = 0;
    // Not awaited one by one: the queue runs them in turn (two transactions at once would fail as "locked" here).
    const all = Array.from({ length: 500 }, (_, i) => s.decide(`p${i}`, i % 2 ? 'keep' : 'toss', true));
    expect((await Promise.all(all)).every(Boolean)).toBe(true);
    const saved = must();
    expect(saved.kept.length + saved.tossed.length).toBe(500);
    expect(sq().log.filter(l => l === 'BEGIN').length).toBe(500);
    expect(mockWrites).toBe(0);
  }, 60_000);

  it('what was saved comes back after a restart', async () => {
    const s = await fresh({ items: many(4) });
    await s.decide('p0', 'keep', true);
    await s.decide('p1', 'toss', true);
    // Wait for the save itself, not a fixed time: Windows timers are ~15 ms, so two writes can outlast 30 ms.
    await s.retrySave();
    const files = { ...mockFiles };
    const t = await fresh({ items: many(4) }, files, true);
    expect([...t.getState().kept]).toEqual(['p0']);
    expect(t.getState().tossed).toEqual(['p1']);
  });
});

describe('odd photos and big libraries', () => {
  it('no date, before 1970, and future dates each land in a sensible month', async () => {
    const items = [photo('nodate', 0), photo('old', new Date(1965, 2, 1).getTime()), photo('future', new Date(2031, 0, 1).getTime())];
    const keys = buildSessions(items).map(s => s.key);
    expect(keys).toEqual(['2031-01', '1965-03', 'undated']);
    expect(monthTitle('1965-03')).toBe('March 1965');
    expect(formatDate(0)).toBe('No date');
  });

  it('video lengths: none, broken, very long', async () => {
    expect(formatDuration(null)).toBe('0:00');
    expect(formatDuration(NaN)).toBe('0:00');
    expect(formatDuration(-3)).toBe('0:00');
    expect(formatDuration(59.6)).toBe('1:00');
    expect(formatDuration(10 * 3600 + 5)).toBe('10:00:05');
  });

  it('100,000 items sort into sessions quickly, every item exactly once per month', async () => {
    const items: Item[] = Array.from({ length: 100_000 }, (_, i) =>
      photo(`x${i}`, new Date(2010 + (i % 16), i % 12, 1 + (i % 28)).getTime(), {
        video: i % 7 === 0,
        duration: i % 7 === 0 ? i % 600 : null,
        screenshot: i % 9 === 0 && i % 7 !== 0,
      }),
    );
    const t0 = Date.now();
    const sessions = buildSessions(items);
    const ms = Date.now() - t0;
    const months = sessions.filter(s => !s.extra);
    expect(months.reduce((n, s) => n + s.ids.length, 0)).toBe(100_000);
    const distinct = new Set(items.map(i => { const d = new Date(i.time); return `${d.getFullYear()}-${d.getMonth()}`; }));
    expect(months).toHaveLength(distinct.size);
    expect(ms).toBeLessThan(1500);
    const byId = new Map(items.map(i => [i.id, i]));
    expect(countOf(sessions[1].ids, byId)).toMatch(/videos$/);
    expect(deck(months[0].ids, { kept: new Set(), tossed: new Set() })).toHaveLength(months[0].ids.length);
  });
});
