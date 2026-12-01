/// <reference types="jest" />
// The store against a fake photo library: the daily cap, undo, the bin, and a refused delete.
import type { Item } from '../sessions';

const mockItems: Item[] = Array.from({ length: 120 }, (_, i) => ({
  id: `p${i}`,
  time: new Date(2026, 9, 1 + (i % 28), 12).getTime(),
  video: false,
  duration: null,
  screenshot: false,
}));
const mockLib = {
  allow: true,
  deleted: [] as string[],
  diskFull: false,
};
const mockFiles: Record<string, string> = {};

jest.mock('../library', () => ({
  checkAccess: async () => 'all',
  askAccess: async () => 'all',
  loadItems: async () => mockItems.filter(i => !mockLib.deleted.includes(i.id)),
  deleteItems: async (ids: string[]) => {
    if (!mockLib.allow) return 'cancelled';
    mockLib.deleted.push(...ids);
    return 'deleted';
  },
  onLibraryChange: () => () => {},
}));
jest.mock('../storage', () => ({
  readText: async (n: string) => mockFiles[n] ?? null,
  writeText: async (n: string, t: string) => {
    if (mockLib.diskFull) throw new Error('disk full');
    mockFiles[n] = t;
  },
  removeText: async (n: string) => {
    delete mockFiles[n];
  },
  readSecret: async (k: string) => mockFiles[`secret:${k}`] ?? null,
  writeSecret: async (k: string, v: string) => {
    mockFiles[`secret:${k}`] = v;
  },
}));

/* eslint-disable import/first -- the mocks above must be registered before the store loads */
import * as store from '../store';
import { FREE_PER_DAY, dayOf } from '../quota';

// Rule 43t: one swipe is checked and charged against one reading of the clock. A clock that moves on by a
// millisecond at every reading, starting a millisecond before midnight, must not check yesterday and charge today.
const RealDate = Date;
function steppingClock(start: number, run: () => void) {
  let t = start;
  class Stepping extends RealDate {
    constructor(...a: ConstructorParameters<typeof Date>) {
      if (a.length) super(...a);
      else super(t++);
    }
    static now() {
      return t;
    }
  }
  global.Date = Stepping as DateConstructor;
  try {
    run();
  } finally {
    global.Date = RealDate;
  }
}

beforeAll(async () => {
  await store.init();
});

it('charges the last free swipe to the day it was checked against, even across midnight (43t)', async () => {
  const day1 = dayOf(new Date());
  for (let i = 0; i < FREE_PER_DAY - 1; i++) expect(await store.decide(`p${i}`, 'keep', false)).toBeTruthy();
  const now = new Date();
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getTime();
  let p: ReturnType<typeof store.decide> = Promise.resolve(false);
  // The swipe is checked and charged when it is made (the clock read then); it shows once it is saved.
  steppingClock(midnight - 1, () => {
    p = store.decide('p110', 'toss', false);
  });
  const r = await p;
  expect(r).toMatchObject({ charged: day1 });
  expect(store.getState().quota).toEqual({ day: day1, used: FREE_PER_DAY });
});

it('names only what Photos really deleted (43s)', async () => {
  const { deletedLabel } = jest.requireActual('../sessions') as typeof import('../sessions');
  expect(deletedLabel(5, 5, '5 photos')).toBe('5 photos');
  expect(deletedLabel(3, 5, '5 photos')).toBe('3 of 5 items');
  expect(deletedLabel(1234, 2000, '2,000 photos')).toBe('1,234 of 2,000 items');
});
