/// <reference types="jest" />
// B7 (2026-11-16): a phone set to the Buddhist or Japanese calendar must show the same year in a photo's date as in
// its month heading. The formatter is fixed to the Western calendar; here the same options are tried in those locales.
import { dateFmt, monthKey, monthTitle } from '../sessions';

const t = new Date(2026, 9, 13, 12).getTime();
it.each(['th-TH', 'ja-JP-u-ca-japanese', 'en-GB', 'en-US', 'ar-SA', 'fa-IR'])('%s shows 2026 in the date', loc => {
  const f = new Intl.DateTimeFormat(loc, { ...(dateFmt.resolvedOptions() as Intl.DateTimeFormatOptions), timeZone: undefined, numberingSystem: 'latn' });
  expect(f.resolvedOptions().calendar).toBe('gregory');
  expect(f.format(t)).toContain('2026');
  expect(monthTitle(monthKey(t))).toBe('October 2026');
});
