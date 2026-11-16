// Pure logic: turns the scanner's scores and compared pairs into Smart Clear's piles. Tested in
// src/lib/__tests__/smartclear.test.ts. Safety rules live here, so they are proven on the PC, not only on a phone.
import { estimate } from './size';
import * as T from './thresholds';
import type { Group, GroupKind, Pair, Pile, Reason, Results, Scored, SwipeKind } from './types';

export type MarksLike = { kept: ReadonlySet<string>; tossed: ReadonlySet<string> };


const HEX16 = /^[0-9a-f]{16}$/i;

/** Bits that differ between two 16-hex-digit hashes; Infinity when either is missing or malformed. */
export function hashBits(a?: string, b?: string): number {
  return bitsBetween(hashWords(a), hashWords(b));
}

/** A hash as four 16-bit numbers, or null when missing or malformed. Read once per photo per rebuild (B9 scale). */
function hashWords(h?: string): number[] | null {
  if (!h || !HEX16.test(h)) return null;
  return [0, 4, 8, 12].map(i => parseInt(h.slice(i, i + 4), 16));
}

function bitsBetween(a: number[] | null, b: number[] | null): number {
  if (!a || !b) return Infinity;
  let n = 0;
  for (let i = 0; i < 4; i++) {
    let v = a[i] ^ b[i];
    while (v) {
      n += v & 1;
      v >>>= 1;
    }
  }
  return n;
}

/** Complete-linkage clustering: two sets join only if every photo in one is within `max` of every photo in the
 *  other, so A~B~C~D can never chain A and D together. Closest pairs first; sets stop at `cap`. */
export function completeLinkage(ids: readonly string[], dist: ReadonlyMap<string, number>, max: number, cap: number): string[][] {
  const n = ids.length;
  const at = new Map(ids.map((id, x) => [id, x]));
  const nd = new Map<number, number>();
  const edges: Edge[] = [];
  dist.forEach((d, k) => {
    const bar = k.indexOf('|');
    const ka = k.slice(0, bar);
    const kb = k.slice(bar + 1);
    if (!(ka < kb)) return; // only the "lower|higher" form counts, as before the B9 rewrite
    const a = at.get(ka);
    const b = at.get(kb);
    if (a === undefined || b === undefined) return;
    nd.set(numKey(a, b, n), d);
    edges.push({ a, b, d, tie: ids[a] < ids[b] ? ids[a] + ids[b] : ids[b] + ids[a] });
  });
  return link(n, new Uint8Array(n).fill(1), byCloseness(edges), nd, max, cap).map(set => set.map(x => ids[x]));
}

/** A pair by photo number, with its distance and tie-break text worked out once. B9 (2026-11-16): text keys split
 *  and re-joined inside the loops made a 50,000-photo library take seconds, and the piles are rebuilt after every
 *  swipe. Same order and same sets as before: ties still go by the two ids as text. */
type Edge = { a: number; b: number; d: number; tie: string };
const numKey = (a: number, b: number, n: number) => (a < b ? a * n + b : b * n + a);
const byCloseness = (edges: Edge[]) => edges.sort((x, y) => x.d - y.d || (x.tie < y.tie ? -1 : 1));

/** completeLinkage over photos 0..n-1 (only those `allowed`), edges already in closeness order. Sets come out in
 *  the order of their first photo. */
function link(n: number, allowed: Uint8Array, sorted: readonly Edge[], dist: ReadonlyMap<number, number>, max: number, cap: number): number[][] {
  const setOf: (number[] | undefined)[] = new Array(n);
  for (let e = 0; e < sorted.length; e++) {
    const { a, b, d } = sorted[e];
    if (d > max || !allowed[a] || !allowed[b]) continue;
    const A = setOf[a] ?? (setOf[a] = [a]);
    const B = setOf[b] ?? (setOf[b] = [b]);
    if (A === B || A.length + B.length > cap) continue;
    let ok = true;
    for (let i = 0; ok && i < A.length; i++) {
      for (let j = 0; j < B.length; j++) {
        const dd = dist.get(numKey(A[i], B[j], n));
        if (dd === undefined || dd > max) {
          ok = false;
          break;
        }
      }
    }
    if (!ok) continue;
    const merged = A.concat(B);
    for (let i = 0; i < merged.length; i++) setOf[merged[i]] = merged;
  }
  const seen = new Set<number[]>();
  const out: number[][] = [];
  for (let x = 0; x < n; x++) {
    const set = setOf[x];
    if (set && set.length > 1 && !seen.has(set)) {
      seen.add(set);
      out.push(set);
    }
  }
  return out;
}

function keyOf(kind: GroupKind, ids: readonly string[]): string {
  let h = 0x811c9dc5;
  const s = [...ids].sort().join(',');
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    // A character outside the basic plane counted once by its first half, as the old for..of loop did.
    if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
      const lo = s.charCodeAt(i + 1);
      if (lo >= 0xdc00 && lo <= 0xdfff) i++;
    }
    h ^= c;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return `${kind}:${h.toString(36)}:${ids.length}`;
}

type Metric = { reason: Reason; weight: number; value: (s: Scored) => number | undefined };
// iOS 18+ weights; a metric no member has, or one that is the same for all, drops out and the rest re-weigh.
const METRICS: Metric[] = [
  { reason: 'overall', weight: 0.4, value: s => s.aes },
  { reason: 'faces', weight: 0.25, value: s => s.face },
  { reason: 'sharpest', weight: 0.2, value: s => (s.sharp === undefined ? undefined : Math.log1p(Math.max(0, s.sharp))) },
  { reason: 'largest', weight: 0.1, value: s => s.w * s.h },
  { reason: 'newest', weight: 0.05, value: s => s.time },
];
// How the reason is chosen: the plainest true statement about the pick.
const REASON_ORDER: Reason[] = ['faces', 'sharpest', 'overall', 'largest', 'newest'];

/** The best photo of a set and why. Deterministic: ties go to the newer, then the lower id. */
export function best(members: readonly Scored[]): { id: string; reason: Reason } {
  // By position in `members`, not by id in a Map: this runs for every set on every rebuild (B9 scale). Same sums in
  // the same order as before, so the same pick.
  const k = members.length;
  const used: { m: Metric; norm: number[] }[] = [];
  for (const m of METRICS) {
    const raw: (number | undefined)[] = new Array(k);
    let lo = Infinity;
    let hi = -Infinity;
    let any = false;
    for (let i = 0; i < k; i++) {
      const v = m.value(members[i]);
      raw[i] = v;
      if (v !== undefined && Number.isFinite(v)) {
        any = true;
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      }
    }
    if (!any) continue;
    if (hi - lo < 1e-9) continue;
    const norm: number[] = new Array(k);
    for (let i = 0; i < k; i++) {
      const v = raw[i];
      norm[i] = v === undefined || !Number.isFinite(v) ? 0 : (v - lo) / (hi - lo);
    }
    used.push({ m, norm });
  }
  const total = used.reduce((t, u) => t + u.m.weight, 0);
  const scores = members.map((_, i) => (total ? used.reduce((t, u) => t + u.m.weight * u.norm[i], 0) / total : 0));
  const order = members.map((_, i) => i);
  order.sort((x, y) => {
    const a = members[x];
    const b = members[y];
    return scores[y] - scores[x] || b.time - a.time || (a.id < b.id ? -1 : 1);
  });
  const top = order[0];
  for (const r of REASON_ORDER) {
    const u = used.find(x => x.m.reason === r);
    if (u && u.norm[top] === 1) return { id: members[top].id, reason: r };
  }
  return { id: members[top].id, reason: used.length ? 'overall' : 'newest' };
}

/** Keepers: every protected photo (picked burst frame, favourite, edited, already kept), else the best one. */
export function keepersOf(
  members: readonly Scored[],
  kept: ReadonlySet<string>,
): { keepers: string[]; reason: Reason; why: Record<string, Reason> } {
  const order: [Reason, (s: Scored) => boolean][] = [
    ['picked', s => !!s.burstPick],
    ['favourite', s => s.fav],
    ['edited', s => s.edited === true],
    ['kept', s => kept.has(s.id)],
  ];
  const keepers: string[] = [];
  const why: Record<string, Reason> = {};
  for (const [r, test] of order) {
    for (const s of members) {
      if (test(s) && !(s.id in why)) {
        keepers.push(s.id);
        why[s.id] = r;
      }
    }
  }
  if (keepers.length) return { keepers, reason: why[keepers[0]], why };
  const b = best(members);
  return { keepers: [b.id], reason: b.reason, why: { [b.id]: b.reason } };
}

/** Never offered for the bin, whatever pile: favourites, edited photos, picked burst frames, photos already kept,
 *  and anything whose edit status has not been read yet (it may be an edited one). */
export function isProtected(s: Scored, marks: MarksLike): boolean {
  return s.fav || s.edited !== false || s.burstPick === true || marks.kept.has(s.id);
}

function makeGroup(kind: GroupKind, members: Scored[], marks: MarksLike): Group | null {
  if (members.length < 2) return null;
  members.sort((a, b) => a.time - b.time || (a.id < b.id ? -1 : 1));
  const { keepers, reason, why } = keepersOf(members, marks.kept);
  const bin = members
    .filter(s => !keepers.includes(s.id) && !isProtected(s, marks))
    .map(s => s.id);
  if (!bin.length) return null;
  const byId = new Map(members.map(s => [s.id, s]));
  return {
    key: keyOf(kind, members.map(s => s.id)),
    kind,
    ids: members.map(s => s.id),
    keepers,
    reason,
    why,
    bin,
    bytes: bin.reduce((t, id) => t + estimate(byId.get(id)!), 0),
  };
}

/** The scan's pairs, each pair once at its closest distance, in closeness order. The same for every rebuild of one
 *  scan (only the marks change after a swipe), so worked out once per scan: on a 200,000-pair library the sort was
 *  most of a rebuild (B9 scale, 2026-11-16). */
type Ordered = { x: string; y: string; d: number; tie: string };
const orderedOf = new WeakMap<readonly Pair[], Ordered[]>();
function ordered(pairs: readonly Pair[]): Ordered[] {
  const known = orderedOf.get(pairs);
  if (known) return known;
  const closest = new Map<string, Map<string, Ordered>>();
  const list: Ordered[] = [];
  for (let i = 0; i < pairs.length; i++) {
    const [x, y, d] = pairs[i];
    if (x === y || !Number.isFinite(d)) continue;
    const lo = x < y ? x : y;
    const hi = x < y ? y : x;
    let row = closest.get(lo);
    if (!row) closest.set(lo, (row = new Map()));
    const old = row.get(hi);
    if (old === undefined) {
      const o = { x, y, d, tie: lo + hi };
      row.set(hi, o);
      list.push(o);
    } else if (d < old.d) old.d = d;
  }
  list.sort((p, q) => p.d - q.d || (p.tie < q.tie ? 1 : -1));
  orderedOf.set(pairs, list);
  return list;
}

/** Builds every pile. `pairs` may hold the same pair twice (the closer distance wins). */
export function buildPiles(scored: readonly Scored[], pairs: readonly Pair[], marks: MarksLike): Results {
  // Photos already in the bin are out of every pile; nothing else is dropped here (keepers may be kept photos).
  const live = scored.filter(s => !marks.tossed.has(s.id));
  const byId = new Map(live.map(s => [s.id, s]));
  const n = live.length;
  const at = new Map(live.map((s, x) => [s.id, x]));
  const dist = new Map<number, number>();
  // In closeness order; each kind of set below takes its share in the same order.
  const edges: Edge[] = [];
  for (const o of ordered(pairs)) {
    const a = at.get(o.x);
    const b = at.get(o.y);
    if (a !== undefined && b !== undefined && a !== b) edges.push({ a, b, d: o.d, tie: o.tie });
  }
  const grouped = new Set<string>();
  const groups: Record<GroupKind, Group[]> = { copies: [], bursts: [], similar: [] };
  const take = (kind: GroupKind, sets: Scored[][]) => {
    for (const set of sets) {
      const g = makeGroup(kind, set.filter(s => !grouped.has(s.id)), marks);
      if (!g) continue;
      groups[kind].push(g);
      for (const id of g.ids) grouped.add(id);
    }
  };
  const photos = (sets: number[][]) => sets.map(set => set.map(x => live[x]));
  const still = (s: Scored) => !s.video && !s.cloud;

  // 1. Likely copies: near-identical feature print AND thumbnail hash, any date apart. Photos only.
  const copyEdges: Edge[] = [];
  const COPY = T.COPY;
  const COPY_BITS = T.COPY_HASH_BITS;
  const words: (number[] | null | undefined)[] = new Array(n);
  const wordsOf = (x: number) => (words[x] === undefined ? (words[x] = hashWords(live[x].hash)) : words[x]);
  for (let e = 0; e < edges.length; e++) {
    const x = edges[e];
    if (x.d > COPY) break; // closest first: nothing after this is close enough
    if (bitsBetween(wordsOf(x.a), wordsOf(x.b)) <= COPY_BITS) {
      copyEdges.push(x);
      dist.set(numKey(x.a, x.b, n), x.d);
    }
  }
  take('copies', photos(link(n, Uint8Array.from(live, s => (still(s) ? 1 : 0)), copyEdges, dist, T.COPY, T.MAX_SET)));

  // 2. Bursts: frames sharing a burst id; the picked frame(s) are the keepers.
  const bursts = new Map<string, Scored[]>();
  for (const s of live) if (still(s) && s.burst) bursts.set(s.burst, [...(bursts.get(s.burst) ?? []), s]);
  take('bursts', [...bursts.values()]);

  // 3. Similar shots: within one shooting session, never screenshots.
  dist.clear();
  const simEdges: Edge[] = [];
  const SIMILAR = T.SIMILAR;
  const SESSION_MS = T.SESSION_MS;
  for (let e = 0; e < edges.length; e++) {
    const x = edges[e];
    if (x.d > SIMILAR) break;
    const A = live[x.a].time;
    const B = live[x.b].time;
    if (A && B && Math.abs(A - B) <= SESSION_MS) {
      simEdges.push(x);
      dist.set(numKey(x.a, x.b, n), x.d);
    }
  }
  const similarOk = Uint8Array.from(live, s => (still(s) && !s.screenshot && !grouped.has(s.id) ? 1 : 0));
  take('similar', photos(link(n, similarOk, simEdges, dist, T.SIMILAR, T.MAX_SET)));

  // Swipe piles: never protected photos, never photos already in a set.
  const open = live.filter(s => !isProtected(s, marks) && !grouped.has(s.id));
  const inSwipe = new Set<string>();
  const swipe = (kind: SwipeKind, list: Scored[], order: (a: Scored, b: Scored) => number): Pile => {
    const ids = list.filter(s => !inSwipe.has(s.id)).sort(order).map(s => s.id);
    for (const id of ids) inSwipe.add(id);
    return { kind, mode: 'swipe', groups: [], ids, bytes: ids.reduce((t, id) => t + estimate(byId.get(id)!), 0) };
  };
  const photo = (s: Scored) => !s.video && !s.cloud && !s.screenshot;
  const dark = swipe(
    'dark',
    open.filter(s => photo(s) && s.luma !== undefined && s.peak !== undefined && s.luma < T.DARK_MEAN && s.peak < T.DARK_PEAK),
    (a, b) => a.time - b.time,
  );
  const blurry = swipe(
    'blurry',
    open.filter(
      s =>
        photo(s) &&
        !s.depth &&
        s.sharp !== undefined &&
        s.sharp < T.BLURRY &&
        (s.aes === undefined || s.aes <= T.BLURRY_AES_MAX),
    ),
    (a, b) => a.sharp! - b.sharp! || a.time - b.time,
  );
  const shots = swipe('screenshots', open.filter(s => s.screenshot && !s.video), (a, b) => a.time - b.time);
  const bySize = (a: Scored, b: Scored) => estimate(b) - estimate(a) || a.time - b.time;
  const recordings = swipe('recordings', open.filter(s => s.video && s.screenRec), bySize);
  const big = swipe('bigVideos', open.filter(s => s.video && !s.screenRec && estimate(s) >= T.BIG_VIDEO), bySize);

  const groupPile = (kind: GroupKind): Pile => {
    const gs = groups[kind].sort((a, b) => b.bytes - a.bytes || a.key.localeCompare(b.key));
    const ids = gs.flatMap(g => g.bin);
    return { kind, mode: 'group', groups: gs, ids, bytes: gs.reduce((t, g) => t + g.bytes, 0) };
  };

  const piles = [groupPile('similar'), groupPile('copies'), groupPile('bursts'), blurry, dark, shots, recordings, big]
    .filter(p => p.ids.length)
    .sort((a, b) => b.bytes - a.bytes);
  const all = new Set(piles.flatMap(p => p.ids));
  const checkable = live.filter(s => !s.video && !s.cloud);
  return {
    piles,
    count: all.size,
    bytes: [...all].reduce((t, id) => t + estimate(byId.get(id)!), 0),
    cloud: live.filter(s => s.cloud).length,
    checked: checkable.filter(s => s.hash !== undefined).length,
    checkable: checkable.length,
  };
}
