You are an adversarial outside tester for an iPhone app, "Keep & Toss" (swipe photo cleaner). Read only; change no files.

The owner just found a bug on a real iPhone (iOS 26) that every check here missed: the home screen's list sat under
the see-through navigation header, so the first row could not be seen at rest. It was missed because all our UI checks
run in a web browser preview, which does not reproduce native iOS layout. It is now fixed
(contentInsetAdjustmentBehavior="automatic" on scroll views, SafeAreaView edges top on the swipe screen).
Your job: find every other bug of any kind, with a strong focus on unusual situations and edge cases, and especially
anything that only shows on a real iPhone.

Stack: Expo SDK 58, expo-router 58 (native stack, react-native-screens 4.30), React Native 0.88, Reanimated 4,
react-native-gesture-handler, expo-media-library, expo-iap (StoreKit 2), expo-secure-store, expo-file-system, React
Compiler on. Source: photoswipe/app/src (app/ = screens, ui/ = components, lib/ = logic; *.native.ts is the iPhone
version, the plain .ts is the browser preview stand-in). Product spec: photoswipe/SPEC.md. Config: photoswipe/app/app.json.

Work through at least these, and add your own:
- Native layout: every screen under the iOS 26 transparent header and home indicator; modals (unlock, bin "Look");
  smallest iPhone (SE, 375x667) and largest; Dynamic Type at the largest accessibility size; landscape (is it locked?);
  the keyboard (any inputs?); safe areas when the header is hidden (welcome screen).
- Photo library: no access, denied then granted in Settings while the app is in the background, limited access with
  0 photos picked, access revoked while open, an empty library, 1 photo, 100,000 items, photos with no date or a date
  in the future or before 1970, iCloud-only originals that fail to download, Live Photos, bursts, HEIC/ProRAW,
  slow-motion and very long videos, items deleted or added in the Photos app while a swipe screen is open, shared
  library, hidden album.
- Swiping: very fast repeated swipes and button taps, swipe while the previous card is still flying, undo spam, undo
  after the bin was emptied, undo across midnight, the last card of a month, the free cap hit mid-fling, rotating or
  backgrounding mid-swipe, VoiceOver actions.
- Bin and delete: delete refused, delete of items already deleted elsewhere, delete with limited access, "Keep it"
  during/after delete, very large bins (5,000 items), app killed during the iOS confirmation.
- Money: free count across midnight, time zone change, clock set back/forward, reinstall, purchase pending/deferred
  (Ask to Buy), purchase cancelled, refund/revoked, restore with nothing to restore, no network, product fails to
  load, purchase finishing while the app is in the background, Family Sharing.
- Persistence: app killed at every point, corrupt or missing marks file, keychain unavailable before first unlock.
- Performance: thousands of months/sessions, re-render storms on library change, memory with large images.

Report at most 15 findings, most serious first. Each: file:line, the exact situation that triggers it, what the
person sees, and the precise fix. Mark each "certain" (you traced it in the code) or "likely" (needs a device to
confirm). For anything only a device can settle, say exactly what to try on the phone. No praise, no summary.
