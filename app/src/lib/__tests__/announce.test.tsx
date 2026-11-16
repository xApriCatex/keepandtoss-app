/// <reference types="node" />
// Rule 41l: iOS ignores accessibilityLiveRegion, so notices that appear are spoken with announceForAccessibility.
import { act, renderHook } from '@testing-library/react-native';
import { readdirSync, readFileSync, statSync } from 'fs';
import { join } from 'path';
import { AccessibilityInfo, Platform } from 'react-native';

import { useAnnounce } from '@/ui/announce';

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

// Standing check: a screen that marks text as a live region also speaks it on iOS, or says why not (`no-announce:`).
const root = join(__dirname, '..', '..', 'app');
const files = (dir: string): string[] =>
  readdirSync(dir).flatMap(f => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? files(p) : p.endsWith('.tsx') ? [p] : [];
  });
/** True when a screen marks a live region but never speaks it on iOS and gives no reason. */
const silentOnIos = (s: string) =>
  s.includes('accessibilityLiveRegion') && !/useAnnounce\(|announceForAccessibility\(|no-announce:/.test(s);
describe('screens with live regions', () => {
  it('41z: the check catches a silent live region and passes a spoken one, a reasoned one, or none', () => {
    expect(silentOnIos('<Text accessibilityLiveRegion="polite">{msg}</Text>')).toBe(true);
    expect(silentOnIos('useAnnounce(msg);\n<Text accessibilityLiveRegion="polite">{msg}</Text>')).toBe(false);
    expect(silentOnIos('// no-announce: the count is read with the button\n<Text accessibilityLiveRegion="polite" />')).toBe(false);
    expect(silentOnIos('<Text>{msg}</Text>')).toBe(false);
  });
  for (const f of files(root)) {
    const s = readFileSync(f, 'utf8');
    if (!s.includes('accessibilityLiveRegion')) continue;
    it(`${f.slice(root.length + 1)} speaks its notices on iOS`, () => {
      expect(silentOnIos(s)).toBe(false);
    });
  }
});
