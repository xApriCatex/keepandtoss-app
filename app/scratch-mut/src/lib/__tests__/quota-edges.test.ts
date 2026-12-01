/// <reference types="jest" />
// Edges of the free daily allowance that mutation testing showed no test was watching (B3, 2026-11-16):
// the saved record of past days (what stops "move the clock back for a fresh 100"), its 14-day trim, set undo,
// and saved data that is wrong in shape.
import { current, FREE_PER_DAY, left, parse, refundN, spendN, type Quota } from '../quota';

const at = (d: string) => new Date(`${d}T12:00:00`);

it('a saved record keeps its past days, so moving the clock back after a reload gives nothing extra', () => {
  // Used 80 on the 10th, moved on to the 11th, the app was closed and opened again.
  const saved = JSON.stringify(current({ day: '2026-11-10', used: 80 }, at('2026-11-11')));
  const q = parse(saved);
  expect(q?.past).toEqual({ '2026-11-10': 80 });
  expect(left(q, at('2026-11-10'))).toBe(FREE_PER_DAY - 80);
});

it('a saved record with any damaged past day is damaged as a whole (re-read 2026-11-25)', () => {
  // Moving the clock back to a day whose entry was damaged must not refill it.
  for (const past of [{ a: 'x' }, { '2026-11-10': 2.7 }, { '2026-11-10': -4 }, { '2026-11-10': null }, { x: 1 }, { '2026-02-30': 1 }, 'junk', null, [1]])
    expect(parse(JSON.stringify({ day: '2026-11-11', used: 3, past }))).toBeNull();
  expect(parse(JSON.stringify({ day: '2026-11-11', used: 3, past: {} }))).toEqual({ day: '2026-11-11', used: 3 });
  expect(parse(JSON.stringify({ day: '2026-11-11', used: 3, past: { '2026-11-10': 7 } }))).toEqual({
    day: '2026-11-11',
    used: 3,
    past: { '2026-11-10': 7 },
  });
});

it('a record with no usable day or count is thrown away rather than giving an allowance of NaN', () => {
  for (const raw of ['{"day":5,"used":1}', '{"day":"2026-11-11"}', '{"day":"2026-11-11","used":"7"}', 'null', '[]', '{', '']) {
    expect(parse(raw)).toBeNull();
  }
  expect(parse(null)).toBeNull();
  expect(Number.isNaN(left(parse('{"day":"2026-11-11","used":null}'), at('2026-11-11')))).toBe(false);
});

it('only the last 14 other days are remembered', () => {
  let q: Quota | null = null;
  for (let d = 1; d <= 20; d++) q = spendN(q, at(`2026-10-${String(d).padStart(2, '0')}`), d);
  q = current(q, at('2026-10-21'));
  expect(Object.keys(q.past!).sort()).toEqual(Array.from({ length: 14 }, (_, i) => `2026-10-${String(i + 7).padStart(2, '0')}`));
  expect(q.past!['2026-10-20']).toBe(20);
  // Going back to a remembered day brings its count back. A forgotten one (round 5 of 2026-11-25) is used up: the
  // clock moved back past the history never refills a day.
  expect(current(q, at('2026-10-15')).used).toBe(15);
  expect(q.floor).toBe('2026-10-06');
  expect(current(q, at('2026-10-03')).used).toBe(100);
  // A day after the floor that was never counted is a fresh one.
  expect(current(q, at('2026-10-22')).used).toBe(0);
});

it('undoing a set gives its decisions back, never below zero, and ignores nonsense counts', () => {
  const q = spendN(null, at('2026-11-11'), 30);
  expect(refundN(q, at('2026-11-11'), 12).used).toBe(18);
  expect(refundN(q, at('2026-11-11'), 50).used).toBe(0);
  expect(refundN(q, at('2026-11-11'), -5).used).toBe(30);
  expect(refundN(q, at('2026-11-11'), 2.9).used).toBe(28);
  expect(spendN(q, at('2026-11-11'), -5).used).toBe(30);
  expect(spendN(q, at('2026-11-11'), 2.9).used).toBe(32);
});

it("a record whose past days are missing keeps today's count, and today's record is used as is", () => {
  expect(parse('{"day":"2026-11-16","used":30}')).toEqual({ day: '2026-11-16', used: 30 });
  const q: Quota = { day: '2026-11-16', used: 30, past: { '2026-11-15': 100 } };
  expect(current(q, at('2026-11-16'))).toBe(q);
});

it('the 14 days kept are the latest by date, whatever order the saved record lists them in', () => {
  const days = Array.from({ length: 15 }, (_, i) => `2026-10-${String(i + 1).padStart(2, '0')}`);
  const shuffled = [...days.slice(7), ...days.slice(0, 7)].reverse();
  const past = Object.fromEntries(shuffled.map(d => [d, 5]));
  const q = current(parse(JSON.stringify({ day: '2026-10-20', used: 9, past })), at('2026-10-21'));
  expect(Object.keys(q.past!).sort()).toEqual([...days.slice(2), '2026-10-20']);
});
