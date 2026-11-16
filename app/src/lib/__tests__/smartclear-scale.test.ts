/// <reference types="jest" />
// B9 (scale): Smart Clear's piles are rebuilt after every keep or toss (results.ts), so on a big library the
// rebuild must stay quick. 50,000 photos and videos, with the pairs built the way SmartClearModule.swift builds them:
// stills only, neighbours in time within one shooting session, then likely copies anywhere in the library (hashes
// within 2 bits and distance at or under COPY), distances rounded to 4 places, cut off at the pair budget. Some
// sessions are bursts where every photo matches every other, so sets fill up to the 30-photo cap.
import { buildPiles } from '../smartclear/piles';
import { COPY, MAX_SET, NEIGHBOURS, SESSION_MS, SIMILAR } from '../smartclear/thresholds';
import type { Pair, Scored } from '../smartclear/types';

const N = 50_000;
const PAIR_BUDGET = 200_000; // SmartClearModule.swift
const SESSION = 40;
const T0 = new Date(2024, 0, 1, 12).getTime();
let seed = 7;
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
const round4 = (d: number) => Math.round(d * 10_000) / 10_000;
const hex64 = () => Math.floor(rnd() * 2 ** 32).toString(16).padStart(8, '0') + Math.floor(rnd() * 2 ** 32).toString(16).padStart(8, '0');
const family = Array.from({ length: 500 }, hex64);
// A copy's hash: its family's, with up to one bit flipped (so any two members are within 2 bits).
function copyHash(f: number, i: number): string {
  const h = BigInt('0x' + family[f]) ^ (BigInt(1) << BigInt(i % 64));
  return h.toString(16).padStart(16, '0');
}
function bits(a: string, b: string) {
  let x = BigInt('0x' + a) ^ BigInt('0x' + b);
  let n = 0;
  while (x) {
    n += Number(x & BigInt(1));
    x >>= BigInt(1);
  }
  return n;
}

function library(): { scored: Scored[]; pairs: Pair[]; truncated: boolean } {
  const isCopy = (i: number) => i % 9 === 0;
  const scored: Scored[] = Array.from({ length: N }, (_, i) => ({
    id: `p${i}`,
    // Sessions of 40 shots 5 s apart; a new session every 4 hours.
    time: T0 + Math.floor(i / SESSION) * 4 * 3_600_000 + (i % SESSION) * 5_000,
    w: 4032,
    h: 3024,
    video: i % 15 === 1,
    duration: i % 15 === 1 ? 5 + (i % 300) : 0,
    fav: i % 97 === 0,
    edited: i % 53 === 0,
    screenshot: i % 11 === 0,
    screenRec: false,
    depth: false,
    live: i % 3 === 0,
    slomo: false,
    cloud: i % 17 === 0,
    sharp: 20 + rnd() * 300,
    luma: rnd(),
    peak: rnd(),
    hash: isCopy(i) ? copyHash(Math.floor(i / 9) % family.length, i) : hex64(),
    burst: i % 200 < 6 ? `b${Math.floor(i / 200)}` : undefined,
  }));
  // The scanner compares stills it holds on the phone (not videos, not photos still in iCloud).
  const stills = scored.map((s, i) => ({ s, i })).filter(({ s }) => !s.video && !s.cloud);
  const pairs: Pair[] = [];
  const seen = new Set<string>();
  let truncated = false;
  const add = (a: number, b: number, d: number) => {
    if (pairs.length >= PAIR_BUDGET) {
      truncated = true;
      return;
    }
    const key = a + ',' + b;
    if (seen.has(key)) return;
    seen.add(key);
    pairs.push([stills[a].s.id, stills[b].s.id, round4(d)]);
  };
  for (let a = 0; a < stills.length; a++) {
    const dense = Math.floor(stills[a].i / SESSION) % 12 === 0;
    for (let b = a + 1; b < stills.length && b <= a + NEIGHBOURS && stills[b].s.time - stills[a].s.time <= SESSION_MS; b++) {
      // Burst sessions: every shot like every other. Ordinary ones: some near, some not; ties are common once rounded.
      const d = dense ? 0.02 + rnd() * 0.1 : rnd() < 0.2 ? 0.05 + rnd() * 0.3 : 1;
      if (d <= SIMILAR) add(a, b, d);
    }
  }
  const byFamily = new Map<string, number[]>(); // what the scanner's hash buckets find
  stills.forEach(({ s }, a) => {
    const i = Number(s.id.slice(1));
    if (!isCopy(i)) return;
    const f = String(Math.floor(i / 9) % family.length);
    byFamily.set(f, [...(byFamily.get(f) ?? []), a]);
  });
  for (const list of byFamily.values())
    for (let x = 0; x < list.length; x++)
      for (let y = x + 1; y < list.length; y++)
        if (bits(stills[list[x]].s.hash!, stills[list[y]].s.hash!) <= 2) add(list[x], list[y], rnd() * COPY);
  return { scored, pairs, truncated };
}

it(`50,000 photos and ${PAIR_BUDGET} pairs as the scanner hands them over: piles rebuild quickly, and stay right after a swipe`, () => {
  const { scored, pairs, truncated } = library();
  // The worst a phone can hand over: the budget is full, and copies from across the library are among the pairs.
  expect(pairs.length).toBe(PAIR_BUDGET);
  expect(truncated).toBe(true);
  expect(pairs.some(([a, b, d]) => d <= COPY && Math.abs(Number(a.slice(1)) - Number(b.slice(1))) > 1000)).toBe(true);
  expect(new Set(pairs.map(p => p[2])).size).toBeLessThan(pairs.length / 10); // many equal distances

  const marks = { kept: new Set<string>(), tossed: new Set<string>() };
  // Fastest of three timed builds after a warm-up: other test files share the CPU, and a slow moment there is not a
  // slow rebuild here.
  const timed = () => {
    let best = Infinity;
    let out = buildPiles(scored, pairs, marks);
    for (let k = 0; k < 3; k++) {
      const t = performance.now();
      out = buildPiles(scored, pairs, marks);
      best = Math.min(best, performance.now() - t);
    }
    return [out, best] as const;
  };
  const [r, first] = timed();
  expect(r.piles.length).toBeGreaterThan(0);
  expect(r.count).toBeGreaterThan(0);
  const groups = r.piles.flatMap(p => p.groups);
  const inGroups = groups.flatMap(g => g.ids);
  expect(new Set(inGroups).size).toBe(inGroups.length); // every photo in at most one set
  expect(Math.max(...groups.map(g => g.ids.length))).toBe(MAX_SET); // the burst sessions fill sets to the cap

  // A swipe on a photo inside the biggest set.
  const big = groups.reduce((x, g) => (g.ids.length > x.ids.length ? g : x));
  const gone = big.ids.slice(0, 2);
  marks.tossed = new Set(gone);
  const [r2, after] = timed();
  const inAfter = new Set(r2.piles.flatMap(p => p.groups.flatMap(g => g.ids)));
  for (const id of gone) expect(inAfter.has(id)).toBe(false);
  console.log(`buildPiles at 50k: ${first.toFixed(0)} ms, after a swipe ${after.toFixed(0)} ms, ${pairs.length} pairs`);
  // Was about 2 s here before the B9 fix (2026-11-16). A phone runs this a few times slower than a PC, so this cap
  // keeps a worst-case library's rebuild near a second there; the robot run measures the real phone.
  expect(first).toBeLessThan(900);
  expect(after).toBeLessThan(900);
});
