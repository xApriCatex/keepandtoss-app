/// <reference types="jest" />
// Every store-level scenario from the Codex reads of 2026-11-24 and 2026-11-25 (reports/qa-sweep-2026-11-24-keepandtoss*.md,
// the re-reads 1-9) and the faults the random-interleaving harness found (store-interleave.test.ts), replayed as fixed
// tests against the save layer, now SQLite (2026-11-25). A fake Photos and fake storage answer at once unless a test
// holds a kind of answer; a held answer is worked out when the test lets it land, so it lands late, after whatever the
// test did meanwhile. The database is the real SQLite engine (sql.js, __mocks__/expo-sqlite.ts); its statements are
// held, failed or locked by the same names: 'write:db' / 'read:db' (hold), failWrites 'db', lockedReads 'db'.
// A scenario the database makes impossible (two files out of step, a ".old" copy after launch, a hold-note file) is
// kept under a name that begins "impossible by design:" and tests the nearest thing that can still happen.
import * as fs from 'fs';
import * as path from 'path';
import type { Item } from '../sessions';
import { must, newPhone, relaunch, sq, warm } from './saved-db';

type Access = 'all' | 'limited' | 'denied';

const mockF = {
  gen: 0,
  access: 'all' as Access,
  items: new Set<string>(),
  frames: new Set<string>(),
  shared: new Set<string>(),
  files: {} as Record<string, string>,
  lockedReads: new Set<string>(),
  failWrites: new Set<string>(),
  keychainLocked: false,
  keychainWritesFail: false,
  /** The keychain cannot be read, but takes writes. */
  keychainReadsFail: false,
  /** The photo list's name for an id (iOS: "ph://" ids). */
  listId: (id: string) => id,
  /** Photos deletes but says nothing about which went (the Expo Go path without Smart Clear). */
  deleteSaysNothing: false,
  held: new Set<string>(),
  waiting: [] as { name: string; land: () => void }[],
  sent: [] as string[][],
  app: [] as { gen: number; cb: (s: string) => void }[],
  libCbs: [] as { gen: number; cb: () => void }[],
};
const T0 = new Date(2026, 10, 25, 9).getTime();
const mockItem = (id: string): Item => ({ id, time: T0 - 1000 * Number(id.replace(/\D/g, '') || 0), video: false, duration: null, screenshot: false });
const mockVisible = (id: string) =>
  (mockF.items.has(id) || mockF.frames.has(id)) && (mockF.access === 'all' || (mockF.access === 'limited' && mockF.shared.has(id)));
/** One answer from outside. Held kinds wait for `land(name)`; the answer is worked out then. A restarted app's
 *  questions are never answered. */
function mockAsk<T>(name: string, f: () => T): Promise<T> {
  const g = mockF.gen;
  return new Promise<T>((res, rej) => {
    const land = () => {
      if (g !== mockF.gen) return;
      try {
        res(f());
      } catch (e) {
        rej(e);
      }
    };
    if (mockF.held.has(name)) mockF.waiting.push({ name, land });
    else setImmediate(land);
  });
}

jest.mock('react-native', () => ({
  Platform: { OS: 'ios' },
  AppState: {
    currentState: 'active',
    addEventListener: (_: string, cb: (s: string) => void) => {
      mockF.app.push({ gen: mockF.gen, cb });
      return { remove: () => {} };
    },
  },
}));
jest.mock('../library', () => ({
  checkAccess: () => mockAsk('checkAccess', () => mockF.access),
  askAccess: () => mockAsk('askAccess', () => mockF.access),
  loadItems: () => mockAsk('loadItems', () => [...mockF.items].filter(mockVisible).map(mockItem)),
  check: (ids: readonly string[]) =>
    mockAsk('check', () => {
      if (mockF.failWrites.has('check')) throw new Error('photos busy');
      const m = new Map();
      for (const id of ids)
        if (mockVisible(id)) m.set(id, { id, fav: false, away: false, pick: false, frame: mockF.frames.has(id), edited: false });
      return m;
    }),
  deleteItems: (ids: string[]) => {
    mockF.sent.push([...ids]);
    return mockAsk('deleteItems', () => {
      const done = ids.filter(mockVisible);
      for (const id of done) {
        mockF.items.delete(id);
        mockF.frames.delete(id);
      }
      if (mockF.deleteSaysNothing) return [];
      return done.length === ids.length ? 'deleted' : done;
    });
  },
  onLibraryChange: (cb: () => void) => {
    mockF.libCbs.push({ gen: mockF.gen, cb });
    return () => {};
  },
  listId: (id: string) => mockF.listId(id),
  isFavorite: async () => false,
  stillListed: async (l: { id: string }[]) => new Set(l.map(i => i.id)),
}));
// Files now hold only the view settings and, before the first launch of this version, what 1.1.0 left to import.
jest.mock('../storage', () => ({
  readText: (n: string) =>
    mockAsk(`read:${n}`, () => {
      if (mockF.lockedReads.has(n)) throw new Error('locked');
      return mockF.files[n] ?? null;
    }),
  writeText: (n: string, t: string) =>
    mockAsk(`write:${n}`, () => {
      if (mockF.failWrites.has(n)) throw new Error('disk full');
      mockF.files[n] = t;
    }),
  removeText: (n: string) =>
    mockAsk(`remove:${n}`, () => {
      if (mockF.failWrites.has(`remove:${n}`)) throw new Error('file busy');
      delete mockF.files[n];
    }),
  readSecret: (k: string) =>
    mockAsk('readSecret', () => {
      if (mockF.keychainLocked || mockF.keychainReadsFail) throw new Error('keychain locked');
      return mockF.files[`secret:${k}`] ?? null;
    }),
  writeSecret: (k: string, v: string) =>
    mockAsk('writeSecret', () => {
      if (mockF.keychainLocked || mockF.keychainWritesFail) throw new Error('keychain locked');
      mockF.files[`secret:${k}`] = v;
    }),
}));

type Store = typeof import('../store');
let s: Store;

const tick = () => new Promise<void>(r => setImmediate(r));
async function settle(n = 40) {
  for (let i = 0; i < n; i++) await tick();
}
const hold = (...names: string[]) => names.forEach(n => mockF.held.add(n));
/** Lets every held answer of this kind land, worked out now. */
async function land(name: string) {
  mockF.held.delete(name);
  const now = mockF.waiting.filter(w => w.name === name);
  mockF.waiting = mockF.waiting.filter(w => w.name !== name);
  now.forEach(w => w.land());
  await settle();
}
/** Lets the held answers of this kind land, worked out now, then changes the world before anything else runs. */
async function landThen(name: string, then: () => void) {
  mockF.held.delete(name);
  const now = mockF.waiting.filter(w => w.name === name);
  mockF.waiting = mockF.waiting.filter(w => w.name !== name);
  now.forEach(w => w.land());
  then();
  await settle();
}
const app = (st: string) => mockF.app.filter(l => l.gen === mockF.gen).forEach(l => l.cb(st));
const libChanged = () => mockF.libCbs.filter(l => l.gen === mockF.gen).forEach(l => l.cb());

const WRITE = /^\s*(INSERT|UPDATE|DELETE|REPLACE|COMMIT|END|CREATE|PRAGMA user_version =)/i;
const READ = /^\s*SELECT/i;
/** The database answers through the same holds and faults as everything else. */
function wireDb() {
  const c = sq();
  const g = mockF.gen;
  c.gate = (_n, sql) => {
    const name = WRITE.test(sql) ? 'write:db' : READ.test(sql) ? 'read:db' : null;
    if (!name || !mockF.held.has(name)) return;
    return new Promise<void>(res => mockF.waiting.push({ name, land: () => g === mockF.gen && res() }));
  };
  c.failWhen = (_n, sql) => mockF.failWrites.has('db') && WRITE.test(sql);
  Object.defineProperty(c, 'locked', { configurable: true, get: () => mockF.lockedReads.has('db'), set() {} });
}
/** The phone locked: the database and every file cannot be read (or written). */
function locked(on: boolean) {
  for (const n of ['db', 'marks.json']) if (on) mockF.lockedReads.add(n);
  else mockF.lockedReads.delete(n);
}

let fresh = true;
async function boot() {
  mockF.gen++;
  mockF.held.clear();
  mockF.waiting = [];
  if (fresh) newPhone();
  else relaunch();
  fresh = false;
  jest.isolateModules(() => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    s = require('../store');
  });
  wireDb();
  await s.init();
  await settle();
}
/** The app is killed (whatever was still being asked is never answered, nothing uncommitted is kept) and opened again. */
async function restart() {
  await boot();
}
const st = () => s.getState();
/** What is committed: what a restarted app reads. */
const disk = () => must();
/** Choices a test expects to go through; any refused one fails the test at its end. */
let refused: string[] = [];
const decideOk = (id: string, kind: 'keep' | 'toss') =>
  s.decide(id, kind, true).then(r => {
    if (!r || r.charged !== null) refused.push(`${kind} ${id}`);
    return r;
  });
const toss = (...ids: string[]) => Promise.all(ids.map(id => decideOk(id, 'toss')));
const keep = (...ids: string[]) => Promise.all(ids.map(id => decideOk(id, 'keep')));
const frames = () => [...mockF.frames].filter(mockVisible).map(mockItem);

// A busy PC can take a replay past jest's 5 s (Codex saw one time out; an isolated rerun passed): a hang still fails.
jest.setTimeout(30000);
beforeAll(() => warm());
beforeEach(() => {
  jest.useFakeTimers({
    doNotFake: ['nextTick', 'setImmediate', 'clearImmediate', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'queueMicrotask', 'hrtime', 'performance'],
  });
  jest.setSystemTime(T0);
  Object.assign(mockF, {
    access: 'all',
    items: new Set(['A', 'B', 'C']),
    frames: new Set<string>(),
    shared: new Set<string>(),
    files: {},
    keychainLocked: false,
    keychainWritesFail: false,
    keychainReadsFail: false,
    listId: (id: string) => id,
    deleteSaysNothing: false,
    waiting: [],
    sent: [],
    app: [],
    libCbs: [],
  });
  mockF.lockedReads.clear();
  mockF.failWrites.clear();
  mockF.held.clear();
  fresh = true;
  refused = [];
});
afterEach(() => {
  jest.useRealTimers();
  expect(refused).toEqual([]);
});

describe('round 4 and 5: deletion', () => {
  it('a photo rescued while the final access check waits is never sent to delete (r4 High)', async () => {
    await boot();
    toss('A', 'B');
    await settle();
    mockF.items.delete('B');
    hold('checkAccess');
    void s.reload();
    await settle();
    void s.rescue('A');
    await land('checkAccess');
    expect(st().kept.has('A')).toBe(true);
    expect(s.binIds()).toEqual([]);
    expect(await s.emptyBin()).toBe(0);
    expect(mockF.sent.flat()).not.toContain('A');
  });

  it('a photo restored and rescued during the final access check keeps its Keep across restart (r5 Medium)', async () => {
    await boot();
    toss('A');
    await settle();
    mockF.items.delete('A');
    hold('checkAccess');
    void s.reload();
    await settle();
    mockF.items.add('A');
    libChanged();
    await settle();
    void s.rescue('A');
    await land('checkAccess');
    await settle();
    expect(st().kept.has('A')).toBe(true);
    await restart();
    expect(st().kept.has('A')).toBe(true);
    expect(disk().kept).toContain('A');
  });

  it('a frame iOS did not delete under Limited Access keeps its entry and Toss (r4 C2)', async () => {
    mockF.frames = new Set(['F1']);
    await boot();
    void s.setHidden(frames());
    toss('A', 'F1');
    await settle();
    mockF.access = 'limited';
    mockF.shared = new Set(['A', 'F1']);
    libChanged();
    await settle();
    hold('deleteItems');
    const done = s.emptyBin();
    await settle();
    expect(mockF.sent.at(-1)?.sort()).toEqual(['A', 'F1']);
    mockF.shared.delete('F1'); // F1 leaves the selection while iOS asks
    await land('deleteItems');
    await done;
    expect(st().hidden.has('F1')).toBe(true);
    expect(st().tossedSet.has('F1')).toBe(true);
    mockF.access = 'all';
    app('background');
    app('active');
    await settle();
    void s.setHidden(frames());
    await settle();
    await restart();
    expect(s.binIds()).toEqual(['F1']);
  });

  it('a burst frame iOS did not delete while access only looked full keeps its Toss (harness: stale all)', async () => {
    mockF.frames = new Set(['F1']);
    await boot();
    void s.setHidden(frames());
    toss('A', 'F1');
    await settle();
    hold('deleteItems');
    const done = s.emptyBin();
    await settle();
    // Access drops to Limited (F1 not shared) while the iOS prompt is up: iOS deletes only A.
    mockF.access = 'limited';
    mockF.shared = new Set(['A']);
    await land('deleteItems');
    await done;
    await settle();
    expect(st().tossedSet.has('F1')).toBe(true);
    mockF.access = 'all';
    await restart();
    expect(s.binIds()).toEqual(['F1']);
  });

  it('Start over during the delete prompt sends nothing more and leaves no marks', async () => {
    await boot();
    toss('A', 'B');
    await settle();
    hold('deleteItems');
    const done = s.emptyBin();
    await settle();
    void s.startOver();
    await land('deleteItems');
    await done;
    await settle();
    expect(st().kept.size + st().tossed.length).toBe(0);
    expect(mockF.sent.length).toBe(1);
    await restart();
    expect(st().kept.size + st().tossed.length).toBe(0);
  });
});

describe('round 4: frames and marks survive late and stale answers', () => {
  it('a tossed frame stays in the Bin when only the frame-index write failed before a restart', async () => {
    mockF.frames = new Set(['F1']);
    await boot();
    mockF.failWrites.add('hidden.json');
    void s.setHidden(frames());
    toss('F1');
    await settle();
    await restart(); // killed before Try again
    await settle();
    expect(s.binIds()).toEqual(['F1']);
  });

  it('a late Limited scan over an unreadable index does not drop its unseen sibling from the Bin', async () => {
    mockF.frames = new Set(['F1', 'F2']);
    await boot();
    void s.setHidden(frames());
    toss('F1', 'F2');
    await settle();
    mockF.lockedReads.add('hidden.json');
    await restart();
    mockF.access = 'limited';
    mockF.shared = new Set(['F1']);
    void s.setHidden(frames()); // the scanner ran under Limited: it sees F1 only
    await settle();
    mockF.access = 'all';
    mockF.lockedReads.clear();
    app('background');
    app('active');
    await settle();
    await restart();
    expect(s.binIds().sort()).toEqual(['F1', 'F2']);
  });

  it('marks are not pruned on a lookup made while Photos was briefly Limited', async () => {
    mockF.frames = new Set(['F1']);
    await boot();
    void s.setHidden(frames());
    toss('A', 'F1');
    await settle();
    hold('checkAccess');
    mockF.access = 'limited';
    mockF.shared = new Set();
    libChanged(); // iOS reports the change, and the reload it starts sees nothing
    await settle();
    mockF.access = 'all';
    await land('checkAccess');
    await settle();
    await restart();
    expect(st().tossed.slice().sort()).toEqual(['A', 'F1']);
    expect(disk().tossed.slice().sort()).toEqual(['A', 'F1']);
  });

  it('a frame scanned and tossed while the final access check waits stays in the Bin', async () => {
    mockF.frames = new Set(['F1']);
    await boot();
    void s.setHidden(frames());
    toss('A');
    await settle();
    mockF.items.delete('A');
    hold('checkAccess');
    void s.reload();
    await settle();
    mockF.frames.add('F2');
    void s.setHidden(frames());
    toss('F2');
    await land('checkAccess');
    await s.reload();
    await settle();
    expect(s.binIds()).toContain('F2');
    await restart();
    expect(s.binIds()).toContain('F2');
  });
});

describe('the daily count', () => {
  it.each(['{"day":', '{"day":"2026-02-30","used":99}', '{"day":"2026-11-25","used":0.5}'])(
    'a damaged count %s gives no free decisions',
    async raw => {
      mockF.files['secret:quota'] = raw;
      await boot();
      expect(s.freeLeft(new Date(T0))).toBe(0);
      expect(await s.decide('A', 'keep', false)).toBe(false);
    },
  );

  it('a damaged count whose keychain repair fails (round 4: no longer a failed save, the file holds the repair) still counts the day as used up after a restart, and the next day is a full day', async () => {
    mockF.files['secret:quota'] = '{"day":';
    mockF.keychainWritesFail = true;
    await boot();
    expect(s.freeLeft(new Date(T0))).toBe(0);
    await settle();
    expect(st().saveFailed).toBe(false);
    await restart();
    expect(s.freeLeft(new Date(T0))).toBe(0); // the file has it, whatever the keychain says
    mockF.keychainWritesFail = false;
    await s.retrySave();
    await settle();
    jest.setSystemTime(T0 + 86_400_000);
    await restart();
    expect(s.freeLeft(new Date(T0 + 86_400_000))).toBe(100);
  });
});

describe('the marks file, read late', () => {
  it('impossible by design: a choice made over a locked file, then undone. A choice is refused while the saved ones cannot be read, so the saved choices come back untouched (harness)', async () => {
    await boot();
    keep('A');
    toss('B');
    await settle();
    locked(true);
    await restart();
    expect(st().marksLocked).toBe(true);
    // The photos look unsorted while the database is locked; sorting them again is refused, not saved over.
    expect(await s.decide('A', 'toss', true)).toBe(false);
    expect(await s.decide('B', 'keep', true)).toBe(false);
    mockF.lockedReads.clear();
    app('active');
    await settle();
    expect(st().marksLocked).toBe(false);
    expect(st().kept.has('A')).toBe(true);
    expect(st().tossedSet.has('B')).toBe(true);
    await settle();
    await restart();
    expect(st().kept.has('A')).toBe(true);
    expect(st().tossedSet.has('B')).toBe(true);
  });

  it('Try again tapped while an older read is failing still unlocks saving (harness)', async () => {
    await boot();
    keep('A');
    await settle();
    locked(true);
    await restart();
    hold('read:db');
    app('active'); // a re-read starts and is still failing
    await settle();
    mockF.lockedReads.clear();
    const retried = s.retrySave();
    await land('read:db');
    await retried;
    await settle();
    expect(st().marksLocked).toBe(false);
    expect(st().kept.has('A')).toBe(true);
  });

  it('Start over while the saved choices are locked is refused (it holds the counts), and after unlocking it clears them for good (harness)', async () => {
    await boot();
    keep('A');
    toss('B');
    await settle();
    locked(true);
    await restart();
    expect(await s.startOver()).toBe(false);
    expect(s.saveBlocked(st())).toBe(true);
    mockF.lockedReads.clear();
    await s.retrySave();
    await settle();
    expect(st().kept.size + st().tossed.length).toBe(2); // nothing was cleared unasked
    expect(await s.startOver()).toBe(true);
    await restart();
    expect(st().kept.size + st().tossed.length).toBe(0);
  });

  it('a failing read that lands after a good one does not lock saving (harness)', async () => {
    await boot();
    keep('A');
    await settle();
    locked(true);
    await restart();
    hold('read:db');
    app('active'); // read 1, will fail
    await settle();
    mockF.lockedReads.clear();
    await land('read:db');
    await s.retrySave();
    await settle();
    expect(st().marksLocked).toBe(false);
    locked(true); // a stray failing read now must not lock a loaded store
    app('active');
    await settle();
    expect(st().marksLocked).toBe(false);
    mockF.lockedReads.clear(); // unlocked again: a choice now is saved
    keep('B');
    await settle();
    expect(disk().kept.sort()).toEqual(['A', 'B']);
  });
});

describe('one writer', () => {
  it('store.ts replaces the model in exactly one place (and sets only the save warning in one other)', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'store.ts'), 'utf8');
    const sets = src.match(/(^|[^.\w])model\s*=(?!=).*/gm) ?? [];
    expect(sets.map(l => l.trim())).toEqual(['model = C.setSaveFailed(model, writeFailed || stalled).m;', 'model = r.m;']);
    expect(src).toMatch(/let model: C\.Model = C\.initial/);
  });
});

// The outside re-read of the rebuilt layer (reports/kt-save-rebuild-reread-2026-11-25.md), every finding replayed.
describe('re-read 2026-11-25', () => {
  it('the Bin sends only the photos it showed, not a toss that landed after it was drawn (High)', async () => {
    await boot();
    await toss('A');
    const shown = s.binIds(); // what the screen counted on its button
    void toss('B'); // committed before the Empty Bin tap is worked through
    await s.emptyBin(shown);
    await settle();
    expect(mockF.sent).toEqual([['A']]);
    expect(st().tossedSet.has('B')).toBe(true);
    expect(mockF.items.has('B')).toBe(true);
  });

  it('a save write that hangs shows the save warning, and it clears once the write lands (Medium)', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'clearImmediate', 'queueMicrotask', 'hrtime', 'performance'] });
    jest.setSystemTime(T0);
    await boot();
    hold('write:db');
    keep('A');
    toss('B');
    keep('C');
    await settle();
    expect(s.saveBlocked(st())).toBe(false);
    jest.advanceTimersByTime(3100);
    expect(s.saveBlocked(st())).toBe(true);
    await land('write:db');
    expect(s.saveBlocked(st())).toBe(false);
    expect(disk().kept.sort()).toEqual(['A', 'C']);
  });

  it('a free decision whose keychain write never landed is still counted after a restart (Medium)', async () => {
    await boot();
    hold('writeSecret');
    expect(await s.decide('A', 'keep', false)).toMatchObject({ charged: '2026-11-25' });
    await settle();
    expect(disk().kept).toEqual(['A']);
    await restart(); // killed before the keychain took the count
    expect(st().kept.has('A')).toBe(true);
    expect(s.freeLeft(new Date(T0))).toBe(99);
  });

  it('a count whose history has a damaged day gives no free decisions (Medium)', async () => {
    mockF.files['secret:quota'] = JSON.stringify({ day: '2026-11-25', used: 0, past: { '2026-11-24': 'x' } });
    await boot();
    expect(s.freeLeft(new Date(T0))).toBe(0);
    expect(await s.decide('A', 'keep', false)).toBe(false);
  });

  it('Undo of a swipe that found a saved choice already there leaves the saved choice (Medium)', async () => {
    mockF.files['marks.json'] = JSON.stringify({ v: 1, kept: ['A'], tossed: [], deleted: 0 });
    locked(true);
    await boot();
    expect(st().marksLocked).toBe(true);
    mockF.lockedReads.clear();
    await s.retrySave(); // the saved Keep is read in while the card is moving
    await settle();
    const r = await s.decide('A', 'keep', true);
    expect(r).toEqual({ charged: null, v: null });
    expect(await s.unmark('A', null, 'keep', null)).toBe(false);
    await settle();
    await restart();
    expect(st().kept.has('A')).toBe(true);
  });

  it('an Undo from before Start over does not take back the same choice made again after it (Medium)', async () => {
    await boot();
    const r1 = await s.decide('A', 'keep', true);
    void s.startOver();
    await settle();
    const r2 = await s.decide('A', 'keep', true);
    expect(r1 && r2 && r1.v !== r2.v).toBe(true);
    expect(r1 && (await s.unmark('A', r1.charged, 'keep', r1.v))).toBe(false);
    expect(st().kept.has('A')).toBe(true);
    // The same for a Smart Clear set.
    const c1 = await s.decideMany([{ id: 'B', kind: 'toss' }], true);
    void s.startOver();
    await settle();
    void s.decideMany([{ id: 'B', kind: 'toss' }], true);
    if (c1 && 'ids' in c1) await s.unmarkMany(c1);
    expect(st().tossedSet.has('B')).toBe(true);
  });

  it('impossible by design: the frame index unreadable on its own (it is in the database). A scan begun under Limited Access, landing while the database is locked, heals nothing (Medium)', async () => {
    mockF.frames = new Set(['F1', 'F2']);
    await boot();
    void s.setHidden(frames());
    toss('F2');
    await settle();
    locked(true);
    await restart();
    mockF.access = 'limited';
    mockF.shared = new Set(['F1']);
    app('background');
    app('active');
    await settle();
    expect(st().access).toBe('limited');
    const from = s.scanStart();
    const seen = frames(); // the scanner, under Limited, sees F1 only
    mockF.access = 'all';
    app('background');
    app('active');
    await settle();
    expect(st().access).toBe('all');
    void s.setHidden(seen, from); // its result arrives now
    await settle();
    expect(st().marksLocked).toBe(true);
    mockF.lockedReads.clear();
    await restart();
    expect(s.binIds()).toContain('F2');
  });

  it('a frame restored and found by a fresh scan during a reload that heard it was gone keeps its Toss (Medium)', async () => {
    mockF.frames = new Set(['F']);
    await boot();
    void s.setHidden(frames());
    toss('F');
    await settle();
    hold('check');
    void s.reload();
    await settle();
    mockF.frames.delete('F'); // Photos says F is gone
    hold('checkAccess');
    await land('check');
    mockF.frames.add('F'); // restored, and a fresh scan finds it before the final access check returns
    void s.setHidden(frames());
    await land('checkAccess');
    libChanged();
    await settle();
    await restart();
    expect(s.binIds()).toContain('F');
  });

  it('impossible by design: a Start-over note removing a file copied aside later (no notes after the import). The import keeps the damaged file aside and drops only what the note owed; a failing removal keeps the files for the next launch (Medium)', async () => {
    const damaged = '{"v":1,"kept":["A"';
    Object.assign(mockF.files, { 'marks.forget-owed': '1', 'marks.unreadable.json': 'OLD', 'marks.json': damaged });
    mockF.failWrites.add('remove:marks.forget-owed');
    await boot();
    expect(st().marksLocked).toBe(false); // the damaged bytes are safe in the database: saving goes on
    keep('C');
    await settle();
    expect(s.asideCopies(disk().meta.aside ?? null)).toEqual([damaged]);
    expect(disk().kept).toEqual(['C']);
    await restart(); // the note's removal fails: the files stay, the import stays 'removing', tried again next launch
    expect(mockF.files['marks.forget-owed']).toBe('1');
    expect(disk().import).toBe('removing');
    mockF.failWrites.clear();
    await restart();
    expect(disk().import).toBe('clean');
    expect(mockF.files['marks.json']).toBeUndefined();
    expect(mockF.files['marks.forget-owed']).toBeUndefined();
    expect(s.asideCopies(disk().meta.aside ?? null)).toEqual([damaged]);
    expect(disk().kept).toEqual(['C']);
  });

  it('a return to the app under Limited Access shows a changed selection without a Photos notice (Medium)', async () => {
    await boot();
    toss('A', 'B');
    await settle();
    mockF.access = 'limited';
    mockF.shared = new Set(['A']);
    app('background');
    app('active');
    await settle();
    expect(s.binIds()).toEqual(['A']);
    app('background');
    mockF.shared = new Set(['B']); // changed in Settings; iOS says nothing
    app('active');
    await settle();
    expect(s.binIds()).toEqual(['B']);
  });

  it('a late denial from the permission prompt does not empty a library that is open again (Medium)', async () => {
    mockF.access = 'denied';
    await boot();
    hold('askAccess');
    const asked = s.requestAccess();
    await settle();
    mockF.access = 'all'; // turned on in Settings meanwhile
    app('background');
    app('active');
    await settle();
    expect(st().items.length).toBe(3);
    mockF.access = 'denied'; // the prompt's old answer, a denial...
    await landThen('askAccess', () => {
      mockF.access = 'all'; // ...delivered after Photos is open again
    });
    await asked;
    await settle();
    expect(st().access).toBe('all');
    expect(st().items.length).toBe(3);
  });

  it('Try again tapped while a write is out gets its own pass when that write fails (Low)', async () => {
    await boot();
    hold('write:db');
    mockF.failWrites.add('db');
    keep('A');
    await settle();
    const retried = s.retrySave();
    await landThen('write:db', () => mockF.failWrites.clear());
    await retried;
    await settle();
    expect(disk().kept).toEqual(['A']);
    expect(s.saveBlocked(st())).toBe(false);
  });

  it('two Try agains over a locked database (the frame index is in it), the older read failing as it unlocks, leave it unlocked (Low)', async () => {
    mockF.frames = new Set(['F1']);
    await boot();
    void s.setHidden(frames());
    await settle();
    locked(true);
    await restart();
    expect(st().marksLocked).toBe(true);
    hold('read:db');
    const r1 = s.retrySave();
    await settle();
    const r2 = s.retrySave();
    await landThen('read:db', () => mockF.lockedReads.clear());
    await Promise.all([r1, r2]);
    await settle();
    expect(st().marksLocked).toBe(false);
  });
});

// The second outside re-read of the rebuilt layer (reports/kt-save-rebuild-reread2-2026-11-25.md), replayed. The two
// findings about the phone's own files are in store-native-files.test.ts, the cached scan in smartclear-heal.test.ts.
describe('re-read 2 2026-11-25', () => {
  const fakeAll = () =>
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'clearImmediate', 'queueMicrotask', 'hrtime', 'performance'] });

  it('a count saved with the choices that is damaged gives no free decisions, and is kept aside (Medium)', async () => {
    const raw = JSON.stringify({ v: 1, kept: ['A'], tossed: [], deleted: 0, quota: { day: '2026-11-25', used: 0, past: { '2026-11-24': 'x' } } });
    mockF.files['marks.json'] = raw;
    await boot();
    expect(st().kept.has('A')).toBe(true);
    expect(s.freeLeft(new Date(T0))).toBe(0);
    expect(st().marksNotice).toBe('repaired');
    keep('B');
    await settle();
    expect(s.asideCopies(disk().meta.aside ?? null)).toEqual([raw]);
    await restart();
    expect(s.freeLeft(new Date(T0))).toBe(0);
  });

  it('a late marks read adds the charge the keychain missed on top of one made since: each counts once (Medium)', async () => {
    mockF.files['secret:quota'] = JSON.stringify({ day: '2026-11-25', used: 12 });
    mockF.files['marks.json'] = JSON.stringify({ v: 1, kept: ['A'], tossed: [], deleted: 0, quota: { day: '2026-11-25', used: 13 } });
    locked(true);
    await boot();
    expect(st().marksLocked).toBe(true);
    // Free decisions pause while the choices (and the count saved with them) cannot be read (re-read 3).
    expect(await s.decide('B', 'keep', false)).toBe(false);
    mockF.lockedReads.clear();
    await s.retrySave();
    await settle();
    expect(await s.decide('B', 'keep', false)).toMatchObject({ charged: '2026-11-25' });
    await settle();
    expect(s.freeLeft(new Date(T0))).toBe(86);
    await restart();
    expect(st().kept.has('A') && st().kept.has('B')).toBe(true);
    expect(s.freeLeft(new Date(T0))).toBe(86);
  });

  it('while the keychain cannot be read, the marks file keeps the count it was opened with (Medium)', async () => {
    mockF.files['marks.json'] = JSON.stringify({ v: 1, kept: ['A'], tossed: [], deleted: 0, quota: { day: '2026-11-25', used: 12 } });
    mockF.keychainLocked = true;
    await boot();
    keep('B'); // a paid choice
    await settle();
    expect(disk().kept.sort()).toEqual(['A', 'B']);
    expect(JSON.parse(mockF.files['marks.json']).quota).toEqual({ day: '2026-11-25', used: 12 });
  });

  it.each([['writeSecret'], ['write:db']])(
    'an Undo killed between its two writes (%s held) leaves the count matching the choices (Medium)',
    async held => {
      await boot();
      expect(await s.decide('A', 'keep', false)).toMatchObject({ charged: '2026-11-25' });
      await settle();
      expect(mockF.files['secret:quota']).toContain('"used":1');
      hold(held);
      const undo = s.unmark('A', '2026-11-25', 'keep');
      await settle();
      // The swipe comes back only once the Undo is committed; the keychain copy is never waited for.
      if (held === 'writeSecret') expect(await undo).toBe(true);
      expect(s.freeLeft(new Date(T0))).toBe(held === 'writeSecret' ? 100 : 99);
      await restart();
      const kept = st().kept.has('A');
      expect(s.freeLeft(new Date(T0))).toBe(kept ? 99 : 100);
    },
  );

  it('choices waiting behind a slow write show the save warning after 3 s; a slow keychain no longer holds them back (round 4: two writes in one pass is impossible, the count is inside the file) (Medium)', async () => {
    fakeAll();
    jest.setSystemTime(T0);
    await boot();
    hold('write:db', 'writeSecret');
    const a = s.decide('A', 'keep', false);
    void toss('B');
    void keep('C');
    await settle();
    jest.advanceTimersByTime(2900);
    expect(s.saveBlocked(st())).toBe(false);
    jest.advanceTimersByTime(200);
    expect(s.saveBlocked(st())).toBe(true);
    await land('write:db');
    await settle();
    expect(await a).toMatchObject({ charged: '2026-11-25' });
    expect(s.saveBlocked(st())).toBe(false); // the keychain write is still out: nothing waits on it
    expect(disk().kept.sort()).toEqual(['A', 'C']);
    await land('writeSecret');
    await settle();
    expect(s.saveBlocked(st())).toBe(false);
  });

  it('a Bin frame Photos called gone, restored and found again by a newer scan before the reply, keeps its Toss (Medium)', async () => {
    mockF.frames = new Set(['F']);
    await boot();
    void s.setHidden(frames());
    toss('F');
    await settle();
    expect(s.binIds()).toEqual(['F']);
    hold('deleteItems');
    const emptied = s.emptyBin(['F']);
    await settle();
    mockF.frames.delete('F'); // iOS skipped it, and Photos now says it is gone
    hold('checkAccess');
    await land('deleteItems');
    mockF.frames.add('F'); // restored, and a fresh scan finds it before the final access reply
    void s.setHidden(frames());
    await land('checkAccess');
    expect(await emptied).toBe(0);
    await settle();
    await restart();
    expect(s.binIds()).toContain('F');
  });

  it('a kept photo restored while the reload asks about access keeps its Keep (Medium)', async () => {
    await boot();
    keep('A');
    await settle();
    mockF.items.delete('A');
    hold('check');
    void s.reload();
    await settle();
    await landThen('check', () => hold('checkAccess')); // Photos says A is gone...
    mockF.items.add('A'); // ...and it is restored before the access reply
    await land('checkAccess');
    libChanged();
    await settle();
    expect(st().kept.has('A')).toBe(true);
    await restart();
    expect(st().kept.has('A')).toBe(true);
  });

  it('impossible by design: a copy-aside write at start-up (there are none). A database read that hangs at start-up does not keep the app on its splash screen: it opens locked, and Try again reads once it answers (Medium)', async () => {
    fakeAll();
    jest.setSystemTime(T0);
    await boot();
    void keep('A');
    await settle();
    mockF.gen++;
    mockF.held.clear();
    mockF.waiting = [];
    relaunch();
    jest.isolateModules(() => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      s = require('../store');
    });
    wireDb();
    hold('read:db');
    let started = false;
    void s.init().then(() => (started = true));
    await settle();
    expect(started).toBe(false);
    jest.advanceTimersByTime(15_100);
    await settle();
    expect(started).toBe(true);
    expect(st().ready).toBe(true);
    expect(st().marksLocked).toBe(true);
    expect(s.saveBlocked(st())).toBe(true); // saving stays off, and says so
    expect(await s.decide('C', 'keep', true)).toBe(false);
    await land('read:db'); // the abandoned read answers late: ignored
    expect(st().marksLocked).toBe(true);
    await s.retrySave();
    await settle();
    expect(st().marksLocked).toBe(false);
    expect(st().kept.has('A')).toBe(true);
    void keep('C');
    await settle();
    expect(disk().kept.sort()).toEqual(['A', 'C']);
    expect(s.saveBlocked(st())).toBe(false);
  });

  it('the save warning clears once a slow write lands after Try again (Low)', async () => {
    fakeAll();
    jest.setSystemTime(T0);
    await boot();
    hold('write:db');
    keep('A');
    await settle();
    jest.advanceTimersByTime(3100);
    expect(s.saveBlocked(st())).toBe(true);
    const retried = s.retrySave();
    await land('write:db');
    await retried;
    await settle();
    expect(disk().kept).toEqual(['A']);
    expect(s.saveBlocked(st())).toBe(false);
  });

  it('impossible by design: Start over half done (one transaction now). A Start over that does not commit is refused and changes nothing; the next one clears the choices and the copy kept aside (Low)', async () => {
    mockF.files['marks.json'] = JSON.stringify({ v: 1, kept: ['A'], tossed: [], deleted: 0 });
    mockF.files['marks.unreadable.json'] = 'OLD';
    await boot();
    expect(s.asideCopies(disk().meta.aside ?? null)).toEqual(['OLD']);
    mockF.failWrites.add('db');
    expect(await s.startOver()).toBe(false);
    expect(st().kept.size).toBe(1);
    expect(s.saveBlocked(st())).toBe(true);
    mockF.failWrites.clear();
    expect(await s.startOver()).toBe(true);
    await settle();
    expect(st().kept.size).toBe(0);
    expect(disk().kept).toEqual([]);
    expect(disk().aside).toBe(false);
    expect(s.saveBlocked(st())).toBe(false);
  });
});

describe('re-read 3 2026-11-25', () => {
  const fakeAll = () =>
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'clearImmediate', 'queueMicrotask', 'hrtime', 'performance'] });
  const HOUR = 3_600_000;

  it('Undo while Photos deletes the photo is refused, and the photo it deletes is not kept afterwards (High)', async () => {
    mockF.files['marks.json'] = JSON.stringify({ v: 1, kept: [], tossed: ['A'], deleted: 0 });
    locked(true);
    await boot();
    // The saved Toss could not be read yet: a choice made over it is refused now (it used to be taken).
    expect(await s.decide('A', 'keep', true)).toBe(false);
    mockF.lockedReads.clear();
    await s.retrySave();
    await settle();
    expect(s.binIds()).toEqual(['A']);
    hold('deleteItems');
    const done = s.emptyBin(['A']);
    await settle();
    expect(mockF.sent.at(-1)).toEqual(['A']);
    expect(await s.unmark('A', null, 'toss')).toBe('deleting');
    expect(await s.rescue('A')).toBe('deleting');
    expect(await s.startOver()).toBe('deleting');
    expect(st().tossedSet.has('A')).toBe(true);
    await land('deleteItems');
    expect(await done).toBe(1);
    expect(mockF.items.has('A')).toBe(false);
    expect(st().kept.has('A')).toBe(false);
    await restart();
    expect(st().kept.has('A')).toBe(false);
    expect(disk().kept).not.toContain('A');
  });

  it('a free Toss whose Undo is refused while Photos deletes it gives no swipe back (High)', async () => {
    await boot();
    const r = await s.decide('A', 'toss', false);
    expect(r).toMatchObject({ charged: '2026-11-25' });
    await settle();
    hold('deleteItems');
    const done = s.emptyBin(['A']);
    await settle();
    expect(await s.unmark('A', '2026-11-25', 'toss', r ? r.v : null)).toBe('deleting');
    expect(s.freeLeft(new Date(T0))).toBe(99);
    await land('deleteItems');
    await done;
    expect(s.freeLeft(new Date(T0))).toBe(99);
    // Once Photos has answered, an Undo of something it did not delete goes through again.
    keep('B');
    expect(await s.unmark('B', null, 'keep')).toBe(true);
  });

  it('Undo of a set is refused whole while Photos deletes part of it (High)', async () => {
    await boot();
    const c = await s.decideMany(
      [
        { id: 'A', kind: 'toss' },
        { id: 'B', kind: 'toss' },
      ],
      true,
    );
    await settle();
    hold('deleteItems');
    const done = s.emptyBin(['A']);
    await settle();
    expect(c && 'ids' in c).toBe(true);
    if (c && 'ids' in c) expect(await s.unmarkMany(c)).toBe('deleting');
    expect(st().tossedSet.has('A') && st().tossedSet.has('B')).toBe(true);
    await land('deleteItems');
    await done;
    expect(st().tossedSet.has('B')).toBe(true);
  });

  it('a damaged count saved with the choices costs only the day it was found, not each later day it opens (Medium)', async () => {
    const raw = JSON.stringify({ v: 1, kept: ['A'], tossed: [], deleted: 0, quota: { day: '2026-11-25', used: 0, past: { '2026-11-24': 'x' } } });
    mockF.files['marks.json'] = raw;
    await boot();
    expect(s.freeLeft(new Date(T0))).toBe(0);
    await settle(); // repaired at once: no new choice is needed to rewrite it
    for (const d of [1, 2]) {
      jest.setSystemTime(T0 + d * 24 * HOUR);
      await restart();
      expect(s.freeLeft(new Date(T0 + d * 24 * HOUR))).toBe(100);
    }
    expect(s.asideCopies(disk().meta.aside ?? null)).toEqual([raw]);
    expect(st().kept.has('A')).toBe(true);
  });

  it('an Undo with the keychain refusing writes is saved with its refund in the one file: after a restart they still match (round 4: "the keychain will not give it back" is impossible, Undo never touches it) (Medium)', async () => {
    await boot();
    expect(await s.decide('A', 'keep', false)).toMatchObject({ charged: '2026-11-25' });
    await settle();
    mockF.keychainWritesFail = true;
    expect(await s.unmark('A', '2026-11-25', 'keep')).toBe(true);
    await settle();
    expect(s.saveBlocked(st())).toBe(false);
    expect(disk().kept).not.toContain('A');
    await restart();
    expect(st().kept.has('A')).toBe(false);
    expect(s.freeLeft(new Date(T0))).toBe(100);
  });

  it('the save warning still shows when the phone clock is put back an hour while a write hangs (Medium)', async () => {
    let mono = 1000;
    const spy = jest.spyOn(performance, 'now').mockImplementation(() => mono);
    try {
      fakeAll();
      jest.setSystemTime(T0);
      await boot();
      hold('write:db');
      keep('A');
      await settle();
      toss('B'); // waits behind the slow write
      mono += 2900;
      jest.advanceTimersByTime(2900);
      expect(s.saveBlocked(st())).toBe(false);
      jest.setSystemTime(Date.now() - HOUR); // the phone's clock is put back between the two passes
      await landThen('write:db', () => hold('write:db')); // the second pass is slow too
      mono += 200;
      jest.advanceTimersByTime(200);
      expect(s.saveBlocked(st())).toBe(true);
    } finally {
      spy.mockRestore();
    }
  });

  it('a Bin frame Photos called gone, restored and found by a scan just after the delete reply, keeps its Toss (Medium)', async () => {
    mockF.frames = new Set(['F']);
    await boot();
    void s.setHidden(frames());
    toss('F');
    await settle();
    hold('deleteItems');
    const emptied = s.emptyBin(['F']);
    await settle();
    mockF.frames.delete('F'); // iOS skipped it, and Photos now says it is gone
    await land('deleteItems');
    mockF.frames.add('F'); // restored, and a scan finds it right after the reply
    void s.setHidden(frames());
    expect(await emptied).toBe(0);
    await settle();
    await restart();
    expect(s.binIds()).toContain('F');
  });

  it('a kept photo gone from Photos for a moment and restored later keeps its Keep (Medium)', async () => {
    await boot();
    keep('A');
    await settle();
    mockF.items.delete('A');
    await s.reload(); // the last lookup sees it gone
    await settle();
    mockF.items.add('A'); // restored after that lookup, before Photos says so
    libChanged();
    await settle();
    expect(st().kept.has('A')).toBe(true);
    await restart();
    expect(st().kept.has('A')).toBe(true);
  });

  it('a restored Keep outside a Limited selection chosen during the reload is not erased (Medium)', async () => {
    await boot();
    keep('A');
    await settle();
    mockF.items.delete('A');
    hold('check');
    void s.reload();
    await settle();
    await landThen('check', () => hold('checkAccess')); // Photos says A is gone; the final access check waits
    mockF.items.add('A'); // restored before that reply
    hold('check');
    await land('checkAccess');
    mockF.access = 'limited'; // the person switches to Limited before the next lookup; A is not shared
    mockF.shared = new Set(['B']);
    await land('check');
    mockF.access = 'all';
    app('background');
    app('active');
    await settle();
    await restart();
    expect(st().kept.has('A')).toBe(true);
  });

  it("the scanner's cached list never puts back a frame a newer lookup took out of view (Medium)", async () => {
    mockF.frames = new Set(['F1', 'F2']);
    await boot();
    void s.setHidden(frames());
    toss('F2');
    await settle();
    expect(s.binIds()).toContain('F2');
    const old = frames();
    mockF.frames.delete('F2');
    await s.reload();
    await settle();
    expect(s.binIds()).not.toContain('F2');
    void s.setHidden(old, { access: null, epoch: -1, v: -1 }); // 'hot': the snapshot from before
    await settle();
    expect(s.binIds()).not.toContain('F2');
    expect(st().tossedSet.has('F2')).toBe(true); // its choice stays
  });

  it('no decision, free or paid, while the saved choices, and the count saved with them, cannot be read (Medium)', async () => {
    mockF.files['secret:quota'] = JSON.stringify({ day: '2026-11-25', used: 99 });
    mockF.files['marks.json'] = JSON.stringify({ v: 1, kept: [], tossed: [], deleted: 0, quota: { day: '2026-11-25', used: 100 } });
    locked(true);
    await boot();
    expect(st().marksLocked).toBe(true);
    expect(await s.decide('A', 'keep', false)).toBe(false);
    expect(await s.decide('A', 'keep', true)).toBe(false); // paid ones too, since the move to the database
    mockF.lockedReads.clear();
    await s.retrySave();
    await settle();
    expect(s.freeLeft(new Date(T0))).toBe(0);
  });

  // Each command runs in turn, with the clock as it is when its turn comes; what each showed when it answered is what
  // a restart reads.
  it.each([['the keychain answering once'], ['the app killed before the keychain answers']])(
    "yesterday's Undo and today's charge, queued across midnight behind a slow write, stay as shown (%s) (Medium)",
    async how => {
      const late = new Date(2026, 10, 24, 23, 59).getTime();
      jest.setSystemTime(late);
      await boot();
      const r = await s.decide('A', 'keep', false);
      expect(r).toMatchObject({ charged: '2026-11-24' });
      await settle();
      hold('write:db');
      const c = keep('C'); // a paid choice whose write hangs
      const undo = s.unmark('A', '2026-11-24', 'keep', r ? r.v : null); // made before midnight, waits its turn
      await settle();
      jest.setSystemTime(T0);
      const b = s.decide('B', 'keep', false);
      hold('writeSecret');
      await land('write:db');
      if (how === 'the keychain answering once') await landThen('writeSecret', () => hold('writeSecret'));
      await c;
      expect(await undo).toBe(true);
      expect(await b).toMatchObject({ charged: '2026-11-25' });
      await settle();
      const look = () => ({ A: st().kept.has('A'), B: st().kept.has('B'), C: st().kept.has('C'), late: s.freeLeft(new Date(late)), now: s.freeLeft(new Date(T0)) });
      const shown = look();
      expect(shown).toMatchObject({ A: false, B: true, C: true, now: 99 });
      await restart();
      expect(look()).toEqual(shown);
    },
  );

  it('impossible by design: a Start-over note file (Start over is one transaction). A Start over whose commit hangs shows the warning after 3 s, then clears everything, the copy kept aside too (Low)', async () => {
    fakeAll();
    jest.setSystemTime(T0);
    mockF.files['marks.json'] = JSON.stringify({ v: 1, kept: ['A'], tossed: [], deleted: 0 });
    mockF.files['marks.unreadable.json'] = 'OLD';
    await boot();
    hold('write:db');
    const done = s.startOver();
    await settle();
    jest.advanceTimersByTime(3100);
    await settle();
    expect(s.saveBlocked(st())).toBe(true);
    expect(st().kept.size).toBe(1); // shown only once committed
    await land('write:db');
    expect(await done).toBe(true);
    expect(st().kept.size).toBe(0);
    expect(disk().aside).toBe(false);
    expect(s.saveBlocked(st())).toBe(false);
  });
});

describe('re-read 4 2026-11-25', () => {
  const fakeAll = () =>
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'clearImmediate', 'queueMicrotask', 'hrtime', 'performance'] });
  const toLimited = async (shared: string[]) => {
    mockF.access = 'limited';
    mockF.shared = new Set(shared);
    app('background');
    app('active');
    await settle();
  };

  it("Photos' answer is applied at once, even when the lookup about a frame it left never answers (M1)", async () => {
    mockF.frames = new Set(['F']);
    await boot();
    void s.setHidden(frames());
    toss('A', 'F');
    await settle();
    hold('deleteItems');
    void s.emptyBin();
    await settle();
    mockF.frames.delete('F'); // iOS leaves the frame (it is gone from view): a lookup about it follows
    hold('check');
    await land('deleteItems');
    expect(st().tossedSet.has('A')).toBe(false);
    expect(await s.rescue('F')).not.toBe('deleting'); // nothing stays frozen
    await settle();
    await restart();
    mockF.items.add('A'); // restored from Recently Deleted
    libChanged();
    await settle();
    expect(s.binIds()).not.toContain('A');
  });

  it('a choices file read late never puts back the Toss of a photo Photos deleted meanwhile (M2; no Toss can be made while locked now)', async () => {
    mockF.files['marks.json'] = JSON.stringify({ v: 1, kept: [], tossed: ['A'], deleted: 0 });
    locked(true);
    await boot();
    expect(await s.decide('A', 'toss', true)).toBe(false);
    await settle();
    // Round 5 of 2026-11-25: nothing is deleted while the saved choices cannot be read (the last gate).
    expect(await s.emptyBin()).toBe(0);
    expect(mockF.sent.flat()).not.toContain('A');
    mockF.lockedReads.clear();
    await s.retrySave();
    await settle();
    expect(await s.emptyBin()).toBe(1);
    expect(st().tossedSet.has('A')).toBe(false);
    await settle();
    await restart();
    mockF.items.add('A'); // restored from Recently Deleted
    libChanged();
    await settle();
    expect(s.binIds()).not.toContain('A');
  });

  it('a keychain refusing writes never costs a choice: an Undo and a Keep made after it both survive a restart (M3; round 4: a refund held back by the keychain is impossible)', async () => {
    await boot();
    const r = await s.decide('A', 'keep', false);
    expect(r).toMatchObject({ charged: '2026-11-25' });
    await settle();
    mockF.keychainWritesFail = true;
    expect(await s.unmark('A', '2026-11-25', 'keep', r ? r.v : null)).toBe(true);
    await settle();
    keep('B');
    await settle();
    await s.retrySave();
    await settle();
    expect(s.saveBlocked(st())).toBe(false);
    await restart();
    expect(st().kept.has('B')).toBe(true);
    expect(st().kept.has('A')).toBe(false); // its Undo is saved, with its refund
    expect(s.freeLeft(new Date(T0))).toBe(100); // B was a paid Keep: nothing charged today in the end
  });

  it('impossible by design: Start over while the saved choices are locked is refused. Once read, Start over keeps the charges and the deletion count they hold (M4)', async () => {
    mockF.files['secret:quota'] = JSON.stringify({ day: '2026-11-25', used: 99 });
    mockF.files['marks.json'] = JSON.stringify({ v: 1, kept: ['A'], tossed: [], deleted: 8, quota: { day: '2026-11-25', used: 100 } });
    locked(true);
    await boot();
    expect(await s.startOver()).toBe(false);
    expect(st().kept.size).toBe(0); // nothing read yet, nothing shown
    mockF.lockedReads.clear();
    await s.retrySave();
    await settle();
    expect(st().kept.has('A')).toBe(true);
    expect(await s.startOver()).toBe(true);
    await settle();
    await restart();
    expect(st().kept.size).toBe(0);
    expect(st().deleted).toBe(8);
    expect(s.freeLeft(new Date(T0))).toBe(0);
  });

  it('a frame Photos no longer has stays out of view after Limited, when a scan back on full access leaves it out (M5)', async () => {
    mockF.frames = new Set(['F']);
    await boot();
    void s.setHidden(frames());
    toss('F');
    await settle();
    expect(s.binIds()).toContain('F');
    await toLimited(['A']);
    expect(s.binIds()).not.toContain('F');
    mockF.frames.delete('F'); // removed in Photos
    mockF.access = 'all';
    hold('check'); // the lookup that would say so has not answered
    app('background');
    app('active');
    await settle();
    void s.setHidden(frames(), s.scanStart()); // a scan begun now: F is not in it
    await settle();
    expect(s.binIds()).not.toContain('F');
    expect(await s.emptyBin()).toBe(0);
    expect(mockF.sent.flat()).not.toContain('F');
  });

  it('a frame Photos no longer has stays out of view after Limited, when the lookup back on full access fails (M5)', async () => {
    mockF.frames = new Set(['F']);
    await boot();
    void s.setHidden(frames());
    toss('F');
    await settle();
    await toLimited(['A']);
    mockF.frames.delete('F');
    mockF.failWrites.add('check'); // Photos' lookup fails
    mockF.access = 'all';
    app('background');
    app('active');
    await settle();
    expect(s.binIds()).not.toContain('F');
    expect(await s.emptyBin()).toBe(0);
    expect(mockF.sent.flat()).not.toContain('F');
  });

  it('a photo restored the moment Photos says it deleted it shows again (M6)', async () => {
    await boot();
    toss('A');
    await settle();
    hold('deleteItems');
    const done = s.emptyBin();
    await settle();
    await landThen('deleteItems', () => mockF.items.add('A'));
    expect(await done).toBe(1);
    await settle();
    expect(st().byId.has('A')).toBe(true);
    expect(st().tossedSet.has('A')).toBe(false); // its choice went with the delete
  });

  it('a swipe landing after its photo left the library is not marked or charged (M7)', async () => {
    await boot();
    mockF.items.delete('A');
    await s.reload();
    await settle();
    expect(await s.decide('A', 'keep', false)).toMatchObject({ charged: null, v: null });
    expect(s.freeLeft(new Date(T0))).toBe(100);
    expect(st().kept.has('A')).toBe(false);
  });

  it('impossible by design: a copy-aside write of its own (the damaged bytes go in with the import, one transaction). An import whose commit never answers leaves the app locked after 15 s; once it lands, Try again finds it (M8)', async () => {
    fakeAll();
    jest.setSystemTime(T0);
    mockF.files['marks.json'] = '{"v":1,"kept":["A"';
    const booting = boot();
    hold('write:db');
    await settle();
    jest.advanceTimersByTime(15_100);
    await booting;
    expect(st().marksLocked).toBe(true);
    expect(await s.decide('B', 'keep', true)).toBe(false);
    await land('write:db'); // the late commit lands
    const retry = s.retrySave();
    for (let i = 0; i < 3; i++) {
      await settle();
      jest.advanceTimersByTime(3100);
    }
    await retry;
    await settle();
    expect(st().marksLocked).toBe(false);
    expect(s.asideCopies(disk().meta.aside ?? null)).toEqual(['{"v":1,"kept":["A"']);
    expect(disk().import).toBe('clean'); // the late commit was the import: Try again found it and removed the file
  });

  it('damaged copies that hold line breaks are each kept byte for byte (M10)', async () => {
    const one = '{"v":1,\n"kept":["A"';
    const two = '{"v":1,\n"kept":["B"';
    mockF.files['marks.unreadable.json'] = one; // kept aside by an earlier launch
    mockF.files['marks.json'] = two;
    await boot();
    await settle();
    expect(s.asideCopies(disk().meta.aside ?? null)).toEqual([one, two]);
    await restart(); // read again: nothing is added twice
    expect(s.asideCopies(disk().meta.aside ?? null)).toEqual([one, two]);
    expect(mockF.files['marks.unreadable.json']).toBeUndefined(); // the file goes once the import is confirmed
  });
});

describe('re-read 5 2026-11-25, round 4 (each failed on 0b7ec3c)', () => {
  const fakeAll = () =>
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'clearImmediate', 'queueMicrotask', 'hrtime', 'performance'] });
  const advance = async (ms: number) => {
    jest.advanceTimersByTime(ms);
    await settle();
  };
  const toLimited = async (shared: string[]) => {
    mockF.access = 'limited';
    mockF.shared = new Set(shared);
    app('background');
    app('active');
    await settle();
  };
  /** Starts the app without waiting for its start-up (a read that never answers would hold it); held kinds stay held. */
  async function bootLoose() {
    mockF.gen++;
    mockF.waiting = [];
    if (fresh) newPhone();
    else relaunch();
    fresh = false;
    jest.isolateModules(() => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      s = require('../store');
    });
    wireDb();
    const p = s.init();
    await settle();
    return p;
  }

  it('a cached scan never puts back a frame taken out of view under Limited whose lookup then failed (M4 route 1)', async () => {
    mockF.frames = new Set(['F']);
    await boot();
    void s.setHidden(frames());
    toss('F');
    await settle();
    expect(s.binIds()).toContain('F');
    const cached = frames();
    mockF.failWrites.add('check'); // the lookup under Limited fails: F is held out of view, unjudged
    await toLimited(['A']);
    expect(s.binIds()).not.toContain('F');
    mockF.frames.delete('F'); // removed in Photos; the lookup after full access comes back fails too
    mockF.access = 'all';
    app('background');
    app('active');
    await settle();
    void s.setHidden(cached, { access: null, epoch: -1, v: -1 }); // the scanner's cached list, F still in it
    await settle();
    expect(s.binIds()).not.toContain('F');
    expect(await s.emptyBin()).toBe(0);
    expect(mockF.sent.flat()).not.toContain('F');
  });

  it('a frame deleted here while its old choices file was locked is not brought back by the late read (M4 route 2; no Toss can be made while locked now)', async () => {
    mockF.frames = new Set(['F']);
    await boot();
    void s.setHidden(frames());
    toss('F');
    await settle(); // the file holds F's Toss and its frame record
    locked(true);
    await restart();
    expect(st().marksLocked).toBe(true);
    void s.setHidden(frames());
    expect(await s.decide('F', 'toss', true)).toBe(false);
    await settle();
    // Round 5 of 2026-11-25: the last gate sends nothing while the saved choices are locked, so the route is closed.
    expect(await s.emptyBin()).toBe(0);
    expect(mockF.frames.has('F')).toBe(true);
    expect(mockF.sent.flat()).not.toContain('F');
  });

  it('a frame an older scan lists is shown once a newer lookup says it is there (M5 part 1)', async () => {
    mockF.frames = new Set(['F']);
    await boot();
    void s.setHidden(frames());
    toss('F');
    await settle();
    const from = s.scanStart(); // an older scan, F in it
    const list = frames();
    await toLimited(['A']); // Photos skips F
    expect(s.binIds()).not.toContain('F');
    mockF.access = 'all';
    hold('check');
    app('background');
    app('active');
    await settle();
    void s.setHidden(list, from); // the older scan lands first
    await settle();
    await land('check'); // then the lookup confirming F is there
    await settle();
    expect(s.binIds()).toContain('F');
  });

  it('a lookup that never answers does not hold back later reloads (M5 part 2)', async () => {
    fakeAll();
    mockF.frames = new Set(['F']);
    mockF.items = new Set(['B', 'C']);
    await boot();
    void s.setHidden(frames());
    toss('F');
    await settle();
    hold('check');
    libChanged(); // a reload asks about F and gets no answer
    await settle();
    mockF.items.add('A'); // restored in Photos meanwhile
    libChanged();
    await settle();
    for (let i = 0; i < 4; i++) await advance(61_000);
    expect(st().byId.has('A')).toBe(true);
  });

  it('impossible by design: a choices write given up on (a commit is never abandoned half-way). A commit that hangs shows the save warning after 3 s, the Keep shows once it lands, and the warning goes (M6)', async () => {
    fakeAll();
    await boot();
    hold('write:db');
    const a = keep('A');
    await settle();
    await advance(3100);
    expect(s.saveBlocked(st())).toBe(true);
    expect(st().kept.has('A')).toBe(false); // shown only once committed
    expect(disk().kept).not.toContain('A');
    await advance(30_000);
    expect(s.saveBlocked(st())).toBe(true); // still waiting, nothing given up
    await land('write:db');
    await a;
    await settle();
    expect(st().kept.has('A')).toBe(true);
    expect(disk().kept).toContain('A');
    expect(s.saveBlocked(st())).toBe(false);
  });

  it('a database read that never answers opens the app locked after 15 s, with the save warning; Try again reads again once it has finished, and its late answer changes nothing (M6)', async () => {
    fakeAll();
    mockF.files['marks.json'] = JSON.stringify({ v: 1, kept: ['A'], tossed: [], deleted: 0 });
    hold('read:db');
    const started = bootLoose();
    await advance(16_000);
    await started;
    expect(st().marksLocked).toBe(true);
    expect(s.saveBlocked(st())).toBe(true);
    expect(await s.decide('B', 'keep', true)).toBe(false);
    // While the slow read still holds the database, Try again stays locked: nothing is lost, nothing is chosen.
    const r1 = s.retrySave();
    await advance(16_000);
    await r1;
    expect(st().marksLocked).toBe(true);
    await land('read:db'); // the slow read finishes; the app had stopped waiting for it
    expect(st().marksLocked).toBe(true);
    const r = s.retrySave();
    await advance(1000);
    await r;
    expect(st().marksLocked).toBe(false);
    expect(st().kept.has('A')).toBe(true);
    expect(disk()).toMatchObject({ kept: ['A'], import: 'clean' }); // the slow read's own import landed; Try again confirmed it
  });

  it('impossible by design: Start over over a damaged main file while locked is refused. Once read, the good copy of the counts comes across, and Start over keeps them (M3)', async () => {
    mockF.files['secret:quota'] = JSON.stringify({ day: '2026-11-25', used: 99 });
    mockF.files['marks.json'] = '{"v":1,"kept":["A"';
    mockF.files['marks.json.old'] = JSON.stringify({ v: 1, kept: ['A'], tossed: [], deleted: 8, quota: { day: '2026-11-25', used: 100 } });
    locked(true);
    mockF.lockedReads.add('marks.json.old');
    await boot();
    expect(st().marksLocked).toBe(true);
    expect(await s.startOver()).toBe(false);
    mockF.lockedReads.clear();
    await s.retrySave();
    await settle();
    expect(st().marksLocked).toBe(false);
    expect(await s.startOver()).toBe(true);
    await settle();
    await restart();
    expect(st().kept.size).toBe(0);
    expect(st().deleted).toBe(8);
    expect(s.freeLeft(new Date(T0))).toBe(0);
  });

  it('impossible by design: a late archive job (the damaged bytes go in with the import). Start over clears them, and no restart brings them back (Low 1)', async () => {
    mockF.files['marks.json'] = '{"v":1,"kept":["A"';
    await boot();
    expect(disk().aside).toBe(true);
    expect(await s.startOver()).toBe(true);
    await settle();
    expect(disk().aside).toBe(false);
    await restart();
    await restart();
    expect(disk().aside).toBe(false);
    expect(mockF.files['marks.unreadable.json']).toBeUndefined();
    expect(mockF.files['marks.json']).toBeUndefined();
  });

  it('a damaged copy holding the envelope key among other fields is kept whole, not taken for an envelope (Low 2)', async () => {
    await boot();
    const raw = '{\n "keepAndTossDamagedCopies": ["old"],\n "kept": ["A"]\n}';
    expect(s.asideCopies(raw)).toEqual([raw]);
  });
});

describe('re-read 6 2026-11-25 (each failed on e1c9436)', () => {
  it('a rescue made while a write fails is saved by the next pass at once, so a restart never sends it (High 1)', async () => {
    mockF.files['marks.json'] = JSON.stringify({ v: 1, kept: [], tossed: ['A'], deleted: 0 });
    await boot();
    expect(s.binIds()).toEqual(['A']);
    hold('write:db');
    mockF.failWrites.add('db');
    keep('B');
    await settle();
    void s.rescue('A'); // made while B's write is still out
    await settle();
    await landThen('write:db', () => mockF.failWrites.clear()); // B's write fails; later ones work
    expect(disk().kept.sort()).toEqual(['A', 'B']);
    await restart();
    expect(s.binIds()).toEqual([]);
    expect(await s.emptyBin()).toBe(0);
    expect(mockF.sent.flat()).not.toContain('A');
  });

  it('a damaged main file never puts back a Toss its older copy holds, and today counts as used up (High 3, Medium)', async () => {
    // The main file had Keep A (A rescued); its older copy, left beside it, still had Toss A and 99 charges.
    mockF.files['marks.json'] = '{"v":1,"kept":["A"';
    mockF.files['marks.json.old'] = JSON.stringify({
      v: 1,
      kept: ['B'],
      tossed: ['A'],
      deleted: 3,
      quota: { day: '2026-11-25', used: 99 },
    });
    await boot();
    expect(st().kept.has('B')).toBe(true);
    // Round 5 (rule 43ev): the older Toss is shown in the Bin but held, never sent until tossed again.
    expect(s.binIds()).toEqual(['A']);
    expect(st().held.has('A')).toBe(true);
    expect(s.freeLeft(new Date(T0))).toBe(0);
    expect(st().marksNotice).toBe('repaired');
    expect(await s.emptyBin()).toBe(0);
    expect(mockF.sent.flat()).not.toContain('A');
    expect(disk()).toMatchObject({ tossed: ['A'], held: ['A'] });
    await restart();
    expect(st().held.has('A')).toBe(true);
    expect(await s.emptyBin()).toBe(0);
    expect(mockF.sent.flat()).not.toContain('A');
    expect(s.freeLeft(new Date(T0))).toBe(0);
  });
});

// Round 5 (brief kt-save-rebuild-round5-2026-11-25): the two Highs of re-read 7 and the last gate on Empty Bin. Each
// test sends nothing on this code and sent the rescued or unsaved photo on 87a0400.
describe('round 5 2026-11-25: the older copy and the last gate (each failed on 87a0400)', () => {
  const OLD = JSON.stringify({ v: 1, kept: ['B'], tossed: ['A'], deleted: 0 });

  it('a main file iOS cannot see beside an older copy never brings its Toss back to be sent (re-read 7 High 1)', async () => {
    // A was rescued in the main file; iOS reports the main file as not there, and the older copy still has Toss A.
    mockF.files['marks.json.old'] = OLD;
    await boot();
    expect(await s.emptyBin()).toBe(0);
    expect(mockF.sent.flat()).not.toContain('A');
    expect(st().kept.has('B')).toBe(true); // the older copy's Keeps stand
    expect(s.binIds()).toEqual(['A']); // shown, held
    expect(st().held.has('A')).toBe(true);
    // The copy carries no count (1.1.0 kept it in the keychain alone), so none of its own is in doubt (Codex 1.1.1 M5).
    expect(s.freeLeft(new Date(T0))).toBe(100);
  });

  it('a newer main file always wins over the older copy beside it (a guard: this one passed before too)', async () => {
    mockF.files['marks.json'] = JSON.stringify({ v: 1, kept: ['A'], tossed: [], deleted: 0 });
    mockF.files['marks.json.old'] = OLD;
    await boot();
    expect(st().kept.has('A')).toBe(true);
    expect(s.binIds()).toEqual([]);
    expect(await s.emptyBin()).toBe(0);
    expect(mockF.sent.flat()).not.toContain('A');
  });

  it("impossible by design: a repair that fails halfway (the import never writes the files). A full phone holds the whole import back, files untouched; once in, the older copy's Toss is held (re-read 7 High 2)", async () => {
    mockF.files['marks.json'] = '{"v":1,"kept":["A"';
    mockF.files['marks.json.old'] = OLD;
    mockF.failWrites.add('db'); // the phone full: the import cannot commit
    await boot();
    await settle();
    expect(st().marksLocked).toBe(true);
    expect(mockF.files['marks.json']).toBe('{"v":1,"kept":["A"');
    expect(mockF.files['marks.json.old']).toBe(OLD);
    expect(await s.emptyBin()).toBe(0);
    mockF.failWrites.clear();
    await restart();
    expect(await s.emptyBin()).toBe(0);
    expect(mockF.sent.flat()).not.toContain('A');
    expect(st().held.has('A')).toBe(true);
    expect(disk()).toMatchObject({ kept: ['B'], tossed: ['A'], held: ['A'], aside: true, import: 'done' });
    expect(mockF.files['marks.json']).toBe('{"v":1,"kept":["A"'); // the files go only on a later launch
    await restart();
    expect(disk().import).toBe('clean');
    expect(mockF.files['marks.json']).toBeUndefined();
  });

  it('a held Toss goes only once tossed again and saved; rescued, it never goes', async () => {
    mockF.files['marks.json.old'] = JSON.stringify({ v: 1, kept: [], tossed: ['A', 'C'], deleted: 0 });
    await boot();
    expect(s.binIds().sort()).toEqual(['A', 'C']);
    expect(await s.rescue('C')).toBe(true);
    expect(await s.emptyBin()).toBe(0); // A is held
    hold('write:db');
    const again = s.tossAgain(['A']);
    const empty = s.emptyBin(); // tapped while the Toss again is still being saved: it waits its turn
    await settle();
    expect(st().held.has('A')).toBe(true); // shown only once saved
    expect(mockF.sent.flat()).toEqual([]);
    await land('write:db');
    expect(await again).toBe(1);
    expect(await empty).toBe(1);
    expect(disk()).toMatchObject({ kept: ['C'], tossed: [] });
    expect(mockF.sent.flat()).toEqual(['A']);
    await settle();
    await restart();
    expect(st().kept.has('C')).toBe(true);
    expect(s.binIds()).toEqual([]);
  });

  it('the last gate: a Toss whose save failed is not made (nothing is shown before it is saved), so never sent; once saved it is', async () => {
    await boot();
    mockF.failWrites.add('db');
    expect(await s.decide('A', 'toss', true)).toBe(false);
    await settle();
    expect(st().saveFailed).toBe(true);
    expect(st().tossedSet.has('A')).toBe(false);
    expect(await s.emptyBin()).toBe(0);
    expect(mockF.sent.flat()).toEqual([]);
    mockF.failWrites.clear();
    await s.retrySave();
    await settle();
    await toss('A');
    expect(await s.emptyBin()).toBe(1);
    expect(mockF.sent.flat()).toEqual(['A']);
  });

  it('the last gate: nothing is sent while the saved choices cannot be read, even a Toss made meanwhile', async () => {
    mockF.files['marks.json'] = JSON.stringify({ v: 1, kept: [], tossed: ['A'], deleted: 0 });
    locked(true);
    await boot();
    expect(st().marksLocked).toBe(true);
    expect(await s.decide('B', 'toss', true)).toBe(false); // no Toss is made while locked
    await settle();
    expect(await s.emptyBin()).toBe(0);
    expect(mockF.sent.flat()).toEqual([]);
  });
});

describe('re-read 8 2026-11-25: a rescue that never reached the file, and held photos out of view (each failed on fa9fdf3)', () => {
  const MAIN = JSON.stringify({ v: 1, kept: [], tossed: ['A'], deleted: 0 });

  it('"Toss these again" with no photos named confirms none (re-read 8 High 1)', async () => {
    mockF.files['marks.json.old'] = JSON.stringify({ v: 1, kept: [], tossed: ['A', 'B'], deleted: 0 });
    await boot();
    expect([...st().held].sort()).toEqual(['A', 'B']);
    expect(await (s.tossAgain as (ids?: readonly string[]) => Promise<number | 'deleting'>)()).toBe(0);
    expect([...st().held].sort()).toEqual(['A', 'B']);
    // A held photo out of view (outside a Limited choice) stays held when the ones on screen are confirmed.
    expect(await s.tossAgain(['A'])).toBe(1);
    await settle();
    expect(st().held.has('B')).toBe(true);
    expect(await s.emptyBin()).toBe(1);
    expect(mockF.sent.flat()).toEqual(['A']);
  });

  it('impossible by design: a rescue shown but never saved. A rescue whose save failed is not shown: the photo stays in the Bin with the save warning, and made again once saving works it survives closing the app (re-read 8 High 2)', async () => {
    mockF.files['marks.json'] = MAIN;
    await boot();
    mockF.failWrites.add('db');
    expect(await s.rescue('A')).toBe(false);
    await settle();
    expect(st().saveFailed).toBe(true);
    expect(s.binIds()).toEqual(['A']); // what the screen shows is what is saved
    expect(disk().tossed).toEqual(['A']);
    mockF.failWrites.clear();
    await s.retrySave();
    expect(await s.rescue('A')).toBe(true);
    await restart();
    expect(st().kept.has('A')).toBe(true);
    expect(await s.emptyBin()).toBe(0);
    expect(mockF.sent.flat()).not.toContain('A');
  });

  it('a deleted photo whose clearing save failed, restored from Recently Deleted, is not sent again (re-read 8 High 2b)', async () => {
    mockF.files['marks.json'] = MAIN;
    await boot();
    hold('deleteItems');
    const done = s.emptyBin();
    await settle();
    expect(mockF.sent.flat()).toEqual(['A']);
    mockF.failWrites.add('db'); // the save of Photos' answer fails
    await land('deleteItems');
    await done;
    await settle();
    expect(disk().pending).toEqual(['A']); // the freeze is still on disk
    mockF.items.add('A'); // restored in Photos
    mockF.failWrites.clear();
    await restart();
    expect(s.binIds()).toEqual(['A']);
    expect(st().held.has('A')).toBe(true);
    expect(await s.emptyBin()).toBe(0);
    expect(mockF.sent.flat()).toEqual(['A']); // only the first, asked-for delete
  });

  it('impossible by design: a write that failed halfway (each change is one transaction). With saving failing, a Toss is not made and Empty Bin sends nothing; once saving works both go (re-read 8 Medium 1)', async () => {
    mockF.files['marks.json'] = MAIN;
    await boot();
    mockF.failWrites.add('db');
    expect(await s.decide('B', 'toss', true)).toBe(false);
    await settle();
    expect(disk().tossed).toEqual(['A']);
    expect(await s.emptyBin()).toBe('failed'); // the pending delete could not be recorded: nothing is sent
    expect(mockF.sent.flat()).toEqual([]);
    mockF.failWrites.clear();
    await s.retrySave();
    await settle();
    await toss('B');
    expect(await s.emptyBin()).toBe(2);
  });

  it('a damaged hold note holds every Toss in the file', async () => {
    mockF.files['marks.json'] = MAIN;
    mockF.files['marks.hold.json'] = '["A"';
    await boot();
    expect(st().held.has('A')).toBe(true);
    expect(await s.emptyBin()).toBe(0);
    expect(mockF.sent.flat()).toEqual([]);
  });

  it('a hold note that cannot be read keeps the choices locked, so nothing is sent', async () => {
    mockF.files['marks.json'] = MAIN;
    mockF.files['marks.hold.json'] = '["A"]';
    mockF.lockedReads.add('marks.hold.json');
    await boot();
    expect(st().marksLocked).toBe(true);
    expect(await s.emptyBin()).toBe(0);
    expect(mockF.sent.flat()).toEqual([]);
  });

  it('a photo sent with no word back from Photos (Expo Go) is held, so restored it is not deleted again (re-read 8 High 3)', async () => {
    mockF.files['marks.json'] = MAIN;
    mockF.deleteSaysNothing = true;
    await boot();
    expect(await s.emptyBin()).toBe(0);
    expect(mockF.sent.flat()).toEqual(['A']);
    await settle();
    mockF.items.add('A'); // restored from Recently Deleted
    libChanged();
    await settle(80);
    expect(s.binIds()).toEqual(['A']);
    expect(st().held.has('A')).toBe(true);
    expect(await s.emptyBin()).toBe(0);
    expect(mockF.sent.flat()).toEqual(['A']);
    await restart();
    expect(st().held.has('A')).toBe(true);
    expect(await s.emptyBin()).toBe(0);
  });
});

// Codex SQLite read 1 (reports/kt-sqlite-read1-2026-11-25.md): each failed before its fix.
describe('SQLite read 1 2026-11-25', () => {
  const MAIN1 = JSON.stringify({ v: 1, kept: [], tossed: ['A'], deleted: 0 });
  const keepWrite = /^\s*INSERT INTO decision\b/i;
  /** The next COMMIT lands, then reports failure (iOS can fail a transaction after its COMMIT). `andRead`: the read
   *  that follows it fails too. `after` skips commits before the statement under test. */
  function commitThenFail(andRead = false, after?: RegExp) {
    const c = sq();
    const gate = c.gate;
    const fail = c.failWhen;
    let armed = true;
    let readArmed = false;
    let ready = !after;
    c.gate = (n, sql) => {
      if (after?.test(sql)) ready = true;
      if (armed && ready && /^\s*COMMIT/i.test(sql)) {
        armed = false;
        c.failAfter = n;
        readArmed = andRead;
      }
      return gate?.(n, sql);
    };
    c.failWhen = (n, sql) => {
      if (readArmed && READ.test(sql)) {
        readArmed = false;
        return true;
      }
      return !!fail?.(n, sql);
    };
  }

  it('a rescue whose commit lands but reports failure is read back as saved, and Empty Bin does not send it (High 1)', async () => {
    mockF.files['marks.json'] = MAIN1;
    await boot();
    commitThenFail(false, keepWrite);
    expect(await s.rescue('A')).toBe(true);
    expect(disk().kept).toEqual(['A']);
    expect(st().kept.has('A')).toBe(true);
    expect(await s.emptyBin()).toBe(0);
    expect(mockF.sent.flat()).toEqual([]);
  });

  it('the same with the read back failing too: the next change takes the rescue in, never undoes it, and Empty Bin sends only the new Toss (High 1)', async () => {
    mockF.files['marks.json'] = MAIN1;
    await boot();
    commitThenFail(true, keepWrite);
    expect(await s.rescue('A')).toBe(false); // not known to be saved: not shown yet
    expect(disk().kept).toEqual(['A']); // but it landed
    await toss('B');
    expect(st().kept.has('A')).toBe(true);
    expect(disk()).toMatchObject({ kept: ['A'], tossed: ['B'] });
    expect(await s.emptyBin()).toBe(1);
    expect(mockF.sent.flat()).toEqual(['B']);
  });

  it('a rescue hold that landed while reported as failed does not block an explicit Toss again (1.1.2)', async () => {
    mockF.files['marks.json'] = MAIN1;
    await boot();
    commitThenFail(true); // the hold's own commit, and the read after it
    expect(await s.rescue('A')).toBe(false);
    await toss('B'); // reads the database back: A is held
    expect(st().held.has('A')).toBe(true);
    expect(await s.tossAgain(['A'])).toBe(1);
    expect(await s.emptyBin()).toBe(2);
    expect(mockF.sent.flat().sort()).toEqual(['A', 'B']);
  });

  // Codex 1.1.2 read, 1: the Toss again itself lands but reports failure. Once the database is read back (the hold is
  // gone), Empty Bin sends the photo: it is an ordinary Toss again, and the Bin no longer offers Toss again for it.
  it('a Toss again that landed while reported as failed lets Empty Bin send the photo once read back (1.1.2)', async () => {
    mockF.files['marks.json'] = MAIN1;
    await boot();
    commitThenFail(true);
    expect(await s.rescue('A')).toBe(false);
    await toss('B'); // reads the database back: A is held
    expect(st().held.has('A')).toBe(true);
    commitThenFail(true, /DELETE FROM hold/i);
    expect(await s.tossAgain(['A'])).toBe(0);
    await toss('C'); // reads the database back: the hold is gone
    expect(st().held.has('A')).toBe(false);
    expect(await s.emptyBin()).toBe(3);
    expect(mockF.sent.flat().sort()).toEqual(['A', 'B', 'C']);
  });

  // Keep tapped again while a Toss again is being saved, and that Keep's hold cannot be saved: still never sent.
  it.each(['the hold landed unseen', 'the hold is known'])('a Keep queued behind a Toss again stays guarded: %s (1.1.2)', async how => {
    mockF.files['marks.json'] = MAIN1;
    await boot();
    const unseen = how === 'the hold landed unseen';
    const c = sq();
    if (unseen) commitThenFail(true);
    else c.failWhen = (_n, sql) => keepWrite.test(sql);
    const first = s.rescue('A');
    if (unseen) {
      expect(await first).toBe(false);
      await toss('B'); // reads the database back: A is held
      expect(st().held.has('A')).toBe(true);
      c.failWhen = null;
    }
    const again = s.tossAgain(['A']);
    const second = s.rescue('A');
    // From the moment the hold has been taken off, no hold can be saved.
    let off = false;
    const prev = c.failWhen;
    c.failWhen = (n, sql) => {
      if (/^\s*DELETE FROM hold/i.test(sql)) off = true;
      return (off && /^\s*INSERT INTO hold/i.test(sql)) || !!prev?.(n, sql);
    };
    expect(await first).toBe(false);
    expect(await again).toBe(1);
    expect(await second).toBe(false);
    expect(st().held.has('A')).toBe(false);
    await s.emptyBin();
    expect(mockF.sent.flat()).not.toContain('A');
  });

  it('the same, with Empty Bin straight after: the rescued photo is not sent (High 1)', async () => {
    mockF.files['marks.json'] = MAIN1;
    await boot();
    commitThenFail(true, keepWrite);
    await s.rescue('A');
    expect(await s.emptyBin()).toBe(0);
    expect(mockF.sent.flat()).toEqual([]);
    expect(st().kept.has('A')).toBe(true);
    expect(s.binIds()).toEqual([]);
  });

  it('an Empty Bin whose claim lands but reports failure sends nothing and leaves nothing frozen or held (High 1)', async () => {
    mockF.files['marks.json'] = MAIN1;
    await boot();
    commitThenFail(true);
    expect(await s.emptyBin()).toBe('failed');
    expect(mockF.sent.flat()).toEqual([]);
    expect(disk().pending).toEqual([]);
    await restart();
    expect(st().held.has('A')).toBe(false);
    expect(await s.emptyBin()).toBe(1);
    expect(mockF.sent.flat()).toEqual(['A']);
  });

  it.each(['[]', '[""]', '[1]', '["A", ""]', '["ph://"]', '[" "]'])('a hold note %s is damaged: every Toss is held (High 2, the read-9 inputs)', async note => {
    mockF.files['marks.json'] = JSON.stringify({ v: 1, kept: [], tossed: ['A', 'B'], deleted: 0 });
    mockF.files['marks.hold.json'] = note;
    await boot();
    expect([...st().held].sort()).toEqual(['A', 'B']);
    expect(await s.emptyBin()).toBe(0);
    expect(mockF.sent.flat()).toEqual([]);
  });

  it('a photo 1.1.0 holds under two names is one photo, and its Keep wins (High 2)', async () => {
    mockF.listId = id => (id.startsWith('ph://') ? id : `ph://${id}`);
    mockF.items = new Set(['ph://A', 'ph://B', 'ph://C']);
    mockF.files['marks.json'] = JSON.stringify({ v: 1, kept: ['A'], tossed: ['ph://A', 'B'], deleted: 0 });
    mockF.files['marks.hold.json'] = '["ph://B"]';
    await boot();
    expect(disk()).toMatchObject({ kept: ['ph://A'], tossed: ['ph://B'], held: ['ph://B'] });
    expect(await s.emptyBin()).toBe(0);
    expect(mockF.sent.flat()).toEqual([]);
  });

  it("a Toss in a whole main file of a photo its older copy keeps is held (High 3)", async () => {
    mockF.files['marks.json'] = MAIN1;
    mockF.files['marks.json.old'] = JSON.stringify({ v: 1, kept: ['A'], tossed: [], deleted: 0 });
    await boot();
    expect(s.binIds()).toEqual(['A']);
    expect(st().held.has('A')).toBe(true);
    expect(await s.emptyBin()).toBe(0);
    expect(mockF.sent.flat()).toEqual([]);
  });

  it('a main file repaired around a damaged Keep gets that Keep back from its older copy (Medium 2)', async () => {
    mockF.files['marks.json'] = JSON.stringify({ v: 1, kept: [null], tossed: ['B'], deleted: 0 });
    mockF.files['marks.json.old'] = JSON.stringify({ v: 1, kept: ['A'], tossed: [], deleted: 0 });
    await boot();
    expect(st().kept.has('A')).toBe(true);
    expect(st().held.has('B')).toBe(true);
    await restart(); // the files go now: the Keep is in the database
    expect(mockF.files['marks.json']).toBeUndefined();
    expect(st().kept.has('A')).toBe(true);
  });

  it('a repair gives no fresh free swipes: a damaged Keep beside a count of 99, or an unreadable main alone (Medium 3)', async () => {
    mockF.files['marks.json'] = JSON.stringify({ v: 1, kept: [null], tossed: [], deleted: 0, quota: { day: '2026-11-25', used: 99 } });
    await boot();
    expect(s.freeLeft(new Date(T0))).toBe(0);
    fresh = true;
    mockF.files = { 'marks.json': '{"v":1,"kept":' };
    await boot();
    expect(s.freeLeft(new Date(T0))).toBe(0);
  });

  it('a keychain that could not be read is never written lower, and Try again reads it (Medium 4)', async () => {
    await boot();
    expect(await s.decide('A', 'toss', false)).toBeTruthy(); // a free swipe: the database counts 1
    await settle();
    mockF.files['secret:quota'] = JSON.stringify({ day: '2026-11-25', used: 99 });
    mockF.keychainReadsFail = true;
    await restart();
    expect(await s.decide('B', 'toss', false)).toBeTruthy();
    await settle();
    expect(JSON.parse(mockF.files['secret:quota']).used).toBe(99);
    mockF.keychainReadsFail = false;
    await s.retrySave();
    await settle();
    expect(JSON.parse(mockF.files['secret:quota']).used).toBe(99);
  });

  it("the import's notice survives a kill before it was seen, and goes once dismissed (Medium 6)", async () => {
    mockF.files['marks.json'] = '{"v":1,"kept":';
    await boot();
    expect(st().marksNotice).toBe('unreadable');
    await restart();
    expect(st().marksNotice).toBe('unreadable');
    s.dismissMarksNotice();
    await settle();
    await restart();
    expect(st().marksNotice).toBe(null);
  });

  it('1.1.0 files that changed after the import are imported again on top, their new Tosses held (High 3)', async () => {
    mockF.files['marks.json'] = MAIN1;
    await boot();
    expect(disk().import).toBe('done');
    mockF.files['marks.json'] = JSON.stringify({ v: 1, kept: [], tossed: ['A', 'B'], deleted: 0 });
    await restart();
    expect(mockF.files['marks.json']).toBeDefined(); // kept until a launch finds them unchanged
    expect(st().held.has('B')).toBe(true);
    expect(st().held.has('A')).toBe(false);
    await restart();
    expect(mockF.files['marks.json']).toBeUndefined();
    expect(disk().import).toBe('clean');
    expect(await s.emptyBin()).toBe(1);
    expect(mockF.sent.flat()).toEqual(['A']);
  });
});

describe('SQLite read 2 2026-11-26', () => {
  /** The next COMMIT lands, then reports failure, and the read after it fails too. */
  function commitThenFailRead() {
    const c = sq();
    const gate = c.gate;
    const fail = c.failWhen;
    let armed = true;
    let readArmed = false;
    c.gate = (n, sql) => {
      if (armed && /^\s*COMMIT/i.test(sql)) {
        armed = false;
        c.failAfter = n;
        readArmed = true;
      }
      return gate?.(n, sql);
    };
    c.failWhen = (n, sql) => {
      if (readArmed && READ.test(sql)) {
        readArmed = false;
        return true;
      }
      return !!fail?.(n, sql);
    };
  }

  it('a changed main beside a hold note naming a Toss already in the database holds it; so does the note alone (High 2)', async () => {
    mockF.files['marks.json'] = JSON.stringify({ v: 1, kept: [], tossed: ['A', 'B'], deleted: 0 });
    await boot();
    mockF.files['marks.json'] = JSON.stringify({ v: 1, kept: [], tossed: ['B'], deleted: 0 });
    mockF.files['marks.hold.json'] = '["A"]';
    await restart();
    expect(st().held.has('A')).toBe(true);
    expect(await s.emptyBin()).toBe(1);
    expect(mockF.sent.flat()).toEqual(['B']);

    fresh = true;
    mockF.sent = [];
    mockF.files = { 'marks.json': JSON.stringify({ v: 1, kept: [], tossed: ['A', 'B'], deleted: 0 }) };
    await boot();
    delete mockF.files['marks.json'];
    mockF.files['marks.hold.json'] = '["A"]';
    await restart();
    expect(st().held.has('A')).toBe(true);
    await s.emptyBin();
    expect(mockF.sent.flat()).not.toContain('A');
  });

  it('a cleanup left part way after Start over never imports the old files again, nor an older note in place of a removed one (High 3)', async () => {
    mockF.files['marks.json'] = JSON.stringify({ v: 1, kept: ['A'], tossed: ['B', 'C'], deleted: 0 });
    mockF.files['marks.hold.json'] = '["B"]';
    mockF.files['marks.hold.json.old'] = '["C"]';
    await boot();
    expect(await s.startOver()).toBe(true);
    expect(disk().import).toBe('removing');
    await toss('A');
    mockF.failWrites.add('remove:marks.json'); // the main file stays; the current note goes, its older copy stays
    await restart();
    expect(mockF.files['marks.json']).toBeDefined();
    await restart();
    expect(disk()).toMatchObject({ kept: [], tossed: ['A'], import: 'removing' });
    mockF.failWrites.clear();
    await restart();
    expect(disk()).toMatchObject({ kept: [], tossed: ['A'], import: 'clean' });
    expect(await s.emptyBin()).toBe(1);
    expect(mockF.sent.flat()).toEqual(['A']);
  });

  it('Start over and a restart never bring the old choices back, even with the old files still there (a guard beside High 3: this one passed before too)', async () => {
    mockF.files['marks.json'] = JSON.stringify({ v: 1, kept: ['A'], tossed: ['B'], deleted: 0 });
    await boot();
    mockF.failWrites.add('remove:marks.json');
    expect(await s.startOver()).toBe(true);
    await restart();
    await restart();
    expect(disk()).toMatchObject({ kept: [], tossed: [] });
    expect(st().kept.has('A') || st().tossedSet.has('B') || s.binIds().length > 0).toBe(false);
  });

  it('Smart Clear whose Photos check lands while a Start over is saving adds nothing after the reset (High 4)', async () => {
    await boot();
    await keep('B'); // a choice for the reset to forget
    hold('check');
    const set = s.commitSet([{ id: 'A', kind: 'toss' }], true);
    await settle();
    hold('write:db');
    const reset = s.startOver();
    await settle();
    await land('check');
    await land('write:db');
    expect(await reset).toBe(true);
    expect(await set).toMatchObject({ ids: [] });
    expect(disk()).toMatchObject({ kept: [], tossed: [] });
    expect(await s.emptyBin()).toBe(0);
    expect(mockF.sent.flat()).toEqual([]);
  });

  it('the same with the reset committed but its answer and read back failing, then Try again (High 4)', async () => {
    await boot();
    await keep('B');
    hold('check');
    const set = s.commitSet([{ id: 'A', kind: 'toss' }], true);
    await settle();
    commitThenFailRead();
    expect(await s.startOver()).toBe(false);
    await s.retrySave();
    await settle();
    await land('check');
    await set;
    expect(disk()).toMatchObject({ kept: [], tossed: [] });
    expect(await s.emptyBin()).toBe(0);
    expect(mockF.sent.flat()).toEqual([]);
  });

  it('a hold note naming a photo rescued since the import does not lock the app; the rescue stands (Medium 1)', async () => {
    mockF.files['marks.json'] = JSON.stringify({ v: 1, kept: [], tossed: ['A'], deleted: 0 });
    await boot();
    expect(await s.rescue('A')).toBe(true);
    mockF.files['marks.hold.json'] = '["A"]';
    await restart();
    expect(s.saveBlocked(st())).toBe(false);
    expect(st().kept.has('A')).toBe(true);
    expect(await s.decide('B', 'toss', true)).toBeTruthy();
    await restart();
    expect(st().kept.has('A')).toBe(true);
  });

  it("a delete an earlier run left unanswered does not cost a Keep the changed files hold (Medium 2)", async () => {
    mockF.files['marks.json'] = JSON.stringify({ v: 1, kept: [], tossed: ['A'], deleted: 0 });
    await boot();
    hold('deleteItems');
    void s.emptyBin();
    await settle();
    expect(disk().pending).toEqual(['A']);
    mockF.files['marks.json'] = JSON.stringify({ v: 1, kept: ['A'], tossed: [], deleted: 0 });
    await restart();
    expect(st().kept.has('A')).toBe(true);
    await restart();
    await restart();
    expect(mockF.files['marks.json']).toBeUndefined();
    expect(st().kept.has('A')).toBe(true);
    expect(disk().kept).toEqual(['A']);
  });

  it("a Start over's notice clearing goes in its own commit: the import's warning never comes back after it (Medium 4)", async () => {
    mockF.files['marks.json'] = '{"v":1,"kept":';
    await boot();
    expect(st().marksNotice).toBe('unreadable');
    expect(await s.startOver()).toBe(true);
    mockF.failWrites.add('db'); // a separate clearing write after it would fail now
    await settle();
    mockF.failWrites.clear();
    await restart();
    expect(st().marksNotice).toBe(null);
  });
});

describe('SQLite read 3 2026-11-26', () => {
  /** The next COMMIT lands, then reports failure, and the read after it fails too. */
  function commitThenFailRead() {
    const c = sq();
    const gate = c.gate;
    const fail = c.failWhen;
    let armed = true;
    let readArmed = false;
    c.gate = (n, sql) => {
      if (armed && /^\s*COMMIT/i.test(sql)) {
        armed = false;
        c.failAfter = n;
        readArmed = true;
      }
      return gate?.(n, sql);
    };
    c.failWhen = (n, sql) => {
      if (readArmed && READ.test(sql)) {
        readArmed = false;
        return true;
      }
      return !!fail?.(n, sql);
    };
  }
  const NUL = String.fromCharCode(0);

  it('a Start over that cleared no choice, committed with its answer and read back failing, still cancels a Smart Clear set (High 1)', async () => {
    await boot(); // a fresh install: no choices at all
    hold('check');
    const set = s.commitSet([{ id: 'A', kind: 'toss' }], true);
    await settle();
    commitThenFailRead();
    expect(await s.startOver()).toBe(false);
    await s.retrySave();
    await settle();
    await land('check');
    expect(await set).toMatchObject({ ids: [] });
    expect(disk()).toMatchObject({ kept: [], tossed: [] });
    expect(await s.emptyBin()).toBe(0);
    expect(mockF.sent.flat()).toEqual([]);
  });

  it('the same when the Start over had only a damaged file\'s bytes to forget (High 1)', async () => {
    mockF.files['marks.json'] = '{"v":1,"kept":';
    await boot();
    expect(disk().aside).toBe(true);
    hold('check');
    const set = s.commitSet([{ id: 'A', kind: 'toss' }], true);
    await settle();
    commitThenFailRead();
    expect(await s.startOver()).toBe(false);
    await s.retrySave();
    await settle();
    await land('check');
    expect(await set).toMatchObject({ ids: [] });
    expect(await s.emptyBin()).toBe(0);
    expect(mockF.sent.flat()).toEqual([]);
  });

  it('a Toss whose id holds a NUL character is damage: the older copy\'s Keep of that photo stands and nothing is sent (High 2)', async () => {
    mockF.files['marks.json'] = JSON.stringify({ v: 1, kept: [], tossed: [`A${NUL}suffix`, 'B'], deleted: 0 });
    mockF.files['marks.json.old'] = JSON.stringify({ v: 1, kept: ['A'], tossed: [], deleted: 0 });
    await boot();
    expect(s.saveBlocked(st())).toBe(false);
    expect(st().kept.has('A')).toBe(true);
    expect(st().held.has('B')).toBe(true);
    await restart();
    await restart();
    expect(disk()).toMatchObject({ kept: ['A'], tossed: ['B'], held: ['B'] });
    await s.emptyBin();
    expect(mockF.sent.flat()).toEqual([]);
  });

  it('an empty photo id ("ph://") in the main file is damage: the older copy\'s Keep comes back and the Tosses are held (High 3)', async () => {
    mockF.files['marks.json'] = JSON.stringify({ v: 1, kept: ['ph://'], tossed: ['B'], deleted: 0 });
    mockF.files['marks.json.old'] = JSON.stringify({ v: 1, kept: ['A'], tossed: [], deleted: 0 });
    await boot();
    expect(st().marksNotice).toBe('repaired');
    await restart();
    await restart();
    expect(disk()).toMatchObject({ kept: ['A'], tossed: ['B'], held: ['B'] });
    await s.emptyBin();
    expect(mockF.sent.flat()).toEqual([]);
  });

  it('a hold note entry " ph:// " and an inline hold "ph://" are damage: every Toss is held (High 3)', async () => {
    mockF.files['marks.json'] = JSON.stringify({ v: 1, kept: [], tossed: ['A'], deleted: 0 });
    mockF.files['marks.hold.json'] = '[" ph:// "]';
    await boot();
    expect(st().held.has('A')).toBe(true);
    await s.emptyBin();
    expect(mockF.sent.flat()).toEqual([]);

    fresh = true;
    mockF.files = { 'marks.json': JSON.stringify({ v: 1, kept: [], tossed: ['A'], held: ['ph://'], deleted: 0 }) };
    await boot();
    expect(st().held.has('A')).toBe(true);
    await s.emptyBin();
    expect(mockF.sent.flat()).toEqual([]);
  });

  it('an Undo found committed by a read-back is not taken for a Start over: a Smart Clear set made meanwhile is saved (Medium 1)', async () => {
    await boot();
    const c1 = await s.commitSet(
      [
        { id: 'B', kind: 'keep' },
        { id: 'C', kind: 'keep' },
      ],
      true,
    );
    expect(c1).toMatchObject({ ids: ['B', 'C'] });
    hold('check');
    const set = s.commitSet([{ id: 'A', kind: 'toss' }], true);
    await settle();
    commitThenFailRead();
    if (c1 && c1 !== 'unchecked' && 'ids' in c1) expect(await s.unmarkMany(c1)).toBe(false);
    await s.retrySave();
    await settle();
    expect(disk().kept).toEqual([]);
    await land('check');
    expect(await set).toMatchObject({ ids: ['A'] });
    expect(disk()).toMatchObject({ kept: [], tossed: ['A'] });
  });

  it("a Start over beside an empty 1.1.0 file clears the import's warning in its own commit (Medium 2)", async () => {
    mockF.files['marks.json'] = '';
    await boot();
    expect(st().marksNotice).toBe('unreadable');
    expect(disk().kept).toEqual([]);
    expect(await s.startOver()).toBe(true);
    mockF.failWrites.add('db'); // a separate clearing write after it would fail now
    await settle();
    mockF.failWrites.clear();
    await restart();
    expect(st().marksNotice).toBe(null);
    expect(disk().meta['import.notice']).toBeUndefined();
  });

  it('a damaged 1.1.0 file whose bytes hold a NUL character is still set aside and imported, not a stuck save (High 2)', async () => {
    mockF.files['marks.json'] = `{"v":1,"kept":["A"],"tossed":["B${NUL}`;
    mockF.files['marks.json.old'] = JSON.stringify({ v: 1, kept: ['A'], tossed: ['B'], deleted: 0 });
    await boot();
    expect(s.saveBlocked(st())).toBe(false);
    expect(st().kept.has('A')).toBe(true);
    expect(st().held.has('B')).toBe(true);
    expect(disk().aside).toBe(true);
    await restart();
    expect(st().kept.has('A')).toBe(true);
    await s.emptyBin();
    expect(mockF.sent.flat()).toEqual([]);
  });
});
