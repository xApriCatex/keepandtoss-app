# Task: outside review of "Keep & Toss" (iPhone photo cleaner): screens and code, read-only

You are the outside reviewer for a small iPhone app built with Expo SDK 58 / React Native 0.88, expo-router,
Reanimated 4, gesture-handler 3, expo-media-library, expo-iap. It is about to go to TestFlight and App Review.
The owner's bar: "as high-quality, as smooth-running, and as free of clutter as possible; easy to understand and use."
Compare against the best of the genre (Slidebox, Swipewipe, Picnic) and Apple's Human Interface Guidelines.

What the app does: swipe right = keep, left = into a bin; the bin is reviewed as a grid and deleted in one batch
(iOS's own confirm, photos go to Recently Deleted); undo; one swipe set per month; quick sorts (Screenshots, Videos
longest first) are Unlimited-only extras; free = 100 swipes a day, deleting always free; $4.99 one-time "Unlimited"
with restore. No ads, no account, nothing leaves the phone. Spec: `SPEC.md`.

## Read
1. The screenshots: open (view) every PNG in `shots/web/` — 13 scenes in light and dark, taken from the web preview
   at iPhone 17 Pro Max size (440x956 pt @2x). Web preview stand-ins: system icons and fonts differ on the phone,
   and the web build fakes the photo library and the purchase. Judge layout, wording, hierarchy, clutter, contrast,
   clarity for a first-time user.
2. The code: everything under `app/src/` (screens in `app/src/app`, UI in `app/src/ui`, logic in `app/src/lib`,
   tests in `app/src/lib/__tests__`), plus `app/app.json` and `app/package.json`.

## Report (plain text, numbered, most serious first, max 20 items)
For each: file:line or screenshot name, what is wrong, why it matters to a user or to App Review, the concrete fix.
Cover:
- Bugs: wrong state, races (fast taps during the card fling animation, undo after a delete, library changes while
  swiping, the daily reset at midnight, purchase/restore failures, limited photo access), crashes, memory or
  performance problems with a 50,000-photo library on a real iPhone (list virtualisation, image sizes, re-renders).
- App Review risks: Guideline 3.1.1 (IAP, restore button present and working), 2.1, 4.3, 5.1.1 (permissions
  wording), 1.1.6 misleading claims, anything in app.json (Info.plist strings, privacy manifest).
- UI/UX: anything confusing, cluttered, redundant, mis-sized or off-HIG; wording a non-technical person might trip on;
  accessibility (VoiceOver labels, Dynamic Type, Reduce Motion, contrast).
Skip pure style preferences and anything that is a web-preview artefact. Say plainly if an area is clean.
Do not edit any file.
