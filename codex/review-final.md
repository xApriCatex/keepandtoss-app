You are the outside tester for an iPhone app that has just been submitted to App Review. Read only; change no files.

App: Keep & Toss (photoswipe/app, Expo SDK 58, expo-media-library, expo-iap). Swipe right keeps, left tosses; tossed
items wait in a bin, deleted in one batch via iOS's confirmation. Free 100 swipes/day; $4.99 one-time Unlimited
(app.keepandtoss.unlimited) adds unlimited swipes and Quick sorts. Spec: photoswipe/SPEC.md. Listing: photoswipe/store/listing.json.

Read the app source under photoswipe/app/src and app.json. Report, most serious first, at most 8 findings, each with file:line,
what goes wrong for a real user or App Review, and the exact fix. Look for: anything that could crash or hang on a real
iPhone (large libraries, iCloud-only items, limited access, permission denied, purchase cancelled/pending/failed, restore
with nothing to restore, day rollover of the free count, app killed mid-swipe); data loss (deleting something the user did
not toss); listing claims the code does not back; App Review guideline risks (3.1.1 restore, 5.1.1 permission strings,
2.1 completeness). Say "no findings" if an area is fine. No praise, no summary.
