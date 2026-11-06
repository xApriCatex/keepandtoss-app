import { DarkTheme, DefaultTheme, Stack, ThemeProvider } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { useEffect } from 'react';
import { useColorScheme } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';

import { getState, init, sessionsOf, useStore } from '@/lib/store';
import { startUnlock } from '@/lib/unlock';
import { BinChip, HomeButtons } from '@/ui/HeaderButtons';
import { useColors } from '@/ui/theme';

SplashScreen.preventAutoHideAsync().catch(() => {});

export default function Layout() {
  const scheme = useColorScheme();
  const c = useColors();
  const ready = useStore(s => s.ready);
  const granted = useStore(s => s.access === 'all' || s.access === 'limited');

  useEffect(() => {
    init();
    startUnlock();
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
              headerRight: () => <BinChip />,
            })}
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
  return sessionsOf(getState().items).find(s => s.key === key)?.title ?? '';
}
