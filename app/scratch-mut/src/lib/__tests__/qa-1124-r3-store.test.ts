/// <reference types="jest" />
// Codex QA re-read 2026-11-24, round 3 (reports/qa-sweep-2026-11-24-keepandtoss-reread2.md): the store side of C2,
// H2 and the new problems (a damaged index row, a failed index write stopping the marks, a save pass mixing moments,
// a scan delivered under other access, marks pruned on the scan's or list's word alone, an access downgrade keeping
// the old list, Empty Bin under limited access, a late upgrade read beating a newer choice, a damaged daily count).
// Each test failed on 5c28054, before its fix. Since 2026-11-25 the choices and the frame index are one SQLite
// database; cases that relied on two files are rewritten and named "impossible by design".
import { must, newPhone, sq, type Saved } from './saved-db';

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
};
const mockItem = (id: string) => ({ id, time: T0, video: false, duration: null, screenshot: false });
const mockCheck = async (ids: readonly string[]) => {
  await Promise.resolve();
  if (mockLib.checkGate) await mockLib.checkGate;
  const m = new Map();
  for (const id of ids) {
    const frame = mockLib.frames.has(id);
    if (!frame && !mockLib.items.includes(id)) continue;
    if (mockLib.access === 'limited' && mockLib.shared && !mockLib.shared.has(id)) continue;
    m.set(id, { id, fav: false, away: false, pick: false, frame, edited: false });
  }
  return m;
};

jest.mock('../library', () => ({
  checkAccess: async () => mockLib.access,
  askAccess: async () => mockLib.access,
  loadItems: async () => {
    if (mockLib.loadGate) await mockLib.loadGate;
    return mockLib.items.filter(id => mockLib.access !== 'limited' || !mockLib.shared || mockLib.shared.has(id)).map(mockItem);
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

describe('C2 / 43bp, round 3: a damaged row or an older index never costs a decision', () => {
  it('impossible by design: a locked index. A 1.1.0 index with a cut-off row (no "video") costs no choice: the frame keeps its Toss and the bytes are kept aside', async () => {
    const bad = JSON.stringify([{ id: 'f1', time: T0, duration: null, screenshot: false }]);
    const s = await boot({ 'marks.json': marks(['f1', 'a']), 'hidden.json': bad });
    await settle();
    expect(s.getState().marksLocked).toBe(false);
    await s.decide('b', 'keep', true);
    await settle();
    expect(disk().tossed).toEqual(['f1', 'a']);
    expect(disk().aside).toBe(true);
    expect(mockFiles['hidden.json']).toBe(bad);
  });

  it('a frame missing from an older index keeps its Toss after a restart, and no lookup removes a choice', async () => {
    const s = await boot({ 'marks.json': marks(['f1', 'a', 'gone']), 'hidden.json': '[]' });
    await settle();
    // 'gone' is in neither the library nor Photos: out of view, but its choice stays (the re-read 3 of 2026-11-25:
    // a lookup that called a photo gone erased choices for photos that were back, or only out of a selection).
    expect(s.getState().tossed).toEqual(['f1', 'a', 'gone']);
    expect(s.binIds()).not.toContain('gone');
    expect(disk().tossed).toEqual(['f1', 'a', 'gone']);
  });

  it('a scan with fewer frames than the index (made with limited access) does not remove a frame’s mark', async () => {
    const s = await boot({ 'marks.json': marks(['f1', 'f2']), 'hidden.json': JSON.stringify([mockItem('f1'), mockItem('f2')]) }, [], {
      frames: new Set(['f1', 'f2']),
    });
    await settle();
    expect(s.binIds()).toEqual(['f1', 'f2']);
    await s.setHidden([mockItem('f1')]);
    await settle();
    expect(s.getState().tossed).toEqual(['f1', 'f2']);
    expect(disk().tossed).toEqual(['f1', 'f2']);
  });
});

describe('save loop, round 3: one moment per pass, each file on its own', () => {
  it('impossible by design: an index written on its own. A scan’s frames and a choice are saved by the same database, both or the warning', async () => {
    const s = await boot({ 'hidden.json': frameFile() }, [], { frames: new Set(['f1', 'f2']) });
    await settle();
    await s.setHidden([mockItem('f1'), mockItem('f2')]);
    await s.decide('b', 'keep', true);
    await settle();
    expect(s.getState().saveFailed).toBe(false);
    expect(disk().kept).toEqual(['b']);
    expect(diskFrames()).toEqual(['f1', 'f2']);
  });

  it('a frame tossed while the index is being written is never saved before its index entry, at any commit', async () => {
    const s = await boot({ 'hidden.json': frameFile() }, [], { frames: new Set(['f1', 'f2', 'f3']) });
    await settle();
    const [held, open] = gate();
    const seen: Saved[] = [];
    let first = true;
    sq().gate = async () => {
      seen.push(must()); // what a kill at this statement would leave
      if (first) {
        first = false;
        await held; // the index write is slow
      }
    };
    void s.setHidden([mockItem('f1'), mockItem('f2')]);
    await Promise.resolve();
    void s.setHidden([mockItem('f1'), mockItem('f2'), mockItem('f3')]);
    const tossed = s.decide('f3', 'toss', true);
    open();
    expect(await tossed).toBeTruthy();
    await settle();
    sq().gate = null;
    seen.push(must());
    for (const at of seen) for (const id of at.tossed) expect(at.hidden).toContain(id);
    expect(disk().tossed).toEqual(['f3']);
    expect(diskFrames()).toEqual(['f1', 'f2', 'f3']);
  });
});

describe('H2 / 43bo, round 3: limited access fails closed everywhere', () => {
  it('a full-access scan delivered under limited access shows no frame until Photos says it is shared', async () => {
    const s = await boot({ 'marks.json': marks(['f1']) }, [], { access: 'limited', shared: new Set(['a']) });
    await settle();
    await s.setHidden([mockItem('f1')]);
    expect(s.binIds()).toEqual([]);
    expect(s.getState().byId.has('f1')).toBe(false);
    await settle();
    expect(s.binIds()).toEqual([]);
  });

  it('dropping to limited access clears the old full list at once, before the limited list arrives', async () => {
    const s = await boot({ 'marks.json': marks(['b']) });
    await settle();
    expect(s.binIds()).toEqual(['b']);
    Object.assign(mockLib, { access: 'limited', shared: new Set(['a']) });
    const [held, open] = gate();
    mockLib.loadGate = held;
    const asked = s.requestAccess();
    await settle(); // the limited list is held back by the gate
    expect(s.getState().items).toEqual([]);
    expect(s.binIds()).toEqual([]);
    open();
    await asked;
    expect(s.getState().items.map(i => i.id)).toEqual(['a']);
    expect(s.binIds()).toEqual([]);
  });

  it('Empty Bin with limited access sends only what Photos confirms is still shared', async () => {
    const s = await boot({ 'marks.json': marks(['a', 'b']) }, [], { access: 'limited', shared: new Set(['a', 'b']) });
    await settle();
    expect(s.binIds()).toEqual(['a', 'b']);
    mockLib.shared = new Set(['a']); // 'b' taken out of the selection; the next reply has not come yet
    await s.emptyBin();
    expect(mockCount.deleted).toEqual([['a']]);
  });

  it('Empty Bin with limited access sends nothing when Photos cannot be asked', async () => {
    const s = await boot({ 'marks.json': marks(['a']) }, [], { access: 'limited', shared: new Set(['a']) });
    await settle();
    mockLib.checkGate = Promise.reject(new Error('Photos busy'));
    mockLib.checkGate.catch(() => {});
    expect(await s.emptyBin()).toBe('failed');
    expect(mockCount.deleted).toEqual([]);
  });
});

describe('late reads, round 3', () => {
  // Round 3 let a choice save while the old marks were unread, then merged the late read under it. Now nothing is chosen
  // until the import has committed, so the late read cannot land on top of a newer choice.
  it('impossible by design: a choice made before the old marks are read (it waits for the import); the newer choice under the new name wins', async () => {
    for (const [saved, now, kind] of [
      [marks([], ['f1']), 'tossed', 'toss'],
      [marks(['f1']), 'kept', 'keep'],
    ] as const) {
      const s = await boot({ 'marks.json': saved, 'hidden.json': frameFile('ph://f1') }, ['marks.json'], {
        ph: true,
        frames: new Set(['ph://f1']),
      });
      await settle();
      expect(s.getState().marksLocked).toBe(true);
      expect(await s.decide('ph://f1', kind, true)).toBe(false);
      mockBroken.delete('marks.json');
      await s.retrySave();
      await settle();
      // The old choice is in now; the newer one is made the way the app makes it: Undo, then the other way.
      expect(await s.unmark('ph://f1', null)).toBe(true);
      expect(await s.decide('ph://f1', kind, true)).toBeTruthy();
      const st = s.getState();
      expect(st.kept.has('ph://f1')).toBe(now === 'kept');
      expect(st.tossed.includes('ph://f1')).toBe(now === 'tossed');
      expect(disk()[now]).toEqual(['ph://f1']);
      expect(disk()[now === 'kept' ? 'tossed' : 'kept']).toEqual([]);
    }
  });

  it('43bn: a damaged daily-count record counts today as used up, never a fresh 100', async () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const quota = require('../quota') as typeof import('../quota');
    const s = await boot({ 'secret:quota': '{"day":"20' });
    await settle();
    expect(quota.current(s.getState().quota, new Date()).used).toBe(quota.FREE_PER_DAY);
    expect(await s.decide('a', 'keep', false)).toBe(false);
    expect(JSON.parse(mockFiles['secret:quota']).used).toBe(quota.FREE_PER_DAY);
  });
});
