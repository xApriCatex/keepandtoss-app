/// <reference types="jest" />
// The save layer under random orders of the real commands (docs/save-layer-playbook.md). A fake Photos and fake
// storage answer every question after a random number of turns, sometimes with the answer worked out when asked (an
// old answer arriving late), sometimes when it lands. Each run is seeded, so a failure names the seed that replays it.
//
// After every step:
//  - nothing kept, rescued or undecided is ever sent to delete (checked at the moment it is sent);
//  - every choice the person made (and that a screen showed) is still there while its photo exists;
//  - every toss of a photo that exists and can be seen is in the Bin, once Photos has been asked;
//  - nothing decided is lost across a restart, and what is on disk is what is in memory once saving settles;
//  - the free daily count is never more generous than the decisions made, and exact while the choices file is
//    healthy (round 4 of 2026-11-25: the file holds the count; the keychain is only its mirror, never lower than it);
//  - a damaged save is copied aside before it is written over, never written while it cannot be read, and a damaged
//    daily count gives no free decisions that day;
//  - while Photos is deleting, the photos sent are frozen: Undo, rescue and Start over are refused for them, and a
//    refusal only ever happens while a delete is out (the re-read 3 of 2026-11-25);
//  - the last gate (round 5 of 2026-11-25): a photo is sent to delete only while the saved choices can be read, and
//    only if the choices file on disk holds its Toss, not held back (a Toss brought back from the older copy is held
//    until tossed again).
import type { Item } from '../sessions';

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
  lockedReads: new Set<string>(), // file names that cannot be read (phone locked after restart)
  failWrites: new Set<string>(),
  keychainLocked: false,
  /** The keychain is readable but turns writes down (the re-read 3 of 2026-11-25: a refund it rejected). */
  keychainWritesFail: false,
  /** While set, Photos holds every delete request until the step that set it lets go. */
  deleteGate: null as Promise<void> | null,
  /** The damaged marks bytes that must be copied aside before marks.json is written over. */
  damaged: null as string | null,
  /** Start over tapped since the lock: writing over the unreadable file is then what was asked. */
  resetSinceLock: false,
  truth: new Map<string, Kind>(),
  violations: [] as string[],
  inflight: 0,
  app: [] as { gen: number; cb: (s: string) => void }[],
  libCbs: [] as { gen: number; cb: () => void }[],
  sent: [] as string[][],
  /** The running app's state, for the last-gate check at the moment of a delete. */
  peek: null as null | (() => { marksLocked: boolean }),
};
const mockItem = (id: string): Item => ({ id, time: T0 - 1000 * Number(id.slice(1)), video: false, duration: null, screenshot: false });
const mockExists = (id: string) => mockW.items.has(id) || mockW.frames.has(id);
const mockVisible = (id: string) =>
  mockExists(id) && (mockW.access === 'all' || (mockW.access === 'limited' && mockW.shared.has(id)));
/** The bytes are among the damaged copies kept aside (one per line, added to, never written over). */
/** The damaged copies kept aside: one copy as it is, or several in the store's JSON envelope. */
const mockAside = (raw: string) => {
  const t = mockW.files['marks.unreadable.json'];
  if (t === undefined) return false;
  let copies: unknown = [t];
  try {
    const o = JSON.parse(t) as { keepAndTossDamagedCopies?: unknown } | null;
    if (o && Array.isArray(o.keepAndTossDamagedCopies)) copies = o.keepAndTossDamagedCopies;
  } catch {}
  return (copies as string[]).includes(raw);
};
/** The choices file on disk as it is now, or null when it is missing or damaged. */
function mockSaved(): { tossed?: string[]; held?: string[] } | null {
  try {
    return JSON.parse(mockW.files['marks.json'] ?? 'null') as { tossed?: string[]; held?: string[] } | null;
  } catch {
    return null;
  }
}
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
    // A photo already gone from Photos cannot be harmed by being asked for.
    for (const id of ids)
      if (mockExists(id) && mockW.truth.get(id) !== 'toss') mockW.violations.push(`sent to delete but ${mockW.truth.get(id) ?? 'undecided'}: ${id}`);
    // The last gate (round 5 of 2026-11-25), checked against the bytes on disk, not the app's own idea of them.
    if (mockW.peek?.().marksLocked) mockW.violations.push(`sent to delete while the saved choices were locked: ${ids.join(',')}`);
    const saved = mockSaved();
    for (const id of ids)
      if (!saved?.tossed?.includes(id) || saved.held?.includes(id))
        mockW.violations.push(`sent to delete but its Toss is not in the choices file on disk: ${id} (${mockW.files['marks.json'] ?? 'no file'})`);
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
  readText: (n: string) =>
    mockOp(() => {
      if (mockW.lockedReads.has(n)) throw new Error('locked');
      return mockW.files[n] ?? null;
    }),
  writeText: (n: string, t: string) =>
    mockOp(() => {
      if (mockW.failWrites.has(n)) throw new Error('disk full');
      if (n === 'marks.json') {
        if (mockW.lockedReads.has(n) && !mockW.resetSinceLock) mockW.violations.push('marks.json written while it could not be read');
        if (mockW.damaged !== null && !mockAside(mockW.damaged))
          mockW.violations.push('damaged marks.json written over before it was copied aside');
      }
      mockW.files[n] = t;
      // As on the phone: a good file in, the copies beside it go.
      delete mockW.files[`${n}.old`];
      delete mockW.files[`${n}.bad`];
    }, false),
  // As on the phone: the main file is moved aside (never deleted) only while the older copy is there.
  discardMain: (n: string) =>
    mockOp(() => {
      if (mockW.files[`${n}.old`] !== undefined && mockW.files[n] !== undefined) {
        mockW.files[`${n}.bad`] = mockW.files[n];
        delete mockW.files[n];
      }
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

class Run {
  s!: Store;
  log: string[] = [];
  now = T0;
  paid = false;
  /** Free decisions granted per day, net of undos that gave one back. */
  ledger = new Map<string, number>();
  /** A count known damaged or unreadable that day: the check is "never more generous", not "exact". */
  fuzzyDay = new Set<string>();
  undo: { id: string; charged: string | null; kind: Kind }[] = [];
  /** The choices on disk when the marks file could not be read: an undo meanwhile brings the saved one back. */
  lockedTruth: Map<string, Kind> | null = null;
  pending: Promise<unknown>[] = [];
  /** Empty Bin calls not yet answered in this instance: a 'deleting' refusal needs one. */
  deletesOut = 0;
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
      hidden: [...st.hidden.keys()],
      marksLocked: st.marksLocked,
      hiddenLocked: st.hiddenLocked,
      saveFailed: st.saveFailed,
      quotaUnread: st.quotaUnread,
    };
    throw new Error(
      `seed ${this.seed}: ${msg}\nlast steps:\n  ${this.log.slice(-Number(process.env.KT_LOG ?? 25)).join('\n  ')}\nstate ${JSON.stringify(flags)}\n` +
        `files ${JSON.stringify(mockW.files)}\ntruth ${JSON.stringify([...mockW.truth])}`,
    );
  }
  fire(p: Promise<unknown>) {
    this.pending.push(p.catch(() => {}));
  }
  state() {
    return this.s.getState();
  }
  kindOf(id: string): Kind | null {
    const st = this.state();
    return st.kept.has(id) ? 'keep' : st.tossedSet.has(id) ? 'toss' : null;
  }
  sync(id: string) {
    const k = this.kindOf(id);
    if (k) mockW.truth.set(id, k);
    else if (this.lockedTruth?.has(id)) mockW.truth.set(id, this.lockedTruth.get(id)!);
    else mockW.truth.delete(id);
  }
  app(state: string) {
    for (const l of mockW.app) if (l.gen === mockW.gen) l.cb(state);
  }

  async settle() {
    let quiet = 0;
    for (let i = 0; i < 400 && quiet < 6; i++) {
      await mockTick();
      quiet = mockW.inflight === 0 ? quiet + 1 : 0;
    }
    if (mockW.inflight !== 0) this.fail('outside work never settled');
  }

  async boot() {
    mockW.gen++;
    mockW.inflight = 0;
    this.pending = [];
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
    if (!st.quotaUnread && !st.marksLocked) {
      const left = quota.left(st.quota, new Date(this.now));
      const most = Math.max(0, quota.FREE_PER_DAY - granted);
      if (left > most) this.fail(`${where}: ${left} free left but only ${most} should be`);
      if (!this.fuzzyDay.has(day) && left !== most) this.fail(`${where}: ${left} free left, expected ${most}`);
    }
    if (st.marksLocked) return;
    this.lockedTruth = null;
    for (const [id, k] of mockW.truth)
      if (mockExists(id) && this.kindOf(id) !== k) this.fail(`${where}: ${id} was ${k}, now ${this.kindOf(id) ?? 'unmarked'}`);
    for (const id of [...st.kept, ...st.tossed])
      if (mockExists(id) && !mockW.truth.has(id)) this.fail(`${where}: ${id} is marked ${this.kindOf(id)} but was never chosen`);
  }
  /** Once everything has landed and Photos has been asked again. */
  async checkSettled(where: string) {
    await this.settle();
    const st0 = this.state();
    if (st0.access === 'all' || st0.access === 'limited') {
      await this.s.reload();
      await this.settle();
    }
    this.check(where);
    const st = this.state();
    if (!st.marksLocked && !st.hiddenLocked && st.access === mockW.access && (st.access === 'all' || st.access === 'limited')) {
      const bin = new Set(this.s.binIds());
      for (const [id, k] of mockW.truth)
        if (k === 'toss' && mockVisible(id) && !bin.has(id)) this.fail(`${where}: tossed ${id} is not in the Bin`);
    }
    if (!st.marksLocked && !mockW.failWrites.size && !st.saveFailed) {
      const raw = mockW.files['marks.json'] ?? '{"kept":[],"tossed":[]}';
      // A damaged file nothing new was chosen over may stay as it is, once its bytes are kept aside.
      const aside = mockAside(raw);
      const disk = this.s.parseMarks(aside ? '{"kept":[],"tossed":[]}' : raw);
      if (!disk) this.fail(`${where}: marks.json unreadable after saving settled`);
      const a = JSON.stringify([[...disk.marks.kept].sort(), [...disk.marks.tossed].sort()]);
      const b = JSON.stringify([[...st.kept].sort(), [...st.tossed].sort()]);
      if (a !== b) this.fail(`${where}: disk ${a} != memory ${b}`);
      // Round 4: the file holds the count the screen shows; the keychain mirror is never behind it (Undo does not
      // lower the mirror, so it may be ahead).
      if (!st.quotaUnread && st.quota && st.quota.used > 0) {
        const fq = (JSON.parse(raw) as { quota?: unknown }).quota;
        if (JSON.stringify(fq) !== JSON.stringify(st.quota))
          this.fail(`${where}: file count ${JSON.stringify(fq)} != memory ${JSON.stringify(st.quota)}`);
        // Only while the keychain takes writes: a refused mirror write is logged and tried again later, by design.
        const k = quota.parse(mockW.files['secret:quota'] ?? null);
        if (!mockW.keychainWritesFail && !mockW.keychainLocked && (!k || k.day < st.quota.day || (k.day === st.quota.day && k.used < st.quota.used)))
          this.fail(`${where}: keychain ${mockW.files['secret:quota']} behind the file ${JSON.stringify(st.quota)}`);
      }
    }
  }

  // ---- the commands ----
  swipe() {
    const st = this.state();
    const free = [...st.byId.keys()].filter(id => !st.kept.has(id) && !st.tossedSet.has(id));
    const id = this.pick(free);
    if (!id) return 'swipe: nothing to sort';
    const kind: Kind = this.r() < 0.6 ? 'toss' : 'keep';
    const leftBefore = st.quotaUnread || st.marksLocked ? 0 : quota.left(st.quota, new Date(this.now));
    const res = this.s.decide(id, kind, this.paid);
    if (!this.paid && leftBefore === 0 && res !== false) this.fail(`swipe ${id} allowed with no free decisions left`);
    if (this.paid && res && res.charged) this.fail(`swipe ${id} charged while paid`);
    if (res && res.charged) this.ledger.set(res.charged, (this.ledger.get(res.charged) ?? 0) + 1);
    if (res) this.undo.push({ id, charged: res.charged, kind });
    this.sync(id);
    return `swipe ${kind} ${id} -> ${res === false ? 'refused' : `charged ${res.charged}`}`;
  }
  undoLast() {
    const u = this.undo.pop();
    if (!u) return 'undo: nothing';
    const ok = this.s.unmark(u.id, u.charged, u.kind);
    if (ok === 'deleting') {
      this.refused(`undo ${u.id}`, u.id);
      this.undo.push(u); // the screen keeps it in its history
      return `undo ${u.id} -> refused, deleting`;
    }
    if (ok && u.charged && u.charged === this.today) this.ledger.set(u.charged, (this.ledger.get(u.charged) ?? 0) - 1);
    this.sync(u.id);
    return `undo ${u.id} -> ${ok}`;
  }
  rescue() {
    const id = this.pick(this.s.binIds());
    if (!id) return 'rescue: bin empty';
    if (this.s.rescue(id) === 'deleting') {
      this.refused(`rescue ${id}`, id);
      return `rescue ${id} -> refused, deleting`;
    }
    this.sync(id);
    return `rescue ${id}`;
  }
  /** A refusal because Photos is deleting: only while a delete is out, and nothing about the photo changed. */
  refused(what: string, id: string | null) {
    if (!this.deletesOut) this.fail(`${what} refused as deleting with no delete out`);
    if (id && this.kindOf(id) !== 'toss') this.fail(`${what} refused as deleting but ${id} is ${this.kindOf(id) ?? 'unmarked'}`);
  }
  emptyBin() {
    this.deletesOut++;
    const g = mockW.gen;
    this.fire(
      this.s.emptyBin().finally(() => {
        if (g === mockW.gen) this.deletesOut--;
      }),
    );
    return `empty bin (${this.s.binIds().length})`;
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
        if (this.s.rescue(id) !== 'deleting') this.fail(`delete pending: rescue of ${id} was not refused`);
        const u = this.undo.find(x => x.id === id);
        if (u && this.s.unmark(u.id, u.charged, u.kind) !== 'deleting') this.fail(`delete pending: undo of ${id} was not refused`);
        if (this.kindOf(id) !== 'toss') this.fail(`delete pending: ${id} changed while Photos was deleting it`);
        tried.push(id);
      }
      if (this.s.startOver() !== 'deleting') this.fail('delete pending: Start over was not refused');
    }
    // Other changes meanwhile: a swipe, an Undo of something not sent, a scan.
    if (this.r() < 0.5) this.log.push(`  meanwhile ${this.swipe()}`);
    if (this.r() < 0.3) this.log.push(`  meanwhile ${this.scan()}`);
    release();
    await this.settle();
    for (const id of sent) this.sync(id);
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
    this.s.setHidden(list);
    return `scan [${list.map(i => i.id).join(',')}]`;
  }
  lateScan() {
    const o = this.oldScan;
    if (!o) return 'late scan: none begun';
    this.oldScan = null;
    // Half the time as the scanner's cached 'hot' list, which may never heal anything.
    const hot = this.r() < 0.5;
    this.s.setHidden(o.list, hot ? { access: null, epoch: -1, v: -1 } : o.from);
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
    const n = this.s.tossAgain(this.s.binIds().filter(id => held.has(id)));
    if (n === 'deleting') {
      this.refused('toss again', null);
      return 'toss again -> refused, deleting';
    }
    return `toss again (${n})`;
  }
  startOver() {
    if (this.s.startOver() === 'deleting') {
      this.refused('start over', null);
      return 'start over -> refused, deleting';
    }
    mockW.resetSinceLock = true; // an answer with no wait lands inside the call
    mockW.truth.clear();
    this.lockedTruth = null;
    this.undo = [];
    mockW.damaged = null;
    mockW.resetSinceLock = true;
    return 'start over';
  }
  failWrites() {
    const n = this.pick(['marks.json', 'hidden.json'])!;
    mockW.failWrites.add(n);
    return `writes of ${n} fail`;
  }
  async healWrites() {
    mockW.failWrites.clear();
    mockW.keychainWritesFail = false;
    this.fire(this.s.retrySave());
    return 'writes work again; Try again';
  }
  unlock() {
    if (!mockW.lockedReads.size && !mockW.keychainLocked) return 'unlock: nothing locked';
    mockW.lockedReads.clear();
    mockW.keychainLocked = false;
    this.app('active');
    return 'phone unlocked';
  }

  /** A restart after saving settled. `harm` says what is wrong with the files when it comes back. */
  async restart(harm: 'none' | 'damaged-marks' | 'damaged-quota' | 'locked' | 'backup-only') {
    mockW.failWrites.clear();
    mockW.lockedReads.clear();
    mockW.keychainLocked = false;
    mockW.keychainWritesFail = false;
    this.lockedTruth = null;
    this.fire(this.s.retrySave());
    await this.settle();
    this.app('background');
    await this.settle();
    await this.checkSettled('before restart');
    this.undo = [];
    this.oldScan = null;
    if (harm === 'damaged-marks' && mockW.files['marks.json']) {
      const raw = mockW.files['marks.json'];
      mockW.files['marks.json'] = raw.slice(0, Math.max(1, Math.floor(raw.length / 2)));
      mockW.damaged = mockW.files['marks.json'];
      mockW.truth.clear();
      // The count then comes from the keychain mirror, which an Undo never lowered: never more generous, maybe less.
      this.fuzzyDay.add(this.today);
    }
    // iOS cannot see the main file, or a repair failed halfway: only the older copy is read (round 5 of 2026-11-25). Its
    // Keeps stand, its Tosses are held, and today counts as used up.
    if (harm === 'backup-only' && mockW.files['marks.json'] !== undefined) {
      mockW.files['marks.json.old'] = mockW.files['marks.json'];
      delete mockW.files['marks.json'];
      this.fuzzyDay.add(this.today);
    }
    let keychainOnly = false;
    if (harm === 'damaged-quota') {
      const raw = mockW.files['marks.json'];
      let o: { quota?: unknown } | null = null;
      try {
        o = raw ? (JSON.parse(raw) as { quota?: unknown }) : null;
      } catch {
        o = null; // still damaged from an earlier restart: only the keychain can be damaged now
      }
      keychainOnly = !!o?.quota && this.r() < 0.5;
      if (o?.quota && !keychainOnly) {
        // The count inside the one source of truth is damaged (and the keychain too, half the time).
        mockW.files['marks.json'] = JSON.stringify({ ...o, quota: { day: 7 } });
        if (this.r() < 0.5) mockW.files['secret:quota'] = '{"day":';
      } else mockW.files['secret:quota'] = '{"day":';
      if (!keychainOnly) {
        this.ledger.set(this.today, quota.FREE_PER_DAY);
        this.fuzzyDay.add(this.today);
      }
    }
    if (harm === 'locked') {
      mockW.lockedReads.add('marks.json');
      mockW.resetSinceLock = false;
      if (this.r() < 0.5) mockW.lockedReads.add('hidden.json');
      if (this.r() < 0.5) mockW.keychainLocked = true;
      this.lockedTruth = new Map(mockW.truth);
    }
    await this.boot();
    if (harm === 'damaged-quota') {
      const left = this.s.freeLeft(new Date(this.now));
      // Round 4: a damaged keychain no longer matters while the file holds the count (the old "damaged keychain
      // means used up" is impossible in this design: the file wins), so the count stays exact.
      // A day already fuzzy (an earlier damaged file took its count from the keychain peak) may give fewer, never more.
      const want = keychainOnly ? Math.max(0, quota.FREE_PER_DAY - (this.ledger.get(this.today) ?? 0)) : 0;
      if (left > want || (left !== want && !this.fuzzyDay.has(this.today))) this.fail(`a damaged ${keychainOnly ? 'keychain' : 'daily count'} gave ${left} free decisions, expected ${want}`);
    }
    if (harm === 'locked' && !this.state().marksLocked) this.fail('a marks file that could not be read did not lock saving');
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
    else if (r < 0.88) what = await this.restart('none');
    else if (r < 0.9) what = await this.restart('damaged-marks');
    else if (r < 0.915) what = await this.restart('damaged-quota');
    else if (r < 0.94) what = await this.restart('locked');
    else if (r < 0.952) what = await this.deletePending();
    else if (r < 0.96) what = this.lateScan();
    else if (r < 0.965) what = this.keychainRejects();
    else if (r < 0.975) what = await this.restart('backup-only');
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
    damaged: null,
    violations: [],
    sent: [],
    app: [],
    libCbs: [],
  });
  mockW.lockedReads.clear();
  mockW.failWrites.clear();
  mockW.keychainLocked = false;
  mockW.keychainWritesFail = false;
  mockW.deleteGate = null;
  mockW.truth.clear();
  return r;
}

const SEEDS = Number(process.env.KT_SEEDS ?? 40);
const STEPS = Number(process.env.KT_STEPS ?? 70);

describe('the save layer under random interleavings', () => {
  beforeAll(() => {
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
    await run.boot();
    // The scanner finds the burst frames once at the start.
    run.scan();
    await run.settle();
    for (let i = 0; i < STEPS; i++) await run.step();
    await run.restart('none');
    await run.checkSettled('end');
  }, 60_000);
});
