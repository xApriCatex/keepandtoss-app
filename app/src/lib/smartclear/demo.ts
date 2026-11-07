// Browser preview only: a made-up scan of the demo library, so Smart Clear can be clicked through on the PC.
// Every kind of pile turns up: similar shots, copies, bursts (with hidden frames), blurry, dark, screenshots,
// screen recordings and big videos. The same library always gives the same scan.
import type { Item } from '../sessions';
import type { Snapshot } from '../../../modules/smart-clear';

/** How the preview draws a made-up photo: as another photo (a set looks alike), optionally blurred. */
export type Look = { as: string; blur?: number; grey?: boolean };
export const demoLooks = new Map<string, Look>();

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

const hex = (r: () => number) =>
  Array.from({ length: 16 }, () => Math.floor(r() * 16).toString(16)).join('');

export function demoSnapshot(items: readonly Item[]): Snapshot {
  demoLooks.clear();
  const r = rng(items.length * 7919 + 13);
  const base = (it: Item, k: number): Record<string, unknown> => ({
    id: it.id,
    time: it.time,
    w: it.video ? 1920 : it.screenshot ? 1179 : 4032,
    h: it.video ? 1080 : it.screenshot ? 2556 : 3024,
    video: it.video,
    duration: it.duration ?? 0,
    fav: !it.video && k % 31 === 7,
    edited: false,
    screenshot: it.screenshot,
    screenRec: it.video && k % 3 === 0,
    depth: false,
    live: !it.video && !it.screenshot && k % 4 === 1,
    slomo: false,
    cloud: false,
    hidden: false,
    ...(it.video ? {} : { sharp: 40 + r() * 160, luma: 0.3 + r() * 0.3, peak: 0.85 + r() * 0.1, aes: r() * 0.6 - 0.1, hash: hex(r) }),
  });
  const rows = items.map(base);
  const byId = new Map(rows.map(o => [o.id as string, o]));
  const photos = rows.filter(o => !o.video && !o.screenshot);
  const pairs: [string, string, number][] = [];
  const used = new Set<string>();

  // Similar shots: runs of 2-4 photos taken a few seconds apart.
  for (let i = 3; i + 4 < photos.length; i += 11) {
    const n = 2 + (i % 3);
    const set = photos.slice(i, i + n);
    const t0 = set[0].time as number;
    set.forEach((o, k) => {
      o.time = t0 + k * 20_000;
      o.sharp = (o.sharp as number) * (k === 1 ? 1.4 : 0.8);
      used.add(o.id as string);
      if (k) demoLooks.set(o.id as string, { as: set[0].id as string, blur: k === n - 1 ? 1 : undefined });
    });
    for (let a = 0; a < n; a++) for (let b = a + 1; b < n; b++) pairs.push([set[a].id as string, set[b].id as string, 0.1 + r() * 0.14]);
  }

  // Likely copies: the same picture saved twice, months apart.
  for (let i = 8; i + 60 < photos.length; i += 37) {
    const a = photos[i];
    const b = photos[i + 60];
    if (used.has(a.id as string) || used.has(b.id as string)) continue;
    b.hash = a.hash;
    used.add(a.id as string).add(b.id as string);
    demoLooks.set(b.id as string, { as: a.id as string });
    pairs.push([a.id as string, b.id as string, 0.01 + r() * 0.02]);
  }

  // Bursts: the frame the photo list shows, plus the frames it hides.
  const hidden: Record<string, unknown>[] = [];
  let bursts = 0;
  for (let i = 1; i < photos.length && bursts < 3; i += 41) {
    const pick = photos[i];
    if (used.has(pick.id as string)) continue;
    bursts++;
    const burst = `burst-${pick.id}`;
    Object.assign(pick, { burst, burstPick: true });
    used.add(pick.id as string);
    for (let k = 1; k <= 5; k++) {
      const id = `${pick.id}-b${k}`;
      hidden.push({ ...pick, id, burstPick: false, hidden: true, fav: false, time: (pick.time as number) + k * 120, sharp: 30 + r() * 80 });
      demoLooks.set(id, { as: pick.id as string, blur: k % 2 ? 1 : undefined });
    }
  }

  // Blurry and dark photos, outside the sets.
  photos.forEach((o, k) => {
    if (used.has(o.id as string) || o.fav) return;
    if (k % 19 === 5) {
      o.sharp = 3 + r() * 9;
      o.aes = -0.4;
      demoLooks.set(o.id as string, { as: o.id as string, blur: 6 });
    } else if (k % 27 === 13) {
      o.luma = 0.02 + r() * 0.03;
      o.peak = 0.1;
      demoLooks.set(o.id as string, { as: o.id as string, blur: 2, grey: true });
    }
  });

  const all = [...rows, ...hidden];
  return {
    scored: all,
    pairs,
    report: {
      demo: true,
      photos: photos.length,
      videos: rows.filter(o => o.video).length,
      hidden: hidden.length,
      measured: all.filter(o => !o.video).length,
      pairs: pairs.length,
      parity: 'n/a',
      memoryMB: 0,
    },
  };
}

/** Rows of a snapshot by id; tests use it. */
export function rowsById(s: Snapshot) {
  return new Map((s.scored as Record<string, unknown>[]).map(o => [o.id as string, o]));
}
void 0;
