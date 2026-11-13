# iPhone checks for Keep & Toss (one pass, about 15 minutes)

Things only a real iPhone can show. Install from TestFlight (the email invite, or the TestFlight app > Keep & Toss).
Tell Claude what looked wrong, felt slow or confused you (a screenshot helps). Nothing here needs a real payment:
TestFlight purchases are free sandbox purchases.

## First run
- [ ] Open the app: the welcome screen explains it in one look. Allow photo access ("Allow Full Access").
- [ ] The home screen lists your months, newest first, each with how many items it holds.

## Swiping
- [ ] Open a month. Swipe right (Keep) and left (Toss) on 20 or so: smooth, never stutters, the picture is sharp.
- [ ] Swipe a bit and let go: the card springs back and nothing is decided.
- [ ] Toss one, then Undo: it comes straight back.
- [ ] A video shows its length on the card.
- [ ] Back on home: that month shows how far you have got.

## The bin and deleting
- [ ] Open the bin (top right). Tap a photo: it opens large. "Keep it" takes it out of the bin.
- [ ] Delete: iOS asks to confirm. Press **Don't Allow** first: nothing is deleted and the app says so calmly.
- [ ] Delete again and allow: the bin empties; the photos are in Photos > Recently Deleted.
- [ ] If you have photos only in iCloud (old ones): their preview loads, or says it could not, without freezing.

## Smart Clear (new in 1.1, about 15 minutes)
First, on build 17 or later (builds 13 to 16 had blank burst pictures and did not really delete them):
- [ ] Bursts: every tile shows its picture. Other piles (similar, blurry, screenshots, big videos) appear too, not
      only bursts.
- [ ] Bin a few burst frames, empty the bin, allow the delete: in Photos, that burst now has fewer frames and the
      binned ones are in Recently Deleted. The "deleted" count matches what really went.
- [ ] After a scan, favourite one suggested photo in Photos, come back (no re-scan) and try to bin its set: it stays
      Keep.
- [ ] Edit a burst frame in Photos (crop it), come back: its tile shows the cropped picture.
- [ ] Sideways and upside-down photos in a burst are the right way up.
- [ ] Home: the Smart Clear card. Tap it: the scan starts and shows how far it has got. Leave it running, lock the
      phone for a minute, come back: it carries on (or picks up where it stopped) without starting over.
- [ ] Press Stop part-way, then start again: it does not redo what it already looked at.
- [ ] When it finishes: piles with counts and "about" sizes. Nothing says NaN, 0 MB for big videos, or looks wrong.
- [ ] Similar shots: open a few sets. Is the one marked Keep really the best of each? (Say which sets got it wrong:
      this is the one thing only your photos can tell.) Your favourites and photos you edited are never on Bin.
- [ ] Tap a photo to flip Bin/Keep; press and hold one to see it big. Press "Bin N, keep M": the set goes, the next
      one comes. Undo brings it back.
- [ ] Try to tap an edited photo, a favourite or a picked burst frame in a set (and in the big view): it stays Keep
      and the phone buzzes "no".
- [ ] Free count: note "N free decisions left" before a set of, say, 5. After "Bin 4, keep 1" it is 5 lower; Undo
      gives all 5 back. "Keep all" also counts. With fewer left than the set needs, the button says so and nothing
      changes (no ticks lost, count unchanged). Tapping the button twice fast decides the set once.
- [ ] Skip a set, finish the others, then "Look at the skipped again": the skipped set comes back.
- [ ] In Photos, favourite or edit a photo Smart Clear suggested, come back and re-scan: it is no longer suggested.
- [ ] Bursts: the frame you picked in Photos is kept. Blurry and Dark: open them and check nothing you love is there
      (portrait-mode photos should not appear as blurry).
- [ ] Open the bin: everything Smart Clear binned is there; delete as usual.
- [ ] On a big library: the phone does not get hot or slow. If it does, say roughly how many photos you have.
- [ ] Press and hold the grey "Checked N of N photos" line at the bottom of the Smart Clear list for a second: the Scan report opens. Screenshot it
      and send it to Claude (timings and counts, nothing private).
- [ ] Largest text size: on a set, the Bin/Skip/Keep all buttons stack under the photos instead of covering them;
      the "not enough free decisions" note and the big view still fit; on 3-across sets the Bin/Keep label and
      reason don't overlap.
- [ ] Settings > Photos access set to "Limited": Smart Clear only shows the photos you allowed.
- [ ] VoiceOver: on a set it reads each photo as "Bin" or "Keep" with the reason, and says when the next set opens, and says it out loud when there aren't enough free decisions for a set.
- [ ] Dark mode: the red and green labels and the red button are easy to read.

## Free limit and Unlimited (sandbox, no real charge)
- [ ] Settings (gear) > Get Unlimited: the sheet shows $4.99 once, not a subscription.
- [ ] Buy it (sandbox sign-in if asked): the daily limit is gone, in swiping and in Smart Clear.
- [ ] Delete the app, reinstall from TestFlight, Settings > Restore purchase: Unlimited comes back.

## What the PC preview cannot show (from the persona run, tools/kt-personas.js)
The preview fakes the photo library, the delete prompt and the store. These are the same walks on the real thing.
- [ ] Real library: the month counts on Home match the Photos app (pick one month and count), and iCloud-only, shared
      album and hidden photos are not offered for sorting.
- [ ] Delete confirmation: the iOS sheet names the right number of items. Press Don't Allow: the bin still shows the
      same number and "Delete N" works again straight after. Allow: Recently Deleted holds exactly those photos and no
      kept one.
- [ ] Delete with Airplane Mode on and iCloud Photos on: either it deletes or it says "Nothing was deleted"; the
      Delete button never stays spinning.
- [ ] Settings > Start over: iOS asks first; after it, every month is back to unsorted and no photo was deleted
      (Recently Deleted unchanged).
- [ ] Purchase sheet (sandbox): Cancel on Apple's sheet leaves you free with no error message; buying turns the
      sheet to "Thank you"; force-quit and reopen in Airplane Mode: still Unlimited.
- [ ] Restore with a sandbox account that never bought: "No earlier purchase found for this Apple Account."; in
      Airplane Mode: "Couldn't check with the App Store", never "No earlier purchase".
- [ ] Ask to Buy or a slow purchase (sandbox "Interrupted purchase" setting): the buy button does not stay spinning
      for ever, and a later approval unlocks without restarting.
- [ ] Free limit across midnight: with the cap showing, leave the app open past midnight (or set the clock forward):
      the swiping comes back by itself with 100. Set the clock back: no extra free swipes.
- [ ] Kill the app mid-month (swipe it away), reopen: "Continue <month>" with the right number left, the bin intact.
- [ ] Haptics: a tick when a dragged card passes the keep/toss line and on each Keep/Toss, a tap on Later, a "done"
      buzz when a month is finished, after a delete and after buying. Phone set to no vibration: none at all.
- [ ] VoiceOver: on a card the actions Keep, Toss, Undo and Later are offered; the counter ("6 of 62") and the free
      count are read after each decision; the capped panel is read when it appears.
- [ ] Dynamic Type at the largest Accessibility size on a small phone (SE or mini): Home switches to the list, the
      four swipe buttons and their labels stay on screen with a card still visible, and the bin's Delete button is
      not covered.

## Now and then
- [ ] Limited access: Settings app > Keep & Toss > Photos > "Limited Access", pick a few. The app shows only those and
      offers to choose more.
- [ ] Largest text size (Settings > Accessibility > Display & Text Size > Larger Text, slider to the end): nothing cut
      off or overlapping.
- [ ] VoiceOver on: every button says what it does; the card can be kept or tossed without swiping.
- [ ] Dark mode: every screen is readable.
- [x] (owner, 2026-11-13, build 16) Grid/list button on Home (build 16 on): press it at the very top (nothing moves, the cards above the first
      month stay), then scrolled halfway down and at the very bottom, there and back each time: the month that was
      at the top of the screen is still at the top, at once, with no second jump.
