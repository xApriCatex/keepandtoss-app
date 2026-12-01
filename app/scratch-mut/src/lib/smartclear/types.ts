// What the phone's scanner (modules/smart-clear) reports, and what Smart Clear builds from it.

/** One photo or video as the scanner saw it. Vision scores are absent when the photo was not looked at
 *  (a video, an iCloud-only photo, or the comparison has not reached it yet). */
export type Scored = {
  id: string;
  /** Milliseconds since 1970; 0 when unknown. */
  time: number;
  w: number;
  h: number;
  video: boolean;
  /** Seconds; videos only, else 0. */
  duration: number;
  fav: boolean;
  /** Edited in Photos (has adjustments). Undefined until the scanner has read it: treated as not safe to suggest. */
  edited?: boolean;
  /** Burst this frame belongs to. */
  burst?: string;
  /** The frame the person (or iOS) picked from the burst. */
  burstPick?: boolean;
  screenshot: boolean;
  screenRec: boolean;
  /** Portrait mode: the blurred background is on purpose. */
  depth: boolean;
  live: boolean;
  /** Slow motion (high frame rate) video. */
  slomo: boolean;
  /** A burst frame the photo list leaves out (not the picked one). */
  hidden?: boolean;
  /** No copy on the phone (iCloud "Optimise Storage"): not downloaded, so not checked. */
  cloud: boolean;
  /** Variance of the Laplacian in the sharpest of 9 tiles, 8-bit grey 360 px thumbnail. Higher = sharper. */
  sharp?: number;
  /** Mean brightness 0..1. */
  luma?: number;
  /** 99th-percentile brightness 0..1 (a night shot with lights is not "dark"). */
  peak?: number;
  /** iOS 18+ aesthetics, -1..1. */
  aes?: number;
  /** iOS 18+: a receipt/whiteboard-like picture. Not used for piles yet. */
  utility?: boolean;
  /** Best face capture quality 0..1, set members only; absent = no face found or not checked. */
  face?: number;
  /** 64-bit difference hash of the thumbnail, 16 hex digits. */
  hash?: string;
};

/** Two photos the scanner compared, and their feature-print distance (revision 2, 0..2; lower = more alike). */
export type Pair = [a: string, b: string, d: number];

export type GroupKind = 'copies' | 'bursts' | 'similar';
export type SwipeKind = 'blurry' | 'dark' | 'screenshots' | 'recordings' | 'bigVideos';
export type PileKind = GroupKind | SwipeKind;

export type Reason = 'favourite' | 'edited' | 'picked' | 'kept' | 'sharpest' | 'faces' | 'overall' | 'largest' | 'newest';

export type Group = {
  /** Stable while the set's members stay the same. */
  key: string;
  kind: GroupKind;
  /** Oldest first. */
  ids: string[];
  /** Photos suggested to keep (every protected one, or the single best). */
  keepers: string[];
  /** The first keeper's reason (kept for the summary). */
  reason: Reason;
  /** Why each keeper is kept. */
  why: Record<string, Reason>;
  /** Pre-ticked for the bin: every member that is not a keeper. */
  bin: string[];
  /** Estimated bytes of `bin`. */
  bytes: number;
};

export type Pile = {
  kind: PileKind;
  mode: 'group' | 'swipe';
  /** Group piles only. */
  groups: Group[];
  /** Swipe piles: the deck, in order. Group piles: every pre-ticked photo. */
  ids: string[];
  /** Estimated bytes of `ids`. */
  bytes: number;
};

export type Results = {
  /** Biggest room first; empty piles left out. */
  piles: Pile[];
  /** Every suggested photo once, across all piles. */
  count: number;
  bytes: number;
  /** Photos only in iCloud, so not checked. */
  cloud: number;
  /** Photos the comparison has looked at, of all photos it will look at. */
  checked: number;
  checkable: number;
};
