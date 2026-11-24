// Rule 40q (C1): one "couldn't save" notice for every screen that changes the saved choices, so none can miss it.
// It shows while the last save failed and offers Try again; VoiceOver hears it once (shared channel, rule 41l).
import { Pressable, StyleSheet, Text, type StyleProp, type ViewStyle } from 'react-native';

import { retrySave, useStore } from '@/lib/store';
import { useAnnounce } from '@/ui/announce';
import { useColors } from '@/ui/theme';

export const SAVE_FAILED = 'Couldn’t save your latest choices. Your iPhone may be full.';

export function SaveBanner({ style }: { style?: StyleProp<ViewStyle> }) {
  const c = useColors();
  const saveFailed = useStore(s => s.saveFailed);
  useAnnounce('save', saveFailed && SAVE_FAILED);
  if (!saveFailed) return null;
  return (
    <Pressable
      onPress={() => retrySave()}
      accessibilityRole="button"
      accessibilityHint="Saves your choices again"
      style={[styles.banner, { backgroundColor: c.banner }, style]}
    >
      <Text style={[styles.text, { color: c.text }]} accessibilityLiveRegion="polite">
        {SAVE_FAILED} <Text style={styles.link}>Try again</Text>
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  banner: { borderRadius: 14, padding: 12 },
  text: { fontSize: 15, lineHeight: 21, textAlign: 'center' },
  link: { fontWeight: '700', textDecorationLine: 'underline' },
});
