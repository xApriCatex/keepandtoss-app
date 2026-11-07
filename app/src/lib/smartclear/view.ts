// What the Smart Clear screens show: each pile's name and blurb, the reason a photo is suggested to keep, and the
// piles built from the latest scan and the person's marks.
import type { SFSymbol } from 'expo-symbols';
import { useMemo } from 'react';

import { useStore } from '../store';
import { buildPiles } from './piles';
import { useScan } from './scanner';
import type { PileKind, Reason, Results } from './types';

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

export const pileKey = (kind: PileKind) => `${SMART_PREFIX}${kind}`;
export function kindOf(key: string | undefined): PileKind | null {
  if (!key?.startsWith(SMART_PREFIX)) return null;
  const k = key.slice(SMART_PREFIX.length) as PileKind;
  // Own keys only: "smart-constructor" or "smart-toString" must not count as piles.
  return Object.prototype.hasOwnProperty.call(PILE_INFO, k) ? k : null;
}

/** The piles from the latest scan, minus whatever is already in the bin; rebuilt when either changes. */
const EMPTY: Results = { piles: [], count: 0, bytes: 0, cloud: 0, checked: 0, checkable: 0 };

export function useResults(enabled = true): Results {
  const scored = useScan(s => s.scored);
  const pairs = useScan(s => s.pairs);
  const kept = useStore(s => s.kept);
  const tossedSet = useStore(s => s.tossedSet);
  const byId = useStore(s => s.byId);
  return useMemo(() => {
    if (!enabled) return EMPTY;
    // Photos gone from the phone since the scan are left out.
    const here = scored.filter(s => byId.has(s.id));
    return buildPiles(here, pairs, { kept, tossed: tossedSet });
  }, [enabled, scored, pairs, kept, tossedSet, byId]);
}
