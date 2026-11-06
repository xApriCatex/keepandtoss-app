# Smart Clear: competitor inventory (researched 2026-11-06)

Inventory of what competitor iOS photo cleaners offer in their smart or auto clean, to plan Keep & Toss "Smart Clear".
Source keys like [S7] map to URLs at the foot. "Unconfirmed" means no source found; "listing" means the developer's own
App Store text (a claim, not a test).

**Key correction:** Gemini Photos no longer exists as a separate app. MacPaw renamed it CleanMy®Phone; same App Store
id 1277110040, which still lists the old Gemini plans [S2]. Treat them as one product (Gemini = the older docs).

## 1. Feature x app table

Y = has it (source), ? = unconfirmed, - = no / not found. Pay: F = free, P = paywalled, D = free daily cap.

| Feature | Cleanup (Codeway) | Clever Cleaner | CleanMy Phone / Gemini | Slidebox | Swipewipe | Boost Cleaner | Smart Cleaner | Remo | Phone Cleaner AI-type | Apple Photos | Google Photos |
|---|---|---|---|---|---|---|---|---|---|---|---|
| Exact duplicates | Y P [S7] | Y D [S11] | Y P [S4] | - | - | Y P [S15] | Y [S19] | Y F [S17] | Y [S28] | Y F [S21] | - |
| Similar photos | Y P [S7] | Y D [S10] | Y P [S1] | manual compare [S14] | - | Y P [S11] | Y [S19] | Y F [S17] | Y [S28] | - | - |
| "Best" shot auto-pick | Y [S7][S8] | Y (criteria unpublished) [S10] | Y "Best Result" [S1] | - | - | ? | ? | Y [S11] | ? | merge keeps best quality [S21] | - |
| Rest of group preselected | ? | user ticks groups or "select all" [S10] | Y, favorites never [S1] | - | - | ? | ? | user picks [S17] | ? | per-set Merge button [S21] | - |
| Burst photos | ? | ? | excluded from scans [S1] | - | - | ? | ? | - | ? | Bursts media type (unconfirmed source) | - |
| Similar selfies | ? | ? | ? | - | - | Y [S15] | ? | - | Y (Cleaner LLC) [S20] | - | - |
| Blurry | - [S11] | - [S11] | Y [S4] | - | - | ? | ? | - | ? | - | Y [S23] |
| Dark / pocket / accidental | - | - | - | - | - | - | - | - | listings only (Cleaner Edge) [S30] | - | - |
| Documents / receipts / notes | - | - | Y "Notes"/"Texts", "Documents" [S1][S2] | - | - | - | - | - | - | Y Receipts, Handwriting, QR (iOS 18) [S22] | - |
| Screenshots | Y P [S7] | Y D (+compress) [S10] | Y [S4] | - | - | ? | ? | - | ? | Y media type | Y [S23] |
| Screen recordings | ? | ? | Y [S4] | - | - | ? | ? | - | ? | Y media type | - |
| Large videos | Y, sort by size [S7] | Y "Heavies", largest first [S10] | Y top 10% largest [S4] | - | - | Y [S16] | ? | - | Y [S28] | - | Y [S23] |
| Lookalike videos | Y [S7] | ? | ? | - | - | - | Y (dup videos) | - | Y [S28] | Y (dup videos) [S21] | - |
| Video compression | Y P [S7] | Y D [S10] | Y P [S2] | - | - | Y [S11] | Y [S19] | - | Y [S29] | - | - |
| Live Photo to still | ? (S11 says yes) | Y D [S10] | Y P [S2] | - | - | Y [S11] | ? | - | ? | manual per photo | - |
| One-tap auto clean | - (MacPaw says none) [S8] | Y "Smart Cleanup", per-type toggles [S10] | - (always review) [S5] | - | - | "one tap" claims [S16] | ? | - | "Smart Clean" [S29] | - | - |
| Swipe review | Y (partly paywalled) [S16] | Y, unlimited free [S10] | - | Y [S14] | Y, month by month [S12] | - | - | - | - | - | testing only (unconfirmed) [S23] |
| App folders (WhatsApp, Instagram...) | - | - | Y [S4] | - | - | - | - | - | - | - | Y "other apps" [S23] |
| Exclude list ("Sensitive") | - | - | Y [S5] | - | bookmarks [S12] | - | - | - | - | - | - |
| Contacts cleanup | Y [S7] | - | Y merge [S2] | - | - | Y [S15] | Y [S19] | - | Y [S28] | Y (Contacts app) | - |
| Calendar / email cleanup | email (Gmail login) [S8] | - | - | - | - | - | - | - | event remover [S29] | - | - |
| Secret vault | Y [S7] | - | - | - | - | Y [S15] | Y [S19] | - | Y [S29] | Hidden album | - |
| Per-category size shown | ? | ? | total only, no recoverable view [S11] | - | storage saved stat [S12] | "5 GB junk" scare figures [S16] | ? | - | ? | - | Y per category [S23] |
| On-device | claims yes; tracks users [S7][S9] | Y [S10] | Y [S5] | ? | ? | claims yes [S15] | ? | ? | ? | Y | cloud |
| Own bin before Recently Deleted | final review screen [S7] | own Trash folder [S29] | - | ? | ? | ? | ? | - | ? | Recently Deleted | Trash |
| Price | $7.99-11.99/wk, $29.99/yr [S7][S9] | free daily cap, optional Pro [S10] | $7.99/mo, $36.99/yr, $34.99 lifetime; 3-day trial [S2] | $9.99-19.99 one-time (varies) [S14] | £4.99-9.99/wk; free ~1 month/day [S12] | $6.99/wk, $49.99/yr [S11] | sub (unconfirmed price) | free [S17] | weekly subs typical | free | free |

## 2. Per-category notes

**Exact duplicates.** Universal and now a baseline: Apple Photos' Duplicates album (iOS 16+) shows sets by date with a
Merge button; merging keeps one copy, combines best resolution plus captions/keywords/albums, and moves the rest to
Recently Deleted [S21]. When unsure it warns the set includes near-copies and offers "exact only" or "all" [S21]. It does
not handle similars, bursts or edits [S21]. Known failures: "cannot be merged at this time" errors [S21]. Remo sometimes
labels exact copies as similar and scans slowly [S11][S18]. A third-party "duplicates" feature that only matches what
Apple already merges for free is worth nothing.

**Similar photos + best pick.** The core of every smart clean. Gemini/CleanMy Phone marks one "Best Result" per set using
edits, favorites and face detection; the other photos are preselected; favorites are never auto-selected [S1]. Cleanup
picks "Best" from smiling, eyes to camera, focus, previously edited or favorited [S8]. Clever Cleaner groups similars
and lets you tick groups or "select all"; criteria unpublished [S10]. Complaints: best pick chooses closed eyes [S25];
groups different people or poses together [S11]; filtered copies treated as similar [S25]; "similar" deleted as if
duplicate, losing distinct family photos [S16][S27].

**Burst photos.** Gemini/CleanMy Phone excludes bursts from scans [S1]. No app found that turns a burst into "keep the
picked frame, toss the rest" as a smart category. Open gap (unconfirmed elsewhere).

**Blurry.** CleanMy Phone has "Blurred Shots" and warns that deliberate blur may be included, "review carefully" [S4].
Google Photos has a blurry category; guides warn the blurry one "is sometimes the only photo of Grandma" [S23].
Clever Cleaner and Cleanup have no blur category per CleverFiles' own table [S11]. Not preselected safely anywhere.

**Dark / pocket / accidental shots.** Only small new apps claim it in listings (Cleaner Edge: blurry, dark, poor
quality, accidental captures) [S30]. None of the big apps has it. Gap; unconfirmed how well anyone does it.

**Documents, receipts, whiteboards.** Gemini "Notes" = photos of text like receipts and whiteboards, preselected as
clutter [S1]. CleanMy Phone adds AI categories incl. Documents [S2]. Apple iOS 18 Utilities: Receipts, Handwriting,
Illustrations, QR codes, Documents; users report non-receipts in Receipts [S22]. Keep & Toss risk: receipts are often
kept on purpose; never preselect.

**Screenshots / screen recordings.** Everyone has screenshots. Gemini preselects all screenshots by default [S1].
Clever Cleaner finds old or largest screenshots and can compress them instead of deleting [S10]. CleanMy Phone also
has Screen Recordings [S4]. Keep & Toss already has a Screenshots session.

**Large videos.** Sorted by size (Cleanup, Clever "Heavies", CleanMy Phone top 10% largest) [S7][S10][S4]. Keep & Toss
sorts by length; size is what frees space, so show MB per item.

**Video compression / Live Photo to still.** Common paid extras (Cleanup, Clever Cleaner, CleanMy Phone, Boost) [S7][S10]
[S2][S11]. Complaint: users surprised compression is lossy [S16]. Compression writes a new asset and deletes the
original, so it fits poorly with "nothing changes until you press Delete" unless the original goes to the bin too.

**One-tap auto clean.** Clever Cleaner "Smart Cleanup": one tap deletes duplicates and similars, compresses screenshots,
converts Live Photos; each switchable [S10]. CleanMy Phone deliberately does nothing automatically [S5]. Cleanup has no
auto mode (MacPaw review) [S8]. Boost-type apps market "one tap" with inflated junk figures [S16].

**Swipe review.** Slidebox (original, one-time price, albums) [S14]; Swipewipe (month by month, On This Day, stats,
bookmarks; ads every sixth photo; free ~1 month a day) [S12][S13]; Clever Cleaner (unlimited free) [S10]; Cleanup
(partly paywalled) [S16]. Google is reportedly testing a swipe review (unconfirmed) [S23]. Swipe is now table stakes.

**Exclude / protect.** CleanMy Phone "Sensitive" folder: items moved there are skipped by all future scans [S5].
Gemini never auto-selects favorites [S1]. Swipewipe bookmarks "unsure" photos [S12].

**Contacts, calendar, email, vault, "boost".** Common in subscription cleaners (Cleanup, Boost, Smart Cleaner) [S7][S15]
[S19]. Not photo features; drive permission complaints [S9]. Skip.

**Storage estimates.** Google Photos shows space per category [S23]. CleanMy Phone criticised for no total recoverable
view [S11]. Boost-type apps show "5 GB of junk" figures that do not match Settings [S16].

**Scan speed / background.** Gemini's first scan of 38,000 photos took ~17 min on an iPhone X, warmed the phone and
drained battery; rescans took seconds [S6]. CleanMy Phone 2025 review: scan ran "for weeks" without finishing, laggy
selection [S2]. Remo: very slow [S11].

**iCloud.** Deletions sync to iCloud and free space on all devices; deleted items sit 30 days in Recently Deleted [S11].
How each app handles "Optimize iPhone Storage" (thumbnails only on device) is not documented by any of them: unconfirmed.

## 3. What the best do

- **Group card, best marked, rest preselected, favorites protected.** Gemini/CleanMy Phone: Similar and Clutter cards
  on one library screen with an "Unneeded Photos" total; tap a set, swipe between its photos, Best Result marked, the
  others preselected, favorites never selected [S1][S6].
- **Explain the pick.** Cleanup's best-shot checklist (smile, eyes, focus, edited, favorited) is simple but legible [S8].
- **Per-type toggles on the auto clean.** Clever Cleaner's Smart Cleanup lets the user switch each action on or off [S10].
- **Nothing deleted without review; recoverable after.** CleanMy Phone never deletes automatically [S5]; all route to
  Recently Deleted [S1][S10]; Clever Cleaner adds its own Trash [S29].
- **Permanent exclusions.** CleanMy Phone's Sensitive folder [S5].
- **Free that is actually useful.** Clever Cleaner wins reviews by being free with a daily cap and unlimited swipe [S10]
  [S11]; Remo is fully free [S17].

## 4. What users hate

- **Weekly subscriptions and trial traps.** $7.99-11.99/week (Cleanup), up to $416/year; Swipewipe doubled $4.99 to $9.99
  a week in a year; deleting the app does not cancel [S9]. Users assume one-time and find weekly charges [S16]. Reviewers
  say they would pay ~$20 once [S7].
- **Paywall before value.** Paywall on first launch; the close button leads to a crippled mode; the first delete
  bounces to payment; scan free, delete paid [S9][S16].
- **Deleting the wrong shot.** Similar treated as duplicate [S16][S27]; different people grouped [S11]; closed-eyes
  "best" [S25]; blurry flags hit deliberate shots [S4][S23].
- **Fake numbers and scare screens.** Junk/GB figures that do not match Settings; "storage full" pop-ups pushing a
  "Smart Cleaner" install [S16][S32].
- **Slow, hot scans and laggy UI** [S2][S6][S11].
- **Selections lost.** A user spent two hours selecting in CleanMy Phone and none were deleted [S26].
- **Permissions and tracking.** Calendar, contacts, GPS, mic asked with weak reasons; tracking despite ATT "no";
  privacy label says not linked while a persistent user id is sent [S9].
- **Lossy compression surprise** [S16].

## 5. App Store guideline risks for a cleaner

- **1.1.6:** no false information or inaccurate device data [S24]. A "frees X GB" figure must be the real sum of the
  selected files.
- **2.3.1(a):** no marketing of services the app cannot offer (Apple's own example: iOS virus scanners) [S24]. No
  "boost", "junk", "speed up".
- **2.5.19 / 2.3.1:** no hidden or undocumented features [S24].
- **3.1.2(a):** bait-and-switch subscription tricks are removed [S24]; Sophos flagged cleaners for not disclosing that a
  subscription is required [S31].
- **5.1.1(iii)-(iv):** ask only for data the core function needs, do not trick people into consent; (ii) paid
  functionality must not depend on granting data access [S24]. Contacts access in a photo app would be a liability.
- **5.1.2(iv):** no building contact databases from Contacts/Photos [S24].
- **4.3(b):** near-identical cleaner clones are spam [S24].
- No source found of a cleaner rejected specifically under 1.1.6 for "frees X GB": unconfirmed.

## 6. Positioning notes

- The paid leaders charge weekly; the only well-reviewed options without a subscription are free with caps (Clever
  Cleaner) or one-time (Slidebox) [S10][S14]. A $4.99 one-time, no-ads, on-device app sits in the space users ask for [S7]
  [S9].
- Apple now gives exact-duplicate merge and receipts/handwriting finders free [S21][S22]; Google gives per-category
  sizes [S23]. Smart Clear must beat these on similars, bursts, safety and speed, not on exact duplicates.
- Gaps nobody fills well: burst collapse, dark/pocket shots, a size-based "what frees the most" ranking with honest
  numbers, and a visible reason for each best pick.

## Sources

- [S1] Gemini Photos FAQ (MacPaw): https://macpaw.com/support/gemini-photos/faq
- [S2] CleanMy®Phone App Store listing and reviews: https://apps.apple.com/us/app/gemini-photos-gallery-cleaner/id1277110040
- [S3] CleanMy®Phone feature overview: https://macpaw.com/support/cleanmyphone/knowledgebase/features
- [S4] CleanMy®Phone clutter categories: https://cms-rendered.macpaw.com/support/cleanmyphone/knowledgebase/clutter-categories
- [S5] CleanMy®Phone FAQ: https://cms-rendered.macpaw.com/support/cleanmyphone/faq
- [S6] MacStories, Gemini Photos review (2018): https://www.macstories.net/reviews/gemini-photos-declutters-your-photo-library/
- [S7] Cleanup: Phone Storage Cleaner App Store listing: https://apps.apple.com/us/app/id1510944943
- [S8] MacPaw review of Cleanup (competitor-written): https://macpaw.com/how-to/cleanup-iphone-storage-cleaner-review
- [S9] Connor Tumbleson, "Predatory iOS cleanup applications" (2025): https://connortumbleson.com/2025/01/13/predatory-ios-cleanup-applications/
- [S10] Clever Cleaner product page (CleverFiles): https://cleverfiles.com/clever-cleaner/
- [S11] CleverFiles comparison of duplicate apps (competitor-written): https://www.cleverfiles.com/howto/best-apps-to-delete-duplicate-photos-on-iphone.html
- [S12] Swipewipe UK App Store listing: https://apps.apple.com/gb/app/id1583884012
- [S13] InsanelyMac Swipewipe review: https://www.insanelymac.com/blog/swipewipe-photo-cleaner-review/
- [S14] Slidebox App Store listing (prices vary by store): https://apps.apple.com/us/app/slidebox-photo-manager/id984305203
- [S15] Boost Cleaner App Store listing: https://apps.apple.com/us/app/-/id1475887456
- [S16] Unstar, "5 Phone Cleaner Apps Ranked" (2026): https://unstar.app/blog/phone-cleaner-storage-apps-ranked-cleaner-kit-smart-cleaner-2026
- [S17] Remo Duplicate Photos Remover App Store listing: https://apps.apple.com/app/id1066797785
- [S18] Handy Recovery roundup: https://www.handyrecovery.com/best-apps-to-delete-duplicate-photos-on-iphone/
- [S19] Smart Cleaner: Storage Cleanup App Store listing: https://apps.apple.com/app/id6743303836
- [S20] Cleaner - Clean Up Storage (Cleaner LLC) listing: https://apps.apple.com/bf/app/id1521796505
- [S21] MacRumors, iOS Duplicates album: https://www.macrumors.com/how-to/remove-duplicates-photo-library-ios/ ; AppleInsider: https://appleinsider.com/inside/ios-16/tips/how-to-safely-delete-duplicates-using-apples-photos-in-ios-16 ; merge error thread: https://discussions-kr-prz.apple.com/thread/254598625
- [S22] MacRumors, iOS 18 Utilities: https://www.macrumors.com/2024/06/11/ios-18-photos-app-utilities/ ; accuracy complaint: https://discussions-cn-prz.apple.com/thread/255852241
- [S23] 9to5Google, Google Photos Review and delete: https://9to5google.com/2021/05/28/google-photos-review-delete-storage-saver/ ; blurry caveat: https://www.online-tech-tips.com/google-photos-storage-full-free-up-space/ ; swipe test report (not read, page blocked): https://www.androidauthority.com/google-photos-tinder-swipe-mechanic-3588269
- [S24] Apple App Review Guidelines: https://developer.apple.com/app-store/review/guidelines/
- [S25] Product Hunt comments on Gemini Photos: https://www.producthunt.com/p/macpaw/gemini-photos?page=3 ; SoftwareHow review: https://softwarehow.com/?p=5698
- [S26] CleanMy®Phone user reviews: https://justuseapp.com/en/app/1277110040/gemini-photos-gallery-cleaner
- [S27] Duplicate Fixer user reviews: https://justuseapp.com/en/app/1607681286/photo-cleaner-delete-similar/reviews
- [S28] AI Phone Cleaner: Cleanup listing: https://apps.apple.com/app/id6754544069 ; Phone Cleaner-AI Clean Storage: https://apps.apple.com/us/app/id6444253288
- [S29] MacPaw AI cleaner roundup: https://macpaw.com/reviews/best-ai-cleaner-apps-for-iphone ; The Sweet Bits on Clever Cleaner's own Trash (search snippet, page not opened): https://thesweetbits.com/?p=23018
- [S30] Cleaner Edge listing: https://apps.apple.com/us/app/-/id6738600037
- [S31] iMore on Sophos fleeceware report: https://www.imore.com/apples-app-store-riddled-fleeceware-latest-trend-scams
- [S32] Apple Community, Smart Cleaner pop-up: https://discussions.apple.com/thread/254231578

Caveats: several sources are written by competitors (MacPaw, CleverFiles); prices change by store and date; the Clever
Cleaner App Store page could not be fetched (rate limited), so its free cap figures are unconfirmed.
