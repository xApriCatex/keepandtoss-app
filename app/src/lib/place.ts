// Keeping the place when Home switches between grid and list (APP-CHECKLIST rule 25).
// The method: just before the switch, pick the set at the top of the screen and note how far below the scroll
// position it sits; just after the new layout is measured, scroll so the same set sits at the same distance. A set
// cut off by the top edge (its name may be all that still shows) is put flush with the top instead: rows are a
// different height in the other view, so "the same distance" would push it off screen.
// One measured step, no timers and no "scroll to row N" guesses. Pure sums here; the measuring is in Home.

/** A set's row and where its top edge is inside the scrolling content. */
export type Placed = { key: string; y: number; h: number };
/** The set to hold still, and how far below the scroll position its top edge was. */
export type Anchor = { key: string; delta: number };

/** How much of a row must show below the top edge for it to count as the one at the top of the screen. */
const SHOWING = 24;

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
    // On screen: enough of it showing below the top edge to read.
    if (r.y + r.h > top + Math.min(SHOWING, r.h / 2) && (!best || r.y < best.y)) best = r;
  }
  if (first.y >= top - 1) return null;
  const a = best ?? last;
  return { key: a.key, delta: a.y >= top - 1 ? a.y - scrollY : insetTop };
}

/** Where to scroll so a row now at `y` sits `delta` below the scroll position, kept inside what can be scrolled. */
export function targetFor(y: number, delta: number, min: number, max: number): number {
  return Math.min(Math.max(y - delta, min), Math.max(min, max));
}

/** Whether something stamped at `at` (ms) is still inside a `ms`-long window at `now`. A clock moved back
 *  (now before at) ends the window rather than stretching it forever. */
export function withinWindow(at: number, now: number, ms: number): boolean {
  return now >= at && now - at < ms;
}
