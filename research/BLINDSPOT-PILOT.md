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
