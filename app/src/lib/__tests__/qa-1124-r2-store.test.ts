/// <reference types="jest" />
// Codex QA re-read 2026-11-24, round 2: the store side of C1, C2, H2 and the new problems (truncated index, Start
// over with only the index unreadable, a frame scanned during the lock, the cut-off upgrade, the Bin after a retry,
// limited access with no checker or during recovery, overlapping quota reads). Each test failed before its fix.
const T0 = new Date(2026, 9, 5, 12).getTime();
const mockFiles: Record<string, string> = {};
const mockBroken = new Set<string>(); // a name (read), 'write:<name>', 'read:secret:<key>' or 'secret:<key>'
const mockCount = { secretReads: 0 };
const mockLib = {
  access: 'all' as 'all' | 'limited' | 'denied',
  items: ['a', 'b', 'c'],
  frames: new Set<string>(['f1']),
  shared: null as Set<string> | null,
  ph: false, // the photo list names frames 'ph://<id>' (builds 17 on)
  noCheck: false, // no way to ask Photos (the checker is missing)
  checkGate: null as Promise<void> | null,
  secretGate: null as Promise<void> | null,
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
  loadItems: async () =>
    mockLib.items.filter(id => mockLib.access !== 'limited' || !mockLib.shared || mockLib.shared.has(id)).map(mockItem),
  deleteItems: async () => 'deleted',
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
    if (mockBroken.has(`write:${n}`)) throw new Error('disk full');
    mockFiles[n] = t;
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
  for (const b of broken) mockBroken.add(b);
  mockCount.secretReads = 0;
  Object.assign(mockLib, {
    access: 'all',
    items: ['a', 'b', 'c'],
    frames: new Set(['f1']),
    shared: null,
    ph: false,
    noCheck: false,
    checkGate: null,
    secretGate: null,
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
const disk = () => JSON.parse(mockFiles['marks.json']) as { kept: string[]; tossed: string[] };
const diskFrames = () => (JSON.parse(mockFiles['hidden.json'] ?? '[]') as { id: string }[]).map(i => i.id);
function gate(): [Promise<void>, () => void] {
  let open!: () => void;
  const p = new Promise<void>(r => (open = r));
  return [p, open];
}

describe('C2 / 43bp: a cut-off or damaged frame index is never read as "no frames"', () => {
  it('an index holding just "[" locks the index; the ordinary choices still save', async () => {
    const s = await boot({ 'marks.json': marks(['f1', 'a']), 'hidden.json': '[' });
    await settle();
    expect(s.getState().hiddenLocked).toBe(true);
    expect(s.getState().marksLocked).toBe(false);
    expect(s.saveBlocked(s.getState())).toBe(true);
    await s.decide('b', 'keep', true);
    await settle();
    expect(disk().kept).toEqual(['b']);
    expect(disk().tossed).toEqual(['f1', 'a']); // the frame's mark is not dropped as a gone photo
    expect(mockFiles['hidden.json']).toBe('['); // the damaged file is not written over with an empty list
  });

  it('Start over with only the index unreadable still writes the emptied choices', async () => {
    const s = await boot({ 'marks.json': marks(['a', 'b']) }, ['hidden.json']);
    await settle();
    expect(s.getState().hiddenLocked).toBe(true);
    await s.startOver();
    await s.decide('a', 'keep', true);
    await settle();
    expect(disk()).toEqual(expect.objectContaining({ kept: ['a'], tossed: [] }));
    mockBroken.delete('hidden.json');
    await s.retrySave();
    await settle();
    expect(disk()).toEqual(expect.objectContaining({ kept: ['a'], tossed: [] })); // the old choices do not come back
  });

  it('C1: rescuing a photo from the Bin while the index is unreadable is saved at once, and the warning shows until retry', async () => {
    const s = await boot({ 'marks.json': marks(['a', 'b']) }, ['hidden.json']);
    await settle();
    await s.rescue('a');
    await settle();
    expect(disk()).toEqual(expect.objectContaining({ kept: ['a'], tossed: ['b'] }));
    expect(s.saveBlocked(s.getState())).toBe(true);
    mockBroken.delete('hidden.json');
    await s.retrySave();
    await settle();
    expect(s.saveBlocked(s.getState())).toBe(false);
    expect(s.binIds()).toEqual(['b']);
    expect(disk()).toEqual(expect.objectContaining({ kept: ['a'], tossed: ['b'] }));
  });

  it('a frame first seen while the index was locked keeps its decision after a retry that finds no index', async () => {
    const s = await boot({}, ['hidden.json'], { access: 'limited', shared: new Set(['a', 'f1']) });
    await settle();
    expect(s.getState().hiddenLocked).toBe(true);
    await s.setHidden([mockItem('f1')]); // a limited scan finds the frame
    await settle(); // and Photos says it is shared: it shows (a photo not in view takes no choice, re-read 4)
    expect(await s.decide('f1', 'toss', true)).toBeTruthy();
    await settle();
    expect(disk().tossed).toEqual(['f1']);
    mockBroken.delete('hidden.json'); // and there was no saved index after all
    await s.retrySave();
    await settle();
    expect(s.getState().hiddenLocked).toBe(false);
    expect(diskFrames()).toEqual(['f1']);
    // A restart finds both the frame and its mark.
    const again = await boot({ ...mockFiles }, [], { access: 'limited', shared: new Set(['a', 'f1']) });
    await settle();
    expect(again.binIds()).toEqual(['f1']);
  });

  it('an upgrade cut off after the index was renamed but before the marks still finds the old choice', async () => {
    const s = await boot({ 'marks.json': marks(['f1']), 'hidden.json': frameFile('ph://f1') }, [], {
      ph: true,
      frames: new Set(['ph://f1']),
    });
    await settle();
    expect(s.binIds()).toEqual(['ph://f1']);
    expect(disk().tossed).toEqual(['ph://f1']);
  });

  it('after a retry the Bin shows the frames read at once, without waiting for the library', async () => {
    const s = await boot({ 'marks.json': marks(['f1', 'a']) }, ['hidden.json']);
    await settle();
    expect(s.binIds()).toEqual(['a']);
    mockBroken.delete('hidden.json');
    mockFiles['hidden.json'] = frameFile();
    const [held, open] = gate();
    mockLib.checkGate = held; // Photos is slow to answer
    await s.retrySave();
    expect(s.binIds()).toEqual(['f1', 'a']);
    open();
    await settle();
    expect(s.binIds()).toEqual(['f1', 'a']);
  });
});

describe('H2 / 43bo: with limited access a saved frame stays out of the Bin until Photos says it is shared', () => {
  it('no checker means "not shared"', async () => {
    const s = await boot({ 'marks.json': marks(['f1', 'a']), 'hidden.json': frameFile() }, [], {
      access: 'limited',
      shared: new Set(['a', 'f1']),
      noCheck: true,
    });
    await settle();
    expect(s.binIds()).toEqual(['a']);
    expect(s.getState().tossed).toEqual(['f1', 'a']); // the mark stays
  });

  it('an index read late (retry) keeps an unshared frame out of view while Photos is asked, and after', async () => {
    const s = await boot({ 'marks.json': marks(['f1', 'a']) }, ['hidden.json'], {
      access: 'limited',
      shared: new Set(['a']),
    });
    await settle();
    mockBroken.delete('hidden.json');
    mockFiles['hidden.json'] = frameFile();
    const [held, open] = gate();
    mockLib.checkGate = held;
    await s.retrySave();
    expect(s.getState().hiddenLocked).toBe(false);
    expect(s.binIds()).toEqual(['a']);
    open();
    await settle();
    expect(s.binIds()).toEqual(['a']);
    expect(s.getState().tossed).toEqual(['f1', 'a']);
  });

  it('a shared frame read late appears once Photos confirms it', async () => {
    const s = await boot({ 'marks.json': marks(['f1']) }, ['hidden.json'], {
      access: 'limited',
      shared: new Set(['a', 'f1']),
    });
    await settle();
    mockBroken.delete('hidden.json');
    mockFiles['hidden.json'] = frameFile();
    await s.retrySave();
    await settle();
    expect(s.binIds()).toEqual(['f1']);
  });
});

describe('43bn: overlapping reads of the daily count', () => {
  it('two retries while the keychain is slow share one read, and the count is the saved one', async () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const quota = require('../quota') as typeof import('../quota');
    const day = quota.dayOf(new Date());
    const s = await boot({ 'secret:quota': JSON.stringify({ day, used: 60 }) }, ['read:secret:quota']);
    expect(s.getState().quotaUnread).toBe(true);
    mockBroken.delete('read:secret:quota');
    const before = mockCount.secretReads;
    const [held, open] = gate();
    mockLib.secretGate = held;
    const one = s.retrySave();
    const two = s.retrySave();
    open();
    await Promise.all([one, two]);
    await settle();
    expect(mockCount.secretReads - before).toBe(1);
    expect(quota.current(s.getState().quota, new Date()).used).toBe(60);
    expect(await s.decide('a', 'keep', false)).toBeTruthy();
    await settle();
    expect(JSON.parse(mockFiles['secret:quota']).used).toBe(61);
  });
});
