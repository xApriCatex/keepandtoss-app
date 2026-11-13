// The piles the Smart Clear screens show, built from the latest scan and the person's marks.
import { useIsFocused } from 'expo-router';
import { useMemo } from 'react';

import type { Item } from '../sessions';
import { useStore } from '../store';
import { buildPiles } from './piles';
import { useScan } from './scanner';
import type { Pair, Results, Scored } from './types';

const EMPTY: Results = { piles: [], count: 0, bytes: 0, cloud: 0, checked: 0, checkable: 0 };

type Inputs = {
  scored: readonly Scored[];
  pairs: readonly Pair[];
  kept: ReadonlySet<string>;
  tossedSet: ReadonlySet<string>;
  byId: ReadonlyMap<string, Item>;
};
let last: (Inputs & { out: Results }) | null = null;

/** Building the piles is the heaviest thing the app does on a big library, so it is done once for every screen
 *  that shows them, and a screen lying under the one in use makes do with the last answer until it is back in view. */
function pilesFor(i: Inputs, inUse: boolean): Results {
  if (
    last &&
    (!inUse ||
      (last.scored === i.scored && last.pairs === i.pairs && last.kept === i.kept && last.tossedSet === i.tossedSet && last.byId === i.byId))
  )
    return last.out;
  // Photos gone from the phone since the scan are left out.
  const here = i.scored.filter(s => i.byId.has(s.id));
  const out = buildPiles(here, [...i.pairs], { kept: i.kept, tossed: i.tossedSet });
  last = { ...i, out };
  return out;
}

/** The piles from the latest scan, minus whatever is already in the bin; rebuilt when either changes. */
export function useResults(enabled = true): Results {
  const scored = useScan(s => s.scored);
  const pairs = useScan(s => s.pairs);
  const kept = useStore(s => s.kept);
  const tossedSet = useStore(s => s.tossedSet);
  const byId = useStore(s => s.byId);
  const inUse = useIsFocused();
  return useMemo(
    () => (enabled ? pilesFor({ scored, pairs, kept, tossedSet, byId }, inUse) : EMPTY),
    [enabled, inUse, scored, pairs, kept, tossedSet, byId],
  );
}
