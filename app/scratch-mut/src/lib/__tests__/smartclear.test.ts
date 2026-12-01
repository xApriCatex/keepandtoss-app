/// <reference types="jest" />
// Smart Clear's pure logic: grouping, the best pick, safety rules and sizes.
import { aboutBytes, estimate } from '../smartclear/size';
import { best, buildPiles, completeLinkage, hashBits, keepersOf } from '../smartclear/piles';
import type { Pair, Scored } from '../smartclear/types';

const MIN = 60_000;
const DAY = 86_400_000;
const T0 = new Date(2026, 5, 1, 12).getTime();
const none = { kept: new Set<string>(), tossed: new Set<string>() };
const H = '0123456789abcdef';

function shot(id: string, over: Partial<Scored> = {}): Scored {
  return {
    id,
    time: T0,
    w: 4032,
    h: 3024,
    video: false,
    duration: 0,
    fav: false,
    edited: false,
    screenshot: false,
    screenRec: false,
    depth: false,
    live: false,
    slomo: false,
    cloud: false,
    sharp: 200,
    luma: 0.5,
    peak: 0.9,
    hash: 'ffffffffffffffff',
    ...over,
  };
}
const k = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);
const pile = (r: ReturnType<typeof buildPiles>, kind: string) => r.piles.find(p => p.kind === kind);

describe('hashBits', () => {
  it('counts differing bits', () => {
    expect(hashBits('0000000000000000', '0000000000000000')).toBe(0);
    expect(hashBits('0000000000000000', '0000000000000003')).toBe(2);
    expect(hashBits('0000000000000000', 'ffffffffffffffff')).toBe(64);
  });
  it('treats a missing or bad hash as no match', () => {
    expect(hashBits(undefined, H)).toBe(Infinity);
    expect(hashBits('xyz', H)).toBe(Infinity);
    expect(hashBits('zzzzzzzzzzzzzzzz', H)).toBe(Infinity);
  });
});

describe('completeLinkage', () => {
  it('never chains A~B~C~D into one set', () => {
    const d = new Map([
      [k('a', 'b'), 0.1],
      [k('b', 'c'), 0.1],
      [k('c', 'd'), 0.1],
      [k('a', 'c'), 0.25],
    ]);
    for (const s of completeLinkage(['a', 'b', 'c', 'd'], d, 0.3, 30)) expect(s.includes('a') && s.includes('d')).toBe(false);
  });
  it('joins a set whose every pair matches', () => {
    const d = new Map([
      [k('a', 'b'), 0.1],
      [k('b', 'c'), 0.1],
      [k('a', 'c'), 0.2],
    ]);
    expect(completeLinkage(['a', 'b', 'c'], d, 0.3, 30).map(s => s.sort())).toEqual([['a', 'b', 'c']]);
  });
  it('stops a set at the cap', () => {
    const ids = Array.from({ length: 40 }, (_, i) => `x${String(i).padStart(2, '0')}`);
    const d = new Map<string, number>();
    for (const a of ids) for (const b of ids) if (a < b) d.set(k(a, b), 0.1);
    expect(Math.max(...completeLinkage(ids, d, 0.3, 30).map(s => s.length))).toBeLessThanOrEqual(30);
  });
  it('ignores pairs over the cut-off', () => {
    expect(completeLinkage(['a', 'b'], new Map([[k('a', 'b'), 0.31]]), 0.3, 30)).toEqual([]);
  });
  it('reads only "lower|higher" keys, as before the rewrite (a reversed key is not a match)', () => {
    expect(completeLinkage(['a', 'b'], new Map([['b|a', 0.1]]), 0.3, 30)).toEqual([]);
    expect(completeLinkage(['a', 'b'], new Map([['a|b', 0.1]]), 0.3, 30)).toEqual([['a', 'b']]);
  });
});

describe('best and keepers', () => {
  it('picks the sharpest when that is all there is', () => {
    expect(best([shot('a', { sharp: 50 }), shot('b', { sharp: 400 }), shot('c', { sharp: 100 })])).toEqual({ id: 'b', reason: 'sharpest' });
  });
  it('lets Apple aesthetics outweigh a small sharpness gain', () => {
    expect(best([shot('a', { sharp: 210, aes: -0.5 }), shot('b', { sharp: 200, aes: 0.6 })]).id).toBe('b');
  });
  it('says "best faces" when the face score decides', () => {
    expect(best([shot('a', { face: 0.2 }), shot('b', { face: 0.9 })])).toEqual({ id: 'b', reason: 'faces' });
  });
  it('falls back to the newest when nothing differs', () => {
    expect(best([shot('a'), shot('b', { time: T0 + MIN })])).toEqual({ id: 'b', reason: 'newest' });
  });
  it('is the same whatever order the photos come in', () => {
    const m = [shot('a', { sharp: 90 }), shot('b', { sharp: 90 }), shot('c', { sharp: 10 })];
    expect(best(m).id).toBe(best([...m].reverse()).id);
  });
  it('keeps every protected photo: picked frame, favourite, edited, kept', () => {
    const m = [shot('a', { burstPick: true }), shot('b', { fav: true }), shot('c', { edited: true }), shot('d'), shot('e', { sharp: 999 })];
    const r = keepersOf(m, new Set(['d']));
    expect(r.keepers.sort()).toEqual(['a', 'b', 'c', 'd']);
    expect(r.reason).toBe('picked');
  });
});

describe('buildPiles', () => {
  it('groups similar shots in one session and bins all but the best', () => {
    const s = [shot('a', { sharp: 50 }), shot('b', { sharp: 300, time: T0 + MIN }), shot('c', { sharp: 80, time: T0 + 2 * MIN })];
    const pairs: Pair[] = [
      ['a', 'b', 0.2],
      ['b', 'c', 0.2],
      ['a', 'c', 0.25],
    ];
    const r = buildPiles(s, pairs, none);
    const g = pile(r, 'similar')!.groups[0];
    expect(g.keepers).toEqual(['b']);
    expect(g.bin.sort()).toEqual(['a', 'c']);
    expect(g.reason).toBe('sharpest');
    expect(g.bytes).toBe(estimate(s[0]) + estimate(s[2]));
    expect(r.count).toBe(2);
  });
  it('never calls shots more than 10 minutes apart similar', () => {
    expect(pile(buildPiles([shot('a'), shot('b', { time: T0 + 11 * MIN })], [['a', 'b', 0.1]], none), 'similar')).toBeUndefined();
  });
  it('finds likely copies any date apart, only when hash and distance agree', () => {
    const s = [shot('a', { hash: H }), shot('b', { hash: H, time: T0 + 400 * DAY }), shot('c', { hash: H, time: T0 + 800 * DAY })];
    const pairs: Pair[] = [
      ['a', 'b', 0.01],
      ['a', 'c', 0.2],
      ['b', 'c', 0.2],
    ];
    const r = buildPiles(s, pairs, none);
    expect(pile(r, 'copies')!.groups.map(g => g.ids.sort())).toEqual([['a', 'b']]);
    expect(pile(r, 'similar')).toBeUndefined();
  });
  it('does not call a copy when the hash differs', () => {
    const s = [shot('a', { hash: H }), shot('b', { hash: 'fedcba9876543210', time: T0 + DAY })];
    expect(pile(buildPiles(s, [['a', 'b', 0.01]], none), 'copies')).toBeUndefined();
  });
  it('cuts a burst to the picked frame', () => {
    const s = [shot('a', { burst: 'B' }), shot('b', { burst: 'B', burstPick: true }), shot('c', { burst: 'B' })];
    const g = pile(buildPiles(s, [], none), 'bursts')!.groups[0];
    expect(g.keepers).toEqual(['b']);
    expect(g.reason).toBe('picked');
    expect(g.bin.sort()).toEqual(['a', 'c']);
  });
  it('puts each photo in one set only: copies before bursts before similar', () => {
    const s = [shot('a', { hash: H, burst: 'B' }), shot('b', { hash: H, burst: 'B', time: T0 + 1000 }), shot('c', { burst: 'B', time: T0 + 2000 })];
    const pairs: Pair[] = [
      ['a', 'b', 0.01],
      ['a', 'c', 0.1],
      ['b', 'c', 0.1],
    ];
    const r = buildPiles(s, pairs, none);
    const seen = r.piles.flatMap(p => p.groups.flatMap(g => g.ids));
    expect(new Set(seen).size).toBe(seen.length);
    expect(pile(r, 'copies')!.groups[0].ids.sort()).toEqual(['a', 'b']);
    expect(pile(r, 'bursts')).toBeUndefined(); // only c is left of the burst
  });
  it('never offers a favourite or a kept photo for the bin, in any pile', () => {
    const s = [
      shot('a', { fav: true, sharp: 1 }),
      shot('b', { sharp: 1 }),
      shot('c', { fav: true, luma: 0.01, peak: 0.1 }),
      shot('d', { screenshot: true, fav: true }),
      shot('e', { screenshot: true }),
      shot('f', { time: T0 + 5 * MIN }),
      shot('g', { time: T0 + 6 * MIN, sharp: 900 }),
    ];
    const r = buildPiles(s, [['f', 'g', 0.1]], { kept: new Set(['b', 'g', 'e']), tossed: new Set() });
    const offered = new Set(r.piles.flatMap(p => p.ids));
    for (const id of ['a', 'b', 'c', 'd', 'e', 'g']) expect(offered.has(id)).toBe(false);
    expect(pile(r, 'similar')!.groups[0].keepers).toEqual(['g']);
    expect(offered.has('f')).toBe(true);
  });
  it('never offers an edited photo or a picked burst frame in a swipe pile', () => {
    const s = [
      shot('a', { edited: true, luma: 0.01, peak: 0.1 }),
      shot('b', { burstPick: true, burst: 'X', luma: 0.01, peak: 0.1 }),
      shot('c', { edited: true, sharp: 1 }),
      shot('d', { luma: 0.01, peak: 0.1 }),
    ];
    const offered = new Set(buildPiles(s, [], none).piles.flatMap(p => p.ids));
    expect([...offered]).toEqual(['d']);
  });
  it('never pre-ticks a photo whose edit status is not read yet', () => {
    const s = [shot('a', { burst: 'B', burstPick: true }), shot('b', { burst: 'B', edited: undefined }), shot('c', { burst: 'B' })];
    const g = pile(buildPiles(s, [], none), 'bursts')!.groups[0];
    expect(g.bin).toEqual(['c']);
    expect(pile(buildPiles(s.slice(0, 2), [], none), 'bursts')).toBeUndefined();
  });
  it('never offers a photo or video with an unread edit status in any swipe pile', () => {
    const s = [
      shot('a', { edited: undefined, luma: 0.01, peak: 0.1 }),
      shot('b', { edited: undefined, sharp: 1 }),
      shot('c', { edited: undefined, screenshot: true }),
      shot('d', { edited: undefined, video: true, screenRec: true, duration: 60 }),
      shot('e', { edited: undefined, video: true, duration: 3600, w: 3840, h: 2160 }),
      shot('f', { edited: true, video: true, duration: 3600, w: 3840, h: 2160 }),
      shot('g', { screenshot: true }),
    ];
    expect(buildPiles(s, [], none).piles.flatMap(p => p.ids)).toEqual(['g']);
  });
  it('gives each keeper its own reason', () => {
    const s = [shot('a', { burst: 'B', burstPick: true }), shot('b', { burst: 'B', edited: true }), shot('c', { burst: 'B' })];
    const g = pile(buildPiles(s, [], none), 'bursts')!.groups[0];
    expect(g.why).toEqual({ a: 'picked', b: 'edited' });
  });
  it('leaves out photos already in the bin, and sets with nothing left to bin', () => {
    expect(buildPiles([shot('a'), shot('b', { time: T0 + MIN })], [['a', 'b', 0.1]], { kept: new Set(), tossed: new Set(['a']) }).piles).toEqual([]);
    expect(buildPiles([shot('a', { fav: true }), shot('b', { fav: true })], [['a', 'b', 0.1]], none).piles).toEqual([]);
  });
  it('blurry skips Portrait mode, screenshots and photos Apple rates well', () => {
    const s = [
      shot('a', { sharp: 3 }),
      shot('b', { sharp: 3, depth: true }),
      shot('c', { sharp: 3, screenshot: true }),
      shot('d', { sharp: 3, aes: 0.4 }),
      shot('e', { sharp: 30 }),
    ];
    expect(pile(buildPiles(s, [], none), 'blurry')!.ids).toEqual(['a']);
  });
  it('dark needs both a dark average and no bright spots', () => {
    const s = [shot('a', { luma: 0.02, peak: 0.1 }), shot('b', { luma: 0.02, peak: 0.8 }), shot('c', { luma: 0.2, peak: 0.1 })];
    expect(pile(buildPiles(s, [], none), 'dark')!.ids).toEqual(['a']);
  });
  it('a photo in a set is not also in a swipe pile, and totals count each photo once', () => {
    const s = [shot('a', { sharp: 2 }), shot('b', { sharp: 2, time: T0 + MIN }), shot('c', { sharp: 2, luma: 0.01, peak: 0.1, time: T0 + 99 * MIN })];
    const r = buildPiles(s, [['a', 'b', 0.1]], none);
    const ids = r.piles.flatMap(p => p.ids);
    expect(new Set(ids).size).toBe(ids.length);
    expect(r.count).toBe(ids.length);
    expect(pile(r, 'dark')!.ids).toEqual(['c']);
    expect(pile(r, 'blurry')).toBeUndefined();
  });
  it('sorts videos into recordings and big videos, never into photo piles', () => {
    const vid = { video: true, w: 1920, h: 1080, sharp: undefined, luma: undefined, peak: undefined, hash: undefined };
    const s = [shot('rec', { ...vid, screenRec: true, duration: 60 }), shot('big', { ...vid, duration: 600 }), shot('small', { ...vid, duration: 5 })];
    const r = buildPiles(s, [['big', 'small', 0.01]], none);
    expect(pile(r, 'recordings')!.ids).toEqual(['rec']);
    expect(pile(r, 'bigVideos')!.ids).toEqual(['big']);
    expect(pile(r, 'similar')).toBeUndefined();
    expect(pile(r, 'copies')).toBeUndefined();
  });
  it('counts iCloud-only photos as not checked, and never groups them', () => {
    const s = [shot('a', { cloud: true, hash: undefined }), shot('b'), shot('c', { hash: undefined })];
    const r = buildPiles(s, [['a', 'b', 0.01]], none);
    expect(r.cloud).toBe(1);
    expect(r.checkable).toBe(2);
    expect(r.checked).toBe(1);
    expect(r.piles).toEqual([]);
  });
  it('ranks piles by room and keeps set keys stable', () => {
    const r = buildPiles([shot('s1', { screenshot: true }), shot('v', { video: true, duration: 900, w: 3840, h: 2160 })], [], none);
    expect(r.piles.map(p => p.kind)).toEqual(['bigVideos', 'screenshots']);
    const g1 = buildPiles([shot('a'), shot('b', { time: T0 + 1 })], [['a', 'b', 0.1]], none);
    const g2 = buildPiles([shot('b', { time: T0 + 1 }), shot('a')], [['b', 'a', 0.1]], none);
    expect(g1.piles[0].groups[0].key).toBe(g2.piles[0].groups[0].key);
  });
});

describe('sizes', () => {
  it('estimates a 12 MP photo near 2.4 MB and a Live Photo bigger', () => {
    const p = estimate(shot('a'));
    expect(p / 1024 / 1024).toBeGreaterThan(2);
    expect(p / 1024 / 1024).toBeLessThan(3);
    expect(estimate(shot('a', { live: true }))).toBeGreaterThan(p);
  });
  it('never says more than it knows', () => {
    expect(aboutBytes(3.3 * 1024 * 1024)).toBe('about 3 MB');
    expect(aboutBytes(823 * 1024 * 1024)).toBe('about 820 MB');
    expect(aboutBytes(1.44 * 1024 ** 3)).toBe('about 1.4 GB');
    expect(aboutBytes(12.6 * 1024 ** 3)).toBe('about 13 GB');
    expect(aboutBytes(10)).toBe('about 1 MB');
  });
});
