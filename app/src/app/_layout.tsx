import { DarkTheme, DefaultTheme, Stack, ThemeProvider } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { useEffect } from 'react';
import { useColorScheme } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';

import { getState, init, sessionsOf, useStore } from '@/lib/store';
import type { PileKind } from '@/lib/smartclear/types';
import { kindOf, PILE_INFO, SMART_PREFIX } from '@/lib/smartclear/view';
import { startUnlock } from '@/lib/unlock';
import { BinChip, HomeButtons } from '@/ui/HeaderButtons';
import { useColors } from '@/ui/theme';

SplashScreen.preventAutoHideAsync().catch(() => {});

// Rule 43dc: a screen that crashes shows plain words and Try again, never a blank screen.
export { ErrorBoundary } from '@/ui/ErrorScreen';

export default function Layout() {
  const scheme = useColorScheme();
  const c = useColors();
  const ready = useStore(s => s.ready);
  const granted = useStore(s => s.access === 'all' || s.access === 'limited');
  // A yes/no, so the swipe header's options change only when the bin empties or fills. With no button at all the
  // header shows nothing; a button that renders null still leaves an empty glass circle on iOS 26.
  const hasBin = useStore(s => s.tossed.some(id => s.byId.has(id)));

  useEffect(() => {
    void init();
    void startUnlock();
  }, []);

  useEffect(() => {
    if (ready) SplashScreen.hideAsync().catch(() => {});
  }, [ready]);

  const base = scheme === 'dark' ? DarkTheme : DefaultTheme;
  const theme = { ...base, colors: { ...base.colors, background: c.bg, card: c.bg, text: c.text, primary: c.text, border: c.line } };

  return (
    <GestureHandlerRootView style={{ flex: 1, backgroundColor: c.bg }}>
      <ThemeProvider value={theme}>
        <StatusBar style="auto" />
        <Stack screenOptions={{ headerShadowVisible: false, headerBackButtonDisplayMode: 'minimal' }}>
          <Stack.Screen
            name="index"
            options={{ title: 'Keep & Toss', headerShown: granted, headerRight: () => <HomeButtons /> }}
          />
          <Stack.Screen
            name="swipe/[key]"
            options={({ route }) => ({
              title: titleOf((route.params as { key?: string } | undefined)?.key),
              headerTransparent: true,
              headerRight: hasBin ? () => <BinChip /> : undefined,
              // From iOS 26 a sideways swipe anywhere on a pushed page goes back; here sideways swipes keep and toss
              // photos, so back is the edge swipe or the Back button only (APP-CHECKLIST 43at).
              fullScreenGestureEnabled: false,
            })}
          />
          <Stack.Screen name="smart/index" options={{ title: 'Smart Clear' }} />
          <Stack.Screen
            name="smart/[pile]"
            options={({ route }) => ({ title: smartTitle((route.params as { pile?: string } | undefined)?.pile) })}
          />
          <Stack.Screen name="bin" options={{ title: 'Bin' }} />
          <Stack.Screen name="settings" options={{ title: 'Settings' }} />
          <Stack.Screen name="unlock" options={{ presentation: 'modal', headerShown: false }} />
        </Stack>
      </ThemeProvider>
    </GestureHandlerRootView>
  );
}

function titleOf(key?: string) {
  const kind = kindOf(key);
  if (kind) return PILE_INFO[kind].title;
  return sessionsOf(getState().items).find(s => s.key === key)?.title ?? '';
}

function smartTitle(pile?: string) {
  return kindOf(pile ? `${SMART_PREFIX}${pile}` : undefined) ? PILE_INFO[pile as PileKind].title : 'Smart Clear';
}
