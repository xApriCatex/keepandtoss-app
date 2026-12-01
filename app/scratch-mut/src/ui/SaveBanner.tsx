// Rule 40q (C1): one "couldn't save" notice for every screen that changes the saved choices, so none can miss it.
// Rule 43bm (round 2): it shows whenever anything saved could not be read or written (the database, today's free
// count), from one selector, `saveBlocked`, with Try again; VoiceOver hears it once (shared
// channel, rule 41l).
import { Pressable, StyleSheet, Text, type StyleProp, type ViewStyle } from 'react-native';

import { retrySave, saveBlocked, useStore, type State } from '@/lib/store';
import { useAnnounce } from '@/ui/announce';
import { useColors } from '@/ui/theme';

export const SAVE_FAILED = 'Couldn’t save, so your last change didn’t go through. Your iPhone may be full.';
export const READ_LOCKED = 'Couldn’t open your saved choices, so sorting is paused until they open. Nothing is lost.';
export const QUOTA_UNREAD = 'Couldn’t read today’s free swipes, so free swipes are paused.';

/** What the warning says, or null when nothing is blocked. A write that just failed comes first (round 3): the change
 *  just made did not happen, which no read lock explains. */
export function saveMessage(s: State): string | null {
  if (!saveBlocked(s)) return null;
  if (s.saveFailed) return SAVE_FAILED;
  if (s.marksLocked) return READ_LOCKED;
  if (s.quotaUnread) return QUOTA_UNREAD;
  return SAVE_FAILED;
}

export function SaveBanner({ style }: { style?: StyleProp<ViewStyle> }) {
  const c = useColors();
  const message = useStore(saveMessage);
  useAnnounce('save', message);
  if (!message) return null;
  return (
    <Pressable
      onPress={() => retrySave()}
      accessibilityRole="button"
      accessibilityHint="Tries to open and save your choices again"
      style={[styles.banner, { backgroundColor: c.banner }, style]}
    >
      <Text style={[styles.text, { color: c.text }]} accessibilityLiveRegion="polite">
        {message} <Text style={styles.link}>Try again</Text>
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  banner: { borderRadius: 14, padding: 12 },
  text: { fontSize: 15, lineHeight: 21, textAlign: 'center' },
  link: { fontWeight: '700', textDecorationLine: 'underline' },
});
