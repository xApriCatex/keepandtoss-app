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
      if (mockF.failWrites.has(`remove:${n}`)) throw new Error('file busy');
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
function fakeClock() {
  jest.useFakeTimers({doNotFake:['nextTick','setImmediate','clearImmediate','queueMicrotask','hrtime','performance']});
  jest.setSystemTime(T0);
}
it('a retry of a slow successful write leaves a warning with nothing owed', async () => {
  fakeClock(); await boot();
  hold('write:marks.json'); keep('A'); await settle();
  jest.advanceTimersByTime(3100); expect(st().saveFailed).toBe(true);
  const retry = s.retrySave(); await land('write:marks.json'); await retry;
  expect(disk().kept).toEqual(['A']);
  expect(st().saveFailed).toBe(true);
  await s.retrySave(); app('background'); app('active'); await settle();
  expect(st().saveFailed).toBe(true);
});
it('the refunded decision stays undone but an interrupted keychain refund costs an allowance', async () => {
  await boot(); const r = s.decide('A','keep',false); await settle();
  expect(s.freeLeft()).toBe(99);
  hold('writeSecret'); if (!r) throw Error(); expect(s.unmark('A',r.charged,'keep',r.v)).toBe(true);
  await settle(); expect(s.freeLeft()).toBe(100);
  expect(JSON.parse(mockF.files['marks.json']).quota.used).toBe(0);
  await restart(); expect(st().kept.has('A')).toBe(false); expect(s.freeLeft()).toBe(99);
});
it('a newer sighting of a skipped frame is erased by the older post-delete proof',async () => {
  mockF.frames.add('F'); await boot(); s.setHidden(frames()); toss('F'); await settle();
  hold('deleteItems'); const del=s.emptyBin(s.binIds()); await settle();
  mockF.frames.delete('F'); hold('check'); await land('deleteItems');
  expect(mockF.waiting.some(x=>x.name==='check')).toBe(true);
  hold('checkAccess'); await land('check');
  expect(mockF.waiting.some(x=>x.name==='checkAccess')).toBe(true);
  mockF.frames.add('F'); s.setHidden(frames(),s.scanStart()); expect(s.binIds()).toContain('F');
  await land('checkAccess'); expect(await del).toBe(0);
  libChanged(); await settle(); s.setHidden(frames()); await settle(); await restart();
  expect(mockF.frames.has('F')).toBe(true); expect(st().tossedSet.has('F')).toBe(false);
});
it('while a clean count is inaccessible, an ordinary paid save drops its embedded copy', async () => {
  mockF.files['marks.json']=JSON.stringify({kept:['A'],tossed:[],quota:{day:'2026-11-25',used:12}});
  mockF.keychainLocked=true; await boot(); expect(st().quotaUnread).toBe(true);
  keep('B'); await settle(); expect(disk().kept.sort()).toEqual(['A','B']);
  expect(JSON.parse(mockF.files['marks.json']).quota).toBeUndefined();
});
it('the three-second timer misses a backlog of individually short writes',async ()=>{
  fakeClock(); await boot();
  hold('write:marks.json','writeSecret'); s.decide('A','keep',false); toss('B'); keep('C'); await settle();
  jest.advanceTimersByTime(2900); await land('write:marks.json');
  jest.advanceTimersByTime(2900); expect(s.saveBlocked(st())).toBe(false);
  expect(st().kept.has('C')).toBe(true); expect(st().tossedSet.has('B')).toBe(true);
  await restart(); expect(st().kept.has('C')).toBe(false); expect(st().tossedSet.has('B')).toBe(false);
});
let mockScanStatus='done';
let mockScanSnap:any={scored:[],pairs:[],report:{limited:true}};
jest.mock('../../../modules/smart-clear',()=>({SmartClear:{
  scan:async()=>mockScanStatus,load:async()=>mockScanSnap,addListener:()=>({remove(){}})
}}));
it('a full-access scan that exits before metadata adopts the previous limited snapshot',async()=>{
  const f1='ph://F1',f2='ph://F2';
  mockF.frames=new Set([f1,f2]); mockF.files['hidden.json']=JSON.stringify(frames());
  mockF.files['marks.json']=JSON.stringify({kept:[],tossed:[f2]});
  mockF.access='limited'; mockF.shared=new Set([f1]); mockF.lockedReads.add('hidden.json');
  await boot(); expect(st().hiddenLocked).toBe(true);
  jest.doMock('../store',()=>s);
  const scan=require('../smartclear/scanner');
  mockScanStatus='done'; mockScanSnap={scored:[{id:'F1',hidden:true,video:false,time:T0}],pairs:[],report:{limited:true}};
  await scan.scan(); await settle(); expect(st().hiddenLocked).toBe(true);
  mockF.access='all'; app('background'); app('active'); await settle(); expect(st().access).toBe('all');
  mockScanStatus='hot'; expect(await scan.scan()).toBe('hot'); await settle();
  expect(st().hiddenLocked).toBe(false);
  expect(JSON.parse(mockF.files['hidden.json']).map((f:Item)=>f.id)).toEqual([f1]);
  jest.dontMock('../store'); mockF.lockedReads.clear(); await restart();
  expect(st().tossedSet.has(f2)).toBe(true); expect(s.binIds()).not.toContain(f2);
});
it('a normal photo restored and seen before the last permission reply loses its mark across restart',async()=>{
  await boot(); keep('A'); await settle();
  mockF.items.delete('A'); hold('check'); const completion=s.reload(); await settle();
  expect(mockF.waiting.some(x=>x.name==='check')).toBe(true);
  hold('checkAccess'); await land('check'); expect(mockF.waiting.some(x=>x.name==='checkAccess')).toBe(true);
  mockF.items.add('A'); await land('checkAccess'); await completion;
  libChanged(); await settle(); await restart(); expect(st().byId.has('A')).toBe(true);
  expect(st().kept.has('A')).toBe(false);
});
it('damaged-save copy holds startup beyond the write warning threshold',async()=>{
  fakeClock(); mockF.files['marks.json']='cut'; mockF.gen++;
  jest.isolateModules(()=>{s=require('../store')});
  hold('write:marks.unreadable.json'); const ready=s.init(); await settle();
  expect(mockF.waiting.some(x=>x.name==='write:marks.unreadable.json')).toBe(true);
  jest.advanceTimersByTime(10000);
  expect(st().ready).toBe(false); expect(s.saveBlocked(st())).toBe(false);
  const retry=s.retrySave(); await retry;
  expect(st().ready).toBe(false); expect(mockF.app.length).toBe(0);
  await land('write:marks.unreadable.json'); await ready; expect(st().ready).toBe(true);
});
it('Start over forgets its cleanup debt when both the note and removal fail',async()=>{
  mockF.files['marks.json']='cut'; await boot();
  expect(mockF.files['marks.unreadable.json']).toBe('cut');
  mockF.failWrites.add('marks.forget-owed'); mockF.failWrites.add('remove:marks.unreadable.json');
  s.startOver(); await settle(); expect(s.saveBlocked(st())).toBe(false);
  mockF.failWrites.clear(); await s.retrySave(); await restart();
  expect(mockF.files['marks.unreadable.json']).toBe('cut');
  expect(mockF.files['marks.forget-owed']).toBeUndefined();
});
it('a late durable baseline swallows one newer charge in ordinary reconciliation',async()=>{
  mockF.files['secret:quota']=JSON.stringify({day:'2026-11-25',used:12});
  mockF.files['marks.json']=JSON.stringify({kept:['A'],tossed:[],quota:{day:'2026-11-25',used:13}});
  mockF.lockedReads.add('marks.json'); await boot();
  const receipt=s.decide('B','keep',false); expect(receipt).toMatchObject({charged:'2026-11-25'});
  mockF.lockedReads.clear(); await s.retrySave(); await settle(); await restart();
  expect(disk().kept.sort()).toEqual(['A','B']);
  expect(st().quota?.used).toBe(13);
});
it('a damaged file count is accepted as an old file with no count',async()=>{
  mockF.files['marks.json']=JSON.stringify({kept:['A'],tossed:[],quota:{day:'2026-11-25',used:12,past:{'2026-11-24':'bad'}}});
  await boot(); expect(st().kept.has('A')).toBe(true); expect(s.saveBlocked(st())).toBe(false);
  expect(s.freeLeft()).toBe(100);
});
