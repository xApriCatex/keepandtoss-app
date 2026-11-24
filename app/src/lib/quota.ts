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

/** The stored count plus what was spent while it could not be read (rule 43bn): every day adds the two, so a count
 *  read late never hides decisions already made (the larger of the two would hand some back). */
export function addSpent(stored: Quota | null, spent: Quota | null, now: Date): Quota | null {
  if (!spent) return stored;
  if (!stored) return spent;
  const cs = current(stored, now);
  const cp = current(spent, now);
  const past: Record<string, number> = { ...(cs.past ?? {}) };
  for (const [k, n] of Object.entries(cp.past ?? {})) past[k] = n + (past[k] ?? 0);
  const used = cs.used + cp.used;
  return Object.keys(past).length ? { day: cs.day, used, past } : { day: cs.day, used };
}

/** A real calendar day written the way dayOf writes it ("2026-02-30" is not one). */
function realDay(s: unknown): s is string {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  return dayOf(new Date(y, m - 1, d, 12)) === s;
}
const count = (n: unknown): n is number => Number.isInteger(n) && (n as number) >= 0;

export function parse(raw: string | null): Quota | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw);
    // Round 4 (rule 43bn): anything this app would never write (a made-up or impossible day, a negative or fractional
    // count, today or any past day included) is damaged, not a fresh allowance.
    if (!realDay(v?.day) || !count(v?.used)) return null;
    const past: Record<string, number> = {};
    if (v.past !== undefined) {
      if (!v.past || typeof v.past !== 'object' || Array.isArray(v.past)) return null;
      for (const [k, n] of Object.entries(v.past)) {
        if (!realDay(k) || !count(n)) return null;
        past[k] = n;
      }
    }
    const q: Quota = { day: v.day, used: v.used };
    return Object.keys(past).length ? { ...q, past } : q;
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
