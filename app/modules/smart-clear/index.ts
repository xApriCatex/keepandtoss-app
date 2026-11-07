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
  addListener(event: 'onProgress', cb: (p: Progress) => void): EventSubscription;
};

export const SmartClear = requireOptionalNativeModule<Native>('SmartClear');
