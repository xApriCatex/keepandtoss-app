# Smart Clear: the plan (2026-11-06)

Built from [SMART-CLEAR-COMPETITORS.md](SMART-CLEAR-COMPETITORS.md) and [SMART-CLEAR-TECH.md](SMART-CLEAR-TECH.md).

## Where we win
Apple Photos already merges exact duplicates for free; CleanMy Phone (ex-Gemini) has the best group review; Clever
Cleaner has the best free one-tap. Everyone else loses on weekly subscriptions, paywalls before results, and picking
the wrong "best" shot. Keep & Toss wins on: **pay once, see everything before paying, never deletes what you did not
look at, says why it picked the best one, and honest "about" sizes.** Plus three gaps nobody fills well: bursts cut
to the picked frame, dark/pocket shots, and a list ranked by how much room each pile takes.

## What the user sees
1. Home: a **Smart Clear** card at the top ("Find similar shots, bursts, blurry and big files"). First tap scans.
2. Scan: the quick piles (screenshots, screen recordings, bursts, big videos, Live Photo extras) appear within
   seconds; the photo comparison fills in with a progress bar ("Comparing photos · 4,210 of 12,800"). Leaving the app
   pauses it (iOS 26+: keeps going with Apple's progress notice). Next scans only look at new or changed photos.
3. Results: piles ranked by room, each "Similar shots · 312 photos in 87 sets · about 1.4 GB".
4. **Group review** (similar, identical, bursts): one set at a time, the suggested keeper marked with its reason
   ("Sharpest · eyes open", "Your favourite", "Edited", "The one you picked"), the rest pre-ticked for the bin; tap any
   photo to flip it; "Bin 4, keep 1" moves on. Never a "delete all sets" button.
5. **Swipe review** (blurry, dark/pocket, screenshots, screen recordings, big videos): the existing swipe deck,
   nothing pre-decided.
6. Everything lands in the existing bin; deleting is the existing bin + Apple's confirm + Recently Deleted.

## Rules (safety first)
- Favourites are never suggested for the bin; hidden photos are skipped; edited photos and the burst's picked frame
  win "best". A photo the user kept is not suggested again.
- iCloud-only photos are not downloaded: counted as "not checked (in iCloud)".
- Sizes always say "about"; nothing says "frees" until Recently Deleted is emptied (1.1.6); no "boost/junk".
- Blurry: sharpest of 9 tiles, Portrait-mode photos skipped, review-only.
- Similar: within 10-minute bursts of shooting, complete-linkage (every pair must match), at most 30 per set.

## How it is built
- One local Swift module (`app/modules/smart-clear`): metadata pass, thumbnail Vision pass (feature print pinned to
  one revision, pixel hash, sharpness, darkness, iOS 18+ aesthetics and face quality), cache keyed by photo id +
  modification date, progress events, cancel, thermal slow-down.
- Grouping, best-pick ranking, piles and sizes in **TypeScript** (pure functions, unit-tested on fixtures); Swift
  returns per-photo scores plus candidate pairs. This keeps the decisions testable on Windows.
- Web preview / demo mode gets a fake scanner with demo piles so every screen is screenshot-checked.

## How it is proven
1. Jest on the TS core: grouping (no chaining, caps, time windows), best pick, safety rules, sizes, cache diffing.
2. Typecheck, lint, web screenshots of every new screen (light, dark, SE size, largest text).
3. Codex reads: plan, Swift code (no compiler here), UI, final whole-feature pass.
4. EAS build compiles the Swift; TestFlight build with a hidden **Scan report** (timings, counts, memory, thresholds)
   and a **Tune** screen (pairs near the threshold, tap Same/Different) the owner runs on their iPhone.
5. Thresholds set from the owner's Tune answers, second TestFlight build, owner phone checklist pass.

## Not in this version
Live Photo to still conversion and video shrinking (they create new copies and need "add photos" permission), contacts
or calendar cleanup (not photos; 5.1.1 risk), document/receipt piles until the phone shows Vision has usable labels.
