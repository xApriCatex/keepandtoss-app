// On the phone: marks live in a file in the app's own documents folder; the daily count lives in the keychain.
import { File, Paths } from 'expo-file-system';
import * as SecureStore from 'expo-secure-store';

/** The main file, or the previous copy if the app was stopped between the two steps of a save. Null only when
 *  neither file is there; a file that is there but cannot be read throws, so the caller never mistakes it for
 *  "nothing saved" and overwrites it. */
export async function readText(name: string): Promise<string | null> {
  for (const n of [name, `${name}.old`]) {
    const f = new File(Paths.document, n);
    if (f.exists) return await f.text();
  }
  return null;
}

/** Writes a temporary file, moves the current file aside, swaps the new one in, then drops the old one. Whenever
 *  the app is stopped, either the main file or the ".old" copy is complete, and readText falls back to the copy.
 *  Throws when the write fails (a full phone, say), so the caller can keep the change and try again. */
export async function writeText(name: string, text: string): Promise<void> {
  const tmp = new File(Paths.document, `${name}.tmp`);
  if (tmp.exists) tmp.delete();
  tmp.create();
  await tmp.write(text);
  const f = new File(Paths.document, name);
  const old = new File(Paths.document, `${name}.old`);
  if (f.exists) {
    if (old.exists) old.delete();
    await f.move(old);
  }
  await tmp.move(new File(Paths.document, name));
  if (old.exists) old.delete();
}

/** Removes a file and its leftover copies. Missing files are fine. */
export async function removeText(name: string): Promise<void> {
  // Rule 42w: each copy is tried on its own, so one that cannot go now does not keep the others; then the failure is
  // reported, so the caller can try again.
  let failed: unknown = null;
  for (const n of [name, `${name}.old`, `${name}.tmp`]) {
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
      return await SecureStore.getItemAsync(key);
    } catch (e) {
      last = e;
    }
  }
  throw last;
}

/** Throws when the keychain refuses (C3, M1): the caller must know the value was not kept, so it can try again. */
export async function writeSecret(key: string, value: string): Promise<void> {
  await SecureStore.setItemAsync(key, value);
}
