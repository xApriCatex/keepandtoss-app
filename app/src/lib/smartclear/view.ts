// What the Smart Clear screens show: each pile's name and blurb, the reason a photo is suggested to keep, and the
// piles built from the latest scan and the person's marks.
import type { SFSymbol } from 'expo-symbols';
import type { PileKind, Reason } from './types';

export const SMART_PREFIX = 'smart-';

export const PILE_INFO: Record<PileKind, { title: string; blurb: string; icon: SFSymbol }> = {
  similar: { title: 'Similar shots', blurb: 'Photos taken moments apart. Keep the best of each set.', icon: 'square.stack' },
  copies: { title: 'Copies', blurb: 'Likely copies of the same picture.', icon: 'plus.square.on.square' },
  bursts: { title: 'Bursts', blurb: 'The spare frames of each burst. The frame you picked is kept.', icon: 'square.stack.3d.down.right' },
  blurry: { title: 'Blurry photos', blurb: 'Out of focus or shaken. Portrait mode photos are left out.', icon: 'camera.metering.unknown' },
  dark: { title: 'Dark photos', blurb: 'Very dark photos. Check for any you want to keep.', icon: 'moon' },
  screenshots: { title: 'Screenshots', blurb: 'Screenshots to sort, oldest first.', icon: 'iphone' },
  recordings: { title: 'Screen recordings', blurb: 'Biggest first.', icon: 'record.circle' },
  bigVideos: { title: 'Big videos', blurb: 'Videos of about 100 MB or more, biggest first.', icon: 'film' },
};

export const REASON_TEXT: Record<Reason, string> = {
  favourite: 'Favourite',
  edited: 'Edited',
  picked: 'Burst pick',
  kept: 'You kept it',
  sharpest: 'Sharpest',
  faces: 'Best faces',
  overall: 'Best overall',
  largest: 'Most detail',
  newest: 'Newest',
};

/** A Smart Clear swipe pile's cards (H1, rule 41c). `ids` is the pile as scanned, `stale` the photos Photos says
 *  are now protected (null until it first answers), `failed` whether the last check could not reach Photos. The
 *  pile waits for the first answer and pauses when Photos cannot be asked: an unchecked favourite must never be
 *  offered for the bin. */
export function pileDeck(
  ids: readonly string[] | null,
  stale: ReadonlySet<string> | null,
  failed: boolean,
): string[] | 'waiting' | 'unchecked' {
  if (!ids) return 'waiting';
  if (failed) return 'unchecked';
  if (!stale) return 'waiting';
  return ids.filter(id => !stale.has(id));
}

export const pileKey = (kind: PileKind) => `${SMART_PREFIX}${kind}`;
export function kindOf(key: string | undefined): PileKind | null {
  if (!key?.startsWith(SMART_PREFIX)) return null;
  const k = key.slice(SMART_PREFIX.length) as PileKind;
  // Own keys only: "smart-constructor" or "smart-toString" must not count as piles.
  return Object.prototype.hasOwnProperty.call(PILE_INFO, k) ? k : null;
}
