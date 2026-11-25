// Asking for a rating: Apple's own prompt, only after someone has emptied the bin a second (and a fifth) time,
// so they have seen the app work. iOS itself shows it at most three times a year.
import { AppState } from 'react-native';
import * as StoreReview from 'expo-store-review';

import { readText, writeText } from './storage';

const FILE = 'batches';
const ASK_AT = new Set([2, 5]);

let batches: number | null = null;
/** The saved count, or null when it could not be read (rule 43ci): then nothing is written over it, and the next
 *  emptying reads it again. Only a file that is truly missing counts as zero. */
async function count(): Promise<number | null> {
  if (batches === null) {
    let raw: string | null;
    try {
      raw = await readText(FILE);
    } catch {
      return null;
    }
    const n = Number(raw);
    batches = Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
  }
  return batches;
}

let due = false;

/** Call after the bin was emptied (a real, non-empty delete). Marks a rating as due on the 2nd and 5th time. */
export async function noteEmptied(): Promise<void> {
  const known = await count();
  if (known === null) return;
  const n = known + 1;
  batches = n;
  writeText(FILE, String(n)).catch(() => {});
  if (ASK_AT.has(n)) due = true;
}

/** Call once the bin screen has closed, however it was left (Done, Back, swipe back). Asks at most once per mark. */
export async function askIfDue() {
  if (!due) return;
  due = false;
  try {
    if (!(await StoreReview.isAvailableAsync())) return;
    // Rule 43l: the person may have left the app while we asked; never prompt in the background. Kept for next time.
    if (AppState.currentState !== 'active') {
      due = true;
      return;
    }
    await StoreReview.requestReview();
  } catch {}
}
