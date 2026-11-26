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

The answer above was "not yet". It changed on 2026-11-25: nine outside reads in a row each found a new way the
hand-made file layer (main file, `.old` copy, hold note, copy-aside file, Start-over note) could delete a photo the
person had kept or rescued. Every one came from the file layer keeping several files in step. The owner approved the
move; the section below is how it is built.

## SQLite layer (2026-11-25)

Sources: Expo's expo-sqlite reference for SDK 58 (docs.expo.dev/versions/v58.0.0/sdk/sqlite), SQLite's own pages
on WAL (sqlite.org/wal.html), atomic commit (sqlite.org/atomiccommit.html) and `PRAGMA user_version`, and Apple's
File System Programming Guide and data-protection notes.

**Version.** `expo-sqlite ~58.0.18`, the line `npx expo install` picks for SDK 58. No other package changed. Tests run
the real SQLite engine compiled to WebAssembly (`sql.js`, dev only) behind the same adapter (`__mocks__/expo-sqlite.ts`),
so transactions, rollback, triggers and constraints are SQLite's own, not a stand-in's.

**Transactions on iOS.** `withTransactionAsync` runs its task on the shared connection: any other query the app
starts while it is open joins the transaction, so an unrelated write can be committed or rolled back with it. Expo's
docs say so and recommend `withExclusiveTransactionAsync`, which opens its own connection: nothing outside the task can
run inside it, and a write elsewhere while it is open fails with "database is locked" instead of joining. Every write
here uses the exclusive form (`sqlite.native.ts`, `tx`). The serial queue in `store.ts` already runs one command at a
time, so the lock is never contended in practice; it is the guarantee, not the scheduler.

**One command, one transaction, shown after commit.** Every command from the serial queue (a decision, an Undo, a
rescue, Toss again, Start over, a Smart Clear set) is written in one transaction, and the screen changes only after
it commits. A write that fails rolls back whole: the screen keeps showing what is saved, and the save warning shows.
There is nothing owed to retry, because nothing was shown. A commit that is slow shows the warning after STALL_MS
(3 s) and is never given up on (a commit cannot be abandoned half-way).

**WAL.** `PRAGMA journal_mode = WAL` on every open (a no-op once set; the mode is stored in the file). A commit is one
append to the log; a kill mid-write leaves the last commit whole, and readers never block the writer.

**Migrations.** `PRAGMA user_version` holds the schema version, and `migrate` runs inside the load's transaction, so a
kill during a migration leaves the old version and the next launch does it again. A database from a newer app is
refused (read as "cannot be read", never as "nothing saved"). Each later version is one step: `if (v < 2) { ... }`.

**Where the file lives.** expo-sqlite's default folder, `Documents/SQLite`, inside the app's own container. iOS never
purges Documents (only Caches and tmp), and it is in the phone's backups, so a restore brings the choices back.

**The locked phone.** iOS keeps app files encrypted until the first unlock after a restart (data protection). A
background launch before then cannot open or read the database. That is treated exactly as the old unreadable file
was: the app opens with the saved choices locked (`marksLocked`), the Try again bar shows, and no decision, Undo,
rescue, Start over or Empty Bin is accepted until a read succeeds. The load itself is timed (LOAD_MS, 15 s): a read
that hangs leaves the splash screen and opens locked; abandoning it is safe because nothing is written while locked,
and a late commit of its import is found by the next read.

**Schema.** One row per decision (`decision`: keep or toss, with when and from where); per-day charges (`charge`); the
lifetime deletion total (`tally`); the photos out with Photos (`pending`, the freeze); the holds (`hold`); the burst
frame index (`frame`); and single values (`meta`: the import state, today's day, the bytes of a damaged 1.1.0 file).
The rules that keep a photo safe are triggers, so no mistake in the code above can break them: a hold is always of a
Toss; only a Toss that is not held can be put out to Photos; a decision out with Photos cannot be changed or removed
until Photos answers; a Keep clears its hold.

**Empty Bin.** One transaction reads the Tosses from the database (not from the screen), keeps only those that are
Tosses, not held and not already out, and records them in `pending` before anything is sent. Photos' answer is
applied by photo id in its own transaction: the deleted ones lose their decision and add to the total; the rest
leave `pending`. A kill between the two leaves `pending` rows; the next launch turns each into a hold (Photos may or
may not have deleted it), so it is never sent again without the person tossing it again.

**The one-time import of 1.1.0's files.** On the first launch that finds no import mark, the files are read (outside
any transaction, with a time limit on each read), then one transaction checks again that no import has landed,
writes everything (choices, the burst frame in the Bin, the deleted total, today's count, the damaged bytes), and sets
the import mark to `done` in the same commit. A kill at any point leaves either nothing or all of it. The old files
stay until a later launch reads `done`, removes them and sets `clean`. Tosses that came from a damaged main file's
older copy, or from a backup copy alone, come in held: shown in the Bin, never sent until tossed again. The tests use
`fixtures/saved-v1.1.0.json`, made by the live 1.1.0 build's own code, not by hand.

**What stays from the file layer.** The serial queue (one command at a time); the keychain one-way mirror of today's
count (written after the commit, best effort, never awaited, only upward, read once at start-up); the freeze; the
rule that a stale lookup from Photos never erases a decision; the final deletion gate. Everything else (the `.old`
copy, the hold note, the copy-aside file, the Start-over note, the side jobs) is gone.

**Tests.** `store-crash.test.ts` kills the app before and after every statement of every command, and fails each
statement in turn (COMMIT included); each time the reopened app must read the state before or after the command,
never a mix, and no kept or rescued photo is ever sent. `store-interleave.test.ts` keeps the random interleaving
harness over the real engine (KT_SEEDS=200 for a long run). `store-codex-replay.test.ts` keeps every scenario from
the nine reads; the ones the database makes impossible are rewritten to test the new behaviour and say "impossible by
design" in their names. `upgrade-v110.test.ts` imports the real 1.1.0 sample and kills the import at every statement.

**Outside read 1 of the SQLite layer (reports/kt-sqlite-read1-2026-11-25.md, 4 High, 6 Medium) and what changed.**
- *A transaction can report failure after its COMMIT landed* (iOS closes the connection on some errors after the
  commit). So "failed" means "unknown": after any failed transaction the store reads the database again at once. If
  it holds what was wanted, the write counts as saved; if it holds something else, that is what is saved and the model
  takes it on top of its own later changes (`db.merge`, `C.adopt`, one rule: a field the model changed since the last
  known commit wins, otherwise the database's value; a photo out with Photos keeps the database's). If the read fails
  too, the store is `unsure`: the next transaction reads inside itself and merges, and no decision or Empty Bin is
  worked out until that has worked. Empty Bin's claim that throws reads back and frees what it may have frozen.
- *Ids are normalised before any comparison* (1.1.0 may hold one photo as "A" and "ph://A"): the import puts every id
  through the photo list's name first, and a Keep under either name wins.
- *The older copy is read beside a good main file too:* a Toss of a photo it keeps is held; beside a repaired main
  file its Keeps come back. A hold note that is not a non-empty list of photo ids holds every Toss.
- *The old files are fingerprinted per file at import.* A later launch removes them only when each one still there is
  unchanged (a removal that stopped part way is no change); otherwise they are imported again on top: Keeps applied,
  a Toss never over a Keep, new Tosses held.
- *Rows in `pending` carry the run that made them*, so a start-up read that lands late never holds a delete this run
  has out. A claim returns only the rows it recorded.
- *Counts err toward fewer free swipes:* a damaged or unreadable main file counts today as used up; the keychain
  mirror is never written until a keychain read has worked (it may hold more than the database).
- *The import's notice is kept in the database until it is dismissed* (or Start over), so a kill does not hide it.
- *Tests:* the SQLite mock's `failAfter` runs a statement (a COMMIT commits) and then reports failure;
  `store-crash.test.ts` runs it at every statement of every command beside kill-before, kill-after and fail-before.

**Outside read 2 (reports/kt-sqlite-read2-2026-11-25.md, 4 High, 4 Medium) and what changed.** Read 1's fixes were
confirmed for the sequences reported. The new findings were all about the import running a second time, and Start over.
- *The import has a third state, `removing`* (`null` → `done` → `removing` → `clean`). A launch that finds the files
  unchanged, and every Start over (in its own commit), set it before the first removal. From then on the files are only
  removed, never read or imported again, so a removal that stopped part way (or a side file's older copy left standing
  in for a removed one) can never replay old choices over newer ones. A re-import checks, inside its transaction, that
  the state is still `done`, so a slow one from an abandoned launch lands as nothing.
- *A re-import applies the hold note to every Toss the database holds* (all of them if the note is damaged); a note
  entry that is blank or a bare `ph://` counts as damaged.
- *A hold is only ever inserted against a Toss* (`INSERT … SELECT … WHERE kind = 'toss'`), so a note naming a photo
  rescued since the import is a no-op, never a trigger abort that locks the app every launch.
- *Deletes an earlier run left unanswered are settled first*, in the launch's first transaction, so a re-import never
  skips a Keep because of a stale pending row. A Keep still skipped because Photos is deleting that photo now means
  the files' fingerprint is not recorded: the import is tried again next launch.
- *Start over clears the import's notice in its own commit*, and *a Smart Clear set worked out before a Start over is
  dropped in the queue* (the reset counter is checked inside the command, and a read-back that finds choices gone
  counts as a reset), so a reset that landed in any way never has an old set saved after it.
- *Tests:* `store-codex-replay.test.ts`, "SQLite read 2"; seven of its eight cases fail on 789c06e (the eighth is
  named a guard).

Impossible by design, or out of reach (read 2):
- *Changing a 1.1.0 file between its read and the import's commit, or just before its removal* (read 2 High 1). Nothing
  writes those files once this version is installed: 1.1.0's code is gone, and the App Store cannot install an older
  version over a newer one. Only a TestFlight downgrade could, and after `clean` a Keep made in that older build would
  be lost (its Tosses would be too). Nobody outside the owner has TestFlight builds.
- *A database from the read-1 review build without the `run` column* (read 2 Medium 3): that build was never installed
  on any phone, so schema 1 is what ships.
- *Photos confirmed a delete, the save of its answer failed and the app was killed* (read 1 and 2 Medium 5): the photo
  is held and never sent again, but the lifetime deletion count misses it (a count, never a photo).

**Known limits.** Photos confirmed a delete, then the transaction saving its answer failed and the app was killed
before the next write: the photo is held (never sent again) but the lifetime deletion count misses it. Two live
stores at once are impossible by design (one JavaScript runtime, one store module). A database statement that truly never returns (not seen on iOS: SQLite runs on a native thread)
keeps its transaction open; the app stays locked, safely, until it is reopened. The browser preview keeps a small
file-based store (`db.ts`, web repo); it is not what ships.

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
- A choice that comes from any copy other than the database (a 1.1.0 backup copy, an older copy beside a damaged
  file) is held, never acted on.
- Never add a second place that must agree with the database. If a copy elsewhere is needed (the keychain for a
  reinstall), it is a mirror: written after the commit, best effort, only ever upward, read once at start-up, and its
  failure is a log line, never a save warning or a reason to hold a choice back.
- Frames kept out of view (`b.unshared`) leave it only on a positive answer that they exist.
- Every write is one exclusive transaction from the serial queue, and the screen changes only after it commits.
- A rule that keeps a photo safe goes into the schema as a trigger or constraint, not only into the code.
- A schema change is one `if (v < N)` step in `migrate`, tested from a database the previous version wrote.
- Every start-up read has a time limit, so the app never stays on its splash screen; a read that runs out opens locked.
