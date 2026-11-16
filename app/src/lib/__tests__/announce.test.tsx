/// <reference types="node" />
// Rule 41l: iOS ignores accessibilityLiveRegion, so notices that appear are spoken with announceForAccessibility.
import { act, renderHook } from '@testing-library/react-native';
import { readdirSync, readFileSync, statSync } from 'fs';
import { join } from 'path';
import { AccessibilityInfo, Platform } from 'react-native';

import { useAnnounce } from '@/ui/announce';

import { liveRegionCount, liveRegionTags, silentNotices } from './scan-jsx';

afterEach(() => jest.restoreAllMocks());

describe('useAnnounce', () => {
  it('speaks a notice once when it appears, even with Home and the swipe screen both showing it, and again after it comes back', async () => {
    const say = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => {});
    say.mockClear();
    const home = await renderHook(({ on }: { on: boolean }) => useAnnounce('t-save', on && 'Couldn’t save'), { initialProps: { on: false } });
    const swipe = await renderHook(({ on }: { on: boolean }) => useAnnounce('t-save', on && 'Couldn’t save'), { initialProps: { on: false } });
    expect(say).not.toHaveBeenCalled();
    await act(async () => { home.rerender({ on: true }); swipe.rerender({ on: true }); });
    expect(say).toHaveBeenCalledTimes(1);
    await act(async () => { home.rerender({ on: false }); swipe.rerender({ on: false }); });
    await act(async () => { home.rerender({ on: true }); swipe.rerender({ on: true }); });
    expect(say).toHaveBeenCalledTimes(2);
    expect(say).toHaveBeenLastCalledWith('Couldn’t save');
  });

  it('stays quiet on Android, where the live region already speaks', async () => {
    jest.replaceProperty(Platform, 'OS', 'android');
    const say = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => {});
    say.mockClear();
    await renderHook(() => useAnnounce('t-android', 'Nothing was deleted.'));
    expect(say).not.toHaveBeenCalled();
  });
});

// Standing check: every live region also speaks on iOS, or says why not (`no-announce:` on it or just above).
// 42u: judged per element, not per file: a screen that speaks one notice no longer covers its other, silent ones.
const root = join(__dirname, '..', '..');
const files = (dir: string): string[] =>
  readdirSync(dir).flatMap(f => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? (f === '__tests__' ? [] : files(p)) : p.endsWith('.tsx') ? [p] : [];
  });
describe('screens with live regions', () => {
  it('41z: the check catches a silent live region and passes a spoken one, a reasoned one, or none', () => {
    expect(silentNotices('<Text accessibilityLiveRegion="polite">{msg}</Text>')).toEqual(['msg']);
    expect(silentNotices("useAnnounce('m', msg);\n<Text accessibilityLiveRegion=\"polite\">{msg}</Text>")).toEqual([]);
    expect(silentNotices('// no-announce: the count is read with the button\n<Text accessibilityLiveRegion="polite" />')).toEqual([]);
    expect(silentNotices('<Text>{msg}</Text>')).toEqual([]);
  });
  it('42u: a second notice in a screen that speaks its first is still judged, each by its own words', () => {
    const screen = [
      "useAnnounce('save', failed && 'Couldn’t save your choices.');",
      '<Text accessibilityLiveRegion="polite">',
      "  Couldn’t save your choices.{' '}",
      "  <Text style={{ fontWeight: '700' }}>Try again</Text>",
      '</Text>',
      '<View',
      '  style={s}',
      '  accessibilityLiveRegion="polite">',
      '  <Text>Couldn’t open your saved choices.</Text>',
      '</View>',
    ].join('\n');
    expect(silentNotices(screen)).toEqual(["Couldn't open your saved"]);
    expect(silentNotices(screen + "\nuseAnnounce('open', locked && 'Couldn’t open your saved choices.');")).toEqual([]);
  });
  it('42u: a notice built from a choice of sentences, or with a value inside, is matched by its words', () => {
    const pick = "<Text accessibilityLiveRegion=\"polite\">{n === 'x' ? 'Your earlier choices were lost.' : 'Some were skipped.'}</Text>";
    expect(silentNotices(pick)).toEqual(['Your earlier choices were']);
    expect(silentNotices(pick + "\nuseAnnounce('n', n && (n === 'x' ? 'Your earlier choices were lost.' : 'Some were skipped.'));")).toEqual([]);
    const count = '<Text accessibilityLiveRegion="polite">Set {i + 1} of {n}</Text>';
    expect(silentNotices(count)).toEqual(['Set']);
    expect(silentNotices(count + '\nAccessibilityInfo.announceForAccessibility(`Set ${i + 1} of ${n}`);')).toEqual([]);
  });
  it('42u: a reason far above the element does not cover it', () => {
    expect(silentNotices('// no-announce: x\n' + '\n'.repeat(8) + '<Text accessibilityLiveRegion="polite">Hi there</Text>')).toEqual(['Hi there']);
  });
  for (const f of files(root)) {
    const s = readFileSync(f, 'utf8');
    if (!s.includes('accessibilityLiveRegion')) continue;
    it(`${f.slice(root.length + 1)}: every notice is spoken on iOS`, () => {
      expect(liveRegionTags(s).length).toBe(liveRegionCount(s));
      expect(silentNotices(s)).toEqual([]);
    });
  }
});
