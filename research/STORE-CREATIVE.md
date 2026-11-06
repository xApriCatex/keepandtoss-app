# Store creative playbook (Keep & Toss)

How people meet the app, what they look at, and the rules our icon and screenshots follow. Written 2026-11-06
from Apple's own docs, ASO vendors' published tests, and a mock search-results sheet of us against the top 8
swipe-cleaner rivals (`scratchpad serp.py`, rebuilt from the iTunes Search API).

## Where people meet the app

1. **Search results** (most installs). One row: icon, name, subtitle, rating, and the **first three portrait
   screenshots** at about a third of the screen width each. Most people decide here without opening the page.
2. **The product page.** Same screenshots larger, then description (rarely read past the first lines), ratings.
3. **Browse, Today tab, "You might also like"**: icon and name only, sometimes the first screenshot.
4. **Links and word of mouth**: lands on the product page.

So the icon and the first three screenshots carry nearly all the weight; the description is for search ranking
and for the few who scroll.

## What draws the eye (the field's consensus)

- **One idea per screenshot, said in 2-5 words**, big enough to read at thumbnail size (caption type at least
  ~7% of the image height). Long two-line sentences are not read.
- **Show the app doing its one thing, zoomed in.** A full phone screen shrinks to mush in search results; crop or
  enlarge the part that matters (here: the photo card mid-swipe with its KEEP/TOSS stamp).
- **Warm, real-looking content.** Rivals that rank show a camera roll people recognise: pets, food, friends,
  travel, plus obvious clutter (screenshots, blurry duplicates). Empty moody landscapes read as stock.
- **Lead with the benefit, then the proof, then the difference.** First shot = what it does; second = why it is
  easy; third = why us.
- **Say the difference out loud.** Every top rival sells a weekly/yearly subscription and reviews complain about
  paywalls and upsells. "No subscription. No ads. No account." is our strongest hook. Never show a price in a
  screenshot (prices differ by storefront; Apple 2.3).
- **Colour that stands apart in the category.** Rivals use white, blue and purple gradients. Our bottle green is
  distinctive; keep it, but add contrast (cream type, the red dot, bright photos) so it is not dull.
- **The icon: one bold shape, readable at 40 px, no words.** Test 2-3 clearly different icons, not tweaks.

## Testing

Apple Product Page Optimization tests up to 3 alternative icon/screenshot sets on live traffic (icons must ship
in the binary as alternate icons). Run screenshots first, one variable at a time, for at least a week; vendor
claims of 5-20% lift are weakly supported, so trust only our own test.

## Rules for every store-shot change

- Build from `tools/kt-storeshots.js`; real app screens only, nothing the app does not do.
- Check the first three as a search-result row beside the rivals (mock sheet) before uploading.
- No price, no storefront-specific text, no claims about other apps.
- Changing shots on a version in review means pulling it from review and resubmitting.

## Sources

- Apple: Product page optimization; screenshot specifications (developer.apple.com/app-store).
- AppTweak, Appalize, Asodesk, SplitMetrics and Ciliz guides on screenshot design and A/B results (2024-2026).
- dev.to "App Store screenshots that convert" write-up; CleanMyMac/photo-cleaner category reviews for the
  subscription complaints.
