/// <reference types="jest" />
// B7 (2026-11-16): a phone set to the Buddhist or Japanese calendar must show the same year in a photo's date as in
// its month heading. These run the app's own formatter in each phone language, so removing the pin fails them.
import * as fs from 'fs';
import * as path from 'path';
import { formatDate, makeDateFmt, monthKey, monthTitle } from '../sessions';

const t = new Date(2026, 9, 13, 12).getTime();
it.each(['th-TH', 'th-TH-u-ca-buddhist', 'ja-JP-u-ca-japanese', 'ar-SA', 'fa-IR', 'en-GB', 'en-US'])('%s shows 2026 in a photo date', loc => {
  const f = makeDateFmt(loc);
  expect(f.resolvedOptions().calendar).toBe('gregory');
  expect(f.format(t)).toContain('2026');
  expect(monthTitle(monthKey(t))).toBe('October 2026');
});

it('the date shown on cards and in the bin is that formatter', () => {
  expect(formatDate(t)).toBe(makeDateFmt().format(t));
});

/** The date formatters in one source file that do not pin the Western calendar. */
function unpinned(src: string): string[] {
  const out: string[] = [];
  if (/toLocaleDateString\(|toLocaleTimeString\(|Date\([^)]*\)\.toLocaleString\(/.test(src)) out.push('date toLocale*');
  for (const m of src.matchAll(/new Intl\.DateTimeFormat\([^;]*/g))
    if (/year|month|day|weekday/.test(m[0]) && !/calendar: 'gregory'/.test(m[0])) out.push(m[0].slice(0, 60));
  return out;
}

it('41z: the check catches an unpinned date format and passes a pinned one or a time-only one', () => {
  expect(unpinned("const f = new Intl.DateTimeFormat(loc, { day: 'numeric', month: 'short' });")).toHaveLength(1);
  expect(unpinned('const s = new Date(t).toLocaleDateString();')).toEqual(['date toLocale*']);
  expect(unpinned("const f = new Intl.DateTimeFormat(loc, { calendar: 'gregory', day: 'numeric', month: 'short' });")).toEqual([]);
  expect(unpinned("const f = new Intl.DateTimeFormat(loc, { hour: 'numeric', minute: '2-digit' });")).toEqual([]);
});

it('no other date formatter in the app is left without the Western-calendar pin', () => {
  const bad: string[] = [];
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (e.name !== '__tests__' && e.name !== 'node_modules') walk(p);
      } else if (/\.tsx?$/.test(e.name)) {
        for (const what of unpinned(fs.readFileSync(p, 'utf8'))) bad.push(`${p} (${what})`);
      }
    }
  };
  walk(path.join(__dirname, '..', '..'));
  expect(bad).toEqual([]);
});
