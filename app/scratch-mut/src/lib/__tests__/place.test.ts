import { pickAnchor, targetFor, withinWindow } from '../place';

// Rows as Home measures them: top edge inside the scrolling content.
const rows = [
  { key: 'a', y: 300, h: 200 },
  { key: 'b', y: 500, h: 200 },
  { key: 'c', y: 700, h: 200 },
  { key: 'd', y: 900, h: 200 },
];

describe('pickAnchor', () => {
  it('holds nothing while the lines above the first set are still showing', () => {
    expect(pickAnchor(rows, 0, 0)).toBeNull();
    expect(pickAnchor(rows, 200, 0)).toBeNull();
    expect(pickAnchor(rows, 300, 0)).toBeNull();
    // Under a see-through header bar the first set counts as showing only below the bar.
    expect(pickAnchor(rows, 150, 100)).toBeNull();
    expect(pickAnchor(rows, 250, 100)).not.toBeNull();
  });

  it('holds a set whose top edge is on screen, with its distance from the scroll position', () => {
    expect(pickAnchor(rows, 500, 0)).toEqual({ key: 'b', delta: 0 });
    expect(pickAnchor(rows, 490, 0)).toEqual({ key: 'b', delta: 10 });
    expect(pickAnchor(rows, 400, 100)).toEqual({ key: 'b', delta: 100 });
  });

  it('puts a set cut off by the top edge flush with the top, so its name cannot leave the screen', () => {
    expect(pickAnchor(rows, 320, 0)).toEqual({ key: 'a', delta: 0 });
    expect(pickAnchor(rows, 420, 100)).toEqual({ key: 'b', delta: 100 });
    // Only a sliver of the row left showing: the next one is the one at the top.
    expect(pickAnchor(rows, 490, 0)).toEqual({ key: 'b', delta: 10 });
    expect(pickAnchor(rows, 480, 0)).toEqual({ key: 'b', delta: 20 });
    expect(pickAnchor(rows, 470, 0)).toEqual({ key: 'a', delta: 0 });
  });

  it('holds the last set when everything is above the screen', () => {
    expect(pickAnchor(rows, 1090, 0)).toEqual({ key: 'd', delta: 0 });
  });

  it('does not depend on the order the rows arrive in', () => {
    expect(pickAnchor([...rows].reverse(), 320, 0)).toEqual({ key: 'a', delta: 0 });
  });

  it('has nothing to hold in an empty list', () => {
    expect(pickAnchor([], 100, 0)).toBeNull();
  });
});

describe('targetFor', () => {
  it('puts the row back at the same distance', () => {
    expect(targetFor(1200, 180, 0, 5000)).toBe(1020);
  });
  it('stays inside what can be scrolled', () => {
    expect(targetFor(100, 180, 0, 5000)).toBe(0);
    expect(targetFor(100, 180, -90, 5000)).toBe(-80);
    expect(targetFor(4990, 10, 0, 4000)).toBe(4000);
    // A list shorter than the screen cannot scroll at all.
    expect(targetFor(400, 10, 0, -200)).toBe(0);
  });
});

describe('withinWindow (the 600 ms scroll-restore grace)', () => {
  it('is open just after the stamp and shut once the time is up', () => {
    expect(withinWindow(1000, 1000, 600)).toBe(true);
    expect(withinWindow(1000, 1599, 600)).toBe(true);
    expect(withinWindow(1000, 1600, 600)).toBe(false);
  });
  it('ends when the clock is moved back, instead of staying open', () => {
    expect(withinWindow(1_000_000, 1_000_000 - 3_600_000, 600)).toBe(false);
    expect(withinWindow(1000, 999, 600)).toBe(false);
  });
});
