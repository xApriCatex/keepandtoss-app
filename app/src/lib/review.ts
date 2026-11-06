// Asking for a rating: Apple's own prompt, only after someone has emptied the bin a second (and a fifth) time,
// so they have seen the app work. iOS itself shows it at most three times a year.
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

/** Call after the bin was emptied. Returns whether this is a moment to ask for a rating. */
export async function noteEmptied(): Promise<boolean> {
  const n = (await count()) + 1;
  batches = n;
  writeText(FILE, String(n)).catch(() => {});
  return ASK_AT.has(n);
}

export async function askForRating() {
  try {
    if (await StoreReview.isAvailableAsync()) await StoreReview.requestReview();
  } catch {}
}
