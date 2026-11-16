/// <reference types="node" />
// Standing check (LESSONS.md 2026-11-04): on iOS 26 the large-title header is transparent, so a scrolling list in a
// screen with a header must set contentInsetAdjustmentBehavior="automatic" or its top hides under the title.
// A screen whose lists are not under the header says so with a `no-header-inset:` comment giving the reason.
import { readdirSync, readFileSync, statSync } from 'fs';
import { join } from 'path';

const root = join(__dirname, '..', '..', 'app');
const files = (dir: string): string[] =>
  readdirSync(dir).flatMap(f => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? files(p) : p.endsWith('.tsx') ? [p] : [];
  });

/** True when a screen's scrolling list could hide under the header: it has one, and neither the inset nor a reason. */
const hidesUnderHeader = (s: string) =>
  /<(FlatList|ScrollView|SectionList)\b/.test(s) && !/contentInsetAdjustmentBehavior="automatic"|no-header-inset:/.test(s);

describe('screens with scrolling lists', () => {
  it('41z: the check catches a list without the inset and passes one with it, with a reason, or with no list', () => {
    expect(hidesUnderHeader('<FlatList data={d} renderItem={r} />')).toBe(true);
    expect(hidesUnderHeader('<ScrollView contentInsetAdjustmentBehavior="automatic">')).toBe(false);
    expect(hidesUnderHeader('// no-header-inset: modal without a header\n<ScrollView>')).toBe(false);
    expect(hidesUnderHeader('<View><Text>Hi</Text></View>')).toBe(false);
  });
  for (const f of files(root)) {
    const s = readFileSync(f, 'utf8');
    if (!/<(FlatList|ScrollView|SectionList)\b/.test(s)) continue;
    it(`${f.slice(root.length + 1)} clears the iOS header`, () => {
      expect(hidesUnderHeader(s)).toBe(false);
    });
  }
});
