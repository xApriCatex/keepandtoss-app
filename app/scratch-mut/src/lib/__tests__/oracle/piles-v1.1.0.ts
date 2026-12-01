// The piles.ts that shipped in Keep & Toss 1.1.0, kept unchanged as the referee for oracle-piles.test.ts. Do not edit.
// Pure logic: turns the scanner's scores and compared pairs into Smart Clear's piles. Tested in
// src/lib/__tests__/smartclear.test.ts. Safety rules live here, so they are proven on the PC, not only on a phone.
import { estimate } from '../../smartclear/size';
import * as T from '../../smartclear/thresholds';
import type { Group, GroupKind, Pair, Pile, Reason, Results, Scored, SwipeKind } from '../../smartclear/types';

export type MarksLike = { kept: ReadonlySet<string>; tossed: ReadonlySet<string> };

const pairKey = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);

const HEX16 = /^[0-9a-f]{16}$/i;

/** Bits that differ between two 16-hex-digit hashes; Infinity when either is missing or malformed. */
export function hashBits(a?: string, b?: string): number {
  if (!a || !b || !HEX16.test(a) || !HEX16.test(b)) return Infinity;
  let n = 0;
  for (let i = 0; i < 16; i += 4) {
    let v = parseInt(a.slice(i, i + 4), 16) ^ parseInt(b.slice(i, i + 4), 16);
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
  const allowed = new Set(ids);
  const edges: [string, string, number][] = [];
  for (const [k, d] of dist) {
    if (d > max) continue;
    const [a, b] = k.split('|');
    if (allowed.has(a) && allowed.has(b) && a !== b) edges.push([a, b, d]);
  }
  edges.sort((x, y) => x[2] - y[2] || (x[0] + x[1] < y[0] + y[1] ? -1 : 1));
  const setOf = new Map<string, string[]>();
  for (const id of ids) setOf.set(id, [id]);
  for (const [a, b] of edges) {
    const A = setOf.get(a)!;
    const B = setOf.get(b)!;
    if (A === B || A.length + B.length > cap) continue;
    let ok = true;
    for (const x of A) {
      for (const y of B) {
        const d = dist.get(pairKey(x, y));
        if (d === undefined || d > max) {
          ok = false;
          break;
        }
      }
      if (!ok) break;
    }
    if (!ok) continue;
    const merged = [...A, ...B];
    for (const id of merged) setOf.set(id, merged);
  }
  const seen = new Set<string[]>();
  const out: string[][] = [];
  for (const s of setOf.values()) {
    if (s.length > 1 && !seen.has(s)) {
      seen.add(s);
      out.push(s);
    }
  }
  return out;
}

function keyOf(kind: GroupKind, ids: readonly string[]): string {
  let h = 0x811c9dc5;
  for (const ch of [...ids].sort().join(',')) {
    h ^= ch.charCodeAt(0);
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
  const used: { m: Metric; norm: Map<string, number> }[] = [];
  for (const m of METRICS) {
    const vals = members.map(s => m.value(s)).filter((v): v is number => v !== undefined && Number.isFinite(v));
    if (!vals.length) continue;
    const lo = Math.min(...vals);
    const hi = Math.max(...vals);
    if (hi - lo < 1e-9) continue;
    const norm = new Map<string, number>();
    for (const s of members) {
      const v = m.value(s);
      norm.set(s.id, v === undefined || !Number.isFinite(v) ? 0 : (v - lo) / (hi - lo));
    }
    used.push({ m, norm });
  }
  const total = used.reduce((t, u) => t + u.m.weight, 0);
  const score = (s: Scored) => (total ? used.reduce((t, u) => t + u.m.weight * u.norm.get(s.id)!, 0) / total : 0);
  const ranked = [...members].sort((a, b) => score(b) - score(a) || b.time - a.time || (a.id < b.id ? -1 : 1));
  const top = ranked[0];
  for (const r of REASON_ORDER) {
    const u = used.find(x => x.m.reason === r);
    if (u && u.norm.get(top.id) === 1) return { id: top.id, reason: r };
  }
  return { id: top.id, reason: used.length ? 'overall' : 'newest' };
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

/** Builds every pile. `pairs` may hold the same pair twice (the closer distance wins). */
export function buildPiles(scored: readonly Scored[], pairs: readonly Pair[], marks: MarksLike): Results {
  // Photos already in the bin are out of every pile; nothing else is dropped here (keepers may be kept photos).
  const live = scored.filter(s => !marks.tossed.has(s.id));
  const byId = new Map(live.map(s => [s.id, s]));
  const dist = new Map<string, number>();
  for (const [a, b, d] of pairs) {
    if (!byId.has(a) || !byId.has(b) || a === b || !Number.isFinite(d)) continue;
    const k = pairKey(a, b);
    const old = dist.get(k);
    if (old === undefined || d < old) dist.set(k, d);
  }
  const grouped = new Set<string>();
  const groups: Record<GroupKind, Group[]> = { copies: [], bursts: [], similar: [] };
  const take = (kind: GroupKind, sets: string[][]) => {
    for (const ids of sets) {
      const free = ids.filter(id => !grouped.has(id));
      const g = makeGroup(kind, free.map(id => byId.get(id)!), marks);
      if (!g) continue;
      groups[kind].push(g);
      for (const id of g.ids) grouped.add(id);
    }
  };

  // 1. Likely copies: near-identical feature print AND thumbnail hash, any date apart. Photos only.
  const stills = live.filter(s => !s.video && !s.cloud);
  const copyDist = new Map<string, number>();
  for (const [k, d] of dist) {
    if (d > T.COPY) continue;
    const [a, b] = k.split('|');
    const A = byId.get(a)!;
    const B = byId.get(b)!;
    if (!A.video && !B.video && hashBits(A.hash, B.hash) <= T.COPY_HASH_BITS) copyDist.set(k, d);
  }
  take('copies', completeLinkage(stills.map(s => s.id), copyDist, T.COPY, T.MAX_SET));

  // 2. Bursts: frames sharing a burst id; the picked frame(s) are the keepers.
  const bursts = new Map<string, string[]>();
  for (const s of stills) if (s.burst) bursts.set(s.burst, [...(bursts.get(s.burst) ?? []), s.id]);
  take('bursts', [...bursts.values()]);

  // 3. Similar shots: within one shooting session, never screenshots.
  const similarIds = stills.filter(s => !s.screenshot && !grouped.has(s.id)).map(s => s.id);
  const simDist = new Map<string, number>();
  for (const [k, d] of dist) {
    const [a, b] = k.split('|');
    const A = byId.get(a)!;
    const B = byId.get(b)!;
    if (A.time && B.time && Math.abs(A.time - B.time) <= T.SESSION_MS) simDist.set(k, d);
  }
  take('similar', completeLinkage(similarIds, simDist, T.SIMILAR, T.MAX_SET));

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
