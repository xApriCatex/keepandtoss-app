// Settings: Unlimited, photo access, start over, help. Short on purpose.
import Constants from 'expo-constants';
import { useRouter } from 'expo-router';
import * as WebBrowser from 'expo-web-browser';
import { useState } from 'react';
import { Alert, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { chooseMore, openSettings } from '@/lib/library';
import { DELETING_MESSAGE, startOver, UNSAVED_MESSAGE, useStore } from '@/lib/store';
import { PRIVACY, restore, SITE, useUnlock, type RestoreResult } from '@/lib/unlock';
import { Icon } from '@/ui/Icon';
import { SaveBanner } from '@/ui/SaveBanner';
import { useColors } from '@/ui/theme';

export default function Settings() {
  const c = useColors();
  const router = useRouter();
  const access = useStore(s => s.access);
  const { unlimited, busy } = useUnlock();
  // Rule 43ch: the answer is kept, not its words, so the note shows only while it is still true: "restored" while
  // Unlimited is here, "none found" or "couldn't check" while it is not.
  const [answer, setAnswer] = useState<RestoreResult | null>(null);
  const note =
    answer === null || (answer === 'restored') !== unlimited
      ? null
      : answer === 'restored'
        ? 'Unlimited restored.'
        : answer === 'none'
          ? 'No earlier purchase found for this Apple Account.'
          : 'Couldn’t check with the App Store. Check your connection and try again.';

  const confirmStartOver = () =>
    Alert.alert(
      'Start over?',
      'Every photo goes back to unsorted, and the bin is emptied without deleting anything. Your photos are not touched.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Start over',
          style: 'destructive',
          // Refused while Photos is deleting from the bin: those photos' choices are frozen until it answers.
          onPress: async () => {
            const r = await startOver();
            if (r === 'deleting') Alert.alert('Not yet', DELETING_MESSAGE);
            else if (r === false) Alert.alert('Not done', UNSAVED_MESSAGE);
          },
        },
      ],
    );

  return (
    <ScrollView contentInsetAdjustmentBehavior="automatic" style={{ backgroundColor: c.bg }} contentContainerStyle={styles.wrap}>
      <SaveBanner />
      <Group title="Unlimited">
        {unlimited ? (
          <Row label="Unlimited" value="Yours" />
        ) : (
          <Row label="Get Unlimited" onPress={() => router.push('/unlock')} chevron />
        )}
        {!unlimited && (
          <Row
            label={busy ? 'Checking…' : 'Restore purchase'}
            onPress={busy ? undefined : async () => {
              setAnswer(null);
              setAnswer(await restore());
            }}
          />
        )}
      </Group>
      {note && <Text style={[styles.note, { color: c.muted }]}>{note}</Text>}

      <Group title="Photos">
        <Row label="Photo access" value={access === 'all' ? 'All photos' : access === 'limited' ? 'Some photos' : 'Off'} onPress={openSettings} chevron />
        {access === 'limited' && <Row label="Choose more photos" onPress={chooseMore} />}
        <Row label="Start over" danger onPress={confirmStartOver} />
      </Group>
      <Text style={[styles.note, { color: c.muted }]}>
        Start over forgets your Keep and Toss choices. It never deletes photos.
      </Text>

      <Group title="About">
        <Row label="Help" onPress={() => WebBrowser.openBrowserAsync(SITE)} chevron />
        <Row label="Privacy" onPress={() => WebBrowser.openBrowserAsync(PRIVACY)} chevron />
        <Row label="Version" value={Constants.expoConfig?.version ?? ''} />
      </Group>
      <Text style={[styles.note, { color: c.muted }]}>
        Keep & Toss works entirely on your iPhone. No account, no ads, no tracking, and your photos are never uploaded.
      </Text>
    </ScrollView>
  );
}

function Group({ title, children }: { title: string; children: React.ReactNode }) {
  const c = useColors();
  return (
    <View style={{ marginTop: 24 }}>
      <Text style={[styles.groupTitle, { color: c.muted }]} accessibilityRole="header">
        {title}
      </Text>
      <View style={[styles.group, { backgroundColor: c.card }]}>{children}</View>
    </View>
  );
}

function Row({
  label,
  value,
  onPress,
  chevron,
  danger,
}: {
  label: string;
  value?: string;
  onPress?: () => void;
  chevron?: boolean;
  danger?: boolean;
}) {
  const c = useColors();
  const name = value ? `${label}, ${value}` : label;
  const body = (
    <>
      <Text style={[styles.label, { color: danger ? c.toss : c.text }]}>{label}</Text>
      {value ? <Text style={[styles.value, { color: c.muted }]}>{value}</Text> : null}
      {chevron && <Icon name="chevron.right" size={13} color={c.muted} />}
    </>
  );
  if (!onPress)
    return (
      <View style={[styles.row, { borderBottomColor: c.line }]} accessible accessibilityLabel={`${label}, ${value ?? ''}`}>
        {body}
      </View>
    );
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={name}
      style={({ pressed }) => [styles.row, { borderBottomColor: c.line, opacity: pressed ? 0.6 : 1 }]}>
      {body}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  wrap: { paddingHorizontal: 16, paddingBottom: 48 },
  groupTitle: { fontSize: 13, fontWeight: '600', textTransform: 'uppercase', letterSpacing: 0.6, marginBottom: 8, marginLeft: 16 },
  group: { borderRadius: 14, overflow: 'hidden' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 50, paddingHorizontal: 16, paddingVertical: 12, borderBottomWidth: StyleSheet.hairlineWidth },
  label: { flex: 1, fontSize: 17 },
  value: { fontSize: 17 },
  note: { fontSize: 13, lineHeight: 18, marginTop: 8, marginHorizontal: 16 },
});
