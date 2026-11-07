# Smart Clear: the plan (2026-11-06, revised 2026-11-07 after the Codex read)

Built from [SMART-CLEAR-COMPETITORS.md](SMART-CLEAR-COMPETITORS.md) and [SMART-CLEAR-TECH.md](SMART-CLEAR-TECH.md).
Codex's plan read: `Multi-app cooperation\codex\runs\20261107-000011-kt-smartclear-plan-read.md.last.txt`; every
Bug it raised is folded in below.

## Where we win
Apple Photos already merges exact duplicates for free; CleanMy Phone (ex-Gemini) has the best group review; Clever
Cleaner has the best free one-tap. Everyone else loses on weekly subscriptions, paywalls before results, and picking
the wrong "best" shot. Keep & Toss wins on: **pay once, see everything before paying, never deletes what you did not
look at, says why it picked the best one, and honest "about" sizes.** Plus gaps nobody fills well: bursts cut to the
picked frame, dark/pocket shots, and a list ranked by how much room each pile takes.

## What the user sees
1. Home: a **Smart Clear** card at the top ("Similar shots, bursts, blurry, dark and big files"). First tap scans.
2. Scan: the quick piles (screenshots, screen recordings, bursts, big videos) appear within seconds; the photo
   comparison fills in with a progress bar ("Comparing photos · 4,210 of 12,800"). Leaving the app pauses it; coming
   back carries on from where it stopped (everything done is saved as it goes). Next scans only look at new or
   changed photos, and re-check the sets those photos fall into.
3. Results: piles ranked by room, each "Similar shots · 312 photos in 87 sets · about 1.4 GB". Room counts only the
   photos that would be binned (not the keepers), each photo once across piles.
4. **Group review** (similar shots, likely copies, bursts): one set at a time, large. The suggested keeper(s) marked
   with the reason ("Sharpest", "Best faces", "Your favourite", "Edited", "The one you picked", "Best overall");
   every protected photo (favourite, edited, picked burst frame) is a keeper, the rest pre-ticked for the bin; tap a
   photo to flip it, press and hold to see it full screen (pinch to zoom, swipe between the set). Buttons: "Bin 4,
   keep 1", "Keep all", "Skip"; Undo brings the last set back. Never a "do all sets" button. Where you are in the
   pile and your ticks survive leaving the screen and relaunching.
5. **Swipe review** (blurry, dark/pocket, screenshots, screen recordings, big videos): the existing swipe deck,
   nothing pre-decided.
6. Everything lands in the existing bin; deleting is the existing bin + Apple's confirm + Recently Deleted.

## The free allowance (owner: results free, clearing counts toward the 100 a day)
- Each photo newly marked keep or bin costs one decision, the same as a swipe; "Bin 4, keep 1" costs five. Photos
  already marked cost nothing. Ticking, viewing and skipping cost nothing.
- A set is committed in one step (all marks and the charge together, ids de-duplicated), so a double tap or a crash
  cannot charge twice or slip past the limit.
- Not enough left: the button says "5 needed, 3 left today" and offers Unlimited; nothing in the set is marked.
- Undo of a set takes its marks back and refunds only what was charged today (the swipe rule). Deleting never
  refunds. Rescuing from the bin stays free (as now).
- Smart Clear's screenshot and video piles are free like the rest, so the Quick sorts (screenshots, longest videos)
  lose their Unlimited lock too; Unlimited = no daily limit. Unlock screen copy updated to match.

## Rules (safety first)
- Favourites are never suggested for the bin; hidden photos are skipped; edited photos and the burst's picked
  frame(s) are always keepers. A photo the user kept is not suggested again in any pile.
- iCloud-only photos are not downloaded: counted as "not checked (in iCloud)".
- Sizes are estimates (pixels and length, by format) and always say "about"; nothing says "frees" (1.1.6); no
  "boost/junk". No private or undocumented API (no KVC `fileSize`).
- Blurry: sharpest of 9 tiles, Portrait-mode photos skipped, review-only, conservative cut.
- Dark: very dark and flat thumbnail, bright night shots excluded, review-only.
- Similar: each photo compared with its neighbours shot within 10 minutes (at most 40 either side, so a wedding
  cannot blow up the work), complete-linkage (every pair in a set must match), at most 30 per set, conservative
  threshold (0.30 on revision 2).
- Likely copies: same small-thumbnail hash anywhere in the library, any date, then confirmed by feature distance
  under 0.05. Called "Likely copies", always group review, never one-tap.
- Thresholds are researched values set on the strict side. No on-phone tuning round (owner decision).

## How it is built
- One local Swift module (`app/modules/smart-clear`, classic Expo module DSL, CocoaPods): metadata pass, thumbnail
  Vision pass (feature print pinned to revision 2, 64-bit dHash + exact thumbnail hash, sharpness, darkness, iOS 18+
  aesthetics, face capture quality on set members), candidate pairs (window above) written to a results file on the
  phone as it goes, cache keyed by photo id + modification date + revision, progress events, cancel, thermal
  slow-down, batches inside `autoreleasepool`.
- Grouping, keeper choice, piles, sizes and the allowance in **TypeScript** (pure functions, unit-tested on
  fixtures). Swift returns per-photo scores plus candidate pairs, paged; feature vectors never cross to JS.
- Web preview / demo mode gets a fake scanner with demo piles so every screen is screenshot-checked.
- Not in 1.1: iOS 26 background continuation (`BGContinuedProcessingTask`): it is conditional and adds a build risk;
  the saved-as-it-goes scan makes pausing cheap. Later.

## How it is proven
1. Jest on the TS core: grouping (no chaining, caps, windows), keepers, safety rules, sizes (keepers excluded, no
   double counting), incremental re-grouping, allowance (charge, refuse, undo, double commit).
2. Typecheck, lint, web screenshots of every new screen (light, dark, SE size, largest text).
3. Codex reads: plan (done), Swift code (no compiler here), UI, final whole-feature pass.
4. EAS build compiles the Swift; TestFlight build with a hidden **Scan report** (timings, counts, memory, thresholds).
5. One owner iPhone check from the phone checklist, then submission.

## Not in this version
Live Photo to still conversion and video shrinking (they create new copies and need "add photos" permission; Live
Photo extras are therefore not a pile either), contacts or calendar cleanup (not photos; 5.1.1 risk),
document/receipt piles until the phone shows Vision has usable labels, background continuation.
