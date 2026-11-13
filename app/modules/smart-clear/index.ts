// The phone's Smart Clear scanner (ios/SmartClearModule.swift). Null where there is no native module (web demo, tests).
import { requireOptionalNativeModule, type EventSubscription } from 'expo';

export type ScanStatus = 'done' | 'cancelled' | 'failed' | 'noaccess' | 'hot' | 'busy';
export type Phase = 'metadata' | 'compare' | 'faces';
export type Progress = { phase: Phase; done: number; total: number; finished: boolean };

/** What `load` returns: plain JSON from the scanner. Checked and typed in src/lib/smartclear/scanner.ts. */
export type Snapshot = { scored?: unknown[]; pairs?: unknown[]; report?: Record<string, unknown> };

type Native = {
  scan(force: boolean): Promise<ScanStatus>;
  cancel(): Promise<void>;
  load(): Promise<Snapshot>;
  /** Draws one photo into a file at most `px` pixels on its long side and gives the file's address. For the
   *  burst frames the picture loader cannot reach. Fails if the photo is gone or cannot be read. */
  frame(id: string, px: number): Promise<string>;
  addListener(event: 'onProgress', cb: (p: Progress) => void): EventSubscription;
};

export const SmartClear = requireOptionalNativeModule<Native>('SmartClear');
