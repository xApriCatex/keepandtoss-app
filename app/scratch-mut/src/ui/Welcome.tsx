// First launch: what the app does, in three lines, then Apple's photo access question.
import { useState } from 'react';
import * as WebBrowser from 'expo-web-browser';
import { Image, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { openSettings } from '@/lib/library';
import { FREE_PER_DAY } from '@/lib/quota';
import { requestAccess, useStore } from '@/lib/store';
import { PRIVACY } from '@/lib/unlock';

import { Button } from './Button';
import { useColors } from './theme';

export function Welcome() {
  const c = useColors();
  const insets = useSafeAreaInsets();
  const access = useStore(s => s.access);
  const [asking, setAsking] = useState(false);
  const denied = access === 'denied';

  const ask = async () => {
    setAsking(true);
    await requestAccess();
    setAsking(false);
  };

  const lines: [string, string][] = [
    ['Swipe right to keep, left to toss.', 'Changed your mind? Undo.'],
    ['Nothing is deleted until you say so.', 'Look over the bin, then delete in one go.'],
    ['Private. No subscription.', `Your photos never leave your iPhone. ${FREE_PER_DAY} free swipes a day; unlimited is one purchase.`],
  ];

  return (
    <ScrollView
      // no-header-inset: shown only before photo access, when Home hides its header.
      style={{ backgroundColor: c.bg }}
      contentContainerStyle={[styles.wrap, { paddingTop: insets.top + 24, paddingBottom: insets.bottom + 24 }]}>
      <Image source={require('../../assets/images/icon.png')} style={styles.icon} accessibilityIgnoresInvertColors />
      <Text style={[styles.title, { color: c.text }]} accessibilityRole="header">
        Clear out your camera roll, one photo at a time.
      </Text>
      <View style={styles.lines}>
        {lines.map(([head, body]) => (
          <View key={head} style={styles.line}>
            <Text style={[styles.head, { color: c.text }]}>{head}</Text>
            <Text style={[styles.body, { color: c.muted }]}>{body}</Text>
          </View>
        ))}
      </View>
      {denied ? (
        <>
          <Text style={[styles.body, { color: c.text, marginBottom: 16 }]}>
            Keep & Toss needs access to your photos to show them to you. Turn it on in Settings under Photos.
          </Text>
          <Button label="Open Settings" onPress={openSettings} />
        </>
      ) : (
        <Button label="Show my photos" hint="Asks for access to your photos" onPress={ask} busy={asking} />
      )}
      <Pressable
        accessibilityRole="link"
        hitSlop={12}
        onPress={() => WebBrowser.openBrowserAsync(PRIVACY)}
        style={styles.privacy}>
        <Text style={[styles.privacyText, { color: c.muted }]}>Privacy policy</Text>
      </Pressable>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  wrap: { flexGrow: 1, padding: 24, paddingTop: 24, justifyContent: 'center' },
  icon: { width: 76, height: 76, borderRadius: 17, marginBottom: 24 },
  title: { fontSize: 30, fontWeight: '700', lineHeight: 36, marginBottom: 32 },
  lines: { gap: 22, marginBottom: 40 },
  line: { gap: 4 },
  head: { fontSize: 18, fontWeight: '600' },
  body: { fontSize: 16, lineHeight: 22 },
  privacy: { alignSelf: 'center', marginTop: 20, paddingVertical: 8 },
  privacyText: { fontSize: 15, textDecorationLine: 'underline' },
});
