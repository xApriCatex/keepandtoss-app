/// <reference types="jest" />
// The join between the two things on the phone that name photos: the photo list (expo-media-library, ids like
// "ph://<library id>") and the scanner (bare library ids). The web preview fakes both with one set of names, so
// only this test shows them meeting. A scan must land on the photo list's own ids, or its piles are thrown away as
// "photos gone from the phone" (builds 13 to 16 did exactly that: only burst spares showed, and with no pictures).
import type { Item } from '../sessions';

const mockItems: Item[] = Array.from({ length: 260 }, (_, i) => {
  const video = i % 13 === 5;
  return {
    id: `ph://${String(i).padStart(8, '0')}-AAAA-BBBB-CCCC-000000000000/L0/001`,
    time: new Date(2026, 9, 28).getTime() - Math.floor(i * 0.45) * 86_400_000 - (i % 7) * 3_600_000,
    video,
    duration: video ? 8 + ((i * 37) % 300) : null,
    screenshot: !video && i % 9 === 2,
  };
});
const mockFiles: Record<string, string> = {};
jest.mock('../library', () => ({
  checkAccess: async () => 'all',
  askAccess: async () => 'all',
  loadItems: async () => mockItems,
  deleteItems: async () => 'deleted',
  onLibraryChange: () => () => {},
}));
jest.mock('../storage', () => ({
  readText: async (n: string) => mockFiles[n] ?? null,
  writeText: async (n: string, t: string) => {
    mockFiles[n] = t;
  },
  readSecret: async () => null,
  writeSecret: async () => {},
}));
const mockNative = {
  snapshot: {} as Record<string, unknown>,
  scan: async () => 'done',
  cancel: async () => {},
  load: async () => mockNative.snapshot,
  addListener: () => ({ remove: () => {} }),
};
// A getter, not `{ SmartClear: mockNative }`: jest runs this factory before `mockNative` is set, so a plain value was
// undefined and this test quietly ran the web demo scan instead of the phone's (found by the blind-spot run, 2026-11-15).
jest.mock('../../../modules/smart-clear', () => ({
  get SmartClear() {
    return mockNative;
  },
}));
jest.mock('react-native', () => ({
  Platform: { OS: 'ios' },
  AppState: { currentState: 'active', addEventListener: () => ({ remove: () => {} }) },
}));

/* eslint-disable import/first -- the mocks above must be registered first */
import * as store from '../store';
import * as scanner from '../smartclear/scanner';
import { demoSnapshot } from '../smartclear/demo';
import { buildPiles } from '../smartclear/piles';
import { settle } from './saved-db';

/** The phone's scanner knows nothing of "ph://": it reports PHAsset.localIdentifier as it is. */
const bare = (id: string) => id.replace(/^ph:\/\//, '');

it('a scan from the phone lands on the photo list’s ids: every pile shows, and every photo in it is one the app holds', async () => {
  await store.init();
  const snap = demoSnapshot(mockItems);
  mockNative.snapshot = {
    ...snap,
    scored: (snap.scored as Record<string, unknown>[]).map(o => ({ ...o, id: bare(o.id as string) })),
    pairs: (snap.pairs as [string, string, number][]).map(([a, b, d]) => [bare(a), bare(b), d]),
  };
  expect((mockNative.snapshot.scored as { id: string }[]).every(o => !o.id.startsWith('ph://'))).toBe(true);

  let nativeScans = 0;
  mockNative.scan = async () => (nativeScans++, 'done');
  expect(await scanner.scan()).toBe('done');
  expect(nativeScans).toBe(1);
  // The burst frames show once they are saved (one transaction after the piles).
  await settle();
  const s = scanner.getScan();
  const st = store.getState();

  // What the Smart Clear screens do (useResults): photos the app does not hold are left out.
  const here = s.scored.filter(x => st.byId.has(x.id));
  expect(here.length).toBe(s.scored.length);
  expect(here.length).toBeGreaterThan(mockItems.length);

  const r = buildPiles(here, s.pairs, { kept: new Set(), tossed: new Set() });
  expect(r.piles.map(p => p.kind).sort()).toEqual(
    ['bigVideos', 'blurry', 'bursts', 'copies', 'dark', 'recordings', 'screenshots', 'similar'],
  );
  for (const p of r.piles) {
    for (const id of p.ids) expect(st.byId.has(id)).toBe(true);
    for (const g of p.groups) for (const id of [...g.ids, ...g.keepers]) expect(st.byId.has(id)).toBe(true);
  }

  // Listed photos are matched to the list, not doubled as hidden frames; only burst spares are hidden.
  const listed = new Set(mockItems.map(i => i.id));
  expect([...st.hidden.keys()].some(id => listed.has(id))).toBe(false);
  expect(st.hidden.size).toBe(s.scored.filter(x => x.hidden).length);
  expect([...st.hidden.keys()].every(id => id.startsWith('ph://'))).toBe(true);
  // Every pair joins two photos the scan reported.
  const ids = new Set(s.scored.map(x => x.id));
  expect(s.pairs.every(([a, b]) => ids.has(a) && ids.has(b))).toBe(true);
});
