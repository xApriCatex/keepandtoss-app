/// <reference types="jest" />
// Codex QA sweep 2026-11-24, store findings C2, H2, C4, H3, M1, M2: each test failed before its fix. Since 2026-11-25 the
// choices live in SQLite: a test seeds 1.1.0's files, which the first launch imports, and checks what the database holds.
import { must, newPhone } from './saved-db';

const T0 = new Date(2026, 9, 5, 12).getTime();
const mockFiles: Record<string, string> = {};
const mockBroken = new Set<string>(); // a name (read), 'write:<name>' or 'secret:<key>' (keychain write)
let mockReadGate: Promise<void> | null = null;
const mockLib = {
  access: 'all' as 'all' | 'limited' | 'denied',
  items: ['a', 'b', 'c'],
  frames: new Set<string>(['f1']), // spare burst frames still on the phone
  shared: null as Set<string> | null, // with limited access: what is shared (null = everything)
  onCheck: null as null | (() => void),
};
const mockItem = (id: string) => ({ id, time: T0, video: false, duration: null, screenshot: false });

jest.mock('../library', () => ({
  checkAccess: async () => mockLib.access,
  askAccess: async () => mockLib.access,
  loadItems: async () =>
    mockLib.items.filter(id => mockLib.access !== 'limited' || !mockLib.shared || mockLib.shared.has(id)).map(mockItem),
  deleteItems: async () => 'deleted',
  onLibraryChange: () => () => {},
  listId: (id: string) => id,
  check: async (ids: readonly string[]) => {
    await Promise.resolve();
    mockLib.onCheck?.();
    const m = new Map();
    for (const id of ids) {
      const frame = mockLib.frames.has(id);
      if (!frame && !mockLib.items.includes(id)) continue;
      if (mockLib.access === 'limited' && mockLib.shared && !mockLib.shared.has(id)) continue;
      m.set(id, { id, fav: false, away: false, pick: false, frame, edited: false });
    }
    return m;
  },
  isFavorite: async () => false,
  stillListed: async (l: { id: string }[]) => new Set(l.map(i => i.id)),
}));
jest.mock('../storage', () => ({
  readText: async (n: string) => {
    const v = mockFiles[n] ?? null;
    if (mockReadGate) await mockReadGate;
    if (mockBroken.has(n)) throw new Error('read failed');
    return v;
  },
  writeText: async (n: string, t: string) => {
    if (mockBroken.has(`write:${n}`)) throw new Error('disk full');
    mockFiles[n] = t;
  },
  removeText: async (n: string) => {
    for (const k of [n, `${n}.old`, `${n}.tmp`]) delete mockFiles[k];
  },
  readSecret: async (k: string) => {
    if (mockBroken.has(`read:secret:${k}`)) throw new Error('keychain read failed');
    return mockFiles[`secret:${k}`] ?? null;
  },
  writeSecret: async (k: string, v: string) => {
    if (mockBroken.has(`secret:${k}`)) throw new Error('keychain refused');
    mockFiles[`secret:${k}`] = v;
  },
}));

type Store = typeof import('../store');
function fresh(): Store {
  let s!: Store;
  jest.isolateModules(() => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    s = require('../store');
  });
  return s;
}
async function boot(files: Record<string, string>, broken: string[] = []): Promise<Store> {
  for (const k of Object.keys(mockFiles)) delete mockFiles[k];
  mockBroken.clear();
  newPhone();
  for (const b of broken) mockBroken.add(b);
  mockReadGate = null;
  Object.assign(mockLib, { access: 'all', items: ['a', 'b', 'c'], frames: new Set(['f1']), shared: null, onCheck: null });
  Object.assign(mockFiles, files);
  const s = fresh();
  await s.init();
  return s;
}
const settle = () => new Promise(r => setTimeout(r, 20));
const marks = (tossed: string[], deleted = 0) => JSON.stringify({ v: 1, kept: [], tossed, deleted });
const frameFile = (time = T0) => JSON.stringify([{ ...mockItem('f1'), time }]);
const diskTossed = () => must().tossed;

describe('C2: a saved burst frame keeps its decision', () => {
  // Round 2 locked the index alone and let the other choices save. With one database there is no index on its own: a
  // 1.1.0 index that cannot be read at the upgrade holds the whole import back (nothing is imported short), Try again.
  it('impossible by design: an index locked on its own. An unreadable 1.1.0 index holds the import back whole; a later read brings the frame’s mark in', async () => {
    const s = await boot({ 'marks.json': marks(['f1', 'a']), 'hidden.json': frameFile() }, ['hidden.json']);
    await settle();
    expect(s.getState().marksLocked).toBe(true);
    expect(s.saveBlocked(s.getState())).toBe(true);
    expect(await s.decide('b', 'keep', true)).toBe(false);
    expect(mockFiles['hidden.json']).toBe(frameFile());
    expect(mockFiles['marks.json']).toBe(marks(['f1', 'a']));
    mockBroken.delete('hidden.json');
    await s.retrySave();
    await settle();
    expect(s.getState().marksLocked).toBe(false);
    expect(must().hidden).toEqual(['f1']);
    expect(s.binIds()).toEqual(expect.arrayContaining(['f1', 'a']));
    expect(diskTossed()).toEqual(expect.arrayContaining(['f1', 'a']));
  });

  it('a scan made with limited access does not replace the full frame index', async () => {
    const s = await boot({ 'marks.json': marks(['f1']), 'hidden.json': frameFile() });
    expect(s.binIds()).toEqual(['f1']);
    mockLib.access = 'limited';
    mockLib.shared = new Set(['a']);
    await s.requestAccess();
    await s.setHidden([]); // the limited scan sees no frames
    mockLib.access = 'all';
    mockLib.shared = null;
    await s.requestAccess();
    await settle();
    expect(s.binIds()).toEqual(['f1']);
    expect(diskTossed()).toEqual(['f1']);
  });
});

it('H2: with limited access the Bin shows only shared items and the saved marks stay', async () => {
  const s = await boot({ 'marks.json': marks(['f1', 'a']), 'hidden.json': frameFile() });
  expect(s.binIds()).toEqual(['f1', 'a']);
  mockLib.access = 'limited';
  mockLib.shared = new Set(['a']); // the burst is not shared
  await s.requestAccess();
  await settle();
  expect(s.binIds()).toEqual(['a']);
  expect(s.getState().tossed).toEqual(['f1', 'a']);
  expect(diskTossed()).toEqual(['f1', 'a']);
  // Sharing it again brings it back.
  mockLib.shared = new Set(['a', 'f1']);
  await s.reload();
  expect(s.binIds()).toEqual(['f1', 'a']);
});

it('C4: a saved frame with an out-of-range date shows "No date" instead of crashing the Bin', async () => {
  const s = await boot({ 'marks.json': marks(['f1']), 'hidden.json': frameFile(1e20) });
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { formatDate } = require('../sessions') as typeof import('../sessions');
  expect(formatDate(1e20)).toBe('No date');
  expect(formatDate(NaN)).toBe('No date');
  const it = s.getState().byId.get('f1')!;
  expect(() => formatDate(it.time)).not.toThrow();
  expect(formatDate(it.time)).toBe('No date');
  expect(s.binIds()).toEqual(['f1']);
});

it('H3: two taps on Try again while the saved file opens count the deletions once', async () => {
  const s = await boot({ 'marks.json': marks([], 7) }, ['marks.json']);
  expect(s.getState().marksLocked).toBe(true);
  mockBroken.delete('marks.json');
  let open!: () => void;
  mockReadGate = new Promise<void>(r => (open = r));
  const one = s.retrySave();
  const two = s.retrySave();
  open();
  mockReadGate = null;
  await Promise.all([one, two]);
  await settle();
  expect(s.getState().deleted).toBe(7);
  expect(must().deleted).toBe(7);
});

it('M1 (round 4: a keychain refusal is no longer a failed save, the file holds the count): the mirror is written on the retry, and a restart does not give the swipe back', async () => {
  const s = await boot({}, ['secret:quota']);
  expect(await s.decide('a', 'keep', false)).toBeTruthy();
  await settle();
  expect(s.getState().saveFailed).toBe(false);
  expect(must().quota?.used).toBe(1);
  mockBroken.delete('secret:quota');
  await s.retrySave();
  await settle();
  expect(s.getState().saveFailed).toBe(false);
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const quota = require('../quota') as typeof import('../quota');
  expect(quota.left(quota.parse(mockFiles['secret:quota'] ?? null), new Date())).toBe(quota.FREE_PER_DAY - 1);
});

it('M2: a set charges by the entitlement in force when it commits, not when it started', async () => {
  const s = await boot({});
  let unlimited = true;
  mockLib.onCheck = () => {
    unlimited = false; // a refund lands while Photos is being asked
  };
  const r = await s.commitSet([{ id: 'a', kind: 'toss' }], () => unlimited);
  expect(r && typeof r === 'object' && 'ids' in r && r.charged).toBeTruthy();
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { FREE_PER_DAY } = require('../quota') as typeof import('../quota');
  expect(s.freeLeft()).toBe(FREE_PER_DAY - 1);
});

it('40b/43bn: a keychain read that fails at start never resets the daily count; free decisions pause until it is read', async () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const quota = require('../quota') as typeof import('../quota');
  const day = quota.dayOf(new Date());
  const saved = JSON.stringify({ day, used: 60 });
  const s = await boot({ 'secret:quota': saved }, ['read:secret:quota']);
  expect(s.getState().quotaUnread).toBe(true);
  expect(await s.decide('a', 'keep', false)).toBe(false);
  expect(await s.decide('a', 'keep', true)).toBeTruthy(); // Unlimited is not counted
  await settle();
  // The unread count is not written over the saved one.
  expect(mockFiles['secret:quota']).toBe(saved);
  mockBroken.delete('read:secret:quota');
  await s.retrySave();
  await settle();
  expect(s.getState().quotaUnread).toBe(false);
  expect(quota.current(s.getState().quota, new Date()).used).toBe(60);
  expect(JSON.parse(mockFiles['secret:quota']).used).toBe(60);
});

it('43bn: quota.addSpent adds what was spent while unread to the stored count, every day', async () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const quota = require('../quota') as typeof import('../quota');
  const now = new Date(2026, 10, 24, 12);
  const a = { day: '2026-11-24', used: 60, past: { '2026-11-23': 90 } };
  const b = { day: '2026-11-24', used: 3, past: { '2026-11-23': 10, '2026-11-22': 5 } };
  expect(quota.addSpent(a, b, now)).toEqual({ day: '2026-11-24', used: 63, past: { '2026-11-23': 100, '2026-11-22': 5 } });
  expect(quota.addSpent(null, b, now)).toBe(b);
  expect(quota.addSpent(a, null, now)).toBe(a);
});
