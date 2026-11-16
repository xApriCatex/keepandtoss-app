# Blind-spot pilot: Keep & Toss (passes B1-B12 of PLAYBOOK-blindspots.md)

Run 2026-11-15/16 on the code after 1.1.0 build 18 (submitted). Changes since commit `eb0adfd`^.

| Pass | Result | Proof |
|---|---|---|
| B1 fallbacks on device | Fixed: the scanner quietly used demo data when the native module was missing; now reports "no scanner" | `smartclear-scanner.test.ts`, `scanner.ts` |
| B2 secrets / logs | Clean: grep of src and the built bundle; every commit of the app and public-site repos scanned for keys, tokens and key files (none) | `git log --all -p` scan, 2026-11-16 |
| B3 tests that prove nothing | Mutation run (Stryker) on quota and unlock: paywall, quota-edge and purchase tests added for every real survivor (another product counted as Unlimited, stuck on "checking" with no App Store, a second Restore answered from an old result, a null saved past). Rerun 2026-11-16: 288 of 303 planted faults caught (268 killed, 20 timeouts); of 15 left, the second-launch guard and the 14-day date sort got tests that fail on those faults, the rest are rewrites that change nothing a buyer sees (no store module on web, counters only used for redraws, error-swallowing catch blocks) | `unlock-paywall.test.ts`, `unlock-mutants.test.ts`, `quota-edges.test.ts`, `reports/mutation/strict.json` |
| B4 upgrade from the live version | Fixture written by 1.0.1's own code, loads in 1.1 | `upgrade-v101.test.ts`, `fixtures/saved-v1.0.1.json` |
| B5 phone-only paths | Covered by the build-18 robot run (34c) | `e2e/` |
| B6 store products | Clean in every territory | `tools/products_check.py` |
| B7 region and calendar | Fixed: photo dates (formatDate) came out in the Buddhist/Japanese/Persian year on such phones; formatter pinned to the Gregorian calendar and Western digits, checked in 7 locales, plus a source scan that fails on any unpinned date formatter. Full suite passes in UTC+14, UTC-11, a half-hour zone and a half-hour-DST zone | `sessions.ts`, `locale-calendar.test.ts` |
| B8 denied / limited access | Partial: covered by existing tests and the robot's limited-access path; denied-then-granted from Settings on a real phone not yet robot-run | |
| B9 scale | Fixed: with a realistic worst case (50,000 photos, the scanner's full 200,000 pairs including burst sessions, many equal distances and copies across the library, videos and iCloud photos left out as the scanner does) Smart Clear rebuilt its piles in ~0.9-1.1 s per swipe on a PC. Now ~0.3 s (fastest of three); proven to give exactly the 1.1.0 piles on 300 random libraries with duplicate, reversed, self and missing pairs, NaN distances and bad hashes (a one-character change fails 182 of them) | `piles.ts`, `smartclear-scale.test.ts`, `oracle-piles.test.ts` |
| B10 links and mail | Links clean (ico.org.uk blocks scripts, opens in a browser); support mailbox held (owner sign-in) | `tools/links_check.py` |
| B11 privacy page vs features | Fixed: page did not mention Smart Clear's on-phone scores, the keychain entry that survives deleting the app, the burst-frame list and previews, the damaged-save copy, or that older iPhone/iCloud backups keep data; Start over now also removes the damaged-save copy, and stays over when the saved file was locked or still being read at the time (Codex read 2); preview clean-up worded as it really runs | `keepandtoss-site/privacy.html`, `store.ts startOver`, `store-load.test.ts` |
| B12 | n/a | |

Not proven: Smart Clear's timing and pile accuracy on a real iPhone (the next robot run measures timing; accuracy on real photos stays unverified). Fixes ship in 1.1.1.
New checklist rules: APP-CHECKLIST.md 42a-42j.
Codex reads: round 1 (5 findings, all fixed); round 2 (4 findings: Start over undone by a locked or in-flight read, fixed with 3 tests that each fail without their part of the fix; preview wording; a test that passed with its guard removed, strengthened and checked against that mutant; mutation report predating the fixes, rerun).

## Rules 42k-42q
- 42k money, 42l typed numbers, 42m right-to-left in exports, 42n tax exports: n/a (no money, no number entry, no PDF or export).
- 42o fixed: the "same place" window in index.tsx used `Date.now() - p.at < 600`, which stays true forever after the clock is moved back. Now `withinWindow` (place.ts) also needs now >= at; test in place.test.ts, fails with the fix removed.
- 42p pass: no database (JSON files only); the privacy page already names burst previews, the damaged copy and backups and when each is cleared.
- 42q pass: tests read only under app/src; modules and the oracle fixture are excluded from the test match.

## Rules 41w-41z
- 41w fixed: the Smart Clear scanner reads its results after each finished pass and again at the end; a slow earlier read landing last put an older scan's piles and burst-frame list back over the finished one. Only the newest read now lands (`loadLatest` in smartclear/scanner.ts); test in smartclear-scanner.test.ts fails with the fix removed. Store work (reload, empty bin, commit set, start over) was already guarded.
- 41x pass: the free allowance is checked against the whole set, not each photo; no setting narrows a range.
- 41y n/a: no import, paste or command line; the only ways in are the photo library and the scanner's JSON, both read defensively.
- 41z fixed: the source scans (40v button states, live regions, Western-calendar pin, header inset) now each have a test with a bad case they must catch and a good one they must pass; each fails with its detector disabled. The 40v toggle check held a stray backspace byte instead of `\b`, so its `disabled=` escape never matched; fixed. The screenshot validator (e2e/check_shots.py) gained test_check_shots.py: blank or missing screenshots fail, coloured ones pass. Blind spot left: the header-inset scan judges a whole file, so a second list in the same file is not checked.

## Rules 42r-42u
- 42r n/a: no backup or restore of data ("Restore purchase" asks the App Store, not a saved file).
- 42s n/a: no date pickers or typed dates.
- 42t fixed (two places): photo-access readings (start-up, each return to the app, the permission prompt) could land out of order, so a slow early "denied" could empty the library after a newer "all", and a check begun under the prompt could undo the answer. Each reading is now numbered and only the newest lands (`store.ts`); `access-reads.test.ts`. Unlimited's ownership checks had the same shape: an older "owned" could land over a newer "not owned", and an older "not owned" threw away a newer "owned" still on its way (a buyer briefly locked out). Now numbered too (`unlock.native.ts refresh`); two tests in `unlock-entitlement.test.ts`.
- 42u fixed: the live-region, header-inset, toggle-state and calendar-pin scans now judge each element or call on its own, read whole across lines, with a nested element's props not counted for its parent (shared parser `__tests__/scan-jsx.ts`). A file-wide waiver comment no longer covers every list; each list carries its own reason. The per-element live-region check found a real fault: Home's "couldn't open your saved choices" and "earlier choices couldn't be read" banners were never spoken by VoiceOver (the old check passed because the same file spoke other notices); both now announce (`app/index.tsx`). `rules42.test.ts` checks every scan file for invisible characters, with a catch and a pass case for the detector. Each fix and detector fails its test with the fix removed (13 mutation proofs).
- Judgement call: the swipe deck's position count ("3 of 40") is a live region left unspoken on iOS, with a `no-announce:` reason (spoken each swipe it would cut over the card being read).
- Parser follow-up (shared scan-jsx.ts, found in Quarterbook): words after a closing tag were skipped, a notice that opens with a value was keyed by its button label, and a shown name matched inside a longer spoken name. All three fixed in the shared copy; this app's full suite passes with it, no screen here was hiding a silent notice.

## Rules 42v-42w
- 42v fixed: the burst-frame fix changed both the phone's photo library file and the browser preview's, but every test replaced the library with a stand-in, so neither file was tested. Each now has its own tests (library-platforms.test.ts: "42v phone" and "42v browser preview"). The browser storage also has its own test (storage-web.test.ts). That test first loaded the phone file by mistake, because the test runner plays an iPhone and picks the phone file for a plain import; it now names the browser file in full.
- 42w fixed (four places):
  - If the App Store refused its second listener, the first stayed registered, and the failed connection was remembered for good, so Buy and Restore never worked again in that run. Now the half-registered listener is taken back and the next tap tries again. Test: unlock-mutants "42w: a store that refuses its listeners half-way...".
  - If Start over could not remove the damaged copy kept aside, that copy stayed for good. Now a note on disk says it is owed, and the next launch removes it. A newer damaged copy saved under the same name since is never removed. Tests: store-load "42w: the damaged copy Start over could not remove" (3).
  - A phone file removal stopped at the first part it could not remove, and hid that failure. Now it tries every part and then reports the failure. Test: storage-native "42w: a removal that fails on the main file...".
  - A Smart Clear commit still asking Photos when Start over was tapped saved its choices afterwards. Those choices are now dropped. Test: store-load "42w: Start over while a Smart Clear commit is still asking Photos".
- n/a: there is no export or share to clear at Start over.
- All 17 cases proven: each fails with its fix removed (scratchpad rules42vw/proofs_kt.py, originals parked on disk).
