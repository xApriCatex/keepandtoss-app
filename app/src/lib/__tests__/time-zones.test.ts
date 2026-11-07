/// <reference types="node" />
// Checklist 40w: the free daily allowance follows the phone's local calendar day through midnight, the 29th-31st,
// both daylight-saving changes and a time-zone change, and changing zones back and forth gives nothing extra.
// (The app has no time spans; month grouping at boundaries is in date-boundaries.test.ts.)
// Jest cannot change the time zone of its own process, so each zone runs the real quota.ts and sessions.ts in a
// fresh Node with TZ set.
import { spawnSync } from 'child_process';
import { join } from 'path';
import { pathToFileURL } from 'url';

const lib = join(__dirname, '..');
const url = (f: string) => pathToFileURL(join(lib, f)).href;

/** Runs `body` (which may use dayOf, left, spendN, FREE_PER_DAY, monthKey) in zone `tz`; returns what it prints. */
function inZone(tz: string, body: string): unknown {
  const code = `const { dayOf, left, spendN, FREE_PER_DAY } = await import(${JSON.stringify(url('quota.ts'))});
const { monthKey } = await import(${JSON.stringify(url('sessions.ts'))});
const out = await (async () => { ${body} })();
process.stdout.write(JSON.stringify(out));`;
  const r = spawnSync(process.execPath, ['--no-warnings', '--input-type=module', '-e', code], {
    env: { ...process.env, TZ: tz },
    encoding: 'utf8',
  });
  if (r.status !== 0) throw new Error(r.stderr);
  return JSON.parse(r.stdout);
}

describe('daylight saving (New York)', () => {
  const NY = 'America/New_York';
  it('the zone is applied', () => {
    expect(inZone(NY, 'return new Date(Date.UTC(2026, 6, 1, 12)).getHours();')).toBe(8);
  });
  it('spring forward: the short day is one day, its midnights split it', () => {
    expect(
      inZone(NY, `return [
        dayOf(new Date(2026, 2, 7, 23, 59, 59, 999)),
        dayOf(new Date(2026, 2, 8, 0, 0, 0, 0)),
        dayOf(new Date(Date.UTC(2026, 2, 8, 6, 59))),
        dayOf(new Date(Date.UTC(2026, 2, 8, 7, 0))),
        dayOf(new Date(2026, 2, 8, 23, 59, 59, 999)),
        dayOf(new Date(new Date(2026, 2, 8, 23, 59, 59, 999).getTime() + 1)),
      ];`),
    ).toEqual(['2026-03-07', '2026-03-08', '2026-03-08', '2026-03-08', '2026-03-08', '2026-03-09']);
  });
  it('fall back: both 01:30s are the same day, and the long day ends at its own midnight', () => {
    expect(
      inZone(NY, `return [
        dayOf(new Date(Date.UTC(2026, 10, 1, 5, 30))),
        dayOf(new Date(Date.UTC(2026, 10, 1, 6, 30))),
        dayOf(new Date(Date.UTC(2026, 10, 2, 4, 59, 59, 999))),
        dayOf(new Date(Date.UTC(2026, 10, 2, 5, 0))),
      ];`),
    ).toEqual(['2026-11-01', '2026-11-01', '2026-11-01', '2026-11-02']);
  });
  it('an allowance spent on the short day refills at the next midnight only', () => {
    expect(
      inZone(NY, `const q = spendN(null, new Date(2026, 2, 8, 1, 0), FREE_PER_DAY);
        return [left(q, new Date(2026, 2, 8, 23, 59, 59, 999)), left(q, new Date(2026, 2, 9, 0, 0, 0, 0))];`),
    ).toEqual([0, 100]);
  });
  it('the 29th, 30th and 31st each end at their own midnight', () => {
    expect(
      inZone(NY, `return [[2026, 1, 29], [2026, 1, 30], [2026, 1, 31], [2026, 4, 30], [2028, 2, 29], [2026, 12, 31]].map(([y, m, d]) => {
        const last = new Date(y, m - 1, d, 23, 59, 59, 999);
        return [dayOf(last), dayOf(new Date(last.getTime() + 1))];
      });`),
    ).toEqual([
      ['2026-01-29', '2026-01-30'],
      ['2026-01-30', '2026-01-31'],
      ['2026-01-31', '2026-02-01'],
      ['2026-04-30', '2026-05-01'],
      ['2028-02-29', '2028-03-01'],
      ['2026-12-31', '2027-01-01'],
    ]);
  });
});

describe('a time-zone change', () => {
  // 22:00 on the 10th in New York is 11:00 on the 11th in Tokyo.
  const instant = 'new Date(Date.UTC(2026, 2, 11, 2, 0))';
  it('a new local day refills; flying back to a counted day gives nothing extra', () => {
    const spentInNY = inZone('America/New_York', `return spendN(null, ${instant}, FREE_PER_DAY);`);
    expect(spentInNY).toMatchObject({ day: '2026-03-10', used: 100 });
    const tokyo = inZone('Asia/Tokyo', `const q = ${JSON.stringify(spentInNY)};
      return { day: dayOf(${instant}), left: left(q, ${instant}), q: spendN(q, ${instant}, 5) };`) as { day: string; left: number; q: unknown };
    expect(tokyo.day).toBe('2026-03-11');
    expect(tokyo.left).toBe(100);
    expect(inZone('America/New_York', `return left(${JSON.stringify(tokyo.q)}, new Date(${instant}.getTime() + 60000));`)).toBe(0);
  });
  it('a photo is grouped by the calendar month where the phone is now, as Apple Photos does', () => {
    const t = 'Date.UTC(2026, 0, 31, 23, 30)';
    expect(inZone('America/New_York', `return monthKey(${t});`)).toBe('2026-01');
    expect(inZone('Asia/Tokyo', `return monthKey(${t});`)).toBe('2026-02');
  });
});
