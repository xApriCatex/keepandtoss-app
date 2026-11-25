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
     made at (`seq`). "Photos says X is gone" removes X's mark only if `seq[X]` is the same as when Photos was asked,
     so a photo rescued or re-marked meanwhile keeps its newer choice;
   - **identity checks** for everything else: the access epoch, the deletion count, the Start-over count, and the
     frame index entry itself (an entry replaced by a newer scan is not pruned by an older answer);
   - **fail closed**: an answer that cannot be checked (no reply, access changed) changes nothing, or hides, never
     shows or deletes.
4. **Saving is a single loop that writes snapshots.** Each pass takes one snapshot of the model, writes the files
   from it, then reports back with a command (`savedMarks(version)`). A file is "clean" when the version on disk is
   the version in memory; the loop runs until everything is clean. Writes never race each other because there is only
   one loop. The daily count is written only after the choices it paid for are on disk (or are already clean).
5. **Atomic writes.** Each file is written to a temporary name and moved over the old one (`storage.native.ts`, with
   a `.old` copy as a fallback for a crash mid-move); the keychain write is a single key. A reader always sees a whole
   old file or a whole new one.
6. **A failed read locks saving.** A file that exists but cannot be read (phone locked after restart, damaged bytes)
   is never treated as "nothing saved": that file is not written over, the app shows the save warning with Try again,
   and choices made meanwhile are merged in when a read works (the newer choice wins). Damaged bytes are copied aside
   first. A damaged daily count counts as "used up today", never as a fresh allowance.
7. **Delete by identity checked at the last moment.** The list sent to iOS is rebuilt from the current model right
   before the call: still tossed, not kept, still visible. With limited access Photos is asked again first. After the
   call, only what Photos really deleted is removed.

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
