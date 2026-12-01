// Smart Clear: the scan's progress, then the piles it found, biggest room first. A set pile opens the set review; any
// other pile opens the swiping screen on just those photos. Press and hold the footer for the scan report.
import { useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { photos } from '@/lib/sessions';
import { aboutBytes } from '@/lib/smartclear/size';
import { cancel, scan, useScan } from '@/lib/smartclear/scanner';
import type { Pile } from '@/lib/smartclear/types';
import { useResults } from '@/lib/smartclear/results';
import { PILE_INFO, pileKey } from '@/lib/smartclear/view';
import { Button } from '@/ui/Button';
import { Icon } from '@/ui/Icon';
import { useColors } from '@/ui/theme';

const cap = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);
const PHASE_TEXT = { metadata: 'Reading your library', compare: 'Comparing photos', faces: 'Checking faces' } as const;

export default function SmartClear() {
  const c = useColors();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const status = useScan(s => s.status);
  const phase = useScan(s => s.phase);
  const done = useScan(s => s.done);
  const total = useScan(s => s.total);
  const report = useScan(s => s.report);
  const results = useResults();
  const [showReport, setShowReport] = useState(false);

  // Opening Smart Clear looks for anything new since the last scan (photos already looked at are not looked at again).
  useEffect(() => {
    void scan();
  }, []);

  const scanning = status === 'scanning';
  const n = (x: number) => x.toLocaleString('en-US');
  const openPile = (p: Pile) =>
    p.mode === 'group'
      ? router.push({ pathname: '/smart/[pile]', params: { pile: p.kind } })
      : router.push({ pathname: '/swipe/[key]', params: { key: pileKey(p.kind) } });

  return (
    <ScrollView
      contentInsetAdjustmentBehavior="automatic"
      style={{ backgroundColor: c.bg }}
      contentContainerStyle={[styles.wrap, { paddingBottom: insets.bottom + 24 }]}>
      <View style={[styles.top, { backgroundColor: c.card }]}>
        {scanning ? (
          <>
            <Text style={[styles.topTitle, { color: c.text }]} accessibilityRole="header">
              Looking through your photos
            </Text>
            {/* no-announce: a running progress count, which spoken aloud would cut in every second; VoiceOver reads it on focus */}
            <Text style={[styles.topSub, { color: c.muted }]} accessibilityLiveRegion="polite">
              {phase ? PHASE_TEXT[phase] : 'Starting'}
              {total > 0 ? ` · ${n(done)} of ${n(total)}` : ''}
            </Text>
            <View style={[styles.track, { backgroundColor: c.line }]}>
              <View
                style={[styles.fill, { backgroundColor: c.keep, width: `${total ? Math.min(100, (done / total) * 100) : 0}%` }]}
              />
            </View>
            <Text style={[styles.note, { color: c.muted }]}>
              Piles appear below as they are found. The first scan of a big library can take a few minutes; later ones
              check new or changed photos.
            </Text>
            <Button label="Stop" kind="secondary" onPress={cancel} style={{ marginTop: 14 }} />
          </>
        ) : status === 'cancelled' ? (
          <Status
            title="Scan stopped"
            body="What was checked so far is kept, and the scan carries on from there."
            action="Carry on"
            onPress={() => scan()}
          />
        ) : status === 'failed' ? (
          <Status title="Couldn’t finish the scan" body="Nothing was changed." action="Try again" onPress={() => scan()} />
        ) : status === 'hot' ? (
          <Status
            title="Paused while your iPhone cools down"
            body="The scan stopped so your iPhone doesn’t get hotter. Try again in a few minutes."
            action="Try again"
            onPress={() => scan()}
          />
        ) : status === 'noaccess' ? (
          <Status
            title="Smart Clear needs your photos"
            body="Allow Keep & Toss to see your photos in the Settings app, then try again."
            action="Try again"
            onPress={() => scan()}
          />
        ) : status === 'busy' ? (
          <Status title="Still busy" body="Another scan is finishing. Try again in a moment." action="Try again" onPress={() => scan()} />
        ) : (
          <>
            <Text style={[styles.topTitle, { color: c.text }]} accessibilityRole="header">
              {results.count ? `${n(results.count)} to look at` : 'Nothing to clear right now'}
            </Text>
            <Text style={[styles.topSub, { color: c.muted }]}>
              {results.count
                ? `${cap(aboutBytes(results.bytes))} you could free up. Nothing is deleted until you empty the bin.`
                : 'No suggestions from the photos checked. New or changed photos are checked next time.'}
            </Text>
          </>
        )}
      </View>

      {results.piles.map(p => (
        <PileRow key={p.kind} pile={p} onPress={() => openPile(p)} />
      ))}

      <Pressable
        onLongPress={() => setShowReport(v => !v)}
        delayLongPress={800}
        accessible={false}
        style={styles.foot}>
        {results.checkable > 0 && (
          <Text style={[styles.footText, { color: c.muted }]}>
            Checked {n(results.checked)} of {n(results.checkable)} photos.
          </Text>
        )}
        {results.cloud > 0 && (
          <Text style={[styles.footText, { color: c.muted }]}>
            {n(results.cloud)} {results.cloud === 1 ? 'photo is' : 'photos are'} only in iCloud, so{' '}
            {results.cloud === 1 ? 'it wasn’t' : 'they weren’t'} checked.
          </Text>
        )}
        {(report?.pairsTruncated === true || report?.copySearchCapped === true) && (
          <Text style={[styles.footText, { color: c.muted }]}>
            There were too many look-alike photos to compare them all, so some sets may be missing from this list.
          </Text>
        )}
        <Text style={[styles.footText, { color: c.muted }]}>
          Sizes are estimates. Favourites, edited photos and burst picks are never suggested. Everything is checked on your iPhone; nothing is
          uploaded.
        </Text>
        {showReport && report && (
          <Text style={[styles.report, { color: c.muted }]} selectable>
            {Object.entries(report)
              .map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : String(v)}`)
              .join('\n')}
          </Text>
        )}
      </Pressable>
    </ScrollView>
  );
}

function Status({ title, body, action, onPress }: { title: string; body: string; action: string; onPress: () => void }) {
  const c = useColors();
  return (
    <>
      <Text style={[styles.topTitle, { color: c.text }]} accessibilityRole="header">
        {title}
      </Text>
      <Text style={[styles.topSub, { color: c.muted }]}>{body}</Text>
      <Button label={action} onPress={onPress} style={{ marginTop: 14 }} />
    </>
  );
}

function PileRow({ pile, onPress }: { pile: Pile; onPress: () => void }) {
  const c = useColors();
  const info = PILE_INFO[pile.kind];
  const count =
    pile.mode === 'group'
      ? `${pile.groups.length.toLocaleString('en-US')} ${pile.groups.length === 1 ? 'set' : 'sets'} · ${photos(pile.ids.length)} to bin`
      : pile.kind === 'recordings' || pile.kind === 'bigVideos'
        ? `${pile.ids.length.toLocaleString('en-US')} ${pile.ids.length === 1 ? 'video' : 'videos'}`
        : photos(pile.ids.length);
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`${info.title}, ${count}, ${aboutBytes(pile.bytes)}`}
      accessibilityHint={info.blurb}
      style={({ pressed }) => [styles.pile, { backgroundColor: c.card, opacity: pressed ? 0.7 : 1 }]}>
      <View style={[styles.pileIcon, { backgroundColor: c.photoBg }]}>
        <Icon name={info.icon} size={20} color={c.text} />
      </View>
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={[styles.pileTitle, { color: c.text }]}>{info.title}</Text>
        <Text style={[styles.pileSub, { color: c.text }]}>
          {count} · {aboutBytes(pile.bytes)}
        </Text>
        <Text style={[styles.pileBlurb, { color: c.muted }]}>{info.blurb}</Text>
      </View>
      <Icon name="chevron.right" size={13} color={c.muted} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  wrap: { padding: 16, gap: 12 },
  top: { borderRadius: 18, padding: 18 },
  topTitle: { fontSize: 22, lineHeight: 28, fontWeight: '700' },
  topSub: { fontSize: 16, lineHeight: 22, marginTop: 4, fontVariant: ['tabular-nums'] },
  note: { fontSize: 14, lineHeight: 19, marginTop: 10 },
  track: { height: 6, borderRadius: 3, overflow: 'hidden', marginTop: 12 },
  fill: { height: 6, borderRadius: 3 },
  pile: { flexDirection: 'row', alignItems: 'center', gap: 14, borderRadius: 16, padding: 14, minHeight: 76 },
  pileIcon: { width: 40, height: 40, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  pileTitle: { fontSize: 17, lineHeight: 22, fontWeight: '600' },
  pileSub: { fontSize: 15, lineHeight: 20, fontVariant: ['tabular-nums'] },
  pileBlurb: { fontSize: 14, lineHeight: 19 },
  foot: { paddingHorizontal: 4, paddingTop: 8, gap: 6 },
  footText: { fontSize: 14, lineHeight: 19 },
  report: { fontSize: 12, lineHeight: 17, marginTop: 8, fontFamily: 'Menlo' },
});
