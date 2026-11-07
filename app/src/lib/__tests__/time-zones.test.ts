// Checklist 40w: the free daily allowance follows the phone's local calendar day through midnight, the 29th-31st,
// both daylight-saving changes and a time-zone change, and changing zones back and forth gives nothing extra.
// (The app has no time spans; month grouping at boundaries is in date-boundaries.test.ts.)
import { FREE_PER_DAY, dayOf, left, spendN } from '../quota';
import { monthKey } from '../sessions';

const before = process.env.TZ;
const zone = (tz: string) => {
  process.env.TZ = tz;
};
afterAll(() => {
  process.env.TZ = before;
});

describe('daylight saving (New York)', () => {
  beforeAll(() => zone('America/New_York'));
  it('zone is applied', () => {
    expect(new Date(Date.UTC(2026, 6, 1, 12)).getHours()).toBe(8);
  });
  it('spring forward: the short day is one day, its midnights split it', () => {
    expect(dayOf(new Date(2026, 2, 7, 23, 59, 59, 999))).toBe('2026-03-07');
    expect(dayOf(new Date(2026, 2, 8, 0, 0, 0, 0))).toBe('2026-03-08');
    expect(dayOf(new Date(Date.UTC(2026, 2, 8, 6, 59)))).toBe('2026-03-08'); // 01:59 EST
    expect(dayOf(new Date(Date.UTC(2026, 2, 8, 7, 0)))).toBe('2026-03-08'); // 03:00 EDT
    expect(dayOf(new Date(2026, 2, 8, 23, 59, 59, 999))).toBe('2026-03-08');
  });
  it('fall back: both 01:30s are the same day, and the long day ends at its own midnight', () => {
    expect(dayOf(new Date(Date.UTC(2026, 10, 1, 5, 30)))).toBe('2026-11-01'); // first 01:30 EDT
    expect(dayOf(new Date(Date.UTC(2026, 10, 1, 6, 30)))).toBe('2026-11-01'); // second 01:30 EST
    expect(dayOf(new Date(Date.UTC(2026, 10, 2, 4, 59, 59, 999)))).toBe('2026-11-01'); // 23:59:59 EST
    expect(dayOf(new Date(Date.UTC(2026, 10, 2, 5, 0)))).toBe('2026-11-02');
  });
  it('the allowance spent on the short day refills at the next midnight only', () => {
    const q = spendN(null, new Date(2026, 2, 8, 1, 0), FREE_PER_DAY);
    expect(left(q, new Date(2026, 2, 8, 23, 59, 59, 999))).toBe(0);
    expect(left(q, new Date(2026, 2, 9, 0, 0, 0, 0))).toBe(FREE_PER_DAY);
  });
  it.each([
    [2026, 1, 29], [2026, 1, 30], [2026, 1, 31], [2026, 4, 30], [2028, 2, 29], [2026, 12, 31],
  ])('%i-%i-%i ends at its own midnight', (y, m, d) => {
    const last = new Date(y, m - 1, d, 23, 59, 59, 999);
    const next = new Date(last.getTime() + 1);
    expect(dayOf(last)).toBe(`${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`);
    expect(dayOf(next)).not.toBe(dayOf(last));
    expect(next.getDate()).toBe(1);
  });
});

describe('a time-zone change', () => {
  it('a new local day refills; flying back to a counted day gives nothing extra', () => {
    const instant = new Date(Date.UTC(2026, 2, 11, 2, 0)); // 22:00 on the 10th in New York, 11:00 on the 11th in Tokyo
    zone('America/New_York');
    const q = spendN(null, instant, FREE_PER_DAY);
    expect(q.day).toBe('2026-03-10');
    zone('Asia/Tokyo');
    expect(dayOf(instant)).toBe('2026-03-11');
    expect(left(q, instant)).toBe(FREE_PER_DAY);
    const tokyo = spendN(q, instant, 5);
    zone('America/New_York');
    expect(left(tokyo, new Date(instant.getTime() + 60_000))).toBe(0);
  });
  it('a photo is grouped by the calendar month where the phone is now, as Apple Photos does', () => {
    const t = Date.UTC(2026, 0, 31, 23, 30);
    zone('America/New_York');
    expect(monthKey(t)).toBe('2026-01');
    zone('Asia/Tokyo');
    expect(monthKey(t)).toBe('2026-02');
  });
});
