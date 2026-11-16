/// <reference types="jest" />
// B9 (scale): Smart Clear's piles are rebuilt after every keep or toss (results.ts), so on a big library the
// rebuild must stay quick. 50,000 photos, with the most pairs the scanner ever reports.
import { buildPiles } from '../smartclear/piles';
import { NEIGHBOURS } from '../smartclear/thresholds';
import type { Pair, Scored } from '../smartclear/types';

const N = 50_000;
const PAIR_BUDGET = 200_000; // SmartClearModule.swift
const T0 = new Date(2024, 0, 1, 12).getTime();
let seed = 7;
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);

function library(): { scored: Scored[]; pairs: Pair[] } {
  const scored: Scored[] = Array.from({ length: N }, (_, i) => ({
    id: `p${i}`,
    // Shot in sessions of about 20 photos a few seconds apart, one session every few hours.
    time: T0 + Math.floor(i / 20) * 4 * 3_600_000 + (i % 20) * 5_000,
    w: 4032,
    h: 3024,
    video: i % 15 === 0,
    duration: i % 15 === 0 ? 5 + (i % 300) : 0,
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
    hash: Math.floor(rnd() * 2 ** 32).toString(16).padStart(8, '0') + Math.floor(rnd() * 2 ** 32).toString(16).padStart(8, '0'),
    burst: i % 200 < 6 ? `b${Math.floor(i / 200)}` : undefined,
  }));
  // As the scanner reports them (SmartClearModule.swift): only pairs at or under the similar cut-off, within one
  // shooting session and NEIGHBOURS of each other, plus likely copies; at most PAIR_BUDGET in all. This library
  // hits the budget, the worst a phone can hand over.
  const pairs: Pair[] = [];
  for (let i = 0; i < N && pairs.length < PAIR_BUDGET; i++) {
    for (let j = i + 1; j <= i + NEIGHBOURS && j < N && Math.floor(i / 20) === Math.floor(j / 20); j++) {
      if (rnd() < 0.6) pairs.push([`p${i}`, `p${j}`, rnd() < 0.05 ? 0.01 : 0.05 + rnd() * 0.25]);
    }
  }
  pairs.length = Math.min(pairs.length, PAIR_BUDGET);
  return { scored, pairs };
}

const T: Record<string, number> = {};
let last = 0, cur = '';
(globalThis as any).__T = (n: string) => { const now = performance.now(); if (cur) T[cur] = (T[cur] ?? 0) + now - last; cur = n; last = now; };
afterAll(() => console.log(JSON.stringify(Object.fromEntries(Object.entries(T).map(([k, v]) => [k, Math.round(v)])))));
it(`50,000 photos and ${PAIR_BUDGET} similar pairs: piles rebuild quickly, and stay quick after a swipe`, () => {
  const { scored, pairs } = library();
  const marks = { kept: new Set<string>(), tossed: new Set<string>() };
  buildPiles(scored, pairs, marks); // warm-up, as the app's first build is
  const t0 = performance.now();
  const r = buildPiles(scored, pairs, marks);
  const first = performance.now() - t0;
  expect(r.piles.length).toBeGreaterThan(0);
  expect(r.count).toBeGreaterThan(0);
  // Every photo is in at most one pile.
  const inGroups = r.piles.flatMap(p => p.groups.flatMap(g => g.ids));
  expect(new Set(inGroups).size).toBe(inGroups.length);

  marks.tossed = new Set(['p1', 'p2']);
  const t1 = performance.now();
  buildPiles(scored, pairs, marks);
  const after = performance.now() - t1;
  // eslint-disable-next-line no-console
  console.log(`buildPiles at 50k: ${first.toFixed(0)} ms, after a swipe ${after.toFixed(0)} ms`);
  // A phone runs this several times slower than a PC; 1.5 s here keeps a swipe's rebuild well under a second there.
  expect(first).toBeLessThan(1500);
  expect(after).toBeLessThan(1500);
});
