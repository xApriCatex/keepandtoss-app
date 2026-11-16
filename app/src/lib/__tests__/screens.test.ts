/// <reference types="node" />
// Standing check (LESSONS.md 2026-11-04): on iOS 26 the large-title header is transparent, so a scrolling list in a
// screen with a header must set contentInsetAdjustmentBehavior="automatic" or its top hides under the title.
// 42u: each list is judged on its own, whole even across lines; a list not under the header carries a
// `no-header-inset:` comment giving the reason on the list itself or just above it (a file-wide waiver no longer counts).
import { readdirSync, readFileSync, statSync } from 'fs';
import { join } from 'path';

import { openingTags, ownProps, withLinesAbove } from './scan-jsx';

const src = join(__dirname, '..', '..');
const files = (dir: string): string[] =>
  readdirSync(dir).flatMap(f => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? files(p) : p.endsWith('.tsx') ? [p] : [];
  });

const LIST = '(?:Animated\\.)?(?:FlatList|ScrollView|SectionList)';
const INSET = /\bcontentInsetAdjustmentBehavior\s*=\s*(?:"automatic"|\{\s*['"]automatic['"]\s*\})/;
const lineOf = (s: string, i: number) => s.slice(0, i).split('\n').length;

/** The line of each scrolling list in a screen that could hide under the header: no inset and no reason of its own. */
const hiddenLists = (s: string): number[] =>
  openingTags(s, LIST)
    .filter(t => !INSET.test(ownProps(t.text)) && !/no-header-inset:/.test(withLinesAbove(s, t)))
    .map(t => lineOf(s, t.start));

describe('screens with scrolling lists', () => {
  it('41z: the check catches a list without the inset and passes one with it, with a reason, or with no list', () => {
    expect(hiddenLists('<FlatList data={d} renderItem={r} />')).toEqual([1]);
    expect(hiddenLists('<ScrollView contentInsetAdjustmentBehavior="automatic">')).toEqual([]);
    expect(hiddenLists('// no-header-inset: modal without a header\n<ScrollView>')).toEqual([]);
    expect(hiddenLists('<View><Text>Hi</Text></View>')).toEqual([]);
  });
  it('42u: a second list in a file whose first list passes is still judged', () => {
    const two = [
      '<ScrollView contentInsetAdjustmentBehavior="automatic">',
      '  <Text>a</Text>',
      '</ScrollView>',
      '<View />',
      '<View />',
      '<View />',
      '<FlatList data={d} renderItem={() => <Row />} />',
    ].join('\n');
    expect(hiddenLists(two)).toEqual([7]);
  });
  it('42u: a list split across lines is read whole, `=>` inside a prop included', () => {
    const split = '<FlatList\n  data={d}\n  renderItem={({ item }) => <Row item={item} />}\n  contentInsetAdjustmentBehavior="automatic"\n/>';
    expect(hiddenLists(split)).toEqual([]);
    expect(hiddenLists(split.replace('contentInsetAdjustmentBehavior="automatic"', 'style={s}'))).toEqual([1]);
  });
  it('42u: a reason at the top of the file does not cover a list further down', () => {
    const far = '// no-header-inset: a modal\n' + '\n'.repeat(10) + '<ScrollView style={s}>';
    expect(hiddenLists(far)).toEqual([12]);
  });
  it('42u: an inset on a list passed inside a prop does not count for the outer list', () => {
    const nested = '<FlatList data={d} ListHeaderComponent={<ScrollView contentInsetAdjustmentBehavior="automatic" />} />';
    expect(hiddenLists(nested)).toEqual([1]);
  });

  for (const f of files(src).filter(p => !p.includes('__tests__'))) {
    const s = readFileSync(f, 'utf8');
    if (!new RegExp(`<${LIST}\\b`).test(s)) continue;
    it(`${f.slice(src.length + 1)}: every list clears the iOS header`, () => {
      expect(openingTags(s, LIST).length).toBe([...s.matchAll(new RegExp(`<${LIST}\\b`, 'g'))].length);
      expect(hiddenLists(s)).toEqual([]);
    });
  }
});
