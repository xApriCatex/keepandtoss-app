# Save layer playbook: one writer over slow storage

Keep & Toss holds the person's Keep/Toss choices, the Bin, the burst-frame index and the daily free count. All of it
lives in memory and is saved to files (and the keychain) that are slow, can fail, and can be read late. Five outside
reads (2026-11-24) found the same kind of fault five times: two pieces of async work each read the state, waited, and
wrote back what they had read, so the second undid the first. This is how mature apps avoid that class, and what this
app does.

## The proven pattern (Redux/Elm reducers, actor model, event sourcing, SQLite's own write lock)

1. **One writer.** Exactly one place holds and replaces the state: `dispatch(command)` in `src/lib/store.ts`. Nothing
   else assigns it. A test reads the source and fails if a second assignment appears.
2. **Every change is a pure function** `model -> model` (`src/lib/model.ts`). Commands run one at a time, in order,
   synchronously, so no command ever sees a half-made change. Pure functions are tested without timers or mocks.
3. **Long work runs outside, and comes back as a command that re-checks.** A Photos query, an access check, a file
   read or the delete prompt is awaited *outside* the writer. Its answer is handed to a command that compares what it
   was asked about with what is true *now* before applying anything:
   - **one version counter** `v`, bumped by every change, and for each marked photo the version its present mark was
     made at (`seq`), so an old answer never overrides a newer choice;
   - **no lookup ever removes a choice.** A photo Photos does not list now (deleted, restored later, outside a Limited
     selection, or listed in an older snapshot than the latest change notice) keeps its mark, out of view. Only a
     delete Photos confirms for that photo ends its choice. A lookup older than the latest change can only hide, and a
     frame a lookup took out of view (`pulled`, with the version) is never put back by a scan begun before it;
   - **identity checks** for everything else: the access epoch, the deletion count, the Start-over count, and the
     frame index entry itself (an entry replaced by a newer scan is not pruned by an older answer);
   - **fail closed**: an answer that cannot be checked (no reply, access changed) changes nothing, or hides, never
     shows or deletes.
4. **Saving is a single loop that writes snapshots.** Each pass takes one snapshot of the model, writes the files
   from it, then reports back with a command (`savedMarks(version)`). A file is "clean" when the version on disk is
   the version in memory; the loop runs until everything is clean. Writes never race each other because there is only
   one loop. The daily count and the deletion total travel inside the choices file, so one atomic write records a
   choice and what it cost together (round 4, below).
   **Repairs run once**: a damaged copy found at launch is rewritten at once, never re-applied at every launch.
   **The slow-save warning uses a clock that never goes backwards** (`performance.now`), never the phone's date.
5. **Atomic writes.** Each file is written to a temporary name and moved over the old one (`storage.native.ts`, with
   a `.old` copy as a fallback for a crash mid-move). A reader always sees a whole old file or a whole new one.
   **Every native call has a time limit** (`io()` in `store.ts`, `JOB_MS` in `storage.native.ts`): a write that never
   answers is given up on, its job number goes stale, and its late steps stop before they touch a newer job's file. The
   delete prompt and the system access prompt are the only calls without one (the person may take as long as they like,
   and the delete freeze must hold until Photos answers).
6. **A failed read locks saving.** A file that exists but cannot be read (phone locked after restart, damaged bytes)
   is never treated as "nothing saved": that file is not written over, the app shows the save warning with Try again,
   and choices made meanwhile are merged in when a read works (the newer choice wins). Damaged bytes are copied aside
   first. A damaged daily count counts as "used up today", never as a fresh allowance.
7. **Delete by identity checked at the last moment.** The list sent to iOS is rebuilt from the current model right
   before the call: still tossed, not kept, still visible. With limited access Photos is asked again first. After the
   call, only what Photos really deleted is removed. **While a delete is out, its photos are frozen:** the list is
   frozen in the same step it is made (`sending`), and Undo, set Undo, rescue, Keep and Start over are refused for
   them with a plain message until Photos answers; its answer is then applied to those same photos, by identity.

## Round 4 (2026-11-25): one store, the keychain only a mirror

**Decision.** `marks.json` alone holds the choices, the deletion total and today's free count, written in one atomic
write. The keychain keeps a copy of the highest count per day so a reinstall does not hand out a fresh 100. It is
written after the file, best effort, and only ever upward; a failure there is only logged. It is read once at
start-up. Undo never touches it. Every refund, rollback and reconcile path between the two is deleted.

**Why.** Five outside reads in a row found new ways for the two stores to disagree: a refund on one side and not the
other, a rollback that raced a newer write, a reconcile that read one store late. Each fix added a path, and each path
was a new place to disagree. Two stores that must agree only become safe with a transaction across both, which iOS does
not offer for a file and the keychain. One store with one write cannot disagree with itself.

**What the count is.** The count in the choices file wins whenever it is valid. The keychain fills in only when the
file holds none: a fresh install, a reinstall, an old file from before round 4, or a file that cannot be read or holds a
damaged count. A damaged count in the file counts the day as used up. (The brief said "the higher of the two"; that
would take back every Undo refund at the next start-up, because the keychain never goes down, so the file wins.)

**Accepted, and why.**
- A reinstall after an Undo can come back with the higher count from before the Undo. It is the owner's side of the
  trade: free swipes are never handed out twice, at the cost of a refund now and then lost across a reinstall.
- A keychain read that fails followed by a mirror write can lower the keychain to the file's true count. It is still
  the truth about today; only the reinstall copy of a day's peak is lost.
- A late, older keychain write can land after a newer one. Same reach: the reinstall copy only.
- `b.gone` (photos Photos confirmed deleted) protects only the running session; a choices file read later in that
  session is filtered by it, and Photos itself no longer lists those photos after a restart.
- A Smart-Clear-less delete whose after-check fails or never answers reports nothing deleted: those photos keep their
  Toss and the deletion total undercounts. Wrongly dropping a choice for a photo that may still be there is worse.

**Re-read 6 fixes (each with a test that failed on e1c9436).** A failed write now gives a change made during it its own
pass at once. A file iOS says is "not there" is checked against the folder's own list, so a file out of reach is never
taken for a fresh install and written over. The `.old` copy beside a damaged main file is older than it: its Keeps
stand, its Tosses are kept aside with the damaged bytes (not put back in the Bin), and today counts as used up. The
Smart-Clear-less delete times its first listing and asks Photos by id about each photo missing from the second, so a
photo only out of view keeps its Toss. An abandoned write removes its own temporary file.

## Round 5 (2026-11-25): the older copy brings back Keeps only, and a last gate on Empty Bin

Re-read 7 (reports/kt-save-rebuild-reread7-2026-11-25.md, on 87a0400) found two more ways for a rescued photo to come
back to the Bin from `.old` and be deleted. Round 5 (fa9fdf3) closes the class rather than the two sequences.

- **`.old` restores Keeps only (rule 43ev).** `readText` reads the exact name and never falls back; the store reads
  `marks.json`, then `marks.json.old` by its own name. Anything from `.old`, and the Tosses of a main file repaired
  around dropped entries, are **held**: shown in the Bin with a Check badge and a plain note, saved in a `held` key,
  never deleted until the person taps "Toss these again". Today counts as used up (the copy's count may be behind).
- **A damaged main is moved to `marks.json.bad`, never deleted,** and a later good write removes `.old` and `.bad`.
  A repair that fails halfway therefore leaves the evidence, and its `.old` is still only a source of Keeps.
- **The last gate (rule 43ew).** `model.sendable` lets a photo go only if the choices are loaded and not locked, it
  is tossed, not kept, not held, and its Toss is in the main file as this run last read or wrote it (`b.diskTossed`:
  set by a main-file read, narrowed while a write is out, set by the write that lands). `deleteBegin` and the list
  made right before the call both check it, and Empty Bin first waits up to 3 s for a save under way. The random
  harness checks at every delete that each photo sent is in the Toss list of the bytes on disk, not held, and the app
  not locked (switching the gate off in a scratch copy makes it fail within a few seeds).
- **Re-read 7 Mediums.** The Smart-Clear-less delete (Expo Go only) reports nothing as deleted: "Asset not found" also
  means out of view, and the reload that follows settles what really went. The daily count keeps a `floor`: a day
  pushed out of the 14-day history, or a day whose count was damaged, is used up, so moving the clock back never
  refills it (this also closes "a count repaired from the mirror forgets yesterday"). The older genuine Toss that
  lived only in the archive now comes back held, so the person can toss it again.

## Round 6 (2026-11-25): a note for saves that fail, held photos named one by one

Re-read 8 (reports/kt-save-rebuild-reread8-2026-11-25.md, on fa9fdf3) found three High. Round 6 (524c9e2) fixed them,
each with a test that fails on fa9fdf3:
- **"Toss these again" names the photos.** `confirmHeld` needs the ids; the Bin passes only the held photos it shows,
  so one out of a Limited choice stays held.
- **The hold note (`marks.hold.json`).** `b.maybeDisk` is every Toss the main file may hold as an ordinary one. After a
  marks write fails, the note lists those that are no longer ordinary Tosses here (rescued, deleted, held); the next
  launch holds each. A damaged note holds every Toss; an unreadable one locks the choices. A note found is written into
  the file as held at once, and removed when a later write leaves nothing to list.
- **Unproven deletes are held.** A photo sent but not confirmed gone (Expo Go's fallback; a partial Smart Clear answer)
  is held, so one restored from Recently Deleted needs "Toss these again".
- **A failed write closes the gate** (`marksWriteFailed`) until a write lands.

**Re-read 9 (reports/kt-save-rebuild-reread9-2026-11-25.md, on 524c9e2): verdict hold. Not fixed (the brief stopped
the rounds here).** All need a save to fail and the app to close before a retry, or a damaged note; in each the photo is
shown in the Bin before Delete, and iOS keeps deleted photos in Recently Deleted for 30 days.
- High: Start over while the file is locked drops the read result, so a failed write then removes a valid note; the old
  Toss comes back after a restart.
- High: a rescue newer than both the file and the note: the note write also fails or takes over 3 s; an older snapshot
  lands while the rescue's write waits and the app closes; a second rescue while the first note waits; Expo Go hold not
  yet saved when the photo is restored.
- High: a note reading `[]` or `[""]` (never written by the app; only a damaged file) is taken as "nothing held".
- Medium: while the native swap's last move is still out, the gate can send a genuine Toss with only `.old` on disk; a
  late note removal can leave a fully saved Toss marked Check; an unreadable note blocks Start over; reverse id
  migration (`["A"]` note beside `ph://A`).
- Read-8 Mediums 2-5 still open: repair allowance and damaged bytes; Undo after a locked read loses a held Toss; Expo Go
  Limited cannot empty the Bin; web preview tabs and storage.

**The way out is not a tenth patch.** Nine reads have each found a new sequence in the same class: a protection that
lives in memory or in a second file can always be lost by a failure plus a close. The proven designs either make each
decision durable before the screen shows it (write-ahead log: append the decision, fsync, then update the UI, as SQLite
and every journaling store do) or never act without the person seeing the exact list (what the Bin and iOS's own prompt
already do). Recommended next round: one append-only decision log written before a rescue is shown as done, replacing
the main file, `.old`, `.bad` and the hold note, with the gate reading only the log. Owner call.

**Open by design after round 5.**
- `Asset.delete` has no time limit: while iOS holds the delete prompt, Rescue and Start over are refused for those
  photos. A time limit would release the freeze while the request may still land, which could delete a photo rescued
  in the meantime. Proving a real hang needs a device.
- Over 100 free decisions in a day after a reinstall when the last mirror write was missed: the keychain is a best
  effort mirror (round 4); closing it would put the keychain back in the save path.

**Also still open from re-read 6 (Medium or Low, none deletes a kept photo; owner call whether to work on them):**
- Over 100 free decisions in a day is possible after a reinstall when the last mirror write was missed (a wholly
  damaged file now counts today as used up). One or a few swipes, rare; the file is still the truth.
- A burst frame deleted in Photos can come back to the Bin after a restart through a cached scan or a late index read;
  Empty Bin then asks iOS to delete a frame that is already gone (nothing real is lost).
- A real frame can stay out of view after a failed Limited lookup or past the last 500 checked deletions, until the
  next full reload finds it. Its choice is not lost.
- An archive read that succeeds after the 3 s wait keeps the "cannot save" lock until Try again; a Start over cleanup
  that succeeds late keeps the warning until a second tap.
- On iOS the keychain and file writes share one native queue: a keychain call that hangs can hold a choices-file save
  past its time limit (the warning shows; Try again saves once it frees).
- An archived fragment shaped exactly like the archive envelope loses its original formatting.

## Would a small database (expo-sqlite) beat this?

Not here, for now. SQLite gives transactions and a write lock, which is what the serial queue already gives for one
process with three small files. It would add a native module (a new build and robot run), a migration from the
current files, and it would not cover the keychain count (which must survive a reinstall). The ordering faults were
in the app's own async logic, which a database would not have fixed: the reads from Photos still come back late and
still need the version re-check. Revisit if the marks grow past what one JSON file writes quickly (tens of thousands
of choices, measured by `extremes.test.ts`) or if a second process (a widget, a background task) needs to write.

## Rules for new code

- Never keep state in module variables outside the model; add a field to `State` (what screens see) or `Book`
  (bookkeeping) instead.
- Never write `model =` anywhere but `dispatch`.
- An `await` inside a command is impossible by construction; any function that awaits must end in a `dispatch` whose
  command re-checks what it relies on.
- Every new kind of answer from outside needs a test in `store-interleave.test.ts` that lands it late.
- Every new command that changes a choice checks `frozen` (a Photos delete outstanding) and says why when it refuses.
- A fix to a sequence an outside read found gets a test that fails on the code before the fix (run it on a worktree
  of the old commit), not only one that passes after.
- Apply a platform's answer in the same command that receives it; follow-up lookups only narrow what stays hidden.
- Anything Photos confirmed deleted goes in `b.gone` and every later read of saved choices filters it out.
- Nothing is sent to Photos for deletion that `sendable` refuses; a new path to deletion goes through `deleteList`.
- A choice that comes from any copy other than the main file as read or written by this run is held, never acted on.
- Never add a second place that must agree with the choices file. If a copy elsewhere is needed (the keychain for a
  reinstall), it is a mirror: written after the file, best effort, only ever upward, read once at start-up, and its
  failure is a log line, never a save warning or a reason to hold a choice back.
- Frames kept out of view (`b.unshared`) leave it only on a positive answer that they exist.
- Side jobs go through `side()`, which waits for the job before it only up to STALL_MS.
