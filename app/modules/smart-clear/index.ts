// The phone's Smart Clear scanner (ios/SmartClearModule.swift). Null where there is no native module (web demo, tests).
import { requireOptionalNativeModule, type EventSubscription } from 'expo';

export type ScanStatus = 'done' | 'cancelled' | 'failed' | 'noaccess' | 'hot' | 'busy';
export type Phase = 'metadata' | 'compare' | 'faces';
export type Progress = { phase: Phase; done: number; total: number; finished: boolean };

/** What `load` returns: plain JSON from the scanner. Checked and typed in src/lib/smartclear/scanner.ts. */
export type Snapshot = { scored?: unknown[]; pairs?: unknown[]; report?: Record<string, unknown> };

/** One photo as Photos has it now. `away`: in the Hidden album. `pick`: the frame chosen for its burst. `frame`: a
 *  burst frame the photo list leaves out. */
export type Live = { id: string; fav: boolean; away: boolean; pick: boolean; frame: boolean; edited?: boolean };

type Native = {
  scan(force: boolean): Promise<ScanStatus>;
  cancel(): Promise<void>;
  load(): Promise<Snapshot>;
  /** Draws one photo into a file at most `px` pixels on its long side and gives the file's address. For the
   *  burst frames the picture loader cannot reach. Fails if the photo is gone or cannot be read.
   *  `fresh` draws it again even if a file is already there. */
  frame(id: string, px: number, fresh: boolean): Promise<string>;
  /** How each photo stands in Photos right now, burst frames included. A photo that is gone has no row; `edited`
   *  is read only when `deep`. */
  check(ids: string[], deep: boolean): Promise<Live[]>;
  /** Deletes the photos, burst frames included (iOS asks first). `ids` are the ones that really went. */
  remove(ids: string[]): Promise<{ status: 'deleted' | 'cancelled' | 'failed'; ids: string[] }>;
  addListener(event: 'onProgress', cb: (p: Progress) => void): EventSubscription;
};

export const SmartClear = requireOptionalNativeModule<Native>('SmartClear');
