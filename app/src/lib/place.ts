// Keeping the place when Home switches between grid and list (APP-CHECKLIST rule 25).
// The method: just before the switch, pick the set at the top of the screen and note how far below the scroll
// position it sits; just after the new layout is measured, scroll so the same set sits at the same distance.
// One measured step, no timers and no "scroll to row N" guesses. Pure sums here; the measuring is in Home.

/** A set's row and where its top edge is inside the scrolling content. */
export type Placed = { key: string; y: number };
/** The set to hold still, and how far below the scroll position its top edge was. */
export type Anchor = { key: string; delta: number };

/**
 * The set to hold still across a switch, or null when the lines above the first set are still showing: there the
 * content above is the same in both views, so leaving the scroll position alone keeps the top exactly as it was.
 * `insetTop` is how much of the top of the scroll area sits under the header bar.
 */
export function pickAnchor(rows: readonly Placed[], scrollY: number, insetTop: number): Anchor | null {
  if (!rows.length) return null;
  const top = scrollY + insetTop;
  let first = rows[0];
  let last = rows[0];
  let best: Placed | null = null;
  for (const r of rows) {
    if (r.y < first.y) first = r;
    if (r.y > last.y) last = r;
    if (r.y >= top - 1 && (!best || r.y < best.y)) best = r;
  }
  if (first.y >= top - 1) return null;
  const a = best ?? last;
  return { key: a.key, delta: a.y - scrollY };
}

/** Where to scroll so a row now at `y` sits `delta` below the scroll position, kept inside what can be scrolled. */
export function targetFor(y: number, delta: number, min: number, max: number): number {
  return Math.min(Math.max(y - delta, min), Math.max(min, max));
}
