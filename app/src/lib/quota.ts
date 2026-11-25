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
    return fromValue(JSON.parse(raw));
  } catch {}
  return null;
}

/** A count as this app writes it, or null. Round 4 (rule 43bn): a day or count it would never write (a made-up or
 *  impossible day, a negative or fractional count) is damaged, not a fresh allowance. The re-read of 2026-11-25: the
 *  same goes for every past day, since moving the clock back to a day whose entry was damaged must not refill it. */
export function fromValue(v: unknown): Quota | null {
  const o = v as { day?: unknown; used?: unknown; past?: unknown } | null;
  if (!o || typeof o !== 'object' || !realDay(o.day) || !count(o.used)) return null;
  const q: Quota = { day: o.day, used: o.used };
  if (o.past === undefined) return q;
  if (!o.past || typeof o.past !== 'object' || Array.isArray(o.past)) return null;
  const past: Record<string, number> = {};
  for (const [k, n] of Object.entries(o.past)) {
    if (!realDay(k) || !count(n)) return null;
    past[k] = n;
  }
  return Object.keys(past).length ? { ...q, past } : q;
}

/** The larger count for every day of the two: the count saved with the choices (written first) and the keychain's
 *  (written right after). An app killed between the two writes gives back nothing (rule 43bx). */
export function atLeast(a: Quota | null, b: Quota | null, now: Date): Quota | null {
  if (!a || !b) return a ?? b;
  const ca = current(a, now);
  const cb = current(b, now);
  const past: Record<string, number> = { ...(ca.past ?? {}) };
  for (const [k, n] of Object.entries(cb.past ?? {})) past[k] = Math.max(n, past[k] ?? 0);
  for (const k of Object.keys(past).sort().slice(0, -KEEP_DAYS)) delete past[k];
  const used = Math.max(ca.used, cb.used);
  const out: Quota = Object.keys(past).length ? { day: ca.day, used, past } : { day: ca.day, used };
  return JSON.stringify(out) === JSON.stringify(a) ? a : out;
}

/** Every day a count covers, by day. */
function days(q: Quota | null, now: Date): Record<string, number> {
  if (!q) return {};
  const c = current(q, now);
  return { ...(c.past ?? {}), [c.day]: c.used };
}
function fromDays(d: Record<string, number>, now: Date): Quota {
  const day = dayOf(now);
  const used = d[day] ?? 0;
  const past: Record<string, number> = {};
  for (const k of Object.keys(d).filter(k => k !== day).sort().slice(-KEEP_DAYS)) past[k] = d[k];
  return Object.keys(past).length ? { day, used, past } : { day, used };
}

/** Day by day: `cur` plus whatever `file` holds beyond `base`. `base` is the keychain's count as it was read, `cur`
 *  that count plus what this run spent since, `file` the count saved with the choices, which may hold charges the
 *  keychain never got (killed between the two writes). Each charge counts once: the larger of `cur` and `file` (the
 *  re-read 2 of 2026-11-25) let the file's missing charge hide one made since. */
export function lift(cur: Quota | null, base: Quota | null, file: Quota | null, now: Date): Quota | null {
  if (!file) return cur;
  const c = days(cur, now);
  const b = days(base, now);
  let changed = false;
  for (const [k, n] of Object.entries(days(file, now))) {
    const extra = n - (b[k] ?? 0);
    if (extra > 0) {
      c[k] = (c[k] ?? 0) + extra;
      changed = true;
    }
  }
  return changed ? fromDays(c, now) : cur;
}

/** True when `a` counts more than `b` on some day (a count going up, which may be written only after its marks). */
export function exceeds(a: Quota | null, b: Quota | null, now: Date): boolean {
  const db = days(b, now);
  return Object.entries(days(a, now)).some(([k, n]) => n > (db[k] ?? 0));
}

/** The smaller count for every day of the two: what may be written before the marks when some days go down (an Undo)
 *  and others up (a new charge, after midnight), so a save cut off anywhere leaves the larger count on disk matching
 *  the marks on disk for every day (the re-read 3 of 2026-11-25). */
export function lower(a: Quota | null, b: Quota | null, now: Date): Quota | null {
  if (!a || !b) return null;
  const da = days(a, now);
  const db = days(b, now);
  const d: Record<string, number> = {};
  for (const k of new Set([...Object.keys(da), ...Object.keys(db)])) d[k] = Math.min(da[k] ?? 0, db[k] ?? 0);
  return fromDays(d, now);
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
