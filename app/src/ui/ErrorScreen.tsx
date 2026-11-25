// Rule 43dc: what a crashed screen shows instead of a blank one. Plain words and Try again; it claims nothing it does
// not know (it cannot tell whether the last choice was saved, so it does not say so).
import type { ErrorBoundaryProps } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { useEffect } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { Button } from './Button';
import { useColors } from './theme';

export function ErrorBoundary({ retry }: ErrorBoundaryProps) {
  const c = useColors();
  // A crash before the first screen was ready would otherwise stay hidden behind the splash screen.
  useEffect(() => {
    SplashScreen.hideAsync().catch(() => {});
  }, []);
  return (
    <View style={[styles.wrap, { backgroundColor: c.bg }]}>
      <Text style={[styles.title, { color: c.text }]} accessibilityRole="header">
        Something went wrong on this screen.
      </Text>
      <Text style={[styles.body, { color: c.muted }]}>
        Try again. If it keeps happening, close Keep & Toss and open it again.
      </Text>
      <Button label="Try again" onPress={() => void retry()} style={styles.button} />
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flex: 1, justifyContent: 'center', padding: 24 },
  title: { fontSize: 22, fontWeight: '700', textAlign: 'center' },
  body: { fontSize: 17, lineHeight: 23, textAlign: 'center', marginTop: 12 },
  button: { marginTop: 32 },
});
