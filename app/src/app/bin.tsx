// The bin: everything tossed, in one grid. Tap one to see it big and keep it after all; one button deletes the rest
// (iOS asks first).
import { Image } from 'expo-image';
import { useRouter } from 'expo-router';
import { useMemo, useState } from 'react';
import { ActivityIndicator, FlatList, Modal, Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { imageUri } from '@/lib/library';
import { countOf, formatDate, formatDuration, type Item } from '@/lib/sessions';
import { askForRating, noteEmptied } from '@/lib/review';
import { emptyBin, rescue, useStore } from '@/lib/store';
import { Button } from '@/ui/Button';
import { haptic, useColors } from '@/ui/theme';

const COLS = 3;
const GAP = 3;

export default function Bin() {
  const c = useColors();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { width } = useWindowDimensions();
  const tossed = useStore(s => s.tossed);
  const byId = useStore(s => s.byId);
  const deleting = useStore(s => s.deleting);
  const [done, setDone] = useState<string | null>(null);
  const [rate, setRate] = useState(false);
  const [failed, setFailed] = useState(false);
  const [look, setLook] = useState<string | null>(null);
  const [barH, setBarH] = useState(120);
  const size = Math.floor((width - GAP * (COLS - 1)) / COLS);
  // Newest decision first, so what you just tossed is at the top.
  const ids = useMemo(() => tossed.filter(id => byId.has(id)), [tossed, byId]);
  const shown = useMemo(() => [...ids].reverse(), [ids]);

  const count = countOf(ids, byId);

  const del = async () => {
    setFailed(false);
    const label = count;
    const n = await emptyBin();
    if (typeof n === 'number' && n > 0) {
      haptic.done();
      setDone(label);
      setRate(await noteEmptied());
    } else if (n === 'failed') setFailed(true);
    // 'cancelled': the person said no to iOS. Nothing to say; the bin is as it was.
  };

  if (!ids.length) {
    return (
      <View style={[styles.center, { backgroundColor: c.bg }]}>
        <Text style={[styles.big, { color: c.text }]} accessibilityRole="header">
          {done ? `${done} moved to Recently Deleted` : 'The bin is empty'}
        </Text>
        <Text style={[styles.body, { color: c.muted }]}>
          {done
            ? 'You can usually get them back from Recently Deleted in the Photos app for up to 30 days.'
            : 'Photos you toss wait here until you delete them.'}
        </Text>
        <Button
          label="Done"
          kind="secondary"
          onPress={() => {
            router.back();
            // Once the success screen is closed, not while it is being read.
            if (rate) setTimeout(askForRating, 600);
          }}
          style={{ marginTop: 24, alignSelf: 'stretch' }}
        />
      </View>
    );
  }

  return (
    <View style={{ flex: 1, backgroundColor: c.bg }}>
      <FlatList
        contentInsetAdjustmentBehavior="automatic"
        data={shown}
        keyExtractor={id => id}
        numColumns={COLS}
        columnWrapperStyle={{ gap: GAP }}
        contentContainerStyle={{ gap: GAP, paddingBottom: barH + 16 }}
        ListHeaderComponent={
          <Text style={[styles.note, { color: c.muted }]}>
            Tap a photo to look closer or keep it after all. Deleted photos go to Recently Deleted in the Photos app, where
            you can usually get them back for up to 30 days. With iCloud Photos, they also leave your other devices.
          </Text>
        }
        renderItem={({ item: id }) => {
          const it = byId.get(id);
          if (!it) return null;
          const what = it.video ? `Video, ${formatDuration(it.duration)}` : it.screenshot ? 'Screenshot' : 'Photo';
          return (
            <Pressable
              onPress={() => !deleting && setLook(id)}
              accessibilityRole="button"
              accessibilityLabel={`${what}, ${formatDate(it.time)}`}
              accessibilityHint="Shows it bigger, with a button to keep it"
              style={({ pressed }) => ({ width: size, height: size, opacity: pressed ? 0.6 : 1, backgroundColor: c.photoBg })}>
              <Image
                source={{ uri: imageUri(id) }}
                recyclingKey={id}
                contentFit="cover"
                cachePolicy="memory-disk"
                style={StyleSheet.absoluteFill}
              />
              {it.video && (
                <View style={styles.badge}>
                  <Text style={styles.badgeText} maxFontSizeMultiplier={1.4}>
                    {formatDuration(it.duration)}
                  </Text>
                </View>
              )}
            </Pressable>
          );
        }}
      />
      <View
        onLayout={e => setBarH(e.nativeEvent.layout.height)}
        style={[styles.bar, { paddingBottom: insets.bottom + 12, backgroundColor: c.bg, borderTopColor: c.line }]}>
        {failed && (
          <Text style={[styles.fail, { color: c.muted }]} accessibilityLiveRegion="polite">
            Nothing was deleted. Tap Delete to try again.
          </Text>
        )}
        <Button
          label={`Delete ${count}`}
          kind="danger"
          busy={deleting}
          hint="iOS will ask you to confirm"
          onPress={del}
        />
      </View>
      <Look
        item={look && !deleting ? byId.get(look) : undefined}
        onKeep={() => {
          if (look) {
            haptic.decide();
            rescue(look);
          }
          setLook(null);
        }}
        onClose={() => setLook(null)}
      />
    </View>
  );
}

/** One tossed photo, big, before it goes for good. */
function Look({ item, onKeep, onClose }: { item?: Item; onKeep: () => void; onClose: () => void }) {
  const c = useColors();
  const insets = useSafeAreaInsets();
  return (
    <Modal visible={!!item} animationType="fade" onRequestClose={onClose} presentationStyle="overFullScreen" transparent>
      <View style={[styles.look, { backgroundColor: c.bg, paddingTop: insets.top + 12, paddingBottom: insets.bottom + 12 }]}>
        {item && (
          <>
            <Text style={[styles.lookTitle, { color: c.muted }]}>
              {item.video ? `Video, ${formatDuration(item.duration)}` : item.screenshot ? 'Screenshot' : 'Photo'} · {formatDate(item.time)}
            </Text>
            <LookPhoto key={item.id} id={item.id} />
            <View style={styles.lookButtons}>
              <Button label="Leave in bin" kind="secondary" onPress={onClose} style={{ flex: 1 }} />
              <Button label="Keep it" onPress={onKeep} style={{ flex: 1 }} />
            </View>
          </>
        )}
      </View>
    </Modal>
  );
}

/** The big picture, with a spinner while it loads and a way to try again if it can't be shown. */
function LookPhoto({ id }: { id: string }) {
  const c = useColors();
  const [picture, setPicture] = useState<'loading' | 'ok' | 'failed'>('loading');
  const [attempt, setAttempt] = useState(0);
  return (
    <View style={[styles.lookPhoto, { backgroundColor: c.photoBg }]}>
      {picture === 'loading' && <ActivityIndicator style={StyleSheet.absoluteFill} color={c.muted} />}
      <Image
        key={attempt}
        source={{ uri: imageUri(id) }}
        recyclingKey={`${id}-${attempt}`}
        contentFit="contain"
        cachePolicy="memory-disk"
        onLoad={() => setPicture('ok')}
        onError={() => setPicture('failed')}
        style={StyleSheet.absoluteFill}
        accessible
        accessibilityLabel="The tossed photo, shown big"
      />
      {picture === 'failed' && (
        <View style={styles.lookFailed}>
          <Text style={[styles.body, { color: c.muted, marginTop: 0 }]}>
            Couldn’t show this one. If it lives in iCloud, check your connection.
          </Text>
          <Button
            label="Try again"
            kind="secondary"
            onPress={() => {
              setPicture('loading');
              setAttempt(a => a + 1);
            }}
            style={{ marginTop: 16, alignSelf: 'center' }}
          />
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  lookFailed: { ...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center', padding: 32 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 },
  big: { fontSize: 24, lineHeight: 30, fontWeight: '700', textAlign: 'center' },
  body: { fontSize: 16, lineHeight: 22, textAlign: 'center', marginTop: 8 },
  note: { fontSize: 15, lineHeight: 21, paddingHorizontal: 16, paddingTop: 4, paddingBottom: 12 },
  badge: { position: 'absolute', right: 4, bottom: 4, paddingHorizontal: 6, paddingVertical: 2, borderRadius: 6, backgroundColor: 'rgba(0,0,0,0.62)' },
  badgeText: { color: '#fff', fontSize: 12, lineHeight: 16, fontWeight: '600', fontVariant: ['tabular-nums'] },
  fail: { fontSize: 15, lineHeight: 21, textAlign: 'center', marginBottom: 10 },
  look: { flex: 1, paddingHorizontal: 16, gap: 12 },
  lookTitle: { fontSize: 15, lineHeight: 21, textAlign: 'center' },
  lookPhoto: { flex: 1, borderRadius: 16, overflow: 'hidden' },
  lookButtons: { flexDirection: 'row', gap: 12 },
  bar: { position: 'absolute', left: 0, right: 0, bottom: 0, paddingHorizontal: 16, paddingTop: 12, borderTopWidth: StyleSheet.hairlineWidth },
});
