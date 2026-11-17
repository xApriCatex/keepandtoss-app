// Asking for a rating: Apple's own prompt, only after someone has emptied the bin a second (and a fifth) time,
// so they have seen the app work. iOS itself shows it at most three times a year.
import { AppState } from 'react-native';
import * as StoreReview from 'expo-store-review';

import { readText, writeText } from './storage';

const FILE = 'batches';
const ASK_AT = new Set([2, 5]);

let batches: number | null = null;
async function count(): Promise<number> {
  if (batches === null) {
    const n = Number(await readText(FILE).catch(() => null));
    batches = Number.isFinite(n) && n > 0 ? n : 0;
  }
  return batches;
}

let due = false;

/** Call after the bin was emptied (a real, non-empty delete). Marks a rating as due on the 2nd and 5th time. */
export async function noteEmptied(): Promise<void> {
  const n = (await count()) + 1;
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
