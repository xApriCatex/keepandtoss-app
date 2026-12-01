// Rule 41l: iOS ignores accessibilityLiveRegion, so a notice that appears is spoken to VoiceOver in words.
// A notice shown by more than one mounted screen (Home stays under every screen pushed over it) shares a channel,
// so it is spoken once when it appears, not once per screen, and again only after it has gone and come back.
import { useEffect } from 'react';
import { AccessibilityInfo, Platform } from 'react-native';

const spoken = new Map<string, string | null>();

export function useAnnounce(channel: string, message: string | null | false | undefined) {
  const m = message || null;
  useEffect(() => {
    if ((spoken.get(channel) ?? null) === m) return;
    spoken.set(channel, m);
    if (m && Platform.OS !== 'android') AccessibilityInfo.announceForAccessibility(m);
  }, [channel, m]);
}
