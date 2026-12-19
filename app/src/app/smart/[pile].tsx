// One Smart Clear set at a time: similar shots, copies or a burst. Every photo but the best is ticked for the bin;
// tap a photo to change it, press and hold to see it big. One button decides the whole set; Undo takes it back.
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useEffect, useMemo, useRef, useState } from 'react';
import { AccessibilityInfo, Alert, FlatList, Modal, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { formatDate, formatDuration, photos } from '@/lib/sessions';
import { isProtected } from '@/lib/smartclear/piles';
import { useScan } from '@/lib/smartclear/scanner';
import { aboutBytes, estimate } from '@/lib/smartclear/size';
import type { Group, GroupKind, Scored } from '@/lib/smartclear/types';
import { useResults } from '@/lib/smartclear/results';
import { PILE_INFO, REASON_TEXT } from '@/lib/smartclear/view';
import { left as quotaLeft, shortfall } from '@/lib/quota';
import { commitSet, dayDate, DELETING_MESSAGE, getState, unmarkMany, useStore, type SetCommit } from '@/lib/store';
import { isUnlimited, useUnlock } from '@/lib/unlock';
import { Button } from '@/ui/Button';
import { DoneArt } from '@/ui/DoneArt';
import { Icon } from '@/ui/Icon';
import { LookPhoto } from '@/ui/LookPhoto';
import { SaveBanner } from '@/ui/SaveBanner';
import { Thumb, useShown } from '@/ui/Thumb';
import { haptic, useColors } from '@/ui/theme';

const GAP = 6;
const PAD = 16;
const GROUP_KINDS: readonly GroupKind[] = ['similar', 'copies', 'bursts'];
const NONE: ReadonlySet<string> = new Set();

export default function SetReview() {
  const c = useColors();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { width, fontScale } = useWindowDimensions();
  // At the largest text sizes the buttons stack and scroll with the photos instead of covering them.
  const bigText = fontScale >= 1.6;
  // The grid's own width, so a scrollbar or a wider screen never pushes a tile onto its own row.
  const [gridW, setGridW] = useState(0);
  const { pile } = useLocalSearchParams<{ pile: string }>();
  const kind = GROUP_KINDS.find(k => k === pile) ?? null;
  const { unlimited } = useUnlock();
  // Worked out from selected values (not a store call in render), so it refreshes when a decision is spent or the
  // day moves on.
  const quota = useStore(s => s.quota);
  const today = useStore(s => s.today);
  const access = useStore(s => s.access);
  // Today's free count could not be read (rule 43bn): free sets wait, Unlimited carries on.
  const paused = useStore(s => s.quotaUnread || s.marksLocked) && !unlimited;
  // Kept on an earlier visit: never suggested for the bin, and can't be ticked here.
  const kept = useStore(s => s.kept);
  const results = useResults(!!kind);
  const scored = useScan(s => s.scored);
  const byScore = useMemo(() => new Map(scored.map(s => [s.id, s])), [scored]);
  const groups = useMemo(() => results.piles.find(p => p.kind === kind)?.groups ?? [], [results, kind]);

  const [skipped, setSkipped] = useState<ReadonlySet<string>>(new Set());
  const [picks, setPicks] = useState<ReadonlyMap<string, ReadonlySet<string>>>(new Map());
  const [history, setHistory] = useState<{ key: string; commit: SetCommit; binned: number }[]>([]);
  // M3 (rule 43bc): only the size of the set that did not fit is kept; the warning itself is worked out from the
  // allowance now, so it goes once Unlimited is bought or midnight refills the day.
  const [shortNeed, setShortNeed] = useState<number | null>(null);
  const short = shortfall(shortNeed, unlimited, quotaLeft(quota, dayDate(today)));
  const shortNow = short ? `${short.need}/${short.left}` : null;
  const [unchecked, setUnchecked] = useState(false);
  const committing = useRef(false);
  const [look, setLook] = useState<string | null>(null);
  const [barH, setBarH] = useState(180);

  const current = groups.find(g => !skipped.has(g.key)) ?? null;
  const handled = history.length;
  const left = groups.length - groups.filter(g => skipped.has(g.key)).length;

  // iOS ignores live regions, so VoiceOver is told in words when the set changes or the free decisions run out.
  const currentKey = current?.key;
  useEffect(() => {
    if (currentKey) AccessibilityInfo.announceForAccessibility(`Set ${handled + 1} of ${handled + left}`);
  }, [currentKey, handled, left]);
  useEffect(() => {
    if (!shortNow) return;
    const [need, left] = shortNow.split('/');
    AccessibilityInfo.announceForAccessibility(`This set needs ${need} free decisions; you have ${left} left today.`);
  }, [shortNow]);

  if (!kind) {
    return (
      <Center title="Nothing here" body="This pile isn’t there any more." onBack={() => router.back()} />
    );
  }
  const info = PILE_INFO[kind];

  // The same rule as the piles: favourites, edited photos, burst picks, kept photos, and any photo whose edit
  // status was not read can never be ticked, here or in the big view.
  const locked = (id: string) => {
    const s = byScore.get(id);
    return !s || isProtected(s, { kept, tossed: NONE });
  };
  const lockedWhy = (id: string): string | null => {
    const s = byScore.get(id);
    if (!locked(id)) return null;
    if (s?.fav) return REASON_TEXT.favourite;
    if (s?.edited === true) return REASON_TEXT.edited;
    if (s?.burstPick) return REASON_TEXT.picked;
    if (kept.has(id)) return REASON_TEXT.kept;
    return 'Always kept';
  };
  // A saved choice is re-checked every time: a photo that became a favourite or was kept since is never binned.
  const binOf = (g: Group): ReadonlySet<string> =>
    new Set([...(picks.get(g.key) ?? g.bin)].filter(id => g.ids.includes(id) && !locked(id)));

  const flip = (g: Group, id: string) => {
    if (locked(id)) {
      haptic.no();
      return;
    }
    haptic.edge();
    const next = new Set(binOf(g));
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setPicks(new Map(picks).set(g.key, next));
    setShortNeed(null);
  };

  const commit = async (g: Group, chosen: ReadonlySet<string>) => {
    // A second tap before the next set shows (or while Photos is being asked) decides nothing twice.
    if (committing.current || history.some(h => h.key === g.key)) return;
    // Checked again at the moment of binning, whatever the screen showed: against the scan here, and against
    // Photos itself in commitSet (a photo made a favourite or hidden since the scan is kept).
    const bin = new Set([...chosen].filter(id => g.ids.includes(id) && !locked(id)));
    const entries = g.ids.map(id => ({ id, kind: bin.has(id) ? ('toss' as const) : ('keep' as const) }));
    committing.current = true;
    let r: Awaited<ReturnType<typeof commitSet>>;
    try {
      // The entitlement is read when the set commits, after Photos answers (M2).
      r = await commitSet(entries, isUnlimited);
    } finally {
      committing.current = false;
    }
    if (r === false) return;
    if (r === 'unchecked') {
      haptic.no();
      setUnchecked(true);
      AccessibilityInfo.announceForAccessibility('Couldn’t check these photos in Photos. Nothing was moved. Try again.');
      return;
    }
    setUnchecked(false);
    if ('need' in r) {
      haptic.no();
      setShortNeed(r.need);
      return;
    }
    haptic.decide();
    setShortNeed(null);
    const binned = r.ids.filter(id => getState().tossedSet.has(id)).length;
    const commitRes = r;
    setHistory(h => [...h, { key: g.key, commit: commitRes, binned }]);
  };

  const undo = async () => {
    const last = history[history.length - 1];
    if (!last) return;
    // Photos is deleting some of this set right now: the Undo waits, kept in the history (the re-read 3 of 2026-11-25).
    const r = await unmarkMany(last.commit);
    if (r === 'deleting') {
      Alert.alert('Not yet', DELETING_MESSAGE);
      return;
    }
    // Not saved: nothing was taken back, so it stays in the history (the save warning says why).
    if (r === false) return;
    setHistory(h => (h[h.length - 1] === last ? h.slice(0, -1) : h));
    setShortNeed(null);
    haptic.edge();
  };

  const skip = (g: Group) => {
    setSkipped(new Set(skipped).add(g.key));
    setShortNeed(null);
  };

  if (access !== 'all' && access !== 'limited') {
    return <Center title="No access to your photos" body="Allow access in the Settings app, then try again." onBack={() => router.back()} />;
  }

  if (!current) {
    const skippedLeft = groups.length;
    const binned = history.reduce((t, h) => t + h.binned, 0);
    return (
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        style={{ backgroundColor: c.bg }}
        contentContainerStyle={[styles.finish, { paddingBottom: insets.bottom + 24 }]}>
        <SaveBanner />
        <DoneArt done={handled > 0} />
        <Text style={[styles.big, { color: c.text, marginTop: 20 }]} accessibilityRole="header">
          {handled ? `${info.title}: all done` : `No ${info.title.toLowerCase()} left`}
        </Text>
        <Text style={[styles.body, { color: c.muted }]}>
          {binned
            ? `${photos(binned)} went to the bin. Nothing is deleted until you empty it.`
            : skippedLeft
              ? 'You skipped every set.'
              : 'Every set has been looked at.'}
        </Text>
        <View style={{ alignSelf: 'stretch', gap: 10, marginTop: 24 }}>
          {skippedLeft > 0 && (
            <Button label={`Look at the ${skippedLeft} skipped again`} onPress={() => setSkipped(new Set())} />
          )}
          {history.length > 0 && <Button label="Undo last set" kind="secondary" onPress={undo} />}
          <Button label="Back to Smart Clear" kind="secondary" onPress={() => router.back()} />
        </View>
      </ScrollView>
    );
  }

  const bin = binOf(current);
  const keepN = current.ids.length - bin.size;
  const cols = current.ids.length <= 4 ? 2 : 3;
  // The smaller of the grid's measured width and the window's, since a measurement can lag a resize.
  const size = Math.floor((Math.min(gridW || Infinity, width - PAD * 2) - GAP * (cols - 1)) / cols);
  const binBytes = current.ids.filter(id => bin.has(id)).reduce((t, id) => t + (byScore.has(id) ? estimate(byScore.get(id)!) : 0), 0);
  const free = unlimited ? null : quotaLeft(quota, dayDate(today));
  const label =
    bin.size === 0 ? `Keep all ${current.ids.length}` : `Bin ${bin.size}, keep ${keepN}`;

  const grow = bigText ? undefined : { flex: 1 };
  const footer = (
      <View
        onLayout={e => setBarH(bigText ? 0 : e.nativeEvent.layout.height)}
        style={[bigText ? styles.barFlow : styles.bar, { paddingBottom: insets.bottom + 12, backgroundColor: c.bg, borderTopColor: c.line }]}>
        <SaveBanner />
        {unchecked && (
          <View style={[styles.banner, { backgroundColor: c.banner }]} accessibilityLiveRegion="polite">
            <Text style={[styles.bannerText, { color: c.text }]}>
              Couldn’t check these photos in Photos, so nothing was moved. Try again.
            </Text>
          </View>
        )}
        {short && (
          <View style={[styles.banner, { backgroundColor: c.banner }]} accessibilityLiveRegion="polite">
            <Text style={[styles.bannerText, { color: c.text }]}>
              This set needs {short.need} free {short.need === 1 ? 'decision' : 'decisions'}; you have {short.left} left
              today. Come back tomorrow, or get Unlimited.
            </Text>
            <Button
              label="Get Unlimited"
              kind="secondary"
              onPress={() => router.push({ pathname: '/unlock', params: { for: 'smart' } })}
              style={{ marginTop: 10 }}
            />
          </View>
        )}
        <Button
          label={label}
          kind={bin.size ? 'danger' : 'primary'}
          hint={bin.size ? `Moves ${photos(bin.size)} to the bin, about ${aboutBytes(binBytes).replace(/^about /, '')}` : undefined}
          onPress={() => commit(current, bin)}
          disabled={paused}
        />
        <View style={[styles.row, bigText && styles.stack]}>
          <Button label="Skip" kind="secondary" onPress={() => skip(current)} style={grow} />
          {bin.size > 0 && (
            <Button label="Keep all" kind="secondary" onPress={() => commit(current, new Set())} style={grow} disabled={paused} />
          )}
          {history.length > 0 && (
            <Button label="Undo" kind="secondary" onPress={undo} style={grow} />
          )}
        </View>
        <Text style={[styles.free, { color: c.muted }]}>
          {bin.size ? `${aboutBytes(binBytes)} · ` : ''}
          {free === null ? 'Unlimited' : paused ? 'Free decisions are paused' : `${free} free ${free === 1 ? 'decision' : 'decisions'} left today`}
        </Text>
      </View>
  );

  return (
    <View style={{ flex: 1, backgroundColor: c.bg }}>
      {/* A burst can run to hundreds of frames, so only the rows on screen are drawn. */}
      <FlatList
        key={`${current.key}-${cols}`}
        data={current.ids}
        keyExtractor={id => id}
        numColumns={cols}
        initialNumToRender={18}
        windowSize={7}
        contentInsetAdjustmentBehavior="automatic"
        onLayout={e => setGridW(e.nativeEvent.layout.width - PAD * 2)}
        contentContainerStyle={{ padding: PAD, paddingBottom: bigText ? 0 : barH + 16, gap: GAP }}
        columnWrapperStyle={{ gap: GAP }}
        ListHeaderComponent={
          <View style={[styles.head, { marginBottom: 12 - GAP }]}>
            <Text style={[styles.pos, { color: c.muted }]} accessibilityLiveRegion="polite">
              Set {handled + 1} of {handled + left}
              {groups.length > left ? ` · ${groups.length - left} skipped` : ''}
            </Text>
            <Text style={[styles.note, { color: c.muted }]}>
              Tap a photo to change it. Press and hold to see it big.
            </Text>
          </View>
        }
        renderItem={({ item: id }) => (
          <Tile
            id={id}
            size={size}
            s={byScore.get(id)}
            binned={bin.has(id)}
            lockedWhy={lockedWhy(id)}
            reason={current.why[id] ? REASON_TEXT[current.why[id]] : null}
            onPress={() => flip(current, id)}
            onLong={() => setLook(id)}
          />
        )}
        ListFooterComponent={bigText ? <View style={{ marginTop: 12 - GAP }}>{footer}</View> : undefined}
      />

      {!bigText && footer}

      <Modal visible={!!look} animationType="fade" onRequestClose={() => setLook(null)} presentationStyle="overFullScreen" transparent>
        <View style={[styles.look, { backgroundColor: c.bg, paddingTop: insets.top + 12, paddingBottom: insets.bottom + 12 }]}>
          {look && (
            <>
              <Text style={[styles.lookTitle, { color: c.muted }]}>
                {describe(byScore.get(look))} · {bin.has(look) ? 'Ticked for the bin' : 'Kept'}
              </Text>
              <LookPhoto key={look} id={look} label="The photo, shown big" />
              <View style={styles.row}>
                <Button label="Close" kind="secondary" onPress={() => setLook(null)} style={{ flex: 1 }} />
                {!locked(look) && (
                  <Button
                    label={bin.has(look) ? 'Keep this one' : 'Bin this one'}
                    onPress={() => {
                      flip(current, look);
                      setLook(null);
                    }}
                    style={{ flex: 1 }}
                  />
                )}
              </View>
            </>
          )}
        </View>
      </Modal>
    </View>
  );
}

function describe(s?: Scored) {
  if (!s) return 'Photo';
  const what = s.video ? `Video, ${formatDuration(s.duration)}` : 'Photo';
  return s.time ? `${what} · ${formatDate(s.time)}` : what;
}

function Tile({
  id,
  size,
  s,
  binned,
  lockedWhy,
  reason,
  onPress,
  onLong,
}: {
  id: string;
  size: number;
  s?: Scored;
  binned: boolean;
  lockedWhy: string | null;
  reason: string | null;
  onPress: () => void;
  onLong: () => void;
}) {
  const c = useColors();
  const state = binned ? 'ticked for the bin' : 'kept';
  const [shown, onShown] = useShown(id);
  return (
    <Pressable
      testID={shown}
      onPress={onPress}
      onLongPress={onLong}
      accessibilityRole="button"
      accessibilityState={{ selected: binned }}
      aria-selected={binned}
      accessibilityLabel={`${describe(s)}, ${state}${reason ? `, suggested: ${reason}` : ''}${lockedWhy ? `, ${lockedWhy}` : ''}`}
      accessibilityHint={lockedWhy ? 'Always kept' : binned ? 'Keeps it instead' : 'Ticks it for the bin'}
      accessibilityActions={[{ name: 'longpress', label: 'See it big' }]}
      onAccessibilityAction={e => e.nativeEvent.actionName === 'longpress' && onLong()}
      style={({ pressed }) => [
        styles.tile,
        {
          width: size,
          height: size,
          backgroundColor: c.photoBg,
          borderColor: binned ? c.toss : c.keep,
          opacity: pressed ? 0.7 : 1,
        },
      ]}>
      <Thumb id={id} onShown={onShown} style={[StyleSheet.absoluteFill, binned && { opacity: 0.55 }]} />
      <View style={[styles.mark, { backgroundColor: binned ? c.toss : c.keep }]}>
        <Icon name={binned ? 'trash' : 'checkmark'} size={14} color={binned ? c.onToss : c.onKeep} />
        <Text style={[styles.markText, { color: binned ? c.onToss : c.onKeep }]} maxFontSizeMultiplier={2}>
          {binned ? 'Bin' : 'Keep'}
        </Text>
      </View>
      {(reason || lockedWhy) && (
        <View style={styles.chip}>
          <Text style={styles.chipText} maxFontSizeMultiplier={2} numberOfLines={2}>
            {lockedWhy ?? reason}
          </Text>
        </View>
      )}
    </Pressable>
  );
}

function Center({ title, body, onBack }: { title: string; body: string; onBack: () => void }) {
  const c = useColors();
  return (
    <View style={[styles.center, { backgroundColor: c.bg }]}>
      <SaveBanner />
      <Text style={[styles.big, { color: c.text }]} accessibilityRole="header">
        {title}
      </Text>
      <Text style={[styles.body, { color: c.muted }]}>{body}</Text>
      <Button label="Back" kind="secondary" onPress={onBack} style={{ marginTop: 24, alignSelf: 'stretch' }} />
    </View>
  );
}

const styles = StyleSheet.create({
  finish: { flexGrow: 1, alignItems: 'center', justifyContent: 'center', padding: 24 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 },
  big: { fontSize: 24, lineHeight: 30, fontWeight: '700', textAlign: 'center' },
  body: { fontSize: 16, lineHeight: 22, textAlign: 'center', marginTop: 8 },
  head: { gap: 4 },
  pos: { fontSize: 16, lineHeight: 22, fontWeight: '600', fontVariant: ['tabular-nums'] },
  note: { fontSize: 15, lineHeight: 21 },
  tile: { borderRadius: 12, overflow: 'hidden', borderWidth: 3 },
  mark: {
    position: 'absolute',
    top: 6,
    right: 6,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 10,
  },
  markText: { fontSize: 13, lineHeight: 17, fontWeight: '700' },
  chip: {
    position: 'absolute',
    left: 6,
    bottom: 6,
    maxWidth: '86%',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 8,
    backgroundColor: 'rgba(0,0,0,0.66)',
  },
  chipText: { color: '#FFFFFF', fontSize: 13, lineHeight: 17, fontWeight: '600' },
  bar: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    paddingHorizontal: 16,
    paddingTop: 12,
    gap: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  row: { flexDirection: 'row', gap: 10 },
  stack: { flexDirection: 'column' },
  barFlow: { marginHorizontal: -PAD, paddingHorizontal: 16, paddingTop: 12, gap: 10, borderTopWidth: StyleSheet.hairlineWidth },
  banner: { borderRadius: 14, padding: 14 },
  bannerText: { fontSize: 15, lineHeight: 21 },
  free: { fontSize: 14, lineHeight: 19, textAlign: 'center', fontVariant: ['tabular-nums'] },
  look: { flex: 1, paddingHorizontal: 16, gap: 12 },
  lookTitle: { fontSize: 15, lineHeight: 21, textAlign: 'center' },
});
