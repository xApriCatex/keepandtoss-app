/// <reference types="jest" />
// Every store-level scenario from the five Codex reads of 2026-11-24 (reports/qa-sweep-2026-11-24-keepandtoss*.md)
// and the faults the random-interleaving harness found (store-interleave.test.ts), replayed as fixed tests against the
// rebuilt save layer. A fake Photos and fake storage answer at once unless a test holds a kind of answer; a held
// answer is worked out when the test lets it land, so it lands late, after whatever the test did meanwhile.
import * as fs from 'fs';
import * as path from 'path';
import type { Item } from '../sessions';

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
      return done.length === ids.length ? 'deleted' : done;
    });
  },
  onLibraryChange: (cb: () => void) => {
    mockF.libCbs.push({ gen: mockF.gen, cb });
    return () => {};
  },
  listId: (id: string) => id,
  isFavorite: async () => false,
  stillListed: async (l: { id: string }[]) => new Set(l.map(i => i.id)),
}));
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
      delete mockF.files[n];
    }),
  readSecret: (k: string) =>
    mockAsk('readSecret', () => {
      if (mockF.keychainLocked) throw new Error('keychain locked');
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
const app = (st: string) => mockF.app.filter(l => l.gen === mockF.gen).forEach(l => l.cb(st));
const libChanged = () => mockF.libCbs.filter(l => l.gen === mockF.gen).forEach(l => l.cb());

async function boot() {
  mockF.gen++;
  mockF.held.clear();
  mockF.waiting = [];
  jest.isolateModules(() => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    s = require('../store');
  });
  await s.init();
  await settle();
}
/** The app is killed (whatever was still being asked is never answered) and opened again. */
async function restart() {
  await boot();
}
const st = () => s.getState();
const disk = () => JSON.parse(mockF.files['marks.json'] ?? '{"kept":[],"tossed":[]}') as { kept: string[]; tossed: string[] };
const toss = (...ids: string[]) => ids.forEach(id => expect(s.decide(id, 'toss', true)).toMatchObject({ charged: null }));
const keep = (...ids: string[]) => ids.forEach(id => expect(s.decide(id, 'keep', true)).toMatchObject({ charged: null }));
const frames = () => [...mockF.frames].filter(mockVisible).map(mockItem);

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
    waiting: [],
    sent: [],
    app: [],
    libCbs: [],
  });
  mockF.lockedReads.clear();
  mockF.failWrites.clear();
  mockF.held.clear();
});
afterEach(() => jest.useRealTimers());

describe('round 4 and 5: deletion', () => {
  it('a photo rescued while the final access check waits is never sent to delete (r4 High)', async () => {
    await boot();
    toss('A', 'B');
    await settle();
    mockF.items.delete('B');
    hold('checkAccess');
    void s.reload();
    await settle();
    s.rescue('A');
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
    s.rescue('A');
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
    s.setHidden(frames());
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
    s.setHidden(frames());
    await settle();
    await restart();
    expect(s.binIds()).toEqual(['F1']);
  });

  it('a burst frame iOS did not delete while access only looked full keeps its Toss (harness: stale all)', async () => {
    mockF.frames = new Set(['F1']);
    await boot();
    s.setHidden(frames());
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
    s.startOver();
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
    s.setHidden(frames());
    toss('F1');
    await settle();
    await restart(); // killed before Try again
    await settle();
    expect(s.binIds()).toEqual(['F1']);
  });

  it('a late Limited scan over an unreadable index does not drop its unseen sibling from the Bin', async () => {
    mockF.frames = new Set(['F1', 'F2']);
    await boot();
    s.setHidden(frames());
    toss('F1', 'F2');
    await settle();
    mockF.lockedReads.add('hidden.json');
    await restart();
    mockF.access = 'limited';
    mockF.shared = new Set(['F1']);
    s.setHidden(frames()); // the scanner ran under Limited: it sees F1 only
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
    s.setHidden(frames());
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
    s.setHidden(frames());
    toss('A');
    await settle();
    mockF.items.delete('A');
    hold('checkAccess');
    void s.reload();
    await settle();
    mockF.frames.add('F2');
    s.setHidden(frames());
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
      expect(s.decide('A', 'keep', false)).toBe(false);
    },
  );

  it('a damaged count whose first repair fails is repaired by Try again, and the next day is a full day (r4)', async () => {
    mockF.files['secret:quota'] = '{"day":';
    mockF.keychainWritesFail = true;
    await boot();
    expect(s.freeLeft(new Date(T0))).toBe(0);
    expect(st().saveFailed).toBe(true); // the failed repair is not silent
    mockF.keychainWritesFail = false;
    await s.retrySave();
    await settle();
    jest.setSystemTime(T0 + 86_400_000);
    await restart();
    expect(s.freeLeft(new Date(T0 + 86_400_000))).toBe(100);
  });
});

describe('the marks file, read late', () => {
  it('Undo of a choice made before a locked file is read gives the saved choice back (harness)', async () => {
    await boot();
    keep('A');
    toss('B');
    await settle();
    mockF.lockedReads.add('marks.json');
    await restart();
    expect(st().marksLocked).toBe(true);
    // The photos look unsorted while the file is locked; the person sorts them again.
    expect(s.decide('A', 'toss', true)).toMatchObject({ charged: null });
    expect(s.decide('B', 'keep', true)).toMatchObject({ charged: null });
    mockF.lockedReads.clear();
    app('active');
    await settle();
    expect(st().marksLocked).toBe(false);
    expect(s.unmark('A', null, 'toss')).toBe(true);
    expect(s.unmark('B', null, 'keep')).toBe(true);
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
    mockF.lockedReads.add('marks.json');
    await restart();
    hold('read:marks.json');
    app('active'); // a re-read starts and is still failing
    await settle();
    mockF.lockedReads.clear();
    const retried = s.retrySave();
    await land('read:marks.json');
    await retried;
    await settle();
    expect(st().marksLocked).toBe(false);
    expect(st().kept.has('A')).toBe(true);
  });

  it('Start over while the file is locked is what the next launch shows (harness)', async () => {
    await boot();
    keep('A');
    toss('B');
    await settle();
    mockF.lockedReads.add('marks.json');
    await restart();
    s.startOver();
    await settle();
    mockF.lockedReads.clear();
    await restart();
    expect(st().kept.size + st().tossed.length).toBe(0);
  });

  it('a failing read that lands after a good one does not lock saving (harness)', async () => {
    await boot();
    keep('A');
    await settle();
    mockF.lockedReads.add('marks.json');
    await restart();
    hold('read:marks.json');
    app('active'); // read 1, will fail
    await settle();
    mockF.lockedReads.clear();
    await land('read:marks.json');
    await s.retrySave();
    await settle();
    expect(st().marksLocked).toBe(false);
    mockF.lockedReads.add('marks.json'); // a stray failing read now must not lock a loaded store
    app('active');
    await settle();
    expect(st().marksLocked).toBe(false);
    keep('B');
    await settle();
    expect(disk().kept.sort()).toEqual(['A', 'B']);
  });
});

describe('one writer', () => {
  it('store.ts replaces the model in exactly one place', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'store.ts'), 'utf8');
    expect(src.match(/(^|[^.\w])model\s*=(?!=)/gm)?.length).toBe(1); // the one in dispatch
    expect(src).toMatch(/let model: C\.Model = C\.initial/);
  });
});
