// Pure logic for the free daily allowance. A "day" is the phone's local date.

export const FREE_PER_DAY = 100;

/** Today's count, plus the counts of recent other days, so changing the date back and forth gives nothing extra.
 *  `floor` (round 5 of 2026-11-25): a day on or before it with no count of its own is used up. Days pushed out of the
 *  history raise it, and a count repaired from damage sets it to today, so moving the clock back to a forgotten day
 *  never refills it. */
export type Quota = { day: string; used: number; past?: Record<string, number>; floor?: string };

const KEEP_DAYS = 14;

export function dayOf(now: Date): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

/** The later of two floors (either may be missing). */
const later = (a?: string, b?: string): string | undefined => (!a ? b : !b ? a : a > b ? a : b);

/** Keeps the last KEEP_DAYS days; the latest one dropped becomes the floor. */
function trim(day: string, used: number, all: Record<string, number>, floor?: string): Quota {
  const keys = Object.keys(all).sort();
  const cut = keys.slice(0, Math.max(0, keys.length - KEEP_DAYS));
  const f = later(floor, cut[cut.length - 1]);
  const past: Record<string, number> = {};
  for (const k of keys.slice(cut.length)) past[k] = all[k];
  const out: Quota = { day, used };
  if (Object.keys(past).length) out.past = past;
  if (f) out.floor = f;
  return out;
}

/** Yesterday's count does not carry over; a day already counted keeps its count; a forgotten day on or before the
 *  floor is used up. */
export function current(q: Quota | null, now: Date): Quota {
  const day = dayOf(now);
  if (!q) return { day, used: 0 };
  if (q.day === day) return q;
  const all: Record<string, number> = { ...(q.past ?? {}), [q.day]: q.used };
  const used = all[day] ?? (q.floor && day <= q.floor ? FREE_PER_DAY : 0);
  delete all[day];
  return trim(day, used, all, q.floor);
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
  return trim(cs.day, used, past, later(cs.floor, cp.floor));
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
    return fromValue(JSON.parse(raw));
  } catch {}
  return null;
}

/** A count as this app writes it, or null. Round 4 (rule 43bn): a day or count it would never write (a made-up or
 *  impossible day, a negative or fractional count) is damaged, not a fresh allowance. The re-read of 2026-11-25: the
 *  same goes for every past day, since moving the clock back to a day whose entry was damaged must not refill it. */
export function fromValue(v: unknown): Quota | null {
  const o = v as { day?: unknown; used?: unknown; past?: unknown; floor?: unknown } | null;
  if (!o || typeof o !== 'object' || !realDay(o.day) || !count(o.used)) return null;
  if (o.floor !== undefined && !realDay(o.floor)) return null;
  const q: Quota = { day: o.day, used: o.used };
  if (o.floor !== undefined) q.floor = o.floor;
  if (o.past === undefined) return q;
  if (!o.past || typeof o.past !== 'object' || Array.isArray(o.past)) return null;
  const past: Record<string, number> = {};
  for (const [k, n] of Object.entries(o.past)) {
    if (!realDay(k) || !count(n)) return null;
    past[k] = n;
  }
  if (!Object.keys(past).length) return q;
  const { floor, ...rest } = q;
  return floor ? { ...rest, past, floor } : { ...rest, past };
}

/** The larger count for every day of the two: the keychain's mirror only ever goes up (round 4 of 2026-11-25). */
export function atLeast(a: Quota | null, b: Quota | null, now: Date): Quota | null {
  if (!a || !b) return a ?? b;
  const ca = current(a, now);
  const cb = current(b, now);
  const past: Record<string, number> = { ...(ca.past ?? {}) };
  for (const [k, n] of Object.entries(cb.past ?? {})) past[k] = Math.max(n, past[k] ?? 0);
  const used = Math.max(ca.used, cb.used);
  const out = trim(ca.day, used, past, later(ca.floor, cb.floor));
  return JSON.stringify(out) === JSON.stringify(a) ? a : out;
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
