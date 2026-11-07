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
    Platform.OS = 'ios';
    const say = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => {});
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
    Platform.OS = 'android';
    const say = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => {});
    await renderHook(() => useAnnounce('t-android', 'Nothing was deleted.'));
    expect(say).not.toHaveBeenCalled();
    Platform.OS = 'ios';
  });
});

// Standing check: a screen that marks text as a live region also speaks it on iOS, or says why not (`no-announce:`).
const root = join(__dirname, '..', '..', 'app');
const files = (dir: string): string[] =>
  readdirSync(dir).flatMap(f => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? files(p) : p.endsWith('.tsx') ? [p] : [];
  });
describe('screens with live regions', () => {
  for (const f of files(root)) {
    const s = readFileSync(f, 'utf8');
    if (!s.includes('accessibilityLiveRegion')) continue;
    it(`${f.slice(root.length + 1)} speaks its notices on iOS`, () => {
      const regions = s.split('accessibilityLiveRegion').length - 1;
      const spoken = (s.match(/useAnnounce\(|announceForAccessibility\(/g) ?? []).length + (s.match(/no-announce:/g) ?? []).length;
      expect(spoken).toBeGreaterThanOrEqual(Math.min(regions, 1));
      expect(/useAnnounce\(|announceForAccessibility\(|no-announce:/.test(s)).toBe(true);
    });
  }
});
