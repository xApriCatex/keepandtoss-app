// On the phone: small files in the app's own documents folder (screen preferences, the purchase backup, and 1.1.0's
// choices files until the one-time import into the database has removed them, db.ts), and the keychain (the daily
// count's mirror, the purchase cache). The choices themselves live in the database (sqlite.native.ts).
import { Directory, File, Paths } from 'expo-file-system';
import * as SecureStore from 'expo-secure-store';

/** The file of exactly this name. Null only when it is not there; a file that is there but cannot be read throws, so
 *  the caller never mistakes it for "nothing saved" and overwrites it. It never falls back to the ".old" copy (round 5
 *  of 2026-11-25, rule 43ev: a main file iOS briefly could not see let an older Toss of a rescued photo back into the
 *  Bin). The caller reads the copy by its own name, and treats it as older. */
export async function readText(name: string): Promise<string | null> {
  const f = new File(Paths.document, name);
  // Timed (rule 43fc): a read the phone never answers counts as "could not read", never as "nothing saved".
  if (f.exists) return await limit(f.text(), READ_MS, `${name}: no answer`);
  // "Not there" can also mean "there but out of reach just now" (the re-read 6 of 2026-11-25: iOS's existence check
  // answers no for a file it cannot get at). The folder's own list settles it: a file it names, or a list that cannot
  // be read, is never taken for "nothing saved", which the next save would write over in full.
  let names: string[];
  try {
    names = new Directory(Paths.document).list().map(e => e.name);
  } catch {
    throw new Error(`${name}: the folder cannot be listed`);
  }
  if (names.includes(name)) throw new Error(`${name}: there but out of reach`);
  return null;
}

/** Writes a temporary file, moves the current file aside, swaps the new one in, then drops the old one. Whenever
 *  the app is stopped, either the main file or the ".old" copy is complete; the caller reads the copy when the main
 *  file is not there.
 *  Throws when the write fails (a full phone, say), so the caller can keep the change and try again. */
export function writeText(name: string, text: string): Promise<void> {
  return inTurn(name, (live, tmpName) => writeNow(name, text, live, tmpName));
}

/** Writes and removals of one file run one at a time (round 3, N1): two overlapping saves shared one ".tmp" and
 *  ".old", so the older one's failed move and cleanup could delete the newer save. */
const turns = new Map<string, Promise<unknown>>();
/** Each job's number, per file (round 4 of 2026-11-25): a job that has not finished in JOB_MS is abandoned, so a write
 *  that never answers no longer holds every later one back. An abandoned job checks its number after every wait and
 *  stops there, so its late steps never touch what a newer job wrote; while one is still out, newer jobs write their
 *  own temporary file, never the one it may still be writing. */
const gens = new Map<string, number>();
const abandoned = new Map<string, number>();
const JOB_MS = 8000;
type Job<T> = (live: () => boolean, tmpName: string) => Promise<T>;
function inTurn<T>(name: string, job: Job<T>): Promise<T> {
  const start = (): Promise<T> => {
    const g = (gens.get(name) ?? 0) + 1;
    gens.set(name, g);
    const live = () => gens.get(name) === g;
    const tmpName = abandoned.get(name) ? `${name}.${g}.tmp` : `${name}.tmp`;
    const work = Promise.resolve().then(() => job(live, tmpName));
    return new Promise<T>((res, rej) => {
      let done = false;
      const t = setTimeout(() => {
        done = true;
        if (live()) gens.set(name, g + 1); // abandoned: its next step finds it is no longer the live job
        abandoned.set(name, (abandoned.get(name) ?? 0) + 1);
        void work
          .catch(() => {})
          .then(() => {
            const n = (abandoned.get(name) ?? 1) - 1;
            if (n > 0) abandoned.set(name, n);
            else abandoned.delete(name);
          });
        rej(new Error(`${name}: no answer`));
      }, JOB_MS);
      (t as { unref?: () => void }).unref?.();
      work.then(
        v => {
          if (done) return;
          done = true;
          clearTimeout(t);
          res(v);
        },
        e => {
          if (done) return;
          done = true;
          clearTimeout(t);
          rej(e);
        },
      );
    });
  };
  const run = (turns.get(name) ?? Promise.resolve()).then(start, start);
  const tail = run.catch(() => {});
  turns.set(name, tail);
  void tail.then(() => {
    if (turns.get(name) === tail) turns.delete(name);
  });
  return run;
}

/** Stops an abandoned job before its next step. */
function check(live: () => boolean) {
  if (!live()) throw new Error('abandoned');
}

async function writeNow(name: string, text: string, live: () => boolean, tmpName: string): Promise<void> {
  const tmp = new File(Paths.document, tmpName);
  try {
    if (tmp.exists) tmp.delete();
    tmp.create();
    await tmp.write(text);
    check(live);
    const f = new File(Paths.document, name);
    const old = new File(Paths.document, `${name}.old`);
    if (f.exists) {
      if (old.exists) old.delete();
      await f.move(old);
      check(live);
    }
    await tmp.move(new File(Paths.document, name));
    check(live);
    if (old.exists) old.delete();
  } finally {
    // A temporary file of its own that was never swapped in is not left behind. Looked up by its name again: a move
    // points the File object at the main file.
    // An abandoned job removes its ordinary one too (the re-read 6 of 2026-11-25: it kept the old choices after Start
    // over); no newer job uses that name while this one is still out.
    const left = new File(Paths.document, tmpName);
    if ((tmpName !== `${name}.tmp` || !live()) && left.exists) left.delete();
  }
}

/** Removes a file and its leftover copies (".bad": a damaged 1.1.0 choices file it moved aside). Missing files are
 *  fine. */
export function removeText(name: string): Promise<void> {
  return inTurn(name, () => removeNow(name));
}

async function removeNow(name: string): Promise<void> {
  // Rule 42w: each copy is tried on its own, so one that cannot go now does not keep the others; then the failure is
  // reported, so the caller can try again.
  let failed: unknown = null;
  for (const n of [name, `${name}.old`, `${name}.tmp`, `${name}.bad`]) {
    try {
      const f = new File(Paths.document, n);
      if (f.exists) f.delete();
    } catch (e) {
      failed ??= e;
    }
  }
  if (failed) throw failed;
}

/** Rule 40b: a keychain read that fails is tried three times, then throws. It is never returned as "nothing stored",
 *  which would let the next write replace the real value (today's used free decisions). */
export async function readSecret(key: string): Promise<string | null> {
  let last: unknown = null;
  for (let i = 0; i < 3; i++) {
    try {
      // Rule 43fc: each try has its own time limit. One that ran out is not tried again (the keychain answers in
      // turn, so a second try would only queue behind the first) and throws: "could not read", never "nothing".
      return await limit(SecureStore.getItemAsync(key), SECRET_MS, `${key}: the keychain did not answer`);
    } catch (e) {
      last = e;
      if (e instanceof NoAnswer) break;
    }
  }
  throw last;
}

/** Throws when the keychain refuses (C3, M1): the caller must know the value was not kept, so it can try again.
 *  Rule 43fc: the caller is answered within SECRET_MS. A write that ran out is reported as not kept, and a newer
 *  write of the same key is only sent once the older one has really finished, so a late older value can never land
 *  over a newer one. */
const secretTurns = new Map<string, Promise<unknown>>();
export function writeSecret(key: string, value: string): Promise<void> {
  const prev = secretTurns.get(key) ?? Promise.resolve();
  const native = prev.then(() => SecureStore.setItemAsync(key, value));
  const tail = native.catch(() => {});
  secretTurns.set(key, tail);
  void tail.then(() => {
    if (secretTurns.get(key) === tail) secretTurns.delete(key);
  });
  return limit(native, SECRET_MS, `${key}: the keychain did not answer`);
}

const READ_MS = 8000;
const SECRET_MS = 8000;
class NoAnswer extends Error {}
/** The promise's answer if it comes within ms; otherwise a NoAnswer error, and its late answer is dropped. */
function limit<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  return new Promise<T>((res, rej) => {
    let done = false;
    const t = setTimeout(() => {
      done = true;
      rej(new NoAnswer(what));
    }, ms);
    (t as { unref?: () => void }).unref?.();
    p.then(
      v => {
        if (done) return;
        done = true;
        clearTimeout(t);
        res(v);
      },
      e => {
        if (done) return;
        done = true;
        clearTimeout(t);
        rej(e);
      },
    );
  });
}
