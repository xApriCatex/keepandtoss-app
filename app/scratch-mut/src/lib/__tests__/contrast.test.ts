/// <reference types="jest" />
// Rule 43da (extends 26a): every text colour reaches 4.5:1 on every background it sits on, in both schemes, checked
// over the theme tokens themselves so a changed colour fails here before anyone sees it.
jest.mock('expo-haptics', () => ({}));

/* eslint-disable import/first -- the mock above must be registered before the theme loads */
import { themes, type Colors } from '@/ui/theme';
/* eslint-enable import/first */

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map(i => {
    const v = parseInt(hex.slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function ratio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

type K = keyof Colors;
// Text colours and the surfaces they are drawn on.
const TEXT: K[] = ['text', 'muted', 'keep', 'toss'];
const SURFACES: K[] = ['bg', 'card', 'banner'];
const FILLS: [K, K][] = [
  ['onKeep', 'keep'],
  ['onToss', 'toss'],
  ['onPrimary', 'primary'],
  ['text', 'photoBg'],
  ['muted', 'photoBg'],
];
const pairs: [K, K][] = [...TEXT.flatMap(t => SURFACES.map(s => [t, s] as [K, K])), ...FILLS];

describe.each(Object.entries(themes))('%s', (_, c) => {
  it.each(pairs)('%s on %s reaches 4.5:1', (fg, bg) => {
    expect(ratio(c[fg], c[bg])).toBeGreaterThanOrEqual(4.5);
  });
});

it('the formula agrees with known answers', () => {
  expect(ratio('#000000', '#FFFFFF')).toBeCloseTo(21, 1);
  expect(ratio('#767676', '#FFFFFF')).toBeCloseTo(4.54, 1);
});
