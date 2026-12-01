// The Unlimited sheet: what it adds, the price from the App Store, buy and restore. Nothing else.
import { useLocalSearchParams, useRouter } from 'expo-router';
import * as WebBrowser from 'expo-web-browser';
import { useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { FREE_PER_DAY } from '@/lib/quota';
import { countOf } from '@/lib/sessions';
import { useSessions, useStore } from '@/lib/store';
import { buy, clearError, loadPrice, PRIVACY, restore, type RestoreResult, useUnlock } from '@/lib/unlock';
import { Button } from '@/ui/Button';
import { Icon } from '@/ui/Icon';
import { haptic, useColors } from '@/ui/theme';

export default function Unlock() {
  const c = useColors();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { unlimited, price, product, busy, error } = useUnlock();
  const [restored, setRestored] = useState<RestoreResult | null>(null);
  // Opened from a quick sort: say what that sort will do, and go straight into it once bought.
  const { for: forKey } = useLocalSearchParams<{ for?: string }>();
  const target = useSessions().find(s => s.key === forKey && s.extra);
  const byId = useStore(s => s.byId);
  const targetCount = target ? countOf(target.ids, byId) : '';

  useEffect(() => {
    void loadPrice();
    return () => clearError();
  }, []);

  useEffect(() => {
    if (unlimited) haptic.done();
  }, [unlimited]);

  const close = () => (router.canGoBack() ? router.back() : router.replace('/'));
  const done = () =>
    target ? router.replace({ pathname: '/swipe/[key]', params: { key: target.key } }) : close();

  const heading = unlimited
    ? 'Unlimited is yours'
    : target?.key === 'videos'
      ? 'Sort your longest videos first'
      : target?.key === 'screenshots'
        ? 'Clear out your screenshots'
        : 'Keep & Toss Unlimited';

  const lines: [string, string][] = [
    ['Swipe as much as you like', `No daily limit of ${FREE_PER_DAY}.`],
    ['Smart Clear without the daily limit', 'Review each set of similar shots, copies and bursts in one go. Swipe through blurry and dark photos with no daily limit.'],
    ['Pay once, keep it', 'No subscription. Restore it on any iPhone signed in to the same Apple Account.'],
  ];

  return (
    <View style={{ flex: 1, backgroundColor: c.bg }}>
      <Pressable
        onPress={close}
        accessibilityRole="button"
        accessibilityLabel="Close"
        hitSlop={12}
        style={[styles.close, { backgroundColor: c.card }]}>
        <Icon name="xmark" size={16} color={c.text} />
      </Pressable>
      <ScrollView
        // no-header-inset: a modal sheet with no header.
        contentContainerStyle={[styles.wrap, { paddingBottom: insets.bottom + 24 }]}>
        <Text style={[styles.title, { color: c.text }]} accessibilityRole="header">
          {heading}
        </Text>
        {!unlimited && (
          <Text style={[styles.lead, { color: c.text }]}>
            {target ? `${targetCount}, ready to sort. ` : ''}
            {price && product === 'ready' ? `${price}, once. No subscription.` : 'One-time purchase. No subscription.'}
          </Text>
        )}
        {unlimited ? (
          <>
            <Text style={[styles.body, { color: c.muted, marginTop: 8 }]}>Thank you. Swipe as much as you like.</Text>
            <Button label={target?.key === 'videos' ? 'Start with the longest' : target ? 'Start on screenshots' : 'Done'} onPress={done} style={{ marginTop: 32 }} />
          </>
        ) : (
          <>
            <View style={styles.lines}>
              {lines.map(([head, body]) => (
                <View key={head} style={styles.line}>
                  <Icon name="checkmark" size={18} color={c.keep} />
                  <View style={{ flex: 1, gap: 2 }}>
                    <Text style={[styles.head, { color: c.text }]}>{head}</Text>
                    <Text style={[styles.body, { color: c.muted }]}>{body}</Text>
                  </View>
                </View>
              ))}
            </View>
            <Text style={[styles.body, { color: c.muted, marginBottom: 16 }]}>
              Deleting is always free, with or without Unlimited.
            </Text>
            {price && product === 'ready' ? (
              <Button label={`Get Unlimited · ${price}`} busy={busy} onPress={buy} />
            ) : product === 'failed' ? (
              <Button label="Try again" kind="secondary" onPress={loadPrice} hint="Asks the App Store for the price again" />
            ) : (
              <Button label="Getting the price…" busy onPress={() => {}} />
            )}
            {!price && product === 'failed' && (
              <Text style={[styles.error, { color: c.muted }]}>Couldn’t reach the App Store. Check your connection.</Text>
            )}
            {error && <Text style={[styles.error, { color: c.toss }]}>{error}</Text>}
            {restored && restored !== 'restored' && !error && (
              <Text style={[styles.error, { color: restored === 'failed' ? c.toss : c.muted }]}>
                {restored === 'none'
                  ? 'No earlier purchase found for this Apple Account.'
                  : 'Couldn’t check with the App Store. Check your connection and try again.'}
              </Text>
            )}
            <Button
              label="Restore purchase"
              kind="plain"
              disabled={busy}
              onPress={async () => {
                setRestored(null);
                setRestored(await restore());
              }}
              style={{ marginTop: 6 }}
            />
            <Text style={[styles.small, { color: c.muted }]}>
              One-time purchase, charged to your Apple Account.{' '}
              <Text
                style={{ textDecorationLine: 'underline' }}
                accessibilityRole="link"
                onPress={() => WebBrowser.openBrowserAsync(PRIVACY)}>
                Privacy
              </Text>
            </Text>
          </>
        )}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  close: { position: 'absolute', top: 16, right: 16, zIndex: 2, width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center' },
  wrap: { padding: 24, paddingTop: 64 },
  title: { fontSize: 30, fontWeight: '700', lineHeight: 36 },
  lead: { fontSize: 17, lineHeight: 23, marginTop: 10 },
  lines: { gap: 20, marginTop: 28, marginBottom: 28 },
  line: { flexDirection: 'row', gap: 12, alignItems: 'flex-start' },
  head: { fontSize: 18, fontWeight: '600' },
  body: { fontSize: 16, lineHeight: 22 },
  error: { fontSize: 15, lineHeight: 21, textAlign: 'center', marginTop: 12 },
  small: { fontSize: 13, lineHeight: 18, textAlign: 'center', marginTop: 16 },
});
