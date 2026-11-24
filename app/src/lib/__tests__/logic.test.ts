/// <reference types="jest" />
import * as quota from '../quota';
import { buildSessions, deck, formatDuration, monthTitle, photos, progress, type Item } from '../sessions';

const at = (y: number, m: number, d: number) => new Date(y, m - 1, d, 12).getTime();
const item = (id: string, time: number, extra: Partial<Item> = {}): Item => ({
  id,
  time,
  video: false,
  duration: null,
  screenshot: false,
  ...extra,
});

describe('sessions', () => {
  const items = [
    item('a', at(2026, 10, 20)),
    item('b', at(2026, 10, 2)),
    item('c', at(2025, 12, 31), { screenshot: true }),
    item('d', at(2026, 9, 5), { video: true, duration: 12 }),
    item('e', at(2026, 9, 1), { video: true, duration: 300 }),
    item('f', 0),
  ];
  const s = buildSessions(items);

  it('puts the quick sorts first, then months newest first, undated last', () => {
    expect(s.map(x => x.key)).toEqual(['screenshots', 'videos', '2026-10', '2026-09', '2025-12', 'undated']);
    expect(s.filter(x => x.extra).map(x => x.key)).toEqual(['screenshots', 'videos']);
  });

  it('orders a month oldest first and videos longest first', () => {
    expect(s.find(x => x.key === '2026-10')!.ids).toEqual(['b', 'a']);
    expect(s.find(x => x.key === 'videos')!.ids).toEqual(['e', 'd']);
  });

  it('every photo appears in exactly one month', () => {
    const all = s.filter(x => !x.extra).flatMap(x => x.ids);
    expect(all.sort()).toEqual(['a', 'b', 'c', 'd', 'e', 'f']);
  });

  it('skips empty quick sorts', () => {
    expect(buildSessions([item('a', at(2026, 1, 1))]).map(x => x.key)).toEqual(['2026-01']);
    expect(buildSessions([])).toEqual([]);
  });

  it('titles', () => {
    expect(monthTitle('2026-01')).toBe('January 2026');
    expect(monthTitle('undated')).toBe('No date');
  });

  it('progress and deck follow the marks', () => {
    const marks = { kept: new Set(['b']), tossed: new Set(['x']) };
    expect(progress(['a', 'b'], marks)).toEqual({ done: 1, total: 2 });
    expect(deck(['a', 'b', 'x'], marks)).toEqual(['a']);
  });

  it('formats', () => {
    expect(formatDuration(5)).toBe('0:05');
    expect(formatDuration(3725)).toBe('1:02:05');
    expect(formatDuration(null)).toBe('0:00');
    expect(photos(1)).toBe('1 photo');
    expect(photos(1234)).toBe('1,234 photos');
  });
});

describe('daily allowance', () => {
  const day1 = new Date(2026, 10, 3, 23, 59);
  const day2 = new Date(2026, 10, 4, 0, 1);

  it('starts full and counts down', () => {
    expect(quota.left(null, day1)).toBe(quota.FREE_PER_DAY);
    let q = quota.spend(null, day1);
    q = quota.spend(q, day1);
    expect(quota.left(q, day1)).toBe(quota.FREE_PER_DAY - 2);
  });

  it('resets at local midnight', () => {
    const q = { day: quota.dayOf(day1), used: quota.FREE_PER_DAY };
    expect(quota.left(q, day1)).toBe(0);
    expect(quota.left(q, day2)).toBe(quota.FREE_PER_DAY);
  });

  it('undo gives one back but never below zero', () => {
    expect(quota.refund(quota.spend(null, day1), day1).used).toBe(0);
    expect(quota.refund(null, day1).used).toBe(0);
  });

  it('reads only well-formed saved values', () => {
    expect(quota.parse(null)).toBeNull();
    expect(quota.parse('garbage')).toBeNull();
    expect(quota.parse('{"day":"2026-11-03","used":"x"}')).toBeNull();
    // Round 4 (rule 43bn): a negative count or a made-up day is damaged, never a fresh allowance.
    expect(quota.parse('{"day":"2026-11-03","used":-4}')).toBeNull();
    expect(quota.parse('{"day":"someday","used":99}')).toBeNull();
  });
});
