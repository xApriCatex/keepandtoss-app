# Blind-spot pilot: Keep & Toss (passes B1-B12 of PLAYBOOK-blindspots.md)

Run 2026-11-15/16 on the code after 1.1.0 build 18 (submitted). Changes since commit `eb0adfd`^.

| Pass | Result | Proof |
|---|---|---|
| B1 fallbacks on device | Fixed: the scanner quietly used demo data when the native module was missing; now reports "no scanner" | `smartclear-scanner.test.ts`, `scanner.ts` |
| B2 secrets / logs | Clean | grep of src and the built bundle |
| B3 tests that prove nothing | Mutation run (Stryker) on quota, unlock: 110 survivors in unlock.native.ts; paywall and quota-edge tests added; rerun pending | `unlock-paywall.test.ts`, `quota-edges.test.ts`, `reports/mutation/strict.json` |
| B4 upgrade from the live version | Fixture written by 1.0.1's own code, loads in 1.1 | `upgrade-v101.test.ts`, `fixtures/saved-v1.0.1.json` |
| B5 phone-only paths | Covered by the build-18 robot run (34c) | `e2e/` |
| B6 store products | Clean in every territory | `tools/products_check.py` |
| B7 region and calendar | Fixed: session titles came out in the Buddhist/Japanese year on such phones; formatter now Gregorian | `sessions.ts`, `locale-calendar.test.ts` |
| B8 denied / limited access | Covered by existing tests and robot | |
| B9 scale | Fixed: Smart Clear rebuilt its piles in ~2 s per swipe at 50,000 photos with the scanner's full 200,000 pairs (several times worse on a phone); rewritten to ~0.55 s, proven identical on 40 random libraries | `piles.ts`, `smartclear-scale.test.ts` |
| B10 links and mail | Links clean (ico.org.uk blocks scripts, opens in a browser); support mailbox held (owner sign-in) | `tools/links_check.py` |
| B11 privacy page vs features | Fixed: page did not mention Smart Clear's on-phone scores or the keychain entry that survives deleting the app | `keepandtoss-site/privacy.html` |
| B12 | n/a | |

Not proven: the Smart Clear timing on a real phone (next robot run measures it). Fixes ship in 1.1.1.
New checklist rules: APP-CHECKLIST.md 42a-42g.
