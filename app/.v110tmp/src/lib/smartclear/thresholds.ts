// Every cut-off Smart Clear uses, in one place, each set on the strict side (owner: no tuning on his photos, so a
// miss is better than a wrong suggestion). Sources: photoswipe/research/SMART-CLEAR-TECH.md.

/** Feature-print distance (revision 2) for "similar shots". Field values: 0.30 (dev.to, "best balance"), 0.35
 *  (ShutterSlim default, 35k-photo library). The stricter of the two. */
export const SIMILAR = 0.3;

/** Same thumbnail hash and a distance this small = likely the same picture saved twice. Re-saved and resized copies
 *  are expected far below the similar cut-off. */
export const COPY = 0.05;
/** Hash bits allowed to differ for a likely copy (64-bit dHash; 2-4 is the usual "same image" range). */
export const COPY_HASH_BITS = 2;

/** Shooting session: photos further apart than this are never "similar shots" (ShutterSlim: 10 minutes). */
export const SESSION_MS = 10 * 60_000;
/** Neighbours compared either side, so one long session (a wedding) cannot blow up the work. Used by the scanner. */
export const NEIGHBOURS = 40;
/** Largest similar set. */
export const MAX_SET = 30;

/** Sharpest-tile Laplacian variance below this = very blurry (8-bit, 360 px). Well below the 100 used on full-size
 *  photos, since a small thumbnail reads sharper than the original. Review-only pile. */
export const BLURRY = 15;
/** On iOS 18+, a photo Apple's own model rates this well is never called blurry. */
export const BLURRY_AES_MAX = 0;

/** Dark/pocket shot: mean brightness and brightest point both low. */
export const DARK_MEAN = 0.06;
export const DARK_PEAK = 0.25;

/** Big videos: estimated size at or above this. */
export const BIG_VIDEO = 100 * 1024 * 1024;
