/// <reference types="jest" />
// Crash and failure at every statement (brief kt-save-sqlite-2026-11-25, step 5). For each command the app runs, on a
// phone holding a realistic mix (Keeps, free and held Tosses, a charged swipe), the app is killed before each database
// statement in turn, killed just after it, or the statement fails, COMMIT included. After each, the app is opened
// again and:
// - what is saved is the state before the command, after it, or a committed safety step;
// - a command that answered "done" is saved (a committed decision is never lost);
// - a failed command leaves the screen showing exactly what is saved;
// - no kept or rescued photo is ever sent to delete, nothing is sent twice, and Empty Bin on the new launch sends only
//   free Tosses.
import { must, newPhone, relaunch, settle, sq, warm, type Saved } from './saved-db';

const mockLib = { items: new Set<string>(), sent: [] as string[][] };
const mockFiles: Record<string, string> = {};
const mockSecrets: Record<string, string> = {};
jest.mock('../library', () => ({
  checkAccess: async () => 'all',
  askAccess: async () => 'all',
  loadItems: async () =>
    [...mockLib.items].sort().map((id, i) => ({ id, time: 1_000 + i, video: false, duration: null, screenshot: false })),
  deleteItems: async (ids: string[]) => {
    mockLib.sent.push([...ids]);
    for (const id of ids) mockLib.items.delete(id);
    return 'deleted';
  },
  onLibraryChange: () => () => {},
  check: async (ids: readonly string[]) =>
    new Map(ids.filter(i => mockLib.items.has(i)).map(i => [i, { id: i, fav: false, away: false, pick: false, frame: false, edited: false }])),
  isFavorite: async () => false,
  stillListed: async (items: { id: string }[]) => new Set(items.map(i => i.id).filter(i => mockLib.items.has(i))),
}));
jest.mock('react', () => ({ ...jest.requireActual('react'), useSyncExternalStore: (_s: unknown, get: () => unknown) => get() }));
jest.mock('expo-store-review', () => ({ isAvailableAsync: async () => false, requestReview: async () => {} }));
jest.mock('../storage', () => ({
  readText: async (n: string) => mockFiles[n] ?? null,
  writeText: async (n: string, t: string) => {
    mockFiles[n] = t;
  },
  removeText: async (n: string) => {
    delete mockFiles[n];
  },
  readSecret: async (k: string) => mockSecrets[k] ?? null,
  writeSecret: async (k: string, v: string) => {
    mockSecrets[k] = v;
  },
}));

type Store = typeof import('../store');
const wait = (ms: number) => new Promise(r => setTimeout(r, ms));

async function launch(): Promise<Store> {
  relaunch();
  let s!: Store;
  jest.isolateModules(() => {
    s = require('../store'); // eslint-disable-line @typescript-eslint/no-require-imports
  });
  await s.init();
  await settle();
  return s;
}

/** The phone as 1.1.0 left it, imported, then used: A and E kept, B and C free Tosses, D a Toss held from 1.1.0's
 *  older copy, F to H not yet chosen. Built once through the app itself, then put back byte for byte for each trial. */
let built: { disk: Map<string, Uint8Array>; files: Record<string, string>; secrets: Record<string, string> } | null = null;
async function phone(): Promise<Store> {
  for (const k of Object.keys(mockFiles)) delete mockFiles[k];
  for (const k of Object.keys(mockSecrets)) delete mockSecrets[k];
  mockLib.items = new Set(['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H']);
  mockLib.sent = [];
  if (built) {
    newPhone();
    for (const [k, v] of built.disk) sq().disk.set(k, v);
    Object.assign(mockFiles, built.files);
    Object.assign(mockSecrets, built.secrets);
    return launch();
  }
  // A cut-off main file beside 1.1.0's older copy: the copy's Tosses come in held.
  mockFiles['marks.json'] = '{"v":1,"kept":[';
  mockFiles['marks.json.old'] = JSON.stringify({ v: 1, kept: ['A'], tossed: ['B', 'C', 'D'], deleted: 1 });
  newPhone();
  let s = await launch();
  s = await launch(); // the import confirmed, the old files gone
  expect(await s.tossAgain(['B', 'C'])).toBe(2);
  expect(await s.decide('E', 'keep', true)).toBeTruthy();
  await settle();
  const st = must();
  expect(st).toMatchObject({ kept: ['A', 'E'], held: ['D'], pending: [], import: 'clean' });
  expect([...st.tossed].sort()).toEqual(['B', 'C', 'D']);
  built = { disk: new Map(sq().disk), files: { ...mockFiles }, secrets: { ...mockSecrets } };
  return launch();
}

/** What the database holds that matters here, in a form two states can be compared in. */
const pick = (d: Saved) => ({
  kept: [...d.kept].sort(),
  tossed: [...d.tossed].sort(),
  held: [...d.held].sort(),
  deleted: d.deleted,
  used: d.quota?.used ?? 0,
});
type Look = ReturnType<typeof pick>;
/** What the screen shows, in the same form (the count of free swipes left is checked through the database). */
const shown = (s: Store) => {
  const st = s.getState();
  return { kept: [...st.kept].sort(), tossed: [...st.tossedSet].sort(), held: [...st.held].sort(), deleted: st.deleted };
};
const noUsed = ({ used: _u, ...rest }: Look) => rest;
const writesDecision = (sql: string) => /^INSERT INTO decision\b/.test(sql);

type Op = {
  name: string;
  run: (s: Store) => Promise<unknown>;
  ok: (out: unknown) => boolean;
  protects?: string;
  /** Photos the user has said to keep by the end of this command: never sent. */
  keep: string[];
};
const OPS: Op[] = [
  { name: 'a paid Keep', run: s => s.decide('F', 'keep', true), ok: o => !!o, keep: ['A', 'E', 'F'] },
  { name: 'a paid Toss', run: s => s.decide('F', 'toss', true), ok: o => !!o, keep: ['A', 'E'] },
  {
    name: 'a rescue from the Bin',
    run: s => s.rescue('B'),
    ok: o => o === true,
    protects: 'B',
    keep: ['A', 'E', 'B'],
  },
  { name: 'Undo of a Keep', run: s => s.unmark('E', null, 'keep'), ok: o => o === true, keep: ['A'] },
  { name: 'Toss again of a held photo', run: s => s.tossAgain(['D']), ok: o => o === 1, keep: ['A', 'E'] },
  { name: 'Start over', run: s => s.startOver(), ok: o => o === true, keep: [] },
  {
    name: 'a Smart Clear set',
    run: s =>
      s.decideMany(
        [
          { id: 'F', kind: 'toss' },
          { id: 'G', kind: 'keep' },
        ],
        true,
      ),
    ok: o => !!o && typeof o === 'object' && 'ids' in o && (o as { ids: string[] }).ids.length === 2,
    keep: ['A', 'E', 'G'],
  },
  { name: 'Empty Bin', run: s => s.emptyBin(), ok: o => o === 2, keep: ['A', 'E'] },
];

type Mode = 'killAt' | 'killAfter' | 'failAt' | 'failAfter';

const interrupted = (op: Op, before: Look) =>
  op.protects ? { ...before, held: [...before.held, op.protects].sort() } : before;

/** Runs `op` with the fault at its `n`th statement. Returns null once `n` is past the command's last statement. */
async function trial(op: Op, mode: Mode, n: number) {
  const s = await phone();
  const before = pick(must());
  const base = sq().count;
  sq()[mode] = base + n;
  let out: unknown = undefined;
  let finished = false;
  void op.run(s).then(o => {
    out = o;
    finished = true;
  });
  for (let i = 0; i < 400 && !finished && !sq().dead; i++) await wait(5);
  await settle();
  const dead = sq().dead;
  expect(finished || dead).toBe(true);
  const reached = sq().count >= base + n;
  const triedKeep = op.protects && sq().log.slice(base).some(writesDecision);
  const sentBefore = mockLib.sent.flat();
  if (!dead) {
    // Nothing on screen that is not saved, nothing saved that is not on screen.
    const d = must();
    expect(shown(s)).toEqual(noUsed(pick(d)));
    if (!op.ok(out)) expect([before, interrupted(op, before)]).toContainEqual(pick(d));
  }
  const afterKill = pick(must());
  const again = await launch();
  const now = pick(must());
  expect(shown(again)).toEqual(noUsed(now));
  // A committed command is never lost, and the reopened app reads what was committed.
  if (finished && op.ok(out)) expect(now).not.toEqual(before);
  if (op.name !== 'Empty Bin') expect(now).toEqual(afterKill);
  // Empty Bin on the new launch: only free Tosses go, never a kept or rescued photo, never one already sent.
  const free = now.tossed.filter(id => !now.held.includes(id));
  await again.emptyBin();
  await settle();
  const sent = mockLib.sent.flat();
  // Kept as the reopened app reads it, and kept by the command if it said it was done.
  for (const id of [...now.kept, ...(finished && op.ok(out) ? op.keep : [])]) expect(sent).not.toContain(id);
  if (triedKeep) expect(sent).not.toContain(op.protects);
  expect(new Set(sent).size).toBe(sent.length);
  for (const id of sent.slice(sentBefore.length)) expect(free).toContain(id);
  return { reached, before, now, finished, ok: op.ok(out) };
}

beforeAll(() => warm(), 60_000);

it('never sends a failed Keep from the Bin to Photos after restarting', async () => {
  const s = await phone();
  sq().failWhen = (_n, sql) => writesDecision(sql);
  expect(await s.rescue('B')).toBe(false);
  expect(must().tossed).toContain('B');

  const again = await launch();
  await again.emptyBin();
  expect(mockLib.sent).toEqual([['C']]);
  expect(again.getState().held.has('B')).toBe(true);
});

it('lets the user explicitly toss a protected photo again after a failed Keep commit', async () => {
  const s = await phone();
  let triedKeep = false;
  sq().failWhen = (_n, sql) => {
    if (writesDecision(sql)) triedKeep = true;
    if (!triedKeep || sql !== 'COMMIT') return false;
    triedKeep = false;
    return true;
  };
  expect(await s.rescue('B')).toBe(false);
  sq().failWhen = null;

  expect(await s.tossAgain(['B'])).toBe(1);
  expect(await s.emptyBin()).toBe(2);
  expect(mockLib.sent).toEqual([['B', 'C']]);
});

describe.each(OPS)('$name', op => {
  // A clean run first: the command does change what is saved, so "before or after" is a real check.
  let before: Look;
  let after: Look;
  beforeAll(async () => {
    const s = await phone();
    before = pick(must());
    expect(op.ok(await op.run(s))).toBe(true);
    await settle();
    after = pick(must());
    expect(after).not.toEqual(before);
  }, 60_000); // the first one also builds the phone

  it.each<Mode>(['killAt', 'killAfter', 'failAt', 'failAfter'])('%s every statement: saved state is before or after, and nothing kept is sent', async mode => {
    let n = 1;
    for (; n < 200; n++) {
      const r = await trial(op, mode, n);
      if (op.name === 'Empty Bin') {
        // Killed after Photos was asked but before its answer was saved: the two stay chosen but held, never sent
        // again; or the answer saved; or nothing sent at all.
        const mid = { ...before, held: [...new Set([...before.held, 'B', 'C'])].sort() };
        expect([before, after, mid, { ...mid, held: ['D'] }]).toContainEqual(r.now);
      } else expect([before, after, interrupted(op, before)]).toContainEqual(r.now);
      if (r.finished && r.ok) expect(r.now).toEqual(after);
      if (!r.reached) break;
    }
    expect(n).toBeGreaterThan(2); // the command really ran through several statements, each one a fault point
  }, 180_000);
});
