// Checklist 40s: everything sorted into a period by its date is tested on the day before, of and after each
// boundary (month end, year end, leap day, last and first millisecond), and every period stays listed.
import { homeSections } from '../home';
import { buildSessions, monthKey, type Item } from '../sessions';

const photo = (id: string, time: number): Item => ({ id, time, video: false, duration: null, screenshot: false });
const ms = (y: number, m: number, d: number, h = 12, min = 0, s = 0, milli = 0) => new Date(y, m - 1, d, h, min, s, milli).getTime();

describe('month and year boundaries', () => {
  it.each([
    ['day before month end', ms(2026, 1, 30), '2026-01'],
    ['last day of month', ms(2026, 1, 31), '2026-01'],
    ['last millisecond of month', ms(2026, 1, 31, 23, 59, 59, 999), '2026-01'],
    ['first millisecond of next month', ms(2026, 2, 1, 0, 0, 0, 0), '2026-02'],
    ['day after month end', ms(2026, 2, 2), '2026-02'],
    ['last millisecond of the year', ms(2025, 12, 31, 23, 59, 59, 999), '2025-12'],
    ['first millisecond of the year', ms(2026, 1, 1, 0, 0, 0, 0), '2026-01'],
    ['day before leap day', ms(2028, 2, 28), '2028-02'],
    ['leap day', ms(2028, 2, 29, 23, 59, 59, 999), '2028-02'],
    ['day after leap day', ms(2028, 3, 1, 0, 0, 0, 0), '2028-03'],
    ['end of February, no leap year', ms(2027, 2, 28, 23, 59, 59, 999), '2027-02'],
    ['first of March, no leap year', ms(2027, 3, 1), '2027-03'],
  ])('%s', (_, time, key) => {
    expect(monthKey(time)).toBe(key);
  });

  it('a photo either side of New Year lands in its own month and its own year on Home', () => {
    const sessions = buildSessions([
      photo('eve', ms(2025, 12, 31, 23, 59, 59, 999)),
      photo('new', ms(2026, 1, 1, 0, 0, 0, 0)),
    ]);
    expect(sessions.map(s => [s.key, s.ids])).toEqual([['2026-01', ['new']], ['2025-12', ['eve']]]);
    const { groups } = homeSections(sessions, { kept: new Set(), tossed: new Set() });
    expect(groups.map(g => g.title)).toEqual(['2026', '2025']);
  });

  it('every month of a three-year span stays listed, in order, with nothing lost', () => {
    const items: Item[] = [];
    for (let y = 2024; y <= 2026; y++)
      for (let m = 1; m <= 12; m++) {
        const last = new Date(y, m, 0).getDate();
        items.push(photo(`${y}-${m}-first`, ms(y, m, 1, 0, 0, 0, 0)), photo(`${y}-${m}-last`, ms(y, m, last, 23, 59, 59, 999)));
      }
    const months = buildSessions(items).filter(s => !s.extra);
    expect(months).toHaveLength(36);
    expect(months[0].key).toBe('2026-12');
    expect(months[35].key).toBe('2024-01');
    for (const s of months) {
      const [y, m] = s.key.split('-').map(Number);
      expect(s.ids).toEqual([`${y}-${m}-first`, `${y}-${m}-last`]);
    }
  });
});
