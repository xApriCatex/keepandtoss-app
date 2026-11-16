/// <reference types="jest" />
// B7 (2026-11-16): a phone set to the Buddhist or Japanese calendar must show the same year in a photo's date as in
// its month heading. These run the app's own formatter in each phone language, so removing the pin fails them.
import * as fs from 'fs';
import * as path from 'path';
import { formatDate, makeDateFmt, monthKey, monthTitle } from '../sessions';
import { callArgs } from './scan-jsx';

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

const PINNED = /\bcalendar\s*:\s*['"]gregory['"]/;
const DATE_PART = /\b(?:year|month|day|weekday|era|dateStyle)\b/;
const TIME_ONLY = /\b(?:hour|minute|second|timeStyle)\b/;

/**
 * The date formatters in one source file that do not pin the Western calendar. 42u: each call is judged on its own
 * arguments (read to its closing bracket, across lines), so a pinned formatter beside an unpinned one no longer hides
 * it; a formatter with no options, or options passed in from elsewhere, shows a date and must be pinned.
 */
function unpinned(src: string): string[] {
  const out: string[] = [];
  if (/\.toLocaleDateString\s*\(|\.toLocaleTimeString\s*\(|Date\([^)]*\)\s*\.toLocaleString\s*\(/.test(src)) out.push('date toLocale*');
  for (const args of callArgs(src, ['toLocaleString']))
    if (DATE_PART.test(args) && !PINNED.test(args)) out.push(`toLocaleString(${args.slice(0, 50)})`);
  for (const args of callArgs(src, ['Intl\\s*\\.\\s*DateTimeFormat'])) {
    if (PINNED.test(args)) continue;
    if (TIME_ONLY.test(args) && !DATE_PART.test(args)) continue;
    out.push(`DateTimeFormat(${args.replace(/\s+/g, ' ').slice(0, 50)})`);
  }
  return out;
}

it('41z: the check catches an unpinned date format and passes a pinned one or a time-only one', () => {
  expect(unpinned("const f = new Intl.DateTimeFormat(loc, { day: 'numeric', month: 'short' });")).toHaveLength(1);
  expect(unpinned('const s = new Date(t).toLocaleDateString();')).toEqual(['date toLocale*']);
  expect(unpinned("const f = new Intl.DateTimeFormat(loc, { calendar: 'gregory', day: 'numeric', month: 'short' });")).toEqual([]);
  expect(unpinned("const f = new Intl.DateTimeFormat(loc, { hour: 'numeric', minute: '2-digit' });")).toEqual([]);
});

it('42u: each formatter is judged by its own options, even split across lines or beside a pinned one', () => {
  const two = "const f = { a: new Intl.DateTimeFormat(loc, { month: 'long', calendar: 'gregory' }), b: new Intl.DateTimeFormat(loc, { month: 'short' }) };";
  expect(unpinned(two)).toHaveLength(1);
  expect(unpinned("const f = new Intl.DateTimeFormat(\n  loc,\n  {\n    day: 'numeric',\n    month: 'short',\n  },\n);")).toHaveLength(1);
  expect(unpinned("const f = new Intl.DateTimeFormat(\n  loc,\n  { day: 'numeric',\n    calendar: 'gregory' },\n);")).toEqual([]);
  expect(unpinned('const f = new Intl.DateTimeFormat(loc);')).toHaveLength(1);
  expect(unpinned('const f = Intl.DateTimeFormat(loc, opts);')).toHaveLength(1);
  expect(unpinned("const s = d.toLocaleString('en-GB', { month: 'long' });")).toHaveLength(1);
  expect(unpinned("const s = n.toLocaleString('en-US');")).toEqual([]);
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
