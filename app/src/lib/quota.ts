// Pure logic for the free daily allowance. A "day" is the phone's local date.

export const FREE_PER_DAY = 100;

/** Today's count, plus the counts of recent other days, so changing the date back and forth gives nothing extra. */
export type Quota = { day: string; used: number; past?: Record<string, number> };

const KEEP_DAYS = 14;

export function dayOf(now: Date): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

/** Yesterday's count does not carry over; a day already counted keeps its count. */
export function current(q: Quota | null, now: Date): Quota {
  const day = dayOf(now);
  if (!q) return { day, used: 0 };
  if (q.day === day) return q;
  const all: Record<string, number> = { ...(q.past ?? {}), [q.day]: q.used };
  const used = all[day] ?? 0;
  delete all[day];
  const past: Record<string, number> = {};
  for (const k of Object.keys(all).sort().slice(-KEEP_DAYS)) past[k] = all[k];
  return { day, used, past };
}

export function left(q: Quota | null, now: Date): number {
  return Math.max(0, FREE_PER_DAY - current(q, now).used);
}

export function spend(q: Quota | null, now: Date): Quota {
  const c = current(q, now);
  return { ...c, used: c.used + 1 };
}

/** Undo gives the decision back. */
export function refund(q: Quota | null, now: Date): Quota {
  const c = current(q, now);
  return { ...c, used: Math.max(0, c.used - 1) };
}

/** Two counts of the same allowance (one read late after a failed keychain read): every day keeps the larger count,
 *  so a failed read never hands back decisions already spent. */
export function merge(a: Quota | null, b: Quota | null, now: Date): Quota | null {
  if (!a) return b;
  if (!b) return a;
  const ca = current(a, now);
  const cb = current(b, now);
  const past: Record<string, number> = { ...(cb.past ?? {}) };
  for (const [k, n] of Object.entries(ca.past ?? {})) past[k] = Math.max(n, past[k] ?? 0);
  const used = Math.max(ca.used, cb.used);
  return Object.keys(past).length ? { day: ca.day, used, past } : { day: ca.day, used };
}

export function parse(raw: string | null): Quota | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw);
    if (typeof v?.day === 'string' && Number.isFinite(v?.used)) {
      const past: Record<string, number> = {};
      if (v.past && typeof v.past === 'object') {
        for (const [k, n] of Object.entries(v.past)) if (Number.isFinite(n)) past[k] = Math.max(0, Math.floor(n as number));
      }
      const q: Quota = { day: v.day, used: Math.max(0, Math.floor(v.used)) };
      return Object.keys(past).length ? { ...q, past } : q;
    }
  } catch {}
  return null;
}

/** A whole set at once (Smart Clear): n decisions in one step. */
export function spendN(q: Quota | null, now: Date, n: number): Quota {
  const c = current(q, now);
  return { ...c, used: c.used + Math.max(0, Math.floor(n)) };
}

/** Undo of a set gives its decisions back. */
export function refundN(q: Quota | null, now: Date, n: number): Quota {
  const c = current(q, now);
  return { ...c, used: Math.max(0, c.used - Math.max(0, Math.floor(n))) };
}

/** The "this set needs more free swipes than are left" warning, worked out from the allowance now (M3, rule 43bc):
 *  `need` is the size of the set that did not fit (null when none), `free` what is left today. Gone once Unlimited
 *  is bought or midnight refills the day. */
export function shortfall(need: number | null, unlimited: boolean, free: number): { need: number; left: number } | null {
  if (need === null || unlimited || need <= free) return null;
  return { need, left: free };
}
