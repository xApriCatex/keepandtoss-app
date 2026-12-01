/// <reference types="jest" />
// Codex QA re-read 3, 2026-11-24 (reports/qa-sweep-2026-11-24-keepandtoss-reread3.md): the store side of round 4.
// The mocks are round 3's, except Photos' answer and the library list are worked out when asked, not when they
// arrive, so a held answer is an old one. Each test failed on b2d809c, before its fix. Since 2026-11-25 the choices
// and frames are one SQLite database, seeded here through the one-time import of 1.1.0's files.
import { must, newPhone } from './saved-db';
const T0 = new Date(2026, 9, 5, 12).getTime();
const mockFiles: Record<string, string> = {};
const mockBroken = new Set<string>(); // a name (read), 'write:<name>', 'read:secret:<key>' or 'secret:<key>'
const mockCount = { secretReads: 0, deleted: [] as string[][], log: [] as [string, string][] };
const mockLib = {
  access: 'all' as 'all' | 'limited' | 'denied',
  items: ['a', 'b', 'c'],
  frames: new Set<string>(['f1']),
  shared: null as Set<string> | null,
  ph: false, // the photo list names frames 'ph://<id>' (builds 17 on)
  noCheck: false, // no way to ask Photos (the checker is missing)
  checkGate: null as Promise<void> | null,
  secretGate: null as Promise<void> | null,
  loadGate: null as Promise<void> | null,
  writeGate: null as Promise<void> | null, // holds the next write of hidden.json
  accessGate: null as Promise<void> | null, // holds every access check
};
const mockItem = (id: string) => ({ id, time: T0, video: false, duration: null, screenshot: false });
const mockCheck = async (ids: readonly string[]) => {
  const g = mockLib.checkGate;
  const m = new Map();
  for (const id of ids) {
    const frame = mockLib.frames.has(id);
    if (!frame && !mockLib.items.includes(id)) continue;
    if (mockLib.access === 'limited' && mockLib.shared && !mockLib.shared.has(id)) continue;
    m.set(id, { id, fav: false, away: false, pick: false, frame, edited: false });
  }
  await Promise.resolve();
  if (g) await g;
  return m;
};

jest.mock('../library', () => ({
  checkAccess: async () => {
    if (mockLib.accessGate) await mockLib.accessGate;
    return mockLib.access;
  },
  askAccess: async () => mockLib.access,
  loadItems: async () => {
    const list = mockLib.items.filter(id => mockLib.access !== 'limited' || !mockLib.shared || mockLib.shared.has(id)).map(mockItem);
    if (mockLib.loadGate) await mockLib.loadGate;
    return list;
  },
  deleteItems: async (ids: string[]) => {
    mockCount.deleted.push([...ids]);
    return 'deleted';
  },
  onLibraryChange: () => () => {},
  listId: (id: string) => (mockLib.ph && !id.startsWith('ph://') ? `ph://${id}` : id),
  get check() {
    return mockLib.noCheck ? undefined : mockCheck;
  },
  isFavorite: async () => false,
  stillListed: async (l: { id: string }[]) => new Set(l.map(i => i.id)),
}));
jest.mock('../storage', () => ({
  readText: async (n: string) => {
    const v = mockFiles[n] ?? null;
    if (mockBroken.has(n)) throw new Error('read failed');
    return v;
  },
  writeText: async (n: string, t: string) => {
    if (n === 'hidden.json' && mockLib.writeGate) {
      const g = mockLib.writeGate;
      mockLib.writeGate = null;
      await g;
    }
    if (mockBroken.has(`write:${n}`)) throw new Error('disk full');
    mockFiles[n] = t;
    mockCount.log.push([n, t]);
  },
  removeText: async (n: string) => {
    for (const k of [n, `${n}.old`, `${n}.tmp`]) delete mockFiles[k];
  },
  readSecret: async (k: string) => {
    mockCount.secretReads++;
    if (mockLib.secretGate) await mockLib.secretGate;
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
async function boot(files: Record<string, string>, broken: string[] = [], lib: Partial<typeof mockLib> = {}): Promise<Store> {
  for (const k of Object.keys(mockFiles)) delete mockFiles[k];
  mockBroken.clear();
  newPhone();
  for (const b of broken) mockBroken.add(b);
  mockCount.secretReads = 0;
  mockCount.deleted = [];
  mockCount.log = [];
  Object.assign(mockLib, {
    access: 'all',
    items: ['a', 'b', 'c'],
    frames: new Set(['f1']),
    shared: null,
    ph: false,
    noCheck: false,
    checkGate: null,
    secretGate: null,
    loadGate: null,
    writeGate: null,
    accessGate: null,
    ...lib,
  });
  Object.assign(mockFiles, files);
  const s = fresh();
  await s.init();
  return s;
}
const settle = () => new Promise(r => setTimeout(r, 20));
const marks = (tossed: string[], kept: string[] = []) => JSON.stringify({ v: 1, kept, tossed, deleted: 0 });
const frameFile = (id = 'f1') => JSON.stringify([mockItem(id)]);
const disk = () => must();
const diskFrames = () => must().hidden;
function gate(): [Promise<void>, () => void] {
  let open!: () => void;
  const p = new Promise<void>(r => (open = r));
  return [p, open];
}

describe('round 4: a kept photo never reaches delete, and a newer frame list is never undone', () => {
  it('a Keep under the old frame name and a Toss under the new one in the same file stay kept (Empty Bin sends nothing)', async () => {
    const s = await boot({ 'marks.json': marks(['ph://f1'], ['f1']), 'hidden.json': frameFile('ph://f1') }, [], {
      ph: true,
      frames: new Set(['ph://f1']),
    });
    await settle();
    expect(s.getState().kept.has('ph://f1')).toBe(true);
    expect(s.binIds()).toEqual([]);
    await s.emptyBin();
    expect(mockCount.deleted).toEqual([]);
  });

  it('a slow answer from Photos does not throw away a newer frame list already saved', async () => {
    const s = await boot({ 'marks.json': marks(['f2']), 'hidden.json': '[]' }, [], { frames: new Set(['f2']) });
    await settle();
    const [held, open] = gate();
    mockLib.checkGate = held;
    const r = s.reload(); // asks Photos about the Toss for f2 (held)
    await settle();
    await s.setHidden([mockItem('f2')]); // a newer scan lists f2
    await settle();
    expect(diskFrames()).toEqual(['f2']);
    mockLib.checkGate = null;
    open();
    await r;
    await settle();
    expect(diskFrames()).toEqual(['f2']);
    expect(s.binIds()).toEqual(['f2']);
  });

  it('a scan with fewer frames (limited access, cut short) does not shrink the frame list or the Bin', async () => {
    const s = await boot({ 'marks.json': marks(['f1', 'f2']), 'hidden.json': JSON.stringify([mockItem('f1'), mockItem('f2')]) }, [], {
      frames: new Set(['f1', 'f2']),
    });
    await settle();
    await s.setHidden([mockItem('f1')]);
    await settle();
    expect(s.binIds()).toEqual(['f1', 'f2']);
    expect(diskFrames()).toEqual(['f1', 'f2']);
  });

  it('one damaged row in the frame list leaves its healthy neighbours in the Bin', async () => {
    const bad = JSON.stringify([mockItem('f1'), { id: 'f9', time: T0 }]);
    const s = await boot({ 'marks.json': marks(['f1']), 'hidden.json': bad }, [], {
      access: 'limited',
      shared: new Set(['f1']),
      frames: new Set(['f1', 'f9']),
    });
    await settle();
    expect(s.getState().marksLocked).toBe(false);
    expect(s.binIds()).toEqual(['f1']);
    expect(disk().aside).toBe(true); // the damaged bytes are kept aside
    expect(mockFiles['hidden.json']).toBe(bad);
  });
});

describe('round 4 / 43bt: a choice is removed only on Photos’ own word, with access checked just before', () => {
  it('with no way to ask Photos, a frame missing from the list keeps its Toss over a restart', async () => {
    const s = await boot({ 'marks.json': marks(['f1', 'a']), 'hidden.json': '[]' }, [], { noCheck: true });
    await settle();
    expect(s.getState().tossed).toEqual(['f1', 'a']);
    expect(disk().tossed).toEqual(['f1', 'a']);
  });

  it('Photos switched to limited before the app heard: a library read removes no choice', async () => {
    const s = await boot({ 'marks.json': marks(['a', 'f1']), 'hidden.json': frameFile() });
    await settle();
    expect(s.binIds()).toEqual(['a', 'f1']);
    Object.assign(mockLib, { access: 'limited', shared: new Set(['c']) });
    await s.reload();
    await settle();
    expect(s.getState().tossed).toEqual(['a', 'f1']);
    expect(disk().tossed).toEqual(['a', 'f1']);
    Object.assign(mockLib, { access: 'all', shared: null });
    await s.requestAccess();
    await settle();
    expect(s.binIds()).toEqual(['a', 'f1']);
  });

  it('limited, then full, then limited with nothing shared: the first limited list never shows', async () => {
    const s = await boot({ 'marks.json': marks(['a']) }, [], { access: 'limited', shared: new Set(['a']) });
    await settle();
    expect(s.binIds()).toEqual(['a']);
    const [held, open] = gate();
    mockLib.loadGate = held;
    const first = s.requestAccess(); // reads the list with 'a' shared (held)
    await settle();
    Object.assign(mockLib, { access: 'all', shared: null });
    const second = s.requestAccess();
    await settle();
    Object.assign(mockLib, { access: 'limited', shared: new Set<string>() });
    const third = s.requestAccess();
    await settle();
    let seen = false;
    const stop = s.subscribe(() => {
      if (s.getState().items.some(i => i.id === 'a')) seen = true;
    });
    mockLib.loadGate = null;
    open();
    await Promise.all([first, second, third]);
    await settle();
    stop();
    expect(seen).toBe(false);
    expect(s.binIds()).toEqual([]);
  });

  // Round 4 let the Toss save before the old marks were read. Now nothing is chosen until the import has committed.
  it('impossible by design: a late upgrade read under a newer Toss. The Toss waits for the import, then holds through a partial scan', async () => {
    const s = await boot({ 'marks.json': marks([], ['f1']), 'hidden.json': frameFile('ph://f1') }, ['marks.json'], {
      ph: true,
      frames: new Set(['ph://f1']),
    });
    await settle();
    expect(await s.decide('ph://f1', 'toss', true)).toBe(false);
    await s.setHidden([]); // a scan cut short lists no frame
    mockBroken.delete('marks.json');
    await s.retrySave();
    await settle();
    expect(s.getState().kept.has('ph://f1')).toBe(true); // the old Keep, read now
    expect(await s.unmark('ph://f1', null)).toBe(true);
    expect(await s.decide('ph://f1', 'toss', true)).toBeTruthy();
    await s.setHidden([]); // another scan cut short
    await settle();
    await s.setHidden([mockItem('ph://f1')]); // the next scan finds it again
    await settle();
    expect(s.getState().kept.has('ph://f1')).toBe(false);
    expect(s.getState().kept.has('f1')).toBe(false);
    expect(s.getState().tossed).toEqual(['ph://f1']);
    expect(disk().tossed).toEqual(['ph://f1']);
    expect(disk().kept).toEqual([]);
  });
});

describe('round 4 / 43bo: Empty Bin with limited access', () => {
  it('sends nothing when Photos cannot be asked at all (no checker)', async () => {
    const s = await boot({ 'marks.json': marks(['a']) }, [], { access: 'limited', shared: new Set(['a']), noCheck: true });
    await settle();
    expect(s.binIds()).toEqual(['a']);
    expect(await s.emptyBin()).toBe('failed');
    expect(mockCount.deleted).toEqual([]);
  });

  it('a photo a newer reload took out of the Bin while Photos was being asked is not sent', async () => {
    const s = await boot({ 'marks.json': marks(['a', 'b']) }, [], { access: 'limited', shared: new Set(['a', 'b']) });
    await settle();
    expect(s.binIds()).toEqual(['a', 'b']);
    const [held, open] = gate();
    mockLib.checkGate = held; // Photos' answer is worked out now ('a' and 'b' shared) but arrives late
    const going = s.emptyBin();
    await settle();
    mockLib.shared = new Set(['a']);
    mockLib.checkGate = null;
    await s.reload();
    expect(s.binIds()).toEqual(['a']);
    open();
    await going;
    expect(mockCount.deleted).toEqual([['a']]);
  });

  it('a frame Photos says is no longer shared leaves the Bin at once', async () => {
    const s = await boot({ 'marks.json': marks(['f1']), 'hidden.json': frameFile() }, [], { access: 'limited', shared: new Set(['f1']) });
    await settle();
    expect(s.binIds()).toEqual(['f1']);
    mockLib.shared = new Set();
    await s.emptyBin();
    expect(s.binIds()).toEqual([]);
    expect(mockCount.deleted).toEqual([]);
  });
});

describe('round 4 / 43bn: every kind of damaged daily count counts the day as used up', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const quota = require('../quota') as typeof import('../quota');
  const today = quota.dayOf(new Date());
  for (const [what, raw] of [
    ['an empty record', ''],
    ['a made-up day', '{"day":"someday","used":99}'],
    ['a negative count', `{"day":"${today}","used":-1}`],
  ] as const) {
    it(what, async () => {
      const s = await boot({ 'secret:quota': raw });
      await settle();
      expect(quota.current(s.getState().quota, new Date()).used).toBe(quota.FREE_PER_DAY);
      expect(await s.decide('a', 'keep', false)).toBe(false);
    });
  }

  it('round 4 makes "written over while the choices file is locked" impossible: the keychain is only ever written after the database, and then holds the used-up day', async () => {
    const s = await boot({ 'secret:quota': '{"day":"20' }, ['marks.json']);
    await settle();
    expect(s.getState().marksLocked).toBe(true);
    expect(mockFiles['secret:quota']).toBe('{"day":"20'); // nothing written before the database
    expect(await s.decide('a', 'keep', false)).toBe(false);
    mockBroken.delete('marks.json');
    await s.retrySave();
    await settle();
    expect(s.getState().marksLocked).toBe(false);
    // No file had a count: the damaged keychain counts the day as used up; it is committed to the database, then mirrored.
    expect(must().quota).toEqual({ day: today, used: quota.FREE_PER_DAY, floor: today });
    expect(JSON.parse(mockFiles['secret:quota'])).toEqual({ day: today, used: quota.FREE_PER_DAY, floor: today });
  });
});

// ---- Codex re-read 4 (reports/qa-sweep-2026-11-24-keepandtoss-reread4.md); each failed on d276be6 ----
describe('re-read 4: the marks and the Bin are taken as they are after the last wait', () => {
  it('a photo rescued while the reload waits for its access check stays out of the Bin and is never sent', async () => {
    const s = await boot({ 'marks.json': marks(['a', 'b']) });
    await settle();
    expect(s.binIds()).toEqual(['a', 'b']);
    mockLib.items = ['a', 'c']; // b deleted in Photos
    const [held, open] = gate();
    mockLib.accessGate = held;
    const r = s.reload();
    await settle();
    await s.rescue('a');
    mockLib.accessGate = null;
    open();
    await r;
    await settle();
    expect(s.getState().kept.has('a')).toBe(true);
    expect(s.binIds()).toEqual([]);
    await s.emptyBin();
    expect(mockCount.deleted).toEqual([]);
  });

  it('a frame scanned and tossed while the reload waits for its access check stays in the Bin', async () => {
    const s = await boot({ 'marks.json': marks(['b']), 'hidden.json': frameFile() }, [], { frames: new Set(['f1', 'f2']) });
    await settle();
    mockLib.items = ['a', 'c']; // b deleted in Photos: the reload will remove its mark, after asking about access
    const [held, open] = gate();
    mockLib.accessGate = held;
    const r = s.reload();
    await settle();
    await s.setHidden([mockItem('f1'), mockItem('f2')]);
    expect(await s.decide('f2', 'toss', true)).toBeTruthy();
    mockLib.accessGate = null;
    open();
    await r;
    await settle();
    expect(s.binIds()).toEqual(['f2']);
  });
});

describe('re-read 4 / 43bn: a day or count this app would never write is damaged', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const quota = require('../quota') as typeof import('../quota');
  it('an impossible day or a fractional count', async () => {
    expect(quota.parse('{"day":"2026-02-30","used":99}')).toBeNull();
    expect(quota.parse(`{"day":"${quota.dayOf(new Date())}","used":2.5}`)).toBeNull();
    expect(quota.parse('{"day":"2026-02-28","used":99}')).toEqual({ day: '2026-02-28', used: 99 });
  });
});

// ---- Codex round-5 read (codex/runs/20261124-190206-codex-kt-round5-reread-2026-11-24.md); failed on 27ea069 ----
it('a photo restored in Photos and rescued while the reload waits keeps its new Keep', async () => {
  const s = await boot({ 'marks.json': marks(['a', 'b']) });
  await settle();
  mockLib.items = ['b', 'c']; // a looks deleted when Photos is asked
  const [held, open] = gate();
  mockLib.accessGate = held;
  const r = s.reload();
  await settle();
  mockLib.items = ['a', 'b', 'c']; // restored from Recently Deleted
  await s.rescue('a');
  mockLib.accessGate = null;
  open();
  await r;
  await settle();
  expect(s.getState().kept.has('a')).toBe(true);
  expect(disk().kept).toContain('a');
  expect(s.binIds()).toEqual(['b']);
});
