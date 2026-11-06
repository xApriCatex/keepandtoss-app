# Task: second outside review of "Keep & Toss" (read-only): did the round-1 fixes land, and did they break anything?

You reviewed this iPhone app (Expo SDK 58, React Native 0.88, Reanimated 4, expo-media-library, expo-iap) once
already. Your round-1 review is in `codex/review-r1-findings.md`. Context and spec: `SPEC.md`.
The owner's bar: "as high-quality, as smooth-running, and as free of clutter as possible; easy to understand and use."

## What changed since round 1
- Native video duration converted ms -> s (`app/src/lib/library.native.ts`); library events debounced.
- Restore returns restored / none / failed; the purchase connection is a shared, awaited promise; the buy button
  appears only once StoreKit has returned the localized price (loading / retry states) (`lib/unlock.native.ts`,
  `lib/unlock-common.ts`, `app/unlock.tsx`, `app/settings.tsx`, the cap panel in `app/swipe/[key].tsx`).
- The day is published by the store (`today`) and re-checked at midnight and on return to the app (`lib/store.ts`).
- Undo: disabled while a card is flying off; history entries whose photos no longer exist are dropped.
- Failed library read shows "Couldn't read your photo library" + Try again (`app/index.tsx`).
- Card shows loading and a failure note (`ui/SwipeCard.tsx`).
- Bin: tapping a photo opens a big preview with "Leave in bin" / "Keep it"; delete failure says nothing was deleted.
- Wording: "usually for 30 days", iCloud note on other devices, "Changed your mind? Undo.", "N videos" /
  "N photos and videos".
- Swipe screen card sized from the remaining room; cap and finished panels scroll; line heights set.

## Read
1. Every PNG in `shots/web/` (light and dark, 440x956 pt @2x, web preview; system icons and fonts differ on the phone)
   and `shots/small/` (375x667, smallest supported iPhone, light). `09b-bin-look` is the new bin preview.
2. The source under `app/src/`.

## Answer (short, numbered, most serious first)
- For each round-1 finding: fixed / not fixed / made worse, one line each. Findings 10, 11 and 16 were deliberately
  partly declined (loading/failure state instead of blocking decisions; video playback held for v1.1; only debouncing
  done); say only if the reason is wrong.
- Any new defect the changes introduced (layout, races, wording, App Review risk), with file:line and a fix.
- Anything in the screenshots that looks cluttered, cramped or unclear, especially on the small screen.
Don't restate what is fine. Do not edit files.
