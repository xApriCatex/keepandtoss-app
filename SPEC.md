# Keep & Toss — spec (v1)

Store name "Keep & Toss: Photo Cleaner", home-screen name "Keep & Toss". Bundle id `app.keepandtoss`,
unlock product `app.keepandtoss.unlimited` (non-consumable, $4.99). iPhone only, portrait, iOS 17+.

## Promise
Sort your camera roll one photo at a time: swipe right to keep, left to toss. Nothing is deleted until you
look over the bin and press Delete; iOS then asks once and moves them to Recently Deleted (30 days to change
your mind). No ads, no account, nothing leaves the phone.

## Screens (one job each)
1. **Welcome** (first launch only): three lines (swipe right keep, left toss; nothing deleted until you
   confirm; photos never leave your iPhone) and one button "Allow photo access". Denied: a line and an
   "Open Settings" button.
2. **Home**: list of sessions with progress bars. Months, newest first ("October 2026 · 312 · 40%").
   Above them, Unlimited extras: "Screenshots", "Videos" (locked rows show a small lock, open the unlock sheet).
   A bin bar at the bottom when the bin has photos: "Bin · 23 · Review". Limited access banner: "Keep & Toss
   sees only the photos you picked · Choose more". Gear opens Settings. Header line: total moved to
   Recently Deleted.
3. **Swipe** (a session): one big card, the next two peeking behind. Drag; past ~30% width or a quick flick
   decides. Label "KEEP"/"TOSS" fades in with the drag. Three buttons under the card: Toss, Undo, Keep (also
   the VoiceOver path). Top: session title, "12 of 312", bin count chip (opens Bin). Video cards show a
   duration badge. End of session: "All sorted" with Review bin / Back. Free daily cap reached: card replaced
   by "That's today's 100" + Unlock Unlimited + "Comes back at midnight".
4. **Bin** (review grid): every tossed photo, three columns. Tap a photo to put it back (kept). Button
   "Delete 23 photos" → iOS confirm → moved to Recently Deleted. A line explains Recently Deleted.
5. **Settings**: Unlimited (status or Unlock), Restore purchase, Choose which photos (limited access only),
   Help, Privacy, Start over (forgets kept/tossed marks; deletes nothing), version.
6. **Unlock** (sheet): "Unlimited — $4.99 once, not a subscription". Unlimited swipes, Screenshots and Videos
   sessions. Buy, Restore, Not now.

## Rules
- Free: 100 decisions a day (keep or toss; undo gives one back). Deleting is always free. Day = local date.
- Marks (kept, tossed) persist in a JSON file in the app's documents folder; ids not in the library are dropped.
- Bin is global (all sessions). Delete is one batch; "Don't Allow" leaves the bin as it was.
- Counter counts photos moved to Recently Deleted. Never says "freed" (Guideline 1.1.6 accuracy).
- Library changes (photo taken, deleted elsewhere, more photos shared) reload the list.
- Haptics: light tap on each decision, success on delete. Reduce Motion: no fly-off animation, a fade.
- Dynamic Type everywhere; buttons ≥ 44 pt; VoiceOver labels on cards and buttons.

## Not in v1
Similar-photo detection, iPad, Android, albums, iCloud-only download progress, sharing.
