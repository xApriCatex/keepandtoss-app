/// <reference types="jest" />
// Codex pilot finding 5 (2026-11-16): the faster piles.ts (B9) must give exactly the piles the shipped version gave.
// oracle/piles-v1.1.0.ts is that version, kept unchanged as the referee. Random libraries with the awkward inputs a
// phone can hand over (the same pair twice or reversed, a photo paired with itself, ids not in the library, NaN and
// equal distances, kept and tossed marks, videos, iCloud photos, screenshots, bursts, missing or bad hashes) are run
// through both, and the whole result must match.
import { buildPiles, completeLinkage, best, hashBits, keepersOf } from '../smartclear/piles';
import * as old from './oracle/piles-v1.1.0';
import type { Pair, Scored } from '../smartclear/types';

let seed = 1;
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
const pick = <T,>(xs: readonly T[]) => xs[Math.floor(rnd() * xs.length)];
const hex = () => Math.floor(rnd() * 2 ** 32).toString(16).padStart(8, '0') + Math.floor(rnd() * 2 ** 32).toString(16).padStart(8, '0');
const near = (h: string) => {
  const i = Math.floor(rnd() * 16);
  return h.slice(0, i) + ((parseInt(h[i], 16) ^ 1).toString(16)) + h.slice(i + 1);
};

function library(n: number) {
  const ids = Array.from({ length: n }, (_, i) => (rnd() < 0.5 ? `p${i}` : `${hex().slice(0, 8).toUpperCase()}-${i}/L0/001`));
  const base = hex();
  const scored: Scored[] = ids.map((id, i) => ({
    id,
    time: rnd() < 0.03 ? 0 : 1_700_000_000_000 + Math.floor(i / 8) * 3_600_000 + Math.floor(rnd() * 8) * 30_000,
    w: pick([4032, 3024, 1170, 0]),
    h: pick([3024, 4032, 2532, 0]),
    video: rnd() < 0.1,
    duration: Math.floor(rnd() * 120),
    fav: rnd() < 0.05,
    edited: pick([false, false, false, true, undefined]),
    screenshot: rnd() < 0.1,
    screenRec: rnd() < 0.03,
    depth: rnd() < 0.05,
    live: rnd() < 0.3,
    slomo: rnd() < 0.02,
    cloud: rnd() < 0.08,
    sharp: rnd() < 0.1 ? undefined : pick([5, 10, 14, 50, 200, 200]),
    aes: rnd() < 0.5 ? undefined : pick([-0.5, 0, 0, 0.3, 0.9]),
    face: rnd() < 0.7 ? undefined : pick([0.1, 0.5, 0.5, 0.9]),
    luma: rnd() < 0.1 ? undefined : pick([0.01, 0.05, 0.3, 0.6]),
    peak: rnd() < 0.1 ? undefined : pick([0.1, 0.2, 0.5, 0.9]),
    hash: rnd() < 0.05 ? pick([undefined, 'zz', '123']) : rnd() < 0.4 ? near(base) : hex(),
    burst: rnd() < 0.1 ? `b${Math.floor(i / 5)}` : undefined,
    burstPick: rnd() < 0.03 ? true : undefined,
  }));
  const pairs: Pair[] = [];
  const dists = [0, 0.01, 0.03, 0.05, 0.05, 0.1, 0.2, 0.3, 0.3, 0.31, NaN, Infinity];
  for (let i = 0; i < n * 4; i++) {
    const a = Math.floor(rnd() * n);
    const b = Math.min(n - 1, a + Math.floor(rnd() * 12));
    const d = rnd() < 0.5 ? pick(dists) : Math.round(rnd() * 3000) / 10_000;
    const r = rnd();
    if (r < 0.05) pairs.push([ids[a], ids[a], d]); // a photo paired with itself
    else if (r < 0.08) pairs.push([ids[a], 'gone-' + b, d]); // a photo no longer in the library
    else pairs.push(rnd() < 0.5 ? [ids[a], ids[b], d] : [ids[b], ids[a], d]);
    if (rnd() < 0.1) pairs.push([pairs[pairs.length - 1][1], pairs[pairs.length - 1][0], pick(dists)]); // again, reversed
  }
  const kept = new Set(ids.filter(() => rnd() < 0.05));
  const tossed = new Set(ids.filter(() => rnd() < 0.05));
  return { scored, pairs, marks: { kept, tossed } };
}

it.each(Array.from({ length: 300 }, (_, i) => [i + 1, 5 + ((i * 37) % 400)]))('library %i (%i photos): same piles as v1.1.0', (s, n) => {
  seed = s;
  const { scored, pairs, marks } = library(n);
  expect(buildPiles(scored, pairs, marks)).toEqual(old.buildPiles(scored, pairs, marks));
  // A second build from the same scan after a swipe (the cached pair order) still matches.
  const more = { kept: marks.kept, tossed: new Set([...marks.tossed, ...scored.slice(0, 3).map(x => x.id)]) };
  expect(buildPiles(scored, pairs, more)).toEqual(old.buildPiles(scored, pairs, more));
});

it('the helpers match v1.1.0 on random input', () => {
  seed = 99;
  for (let t = 0; t < 2000; t++) {
    const a = rnd() < 0.1 ? pick([undefined, '', 'xyz', '0123456789abcdeg']) : hex();
    const b = rnd() < 0.5 ? (a && /^[0-9a-f]{16}$/.test(a) ? near(a) : hex()) : hex();
    expect(hashBits(a, b)).toBe(old.hashBits(a, b));
  }
  for (let t = 0; t < 300; t++) {
    const { scored } = library(2 + Math.floor(rnd() * 12));
    expect(best(scored)).toEqual(old.best(scored));
    const kept = new Set(scored.filter(() => rnd() < 0.2).map(s => s.id));
    expect(keepersOf(scored, kept)).toEqual(old.keepersOf(scored, kept));
    const ids = scored.map(s => s.id).sort();
    const d = new Map<string, number>();
    for (const x of ids) for (const y of ids) if (x < y && rnd() < 0.6) d.set(rnd() < 0.1 ? `${y}|${x}` : `${x}|${y}`, pick([0.05, 0.1, 0.1, 0.2, 0.3, 0.4]));
    const cap = 1 + Math.floor(rnd() * 6);
    expect(completeLinkage(ids, d, 0.3, cap)).toEqual(old.completeLinkage(ids, d, 0.3, cap));
  }
});
