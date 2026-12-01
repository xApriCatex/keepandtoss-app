/// <reference types="jest" />
// The save layer under random orders of the real commands (docs/save-layer-playbook.md), over the real SQLite engine
// (sql.js behind expo-sqlite's own calls, __mocks__/expo-sqlite.ts). A fake Photos and keychain answer every question
// after a random number of turns, sometimes with the answer worked out when asked (an old answer arriving late),
// sometimes when it lands; every database statement waits a random number of turns too, so commands, Photos' answers
// and statements interleave. Each run is seeded, so a failure names the seed that replays it (KT_SEED=n).
//
// After every step:
//  - nothing kept, rescued or undecided is ever sent to delete (checked at the moment it is sent), and the last gate:
//    a photo is sent only while the database can be read, and only if the database has committed its Toss, not held,
//    and has recorded it as out with Photos (frozen) before it is sent;
//  - every choice the person made (and that a screen showed, which is only ever after it committed) is still there
//    while its photo exists, across restarts and kills;
//  - every toss of a photo that exists and can be seen is in the Bin, once Photos has been asked;
//  - the database holds what the screen shows once saving settles;
//  - the free daily count is never more generous than the decisions made, and exact while nothing about it is in
//    doubt (the database holds it; the keychain is only its mirror, never behind it);
//  - while Photos is deleting, the photos sent are frozen: Undo, rescue and Start over are refused for them, and a
//    refusal only ever happens while a delete is out;
//  - the app killed at a random point (between any two statements, mid-transaction, mid-delete) loses only what no
//    screen had shown; a delete Photos never answered comes back held.
// Gone with the files (2026-11-25): a damaged or backup-only choices file and a damaged count inside it cannot happen
// to a database written in transactions; the kill, the locked phone and the reinstall take their place. Upgrading from
// 1.1.0's files is part of every other seed's first launch.
import type { Item } from '../sessions';
import { diskFull, saved as mockDb } from './saved-db';
import type { Ctl } from '../../../__mocks__/expo-sqlite';

type Access = 'all' | 'limited' | 'denied';
type Kind = 'keep' | 'toss';
const DAY = 86_400_000;
const T0 = new Date(2026, 10, 25, 9).getTime();

const mockW = {
  gen: 0,
  rnd: Math.random,
  access: 'all' as Access,
  items: new Set<string>(),
  frames: new Set<string>(),
  shared: new Set<string>(),
  files: {} as Record<string, string>,
  keychainLocked: false,
  /** The keychain is readable but turns writes down (the re-read 3 of 2026-11-25: a refund it rejected). */
  keychainWritesFail: false,
  /** While set, Photos holds every delete request until the step that set it lets go. */
  deleteGate: null as Promise<void> | null,
  truth: new Map<string, Kind>(),
  /** Ids with a command out (fired, not yet answered): their screen may still change. */
  busy: new Map<string, number>(),
  violations: [] as string[],
  inflight: 0,
  app: [] as { gen: number; cb: (s: string) => void }[],
  libCbs: [] as { gen: number; cb: () => void }[],
  sent: [] as string[][],
  /** The running app's state, for the last-gate check at the moment of a delete. */
  peek: null as null | (() => { marksLocked: boolean }),
};
const sqc = () => (globalThis as { __sqlite?: Ctl }).__sqlite!;
const mockItem = (id: string): Item => ({ id, time: T0 - 1000 * Number(id.slice(1)), video: false, duration: null, screenshot: false });
const mockExists = (id: string) => mockW.items.has(id) || mockW.frames.has(id);
const mockVisible = (id: string) =>
  mockExists(id) && (mockW.access === 'all' || (mockW.access === 'limited' && mockW.shared.has(id)));
const mockTick = () => new Promise<void>(r => setImmediate(r));
/** One answer from outside: worked out now or when it lands, after 0-2 turns. An instance killed meanwhile (a
 *  restart) never hears back. */
async function mockOp<T>(f: () => T, early = mockW.rnd() < 0.5): Promise<T> {
  const g = mockW.gen;
  mockW.inflight++;
  let thrown: unknown = null;
  let v: T | undefined;
  const run = () => {
    try {
      v = f();
    } catch (e) {
      thrown = e;
    }
  };
  if (early) run();
  const n = Math.floor(mockW.rnd() * 3);
  for (let i = 0; i < n; i++) await mockTick();
  if (g !== mockW.gen) return new Promise<T>(() => {});
  mockW.inflight--;
  if (!early) run();
  if (thrown) throw thrown;
  return v as T;
}
function mockLibChanged() {
  const g = mockW.gen;
  setImmediate(() => {
    for (const l of mockW.libCbs) if (l.gen === g && g === mockW.gen) l.cb();
  });
}

jest.mock('react-native', () => ({
  Platform: { OS: 'ios' },
  AppState: {
    currentState: 'active',
    addEventListener: (_: string, cb: (s: string) => void) => {
      mockW.app.push({ gen: mockW.gen, cb });
      return { remove: () => {} };
    },
  },
}));
jest.mock('../library', () => ({
  checkAccess: () => mockOp(() => mockW.access),
  askAccess: () => mockOp(() => mockW.access),
  loadItems: () => mockOp(() => [...mockW.items].filter(mockVisible).map(mockItem)),
  check: (ids: readonly string[]) =>
    mockOp(() => {
      const m = new Map();
      for (const id of ids)
        if (mockVisible(id)) m.set(id, { id, fav: false, away: false, pick: false, frame: mockW.frames.has(id), edited: false });
      return m;
    }),
  deleteItems: (ids: string[]) => {
    // A photo already gone from Photos cannot be harmed by being asked for. One with a command still out is judged by
    // the database below: its new choice has not been shown yet.
    for (const id of ids)
      if (mockExists(id) && mockW.truth.get(id) !== 'toss' && !mockW.busy.get(id))
        mockW.violations.push(`sent to delete but ${mockW.truth.get(id) ?? 'undecided'}: ${id}`);
    // The last gate, checked against what the database has committed, not the app's own idea of it.
    if (mockW.peek?.().marksLocked) mockW.violations.push(`sent to delete while the saved choices were locked: ${ids.join(',')}`);
    const s = mockDb();
    for (const id of ids)
      if (!s?.tossed.includes(id) || s.held.includes(id) || !s.pending.includes(id))
        mockW.violations.push(`sent to delete but the database does not hold it as a committed, frozen Toss: ${id} (${JSON.stringify(s && { tossed: s.tossed, held: s.held, pending: s.pending })})`);
    mockW.sent.push([...ids]);
    const gate = mockW.deleteGate;
    if (gate) return gate.then(() => mockDelete(ids));
    return mockDelete(ids);
  },
  onLibraryChange: (cb: () => void) => {
    mockW.libCbs.push({ gen: mockW.gen, cb });
    return () => {};
  },
  listId: (id: string) => id,
  isFavorite: async () => false,
  stillListed: async (l: { id: string }[]) => new Set(l.map(i => i.id)),
}));
function mockDelete(ids: string[]) {
  return mockOp(() => {
    const r = mockW.rnd();
    if (r < 0.15) return 'cancelled';
    if (r < 0.25) return 'failed';
    // iOS deletes what it can find; the rest were not there to delete (gone, or not shared).
    const done = ids.filter(mockVisible);
    for (const id of done) {
      mockW.items.delete(id);
      mockW.frames.delete(id);
      mockW.truth.delete(id);
    }
    if (done.length) mockLibChanged();
    return done.length === ids.length ? 'deleted' : done;
  }, false);
}
jest.mock('../storage', () => ({
  readText: (n: string) => mockOp(() => mockW.files[n] ?? null),
  writeText: (n: string, t: string) =>
    mockOp(() => {
      mockW.files[n] = t;
    }, false),
  removeText: (n: string) =>
    mockOp(() => {
      for (const k of [n, `${n}.old`, `${n}.tmp`, `${n}.bad`]) delete mockW.files[k];
    }, false),
  readSecret: (k: string) =>
    mockOp(() => {
      if (mockW.keychainLocked) throw new Error('keychain locked');
      return mockW.files[`secret:${k}`] ?? null;
    }),
  writeSecret: (k: string, v: string) =>
    mockOp(() => {
      if (mockW.keychainLocked || mockW.keychainWritesFail) throw new Error('keychain locked');
      mockW.files[`secret:${k}`] = v;
    }, false),
}));

type Store = typeof import('../store');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const quota = require('../quota') as typeof import('../quota');

function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A command out: what it may change, should the app be killed before it answers. */
type Out = { ids: string[]; may: Kind | null | 'same'; all?: boolean; charges?: boolean };

class Run {
  s!: Store;
  log: string[] = [];
  now = T0;
  paid = false;
  /** Free decisions granted per day, net of undos that gave one back. */
  ledger = new Map<string, number>();
  /** A day whose count is in doubt (a kill with a charge out, a damaged keychain, a reinstall): "never more generous",
   *  not "exact". */
  fuzzyDay = new Set<string>();
  undo: { id: string; charged: string | null; kind: Kind }[] = [];
  pending: Promise<unknown>[] = [];
  out = new Set<Out>();
  /** Empty Bin calls not yet answered in this instance: a 'deleting' refusal needs one. */
  deletesOut = 0;
  /** The database's storage is failing (full). */
  dbFull = false;
  /** A scan taken earlier, handed back late (an old snapshot), or as the scanner's 'hot' cached list. */
  oldScan: { list: Item[]; from: import('../store').ScanFrom } | null = null;
  nextId = 100; // Photos never reuses an id
  constructor(
    public seed: number,
    public r: () => number,
  ) {}

  pick<T>(a: readonly T[]): T | undefined {
    return a.length ? a[Math.floor(this.r() * a.length)] : undefined;
  }
  get today() {
    return quota.dayOf(new Date(this.now));
  }
  fail(msg: string): never {
    const st = this.s?.getState();
    const flags = st && {
      access: st.access,
      kept: [...st.kept],
      tossed: st.tossed,
      held: [...st.held],
      hidden: [...st.hidden.keys()],
      marksLocked: st.marksLocked,
      saveFailed: st.saveFailed,
      quotaUnread: st.quotaUnread,
    };
    let db: unknown = null;
    try {
      db = mockDb();
    } catch {}
    throw new Error(
      `seed ${this.seed}: ${msg}\nlast steps:\n  ${this.log.slice(-Number(process.env.KT_LOG ?? 25)).join('\n  ')}\nstate ${JSON.stringify(flags)}\n` +
        `db ${JSON.stringify(db)}\nfiles ${JSON.stringify(mockW.files)}\ntruth ${JSON.stringify([...mockW.truth])}`,
    );
  }
  fire(p: Promise<unknown>) {
    this.pending.push(p.catch(() => {}));
  }
  /** A command the person gives: out until it answers; `done` runs with its answer in the instance that gave it. */
  command<T>(o: Out, p: Promise<T>, done: (v: T) => void) {
    const g = mockW.gen;
    this.out.add(o);
    for (const id of o.ids) mockW.busy.set(id, (mockW.busy.get(id) ?? 0) + 1);
    this.fire(
      p.then(v => {
        if (g !== mockW.gen) return;
        this.out.delete(o);
        for (const id of o.ids) mockW.busy.set(id, mockW.busy.get(id)! - 1);
        done(v);
      }),
    );
  }
  state() {
    return this.s.getState();
  }
  kindOf(id: string): Kind | null {
    const st = this.state();
    return st.kept.has(id) ? 'keep' : st.tossedSet.has(id) ? 'toss' : null;
  }
  /** The screen shows this photo's choice now: that is what the person has made of it. */
  sync(id: string) {
    const k = this.kindOf(id);
    if (k) mockW.truth.set(id, k);
    else mockW.truth.delete(id);
  }
  app(state: string) {
    for (const l of mockW.app) if (l.gen === mockW.gen) l.cb(state);
  }

  async settle() {
    let quiet = 0;
    for (let i = 0; i < 600 && quiet < 6; i++) {
      await mockTick();
      quiet = mockW.inflight === 0 ? quiet + 1 : 0;
    }
    if (mockW.inflight !== 0) this.fail('outside work never settled');
  }

  /** Every database statement waits 0-2 turns (counted as outside work, so settle() waits for it). */
  slowDb() {
    const c = sqc();
    c.gate = async () => {
      const g = mockW.gen;
      mockW.inflight++;
      const n = Math.floor(mockW.rnd() * 3);
      for (let i = 0; i < n; i++) await mockTick();
      // A statement of a killed run is not counted against the new one (boot starts the count afresh).
      if (g === mockW.gen) mockW.inflight--;
    };
  }

  async boot() {
    mockW.gen++;
    mockW.inflight = 0;
    mockW.busy.clear();
    this.pending = [];
    this.out.clear();
    let s!: Store;
    jest.isolateModules(() => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      s = require('../store');
    });
    this.s = s;
    mockW.peek = () => s.getState();
    this.deletesOut = 0;
    await s.init();
    await this.settle();
  }

  // ---- invariants ----
  check(where: string) {
    if (mockW.violations.length) this.fail(`${where}: ${mockW.violations.join('; ')}`);
    const st = this.state();
    const day = this.today;
    const granted = this.ledger.get(day) ?? 0;
    if (granted > quota.FREE_PER_DAY) this.fail(`${where}: ${granted} free decisions granted on ${day}`);
    const charging = [...this.out].some(o => o.charges);
    if (!st.quotaUnread && !st.marksLocked && !charging) {
      const left = quota.left(st.quota, new Date(this.now));
      const most = Math.max(0, quota.FREE_PER_DAY - granted);
      if (left > most) this.fail(`${where}: ${left} free left but only ${most} should be`);
      if (!this.fuzzyDay.has(day) && left !== most) this.fail(`${where}: ${left} free left, expected ${most}`);
    }
    if (st.marksLocked) return;
    if ([...this.out].some(o => o.all)) return; // a Start over out may still empty everything
    for (const [id, k] of mockW.truth)
      if (mockExists(id) && !mockW.busy.get(id) && this.kindOf(id) !== k) this.fail(`${where}: ${id} was ${k}, now ${this.kindOf(id) ?? 'unmarked'}`);
    for (const id of [...st.kept, ...st.tossed])
      if (mockExists(id) && !mockW.busy.get(id) && !mockW.truth.has(id)) this.fail(`${where}: ${id} is marked ${this.kindOf(id)} but was never chosen`);
  }
  /** Once everything has landed and Photos has been asked again. */
  async checkSettled(where: string) {
    await this.settle();
    await Promise.all(this.pending);
    const st0 = this.state();
    if (st0.access === 'all' || st0.access === 'limited') {
      await this.s.reload();
      await this.settle();
    }
    this.check(where);
    const st = this.state();
    if (!st.marksLocked && st.access === mockW.access && (st.access === 'all' || st.access === 'limited')) {
      const bin = new Set(this.s.binIds());
      for (const [id, k] of mockW.truth)
        if (k === 'toss' && mockVisible(id) && !bin.has(id)) this.fail(`${where}: tossed ${id} is not in the Bin`);
    }
    if (!st.marksLocked && !this.dbFull && !st.saveFailed) {
      const d = mockDb();
      if (!d) this.fail(`${where}: nothing in the database after saving settled`);
      const a = JSON.stringify([[...d.kept].sort(), [...d.tossed].sort(), [...d.held].sort()]);
      const b = JSON.stringify([[...st.kept].sort(), [...st.tossed].sort(), [...st.held].sort()]);
      if (a !== b) this.fail(`${where}: database ${a} != screen ${b}`);
      if (d.pending.length) this.fail(`${where}: photos still out with Photos after it answered: ${d.pending.join(',')}`);
      // The database holds the count the screen shows; the keychain mirror is never behind it (Undo does not lower the
      // mirror, so it may be ahead).
      if (!st.quotaUnread && st.quota && st.quota.used > 0) {
        if (d.quota?.day !== st.quota.day || d.quota.used !== st.quota.used)
          this.fail(`${where}: database count ${JSON.stringify(d.quota)} != screen ${JSON.stringify(st.quota)}`);
        // Only while the keychain takes writes: a refused mirror write is logged and tried again later, by design.
        const k = quota.parse(mockW.files['secret:quota'] ?? null);
        if (!mockW.keychainWritesFail && !mockW.keychainLocked && (!k || k.day < st.quota.day || (k.day === st.quota.day && k.used < st.quota.used)))
          this.fail(`${where}: keychain ${mockW.files['secret:quota']} behind the database ${JSON.stringify(st.quota)}`);
      }
    }
  }

  // ---- the commands ----
  swipe() {
    const st = this.state();
    const free = [...st.byId.keys()].filter(id => !st.kept.has(id) && !st.tossedSet.has(id) && !mockW.busy.get(id));
    const id = this.pick(free);
    if (!id) return 'swipe: nothing to sort';
    const kind: Kind = this.r() < 0.6 ? 'toss' : 'keep';
    const paid = this.paid;
    this.command({ ids: [id], may: kind, charges: !paid }, this.s.decide(id, kind, paid), res => {
      if (paid && res && res.charged) this.fail(`swipe ${id} charged while paid`);
      if (res && res.charged) this.ledger.set(res.charged, (this.ledger.get(res.charged) ?? 0) + 1);
      if (res && res.charged !== null) this.undo.push({ id, charged: res.charged, kind });
      else if (res && this.kindOf(id) === kind) this.undo.push({ id, charged: null, kind });
      if (res) this.sync(id);
    });
    return `swipe ${kind} ${id}`;
  }
  undoLast() {
    const u = this.undo.pop();
    if (!u) return 'undo: nothing';
    const fired = this.deletesOut;
    this.command({ ids: [u.id], may: null, charges: !!u.charged }, this.s.unmark(u.id, u.charged, u.kind), ok => {
      if (ok === 'deleting') {
        this.refused(`undo ${u.id}`, u.id, fired);
        this.undo.push(u); // the screen keeps it in its history
        return;
      }
      if (ok && u.charged && u.charged === this.today) this.ledger.set(u.charged, (this.ledger.get(u.charged) ?? 0) - 1);
      if (ok) this.sync(u.id);
    });
    return `undo ${u.id}`;
  }
  rescue() {
    const id = this.pick(this.s.binIds().filter(x => !mockW.busy.get(x)));
    if (!id) return 'rescue: bin empty';
    const fired = this.deletesOut;
    this.command({ ids: [id], may: 'keep' }, this.s.rescue(id), ok => {
      if (ok === 'deleting') this.refused(`rescue ${id}`, id, fired);
      else if (ok) this.sync(id);
    });
    return `rescue ${id}`;
  }
  /** A refusal because Photos is deleting: only while a delete is out, and nothing about the photo changed. */
  refused(what: string, id: string | null, firedWith: number) {
    if (!this.deletesOut && !firedWith) this.fail(`${what} refused as deleting with no delete out`);
    if (id && mockExists(id) && this.kindOf(id) !== 'toss') this.fail(`${what} refused as deleting but ${id} is ${this.kindOf(id) ?? 'unmarked'}`);
  }
  emptyBin() {
    this.deletesOut++;
    const g = mockW.gen;
    const n = this.s.binIds().length;
    this.fire(
      this.s.emptyBin().finally(() => {
        if (g === mockW.gen) this.deletesOut--;
      }),
    );
    return `empty bin (${n})`;
  }
  /** Empty Bin with Photos holding the request: every change to a photo sent is tried, and each must be refused, until
   *  the answer lands; then the result is applied to those same photos (the re-read 3 of 2026-11-25 High). */
  async deletePending() {
    if (!this.s.binIds().length) return 'delete pending: bin empty';
    let release!: () => void;
    mockW.deleteGate = new Promise<void>(r => (release = r));
    const before = mockW.sent.length;
    this.emptyBin();
    await this.settle();
    mockW.deleteGate = null;
    const sent = mockW.sent.slice(before).flat();
    const tried: string[] = [];
    if (sent.length) {
      for (const id of sent) {
        if (this.kindOf(id) !== 'toss') this.fail(`delete pending: ${id} sent but ${this.kindOf(id) ?? 'unmarked'}`);
        if ((await this.s.rescue(id)) !== 'deleting') this.fail(`delete pending: rescue of ${id} was not refused`);
        const u = this.undo.find(x => x.id === id);
        if (u && (await this.s.unmark(u.id, u.charged, u.kind)) !== 'deleting') this.fail(`delete pending: undo of ${id} was not refused`);
        if (this.kindOf(id) !== 'toss') this.fail(`delete pending: ${id} changed while Photos was deleting it`);
        tried.push(id);
      }
      if ((await this.s.startOver()) !== 'deleting') this.fail('delete pending: Start over was not refused');
    }
    // Other changes meanwhile: a swipe, an Undo of something not sent, a scan.
    if (this.r() < 0.5) this.log.push(`  meanwhile ${this.swipe()}`);
    if (this.r() < 0.3) this.log.push(`  meanwhile ${this.scan()}`);
    release();
    await this.settle();
    await Promise.all(this.pending);
    for (const id of sent) if (!mockW.busy.get(id)) this.sync(id);
    return `delete pending [${sent.join(',')}]: refused ${tried.length} changes`;
  }
  reload() {
    this.fire(this.s.reload());
    return 'reload';
  }
  changeAccess() {
    const a = this.pick<Access>(['all', 'all', 'limited', 'limited', 'denied'])!;
    mockW.access = a;
    if (a === 'limited') mockW.shared = new Set([...mockW.items, ...mockW.frames].filter(() => this.r() < 0.6));
    const how = this.r();
    if (how < 0.4) {
      this.app('background');
      this.app('active');
    } else if (how < 0.7) this.fire(this.s.requestAccess());
    else mockLibChanged(); // iOS tells the app the library changed, nothing else
    return `access -> ${a}${a === 'limited' ? ` [${[...mockW.shared].join(',')}]` : ''} (${how < 0.4 ? 'settings' : how < 0.7 ? 'asked' : 'notice'})`;
  }
  externalDelete() {
    const id = this.pick([...mockW.items, ...mockW.frames]);
    if (!id) return 'external delete: none';
    mockW.items.delete(id);
    mockW.frames.delete(id);
    mockW.truth.delete(id);
    if (this.r() < 0.7) mockLibChanged();
    return `deleted in Photos: ${id}`;
  }
  newPhoto() {
    const frame = this.r() < 0.4;
    const id = `${frame ? 'f' : 'p'}${this.nextId++}`;
    (frame ? mockW.frames : mockW.items).add(id);
    if (mockW.access === 'limited' && this.r() < 0.5) mockW.shared.add(id);
    if (!frame) mockLibChanged();
    return `new ${frame ? 'burst frame' : 'photo'} ${id}`;
  }
  scan() {
    const st = this.state();
    if (st.access !== 'all' && st.access !== 'limited') return 'scan: no access';
    // The scanner lists the frames it can see with the access it ran under (which may be stale).
    const list = [...mockW.frames].filter(mockVisible).map(mockItem);
    if (this.r() < 0.4) {
      // Begun now, its list handed back later (the re-read 3 of 2026-11-25: an old scan relisted a pulled frame).
      this.oldScan = { list, from: this.s.scanStart() };
      return `scan begun [${list.map(i => i.id).join(',')}]`;
    }
    this.fire(this.s.setHidden(list));
    return `scan [${list.map(i => i.id).join(',')}]`;
  }
  lateScan() {
    const o = this.oldScan;
    if (!o) return 'late scan: none begun';
    this.oldScan = null;
    // Half the time as the scanner's cached 'hot' list, which may never heal anything.
    const hot = this.r() < 0.5;
    this.fire(this.s.setHidden(o.list, hot ? { access: null, epoch: -1, v: -1 } : o.from));
    return `${hot ? 'hot' : 'late'} scan [${o.list.map(i => i.id).join(',')}]`;
  }
  keychainRejects() {
    mockW.keychainWritesFail = true;
    return 'keychain turns writes down';
  }
  togglePaid() {
    this.paid = !this.paid;
    return this.paid ? 'purchase' : 'refund';
  }
  nextDay() {
    // Now and then the phone's clock is put back an hour, within the same day (the re-read 3 of 2026-11-25).
    if (this.r() < 0.15 && quota.dayOf(new Date(this.now - 3600_000)) === this.today) {
      this.now -= 3600_000;
      jest.setSystemTime(this.now);
      return `clock back -> ${new Date(this.now).toISOString()}`;
    }
    this.now += this.r() < 0.5 ? DAY : 6 * 3600_000;
    jest.setSystemTime(this.now);
    if (this.r() < 0.7) this.app('active');
    return `clock -> ${new Date(this.now).toISOString()}`;
  }
  /** "Toss these again" in the Bin, for the held Tosses it shows (re-read 8 of 2026-11-25: never one out of view). */
  tossAgain() {
    const held = this.s.getState().held;
    const ids = this.s.binIds().filter(id => held.has(id));
    const fired = this.deletesOut;
    this.command({ ids, may: 'same' }, this.s.tossAgain(ids), n => {
      if (n === 'deleting') this.refused('toss again', null, fired);
    });
    return `toss again (${ids.length})`;
  }
  startOver() {
    const fired = this.deletesOut;
    this.command({ ids: [], may: null, all: true }, this.s.startOver(), ok => {
      if (ok === 'deleting') return this.refused('start over', null, fired);
      if (ok !== true) return;
      mockW.truth.clear();
      this.undo = [];
    });
    return 'start over';
  }
  failWrites() {
    this.dbFull = true;
    diskFull(true);
    return 'database writes fail (phone full)';
  }
  async healWrites() {
    this.dbFull = false;
    diskFull(false);
    mockW.keychainWritesFail = false;
    this.fire(this.s.retrySave());
    return 'writes work again; Try again';
  }
  unlock() {
    const c = sqc();
    if (!c.locked && !mockW.keychainLocked) return 'unlock: nothing locked';
    c.locked = false;
    mockW.keychainLocked = false;
    this.app('active');
    return 'phone unlocked';
  }

  /** The app is killed now, with whatever is out still out: nothing it had not committed survives. */
  async kill() {
    const out = [...this.out];
    const before = new Map(mockW.truth);
    sqc().kill();
    await this.restartDb();
    await this.boot();
    // A command out when the app died either committed (its change stands, unshown) or did not (as before): never
    // anything else, and nothing it did not touch changes.
    const may = new Map<string, Set<Kind | null>>();
    let all = false;
    for (const o of out) {
      if (o.all) all = true;
      if (o.charges) this.fuzzyDay.add(this.today);
      for (const id of o.ids) {
        const set = may.get(id) ?? new Set<Kind | null>([before.get(id) ?? null]);
        set.add(o.may === 'same' ? (before.get(id) ?? null) : o.may);
        may.set(id, set);
      }
    }
    const st = this.state();
    // A phone still full cannot run the start-up transaction (it settles unanswered deletes): locked, Try again.
    if (st.marksLocked && !this.dbFull) this.fail('the database could not be read after a kill');
    if (st.marksLocked) {
      this.undo = [];
      return `killed with ${out.length} command(s) out; locked while the phone is full`;
    }
    for (const [id, set] of may)
      if (mockExists(id) && !all && !set.has(this.kindOf(id))) this.fail(`kill: ${id} is ${this.kindOf(id)}, expected one of ${[...set].join('/')}`);
    if (all) {
      // Start over was out: either everything is as it was, or everything is gone.
      const empty = !st.kept.size && !st.tossed.length;
      if (!empty) for (const [id, k] of before) if (mockExists(id) && !may.has(id) && this.kindOf(id) !== k) this.fail(`kill during Start over: ${id} is ${this.kindOf(id)}, was ${k}`);
      mockW.truth.clear();
      for (const id of [...st.kept, ...st.tossed]) this.sync(id);
    } else for (const id of may.keys()) this.sync(id);
    // A charge that committed unseen is in the count; the ledger takes the database's word for today.
    if (out.some(o => o.charges) && st.quota?.day === this.today) this.ledger.set(this.today, st.quota.used);
    this.undo = [];
    this.oldScan = null;
    return `killed with ${out.length} command(s) out`;
  }

  /** A new run of the app for the database: open handles from the last one are gone; slow statements again. */
  async restartDb() {
    sqc().restart();
    if (this.dbFull) diskFull(true);
    this.slowDb();
  }

  /** A restart after saving settled. `harm` says what is wrong when it comes back. */
  async restart(harm: 'none' | 'damaged-quota' | 'locked' | 'reinstall') {
    this.dbFull = false;
    diskFull(false);
    mockW.keychainLocked = false;
    mockW.keychainWritesFail = false;
    sqc().locked = false;
    this.fire(this.s.retrySave());
    await this.settle();
    this.app('background');
    await this.settle();
    await this.checkSettled('before restart');
    this.undo = [];
    this.oldScan = null;
    let keychainOnly = false;
    if (harm === 'damaged-quota') {
      mockW.files['secret:quota'] = '{"day":';
      // A database that holds a count is never changed by the keychain. One that holds none (nothing charged yet, or a
      // reinstall) cannot tell a damaged mirror from a reinstall that would refill today: today counts as used up.
      keychainOnly = !!mockDb()?.quota;
      if (!keychainOnly) {
        this.ledger.set(this.today, quota.FREE_PER_DAY);
        this.fuzzyDay.add(this.today);
      }
    }
    if (harm === 'reinstall') {
      // The app deleted and installed again: its database and files go, the keychain stays. Nothing chosen survives
      // (by design), and the count comes back from the keychain: never more generous, maybe less (Undo does not lower
      // the mirror).
      sqc().wipe();
      for (const k of Object.keys(mockW.files)) if (!k.startsWith('secret:')) delete mockW.files[k];
      mockW.truth.clear();
      this.fuzzyDay.add(this.today);
    }
    await this.restartDb();
    if (harm === 'locked') {
      // Restarted while the phone is still locked: the database cannot be opened until it is unlocked.
      sqc().locked = true;
      if (this.r() < 0.5) mockW.keychainLocked = true;
    }
    await this.boot();
    if (harm === 'damaged-quota') {
      const left = this.s.freeLeft(new Date(this.now));
      const want = Math.max(0, quota.FREE_PER_DAY - (this.ledger.get(this.today) ?? 0));
      if (left > want || (left !== want && !this.fuzzyDay.has(this.today)))
        this.fail(`a damaged keychain gave ${left} free decisions, expected ${want}${keychainOnly ? '' : ' (no count in the database)'}`);
    }
    if (harm === 'locked' && !this.state().marksLocked) this.fail('a database that could not be opened did not lock saving');
    return `restart (${harm}${keychainOnly ? ', keychain only' : ''})`;
  }

  async step() {
    const r = this.r();
    let what: string;
    if (r < 0.26) what = this.swipe();
    else if (r < 0.32) what = this.undoLast();
    else if (r < 0.38) what = this.rescue();
    else if (r < 0.45) what = this.emptyBin();
    else if (r < 0.5) what = this.reload();
    else if (r < 0.56) what = this.changeAccess();
    else if (r < 0.6) what = this.externalDelete();
    else if (r < 0.64) what = this.newPhoto();
    else if (r < 0.69) what = this.scan();
    else if (r < 0.72) what = this.togglePaid();
    else if (r < 0.75) what = this.nextDay();
    else if (r < 0.765) what = this.startOver();
    else if (r < 0.79) what = this.failWrites();
    else if (r < 0.82) what = await this.healWrites();
    else if (r < 0.85) what = this.unlock();
    else if (r < 0.87) what = await this.restart('none');
    else if (r < 0.9) what = await this.kill();
    else if (r < 0.915) what = await this.restart('damaged-quota');
    else if (r < 0.94) what = await this.restart('locked');
    else if (r < 0.952) what = await this.deletePending();
    else if (r < 0.96) what = this.lateScan();
    else if (r < 0.965) what = this.keychainRejects();
    else if (r < 0.97) what = await this.restart('reinstall');
    else if (r < 0.985) what = this.tossAgain();
    else {
      await this.checkSettled('settled');
      what = 'settle';
    }
    this.log.push(what);
    this.check(what);
    // Let some outside answers land between steps, a random amount.
    const n = Math.floor(this.r() * 3);
    for (let i = 0; i < n; i++) await mockTick();
  }
}

function resetWorld(seed: number) {
  const r = rng(seed);
  Object.assign(mockW, {
    rnd: r,
    access: 'all',
    items: new Set(['p1', 'p2', 'p3', 'p4', 'p5', 'p6']),
    frames: new Set(['f1', 'f2']),
    shared: new Set<string>(),
    files: {},
    violations: [],
    sent: [],
    app: [],
    libCbs: [],
  });
  mockW.keychainLocked = false;
  mockW.keychainWritesFail = false;
  mockW.deleteGate = null;
  mockW.truth.clear();
  mockW.busy.clear();
  return r;
}

/** Half the seeds start as an upgrade: the phone has 1.1.0's files, which the first launch imports. Their choices
 *  are the person's; a Toss from the older copy (the main file unreadable) comes in held. */
function upgradeFrom110(run: Run) {
  const day = run.today;
  // The shapes 1.1.0 wrote (fixtures/saved-v1.1.0.json, from its own code): the count is in the keychain only.
  const marks = { v: 1, kept: ['p1'], tossed: ['p2', 'f1'], deleted: 3 };
  const how = run.r();
  if (how < 0.6) mockW.files['marks.json'] = JSON.stringify(marks);
  else {
    mockW.files['marks.json'] = JSON.stringify(marks).slice(0, 12); // cut off: the older copy is read, its Tosses held
    mockW.files['marks.json.old'] = JSON.stringify(marks);
  }
  mockW.files['hidden.json'] = JSON.stringify([mockItem('f1')]);
  mockW.files['secret:quota'] = JSON.stringify({ day, used: 4 });
  mockW.truth.set('p1', 'keep');
  mockW.truth.set('p2', 'toss');
  mockW.truth.set('f1', 'toss');
  run.ledger.set(day, 4);
  if (how >= 0.6) run.fuzzyDay.add(day); // the older copy's count may be behind: today counts as used up
  return how < 0.6 ? 'upgrade from 1.1.0' : 'upgrade from 1.1.0, main file cut off';
}

const SEEDS = Number(process.env.KT_SEEDS ?? 40);
const STEPS = Number(process.env.KT_STEPS ?? 70);

describe('the save layer under random interleavings', () => {
  beforeAll(async () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    await (require('expo-sqlite') as { loaded: Promise<void> }).loaded;
    jest.useFakeTimers({
      doNotFake: [
        'nextTick',
        'setImmediate',
        'clearImmediate',
        'setInterval',
        'clearInterval',
        'setTimeout',
        'clearTimeout',
        'queueMicrotask',
        'hrtime',
        'performance',
      ],
    });
  });
  afterAll(() => jest.useRealTimers());

  it.each(process.env.KT_SEED ? [Number(process.env.KT_SEED)] : Array.from({ length: SEEDS }, (_, i) => i + 1))('seed %i keeps every invariant', async seed => {
    const r = resetWorld(seed);
    const run = new Run(seed, r);
    jest.setSystemTime(run.now);
    sqc().wipe();
    await run.restartDb();
    if (seed % 2 === 0) run.log.push(upgradeFrom110(run));
    await run.boot();
    run.check('first launch');
    // The scanner finds the burst frames once at the start.
    run.scan();
    await run.settle();
    for (let i = 0; i < STEPS; i++) await run.step();
    await run.restart('none');
    await run.checkSettled('end');
  }, 60_000);
});
