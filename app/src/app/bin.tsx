// The bin: everything tossed, in one grid. Tap one to see it big and keep it after all; one button deletes the rest
// (iOS asks first).
import { useRouter } from 'expo-router';
import { useEffect, useId, useMemo, useState } from 'react';
import { Alert, FlatList, Modal, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { countOf, deletedLabel, formatDate, formatDuration, type Item } from '@/lib/sessions';
import { askIfDue, noteEmptied } from '@/lib/review';
import { DELETING_MESSAGE, emptyBin, getState, rescue, tossAgain, UNSAVED_MESSAGE, useStore } from '@/lib/store';
import { Button } from '@/ui/Button';
import { useAnnounce } from '@/ui/announce';
import { DoneArt } from '@/ui/DoneArt';
import { LookPhoto } from '@/ui/LookPhoto';
import { SaveBanner } from '@/ui/SaveBanner';
import { Thumb, useShown } from '@/ui/Thumb';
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
  const held = useStore(s => s.held);
  const deleting = useStore(s => s.deleting);
  const [done, setDone] = useState<string | null>(null);
  // A rating, if one is due, is asked for after this screen closes, whichever way it is left.
  useEffect(() => () => void setTimeout(askIfDue, 600), []);
  const [failed, setFailed] = useState(false);
  const [look, setLook] = useState<string | null>(null);
  const [barH, setBarH] = useState(120);
  // Its own channel each time the screen opens, so a second failure on a later visit is spoken again.
  useAnnounce(`bin${useId()}`, failed ? 'Nothing was deleted. Tap Delete to try again.' : done && `${done} moved to Recently Deleted`);
  const size = Math.floor((width - GAP * (COLS - 1)) / COLS);
  // Newest decision first, so what you just tossed is at the top.
  const ids = useMemo(() => tossed.filter(id => byId.has(id)), [tossed, byId]);
  const shown = useMemo(() => [...ids].reverse(), [ids]);
  // Tosses brought back from an older copy of the choices (round 5 of 2026-11-25): shown, never deleted until the
  // person tosses them again, since a later rescue of one may have been lost with the newer copy.
  const free = useMemo(() => ids.filter(id => !held.has(id)), [ids, held]);
  const heldCount = ids.length - free.length;

  const count = countOf(free, byId);

  const del = async () => {
    setFailed(false);
    const label = count;
    const asked = free.length;
    // Only the photos this screen showed (and counted on the button) can be sent, never a held one.
    const n = await emptyBin(free);
    if (typeof n === 'number' && n > 0) {
      haptic.done();
      // Rule 43s: the message names what Photos really deleted, not what was in the bin when Delete was tapped.
      setDone(deletedLabel(n, asked, label));
      void noteEmptied();
    } else if (n === 'failed') setFailed(true);
    // 'cancelled': the person said no to iOS. Nothing to say; the bin is as it was.
  };

  if (!ids.length) {
    return (
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        style={{ backgroundColor: c.bg }}
        contentContainerStyle={[styles.center, { paddingBottom: insets.bottom + 24 }]}>
        <DoneArt done={!!done} />
        <Text style={[styles.big, { color: c.text, marginTop: 20 }]} accessibilityRole="header">
          {done ? `${done} moved to Recently Deleted` : 'The bin is empty'}
        </Text>
        <Text style={[styles.body, { color: c.muted }]}>
          {done
            ? 'You can usually get them back from Recently Deleted in the Photos app for up to 30 days.'
            : 'Photos you toss wait here until you delete them.'}
        </Text>
        <SaveBanner style={{ marginTop: 16, alignSelf: 'stretch' }} />
        <Button
          label="Done"
          kind={done ? 'primary' : 'secondary'}
          onPress={() => router.back()}
          style={{ marginTop: 28, alignSelf: 'stretch' }}
        />
      </ScrollView>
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
          <>
            <Text style={[styles.note, { color: c.muted }]}>
              Tap a photo to look closer or keep it after all. Deleted photos go to Recently Deleted in the Photos app,
              where you can usually get them back for up to 30 days. With iCloud Photos, they also leave your other
              devices.
            </Text>
            {heldCount > 0 && (
              <View style={[styles.heldBox, { backgroundColor: c.card, borderColor: c.line }]}>
                <Text style={[styles.heldText, { color: c.text }]}>
                  {heldCount === 1 ? 'One of these needs' : `${heldCount.toLocaleString('en-US')} of these need`} a second
                  look: a change you made to {heldCount === 1 ? 'it' : 'them'} may not have been saved, so{' '}
                  {heldCount === 1 ? 'it is' : 'they are'} not deleted yet. Look through the ones marked Check, keep any you
                  want, then tap Toss these again.
                </Text>
                <Button
                  label="Toss these again"
                  kind="secondary"
                  disabled={deleting}
                  hint="They can then be deleted with the rest"
                  onPress={() => {
                    // Only the held photos this screen shows (re-read 8 of 2026-11-25): never one out of view.
                    void tossAgain(ids.filter(id => held.has(id))).then(r => {
                      if (r === 'deleting') Alert.alert('Not yet', DELETING_MESSAGE);
                    });
                  }}
                />
              </View>
            )}
          </>
        }
        renderItem={({ item: id }) => {
          const it = byId.get(id);
          if (!it) return null;
          const what = it.video ? `Video, ${formatDuration(it.duration)}` : it.screenshot ? 'Screenshot' : 'Photo';
          return (
            <BinTile
              id={id}
              size={size}
              bg={c.photoBg}
              label={`${what}, ${formatDate(it.time)}`}
              duration={it.video ? formatDuration(it.duration) : null}
              check={held.has(id)}
              onPress={() => !deleting && setLook(id)}
            />
          );
        }}
      />
      <View
        onLayout={e => setBarH(e.nativeEvent.layout.height)}
        style={[styles.bar, { paddingBottom: insets.bottom + 12, backgroundColor: c.bg, borderTopColor: c.line }]}>
        <SaveBanner style={{ marginBottom: 10 }} />
        {failed && (
          <Text style={[styles.fail, { color: c.muted }]} accessibilityLiveRegion="polite">
            Nothing was deleted. Tap Delete to try again.
          </Text>
        )}
        <Button
          label={`Delete ${count}`}
          kind="danger"
          busy={deleting}
          disabled={!free.length}
          hint="iOS will ask you to confirm"
          onPress={del}
        />
      </View>
      <Look
        item={look && !deleting ? byId.get(look) : undefined}
        onKeep={() => {
          if (look) {
            haptic.decide();
            // Shown once saved; one that could not be saved stays in the Bin, is not deleted by Delete, and the person is
            // told (Codex 1.1.1 read, H1).
            const id = look;
            void rescue(id).then(r => {
              if (r === 'deleting') Alert.alert('Not yet', DELETING_MESSAGE);
              else if (r === false && getState().tossedSet.has(id)) Alert.alert('Not done', UNSAVED_MESSAGE);
            });
          }
          setLook(null);
        }}
        onClose={() => setLook(null)}
      />
    </View>
  );
}

/** One tossed photo, big, before it goes for good. */
function BinTile({
  id,
  size,
  bg,
  label,
  duration,
  check,
  onPress,
}: {
  id: string;
  size: number;
  bg: string;
  label: string;
  duration: string | null;
  check: boolean;
  onPress: () => void;
}) {
  const [shown, onShown] = useShown(id);
  const said = check ? `${label}, from an older copy, not deleted until tossed again` : label;
  return (
    <Pressable
      testID={shown}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={said}
      accessibilityHint="Shows it bigger, with a button to keep it"
      style={({ pressed }) => ({ width: size, height: size, opacity: pressed ? 0.6 : 1, backgroundColor: bg })}>
      <Thumb id={id} onShown={onShown} style={StyleSheet.absoluteFill} />
      {check && (
        <View style={styles.check}>
          <Text style={styles.badgeText} maxFontSizeMultiplier={1.4}>
            Check
          </Text>
        </View>
      )}
      {duration && (
        <View style={styles.badge}>
          <Text style={styles.badgeText} maxFontSizeMultiplier={1.4}>
            {duration}
          </Text>
        </View>
      )}
    </Pressable>
  );
}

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
            <LookPhoto key={item.id} id={item.id} label="The tossed photo, shown big" />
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

const styles = StyleSheet.create({
  center: { flexGrow: 1, alignItems: 'center', justifyContent: 'center', padding: 24 },
  big: { fontSize: 24, lineHeight: 30, fontWeight: '700', textAlign: 'center' },
  body: { fontSize: 16, lineHeight: 22, textAlign: 'center', marginTop: 8 },
  note: { fontSize: 15, lineHeight: 21, paddingHorizontal: 16, paddingTop: 4, paddingBottom: 12 },
  badge: { position: 'absolute', right: 4, bottom: 4, paddingHorizontal: 6, paddingVertical: 2, borderRadius: 6, backgroundColor: 'rgba(0,0,0,0.62)' },
  badgeText: { color: '#fff', fontSize: 12, lineHeight: 16, fontWeight: '600', fontVariant: ['tabular-nums'] },
  check: { position: 'absolute', left: 4, top: 4, paddingHorizontal: 6, paddingVertical: 2, borderRadius: 6, backgroundColor: 'rgba(0,0,0,0.62)' },
  heldBox: { marginHorizontal: 16, marginBottom: 12, padding: 12, gap: 10, borderRadius: 12, borderWidth: StyleSheet.hairlineWidth },
  heldText: { fontSize: 15, lineHeight: 21 },
  fail: { fontSize: 15, lineHeight: 21, textAlign: 'center', marginBottom: 10 },
  look: { flex: 1, paddingHorizontal: 16, gap: 12 },
  lookTitle: { fontSize: 15, lineHeight: 21, textAlign: 'center' },
  lookButtons: { flexDirection: 'row', gap: 12 },
  bar: { position: 'absolute', left: 0, right: 0, bottom: 0, paddingHorizontal: 16, paddingTop: 12, borderTopWidth: StyleSheet.hairlineWidth },
});
