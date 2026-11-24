// Home: the sessions (months, plus the Quick sorts), how far each has got, and the bin.
import { type ComponentRef, createContext, type ReactNode, useContext, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Image } from 'expo-image';
import { useRouter } from 'expo-router';
import { useHeaderHeight } from 'expo-router/react-navigation';
import { Platform, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { homeSections, type HomeTile } from '@/lib/home';
import { chooseMore, imageUri } from '@/lib/library';
import { useAnnounce } from '@/ui/announce';
import { pickAnchor, targetFor, withinWindow, type Anchor, type Placed } from '@/lib/place';
import { onBeforeView, setShowSorted, useLast, useShowSorted, useShownView } from '@/lib/viewPref';
import { countOf, progress, type Item, type Session } from '@/lib/sessions';
import { dismissMarksNotice, reload, retrySave, useSessions, useStore } from '@/lib/store';
import { useScan } from '@/lib/smartclear/scanner';
import { aboutBytes } from '@/lib/smartclear/size';
import { useResults } from '@/lib/smartclear/results';
import { Icon } from '@/ui/Icon';
import { useColors } from '@/ui/theme';
import { Welcome } from '@/ui/Welcome';

type Row =
  | { kind: 'head'; title: string; first: boolean }
  | { kind: 'row'; t: Tile }
  | { kind: 'pair'; tiles: Tile[] }
  | { kind: 'quick'; tiles: Tile[] }
  | { kind: 'fold'; count: number; open: boolean };

const PAD = 16;
const GAP = 12;

export default function Home() {
  const c = useColors();
  const ready = useStore(s => s.ready);
  const access = useStore(s => s.access);

  if (!ready) return <View style={{ flex: 1, backgroundColor: c.bg }} />;
  if (access !== 'all' && access !== 'limited') {
    return <Welcome />;
  }
  return <Sessions limited={access === 'limited'} />;
}

function Sessions({ limited }: { limited: boolean }) {
  const c = useColors();
  const insets = useSafeAreaInsets();
  const [barH, setBarH] = useState(0);
  const sessions = useSessions();
  const kept = useStore(s => s.kept);
  const tossedSet = useStore(s => s.tossedSet);
  const deleted = useStore(s => s.deleted);
  const byId = useStore(s => s.byId);
  const tossed = useStore(s => s.tossed);
  const binList = tossed.filter(id => byId.has(id));
  const bin = binList.length;
  const binCount = countOf(binList, byId);
  const loadFailed = useStore(s => s.loadFailed);
  const saveFailed = useStore(s => s.saveFailed);
  const marksNotice = useStore(s => s.marksNotice);
  const marksLocked = useStore(s => s.marksLocked);
  const lastKey = useLast();
  useAnnounce('save', saveFailed && "Couldn’t save your latest choices. Your iPhone may be full.");
  useAnnounce('library', loadFailed && "Couldn’t refresh your photo library.");
  useAnnounce('marks-locked', marksLocked && 'Couldn’t open your saved choices, so nothing is saved over them. New choices are kept until they open.');
  useAnnounce(
    'marks-notice',
    marksNotice &&
      (marksNotice === 'unreadable'
        ? 'Your earlier choices couldn’t be read, so sorting starts fresh. Your photos are untouched.'
        : 'A few earlier choices couldn’t be read and were skipped. The rest are as you left them.'),
  );
  const scanStatus = useScan(x => x.status);
  const smart = useResults(scanStatus === 'done' || scanStatus === 'cancelled');
  const router = useRouter();
  const marks = { kept, tossed: tossedSet };

  const showSorted = useShowSorted();
  const { width: screen, height: screenH, fontScale } = useWindowDimensions();
  // At the accessibility text sizes two tiles side by side cannot fit their names: the list is shown (the header
  // switch reports the same, rule 40v).
  const { view, chosen } = useShownView();
  const tileW = Math.floor((Math.min(screen, 700) - PAD * 2 - GAP) / 2);

  // Quick sorts, then the months under their year. A finished set leaves its place and waits, folded, in "Sorted"
  // at the bottom; it is worked out from the marks, so a month that gains new photos comes back up by itself.
  const sections = homeSections(sessions, marks);
  const withCover = (t: HomeTile): Tile => ({ ...t, cover: coverOf(t.s, byId) });
  const groups = sections.groups.map(g => ({ title: g.title, tiles: g.tiles.map(withCover) }));
  const sorted = sections.sorted.map(withCover);
  const rows: Row[] = [];
  const add = (tiles: Tile[], step: 'quick' | 'pair') => {
    if (view === 'list') for (const t of tiles) rows.push({ kind: 'row', t });
    else for (let i = 0; i < tiles.length; i += 2) rows.push({ kind: step, tiles: tiles.slice(i, i + 2) });
  };
  for (const g of groups) {
    rows.push({ kind: 'head', title: g.title, first: rows.length === 0 });
    // Quick sorts are tools, not albums: small cards, so the months stay the photo grid.
    add(g.tiles, g.title === 'Quick sorts' ? 'quick' : 'pair');
  }
  if (sorted.length) {
    rows.push({ kind: 'fold', count: sorted.length, open: showSorted });
    if (showSorted) {
      add(sorted.filter(t => t.s.extra), 'quick');
      add(sorted.filter(t => !t.s.extra), 'pair');
    }
  }
  const allSorted = sorted.length > 0 && groups.length === 0;

  // Switching views keeps the place (lib/place.ts): the set at the top of the screen is noted just before the
  // switch and, once the new layout is measured, put back at the same height in one step. Every row is laid out
  // (one per month, so few), which means there is always a measured row to scroll to; no timers, no retries.
  const root = useRef<Host>(null);
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const content = useRef<Host>(null);
  const els = useRef(new Map<string, { el: Host; keys: string[] }>());
  const keep = (id: string, r: Row, el: Host | null) => {
    if (el && r.kind !== 'head' && r.kind !== 'fold') els.current.set(id, { el, keys: keysOf(r) });
    else els.current.delete(id);
  };
  const scrollY = useRef<number | null>(null);
  const viewH = useRef(0);
  const anchor = useRef<Held | null>(null);
  // The place noted when a scroll last came to rest: used when the view changes without the button (the phone's text
  // size crossing into list-only), where there is no moment just before to measure in.
  const resting = useRef<Held | null>(null);
  const toggled = useRef(false);
  const pending = useRef<{ y: number; h: number; at: number } | null>(null);
  const shown = useRef(view);
  const headerH = useHeaderHeight();
  const headerNow = useRef(headerH);
  useEffect(() => {
    headerNow.current = headerH;
  }, [headerH]);
  const bottomInset = Platform.OS === 'ios' ? insets.bottom : 0;

  useEffect(
    () =>
      onBeforeView(() => {
        anchor.current = anchorNow(content.current, root.current, els.current, scrollY.current, headerNow.current);
        toggled.current = true;
      }),
    [],
  );

  // Covers load only within a few screens of where the list is (RowBox), so a library of many years stays light.
  // Each row goes by its own measured position; these sums are only its first guess, before it has been measured.
  const moveBand = (y: number) => moveNear(y, screenH);
  const tops: number[] = [];
  let run = 250;
  for (const r of rows) {
    tops.push(run);
    run += roughHeight(r, tileW, fontScale);
  }

  useLayoutEffect(() => {
    const a = toggled.current ? anchor.current : resting.current;
    anchor.current = null;
    toggled.current = false;
    if (shown.current === view) return;
    shown.current = view;
    const box = content.current && rect(content.current);
    if (!a || !box) return;
    let row: Host | undefined;
    for (const { el, keys } of els.current.values()) {
      if (keys.includes(a.key)) {
        row = el;
        break;
      }
    }
    if (!row) return;
    const y = targetFor(rect(row).top - box.top, a.delta, -a.inset, box.height - viewH.current + bottomInset);
    scroll.current?.scrollTo({ y, animated: false });
    scrollY.current = y;
    resting.current = a;
    pending.current = { y, h: box.height, at: Date.now() };
    moveBand(y);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs when the view (or the choice behind it) changes
  }, [view, chosen]);

  const rest = () => {
    resting.current = anchorNow(content.current, root.current, els.current, scrollY.current, headerNow.current);
  };

  // Where to pick up: the set last being sorted, if it is still unfinished.
  const lastSession = sessions.find(s => s.key === lastKey && !s.extra);
  const resume = lastSession && progress(lastSession.ids, marks);
  const resumeLeft = resume && resume.done < resume.total ? resume.total - resume.done : 0;
  const fresh = !resumeLeft && kept.size === 0 && tossed.length === 0 && deleted === 0;

  // The Smart Clear card says what the last scan found, or what it looks for.
  const smartSub =
    scanStatus === 'scanning'
      ? 'Looking through your photos…'
      : smart.count > 0
        ? `${smart.count.toLocaleString('en-US')} to look at · ${aboutBytes(smart.bytes)}`
        : scanStatus === 'done'
          ? 'Nothing to clear right now'
          : 'Find similar shots, copies, blurry and dark photos';

  const open = (s: Session) => {
    router.push({ pathname: '/swipe/[key]', params: { key: s.key } });
  };

  return (
    <View ref={root} collapsable={false} style={{ flex: 1, backgroundColor: c.bg }}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        ref={scroll}
        scrollEventThrottle={16}
        onScroll={e => {
          scrollY.current = e.nativeEvent.contentOffset.y;
          moveBand(e.nativeEvent.contentOffset.y);
        }}
        // The place is worked out here and kept inside what can be scrolled; without this iOS clamps a scripted
        // scroll a second time, by its own rule that leaves out the space under the home bar.
        scrollToOverflowEnabled
        onScrollBeginDrag={() => {
          pending.current = null;
        }}
        onScrollEndDrag={rest}
        onMomentumScrollEnd={rest}
        onLayout={e => {
          viewH.current = e.nativeEvent.layout.height;
        }}
        onContentSizeChange={(_, h) => {
          // The new layout's size reaching the scroll view just after a switch: land on the same spot once more,
          // in case the first scroll arrived before the size did. Only for that layout (the height it was measured
          // at), so a size change from anything else moves nothing.
          const p = pending.current;
          pending.current = null;
          if (p && withinWindow(p.at, Date.now(), 600) &&Math.abs(h - p.h) < 2) scroll.current?.scrollTo({ y: p.y, animated: false });
        }}>
        <View
          ref={content}
          collapsable={false}
          style={{ paddingHorizontal: PAD, width: '100%', maxWidth: 700 + PAD * 2, alignSelf: 'center', paddingBottom: bin ? barH + 16 : insets.bottom + 24 }}>
          <View style={{ gap: 12, paddingTop: 4 }}>
            {marksLocked && (
              <Pressable
                onPress={() => retrySave()}
                accessibilityRole="button"
                accessibilityHint="Opens your saved choices again"
                style={[styles.banner, { backgroundColor: c.banner }]}>
                <Text style={[styles.bannerText, { color: c.text }]} accessibilityLiveRegion="polite">
                  Couldn’t open your saved choices, so nothing is saved over them. New choices are kept until they
                  open.{' '}
                  <Text style={{ fontWeight: '700', textDecorationLine: 'underline' }}>Try again</Text>
                </Text>
              </Pressable>
            )}
            {saveFailed && (
              <Pressable
                onPress={() => retrySave()}
                accessibilityRole="button"
                accessibilityHint="Saves your choices again"
                style={[styles.banner, { backgroundColor: c.banner }]}>
                <Text style={[styles.bannerText, { color: c.text }]} accessibilityLiveRegion="polite">
                  Couldn’t save your latest choices. Your iPhone may be full.{' '}
                  <Text style={{ fontWeight: '700', textDecorationLine: 'underline' }}>Try again</Text>
                </Text>
              </Pressable>
            )}
            {marksNotice && (
              <Pressable
                onPress={dismissMarksNotice}
                accessibilityRole="button"
                accessibilityHint="Hides this message"
                style={[styles.banner, { backgroundColor: c.banner }]}>
                <Text style={[styles.bannerText, { color: c.text }]} accessibilityLiveRegion="polite">
                  {marksNotice === 'unreadable'
                    ? 'Your earlier choices couldn’t be read, so sorting starts fresh. Your photos are untouched.'
                    : 'A few earlier choices couldn’t be read and were skipped. The rest are as you left them.'}{' '}
                  <Text style={{ fontWeight: '700', textDecorationLine: 'underline' }}>OK</Text>
                </Text>
              </Pressable>
            )}
            {loadFailed && rows.length > 0 && (
              <Pressable
                onPress={() => reload()}
                accessibilityRole="button"
                accessibilityHint="Reads your photo library again"
                style={[styles.banner, { backgroundColor: c.banner }]}>
                <Text style={[styles.bannerText, { color: c.text }]} accessibilityLiveRegion="polite">
                  Couldn’t refresh your photo library.{' '}
                  <Text style={{ fontWeight: '700', textDecorationLine: 'underline' }}>Try again</Text>
                </Text>
              </Pressable>
            )}
            {limited && (
              <Pressable
                onPress={chooseMore}
                accessibilityRole="button"
                accessibilityHint="Opens Apple's photo picker"
                style={[styles.banner, { backgroundColor: c.banner }]}>
                <Text style={[styles.bannerText, { color: c.text }]}>
                  You’ve shared only some photos with Keep & Toss.{' '}
                  <Text style={{ fontWeight: '700', textDecorationLine: 'underline' }}>Choose more</Text>
                </Text>
              </Pressable>
            )}
            {lastSession && resumeLeft > 0 && (
              <Pressable
                onPress={() => open(lastSession)}
                accessibilityRole="button"
                accessibilityLabel={`Continue ${lastSession.title}, ${resumeLeft.toLocaleString('en-US')} left`}
                style={({ pressed }) => [styles.resume, { backgroundColor: c.primary, opacity: pressed ? 0.8 : 1 }]}>
                <View style={{ flex: 1, gap: 2 }}>
                  <Text style={[styles.resumeTitle, { color: c.onPrimary }]}>Continue {lastSession.title}</Text>
                  <Text style={[styles.resumeSub, { color: c.onPrimary }]}>{resumeLeft.toLocaleString('en-US')} left</Text>
                </View>
                <Icon name="chevron.right" size={15} color={c.onPrimary} />
              </Pressable>
            )}
            {rows.length > 0 && (
              <Pressable
                onPress={() => router.push('/smart')}
                accessibilityRole="button"
                accessibilityLabel={`Smart Clear. ${smartSub}`}
                style={({ pressed }) => [styles.smart, { backgroundColor: c.card, opacity: pressed ? 0.7 : 1 }]}>
                <View style={[styles.smartIcon, { backgroundColor: c.photoBg }]}>
                  <Icon name="sparkles" size={20} color={c.text} />
                </View>
                <View style={{ flex: 1, gap: 2 }}>
                  <Text style={[styles.resumeTitle, { color: c.text }]}>Smart Clear</Text>
                  <Text style={[styles.smartSub, { color: c.muted }]}>{smartSub}</Text>
                </View>
                <Icon name="chevron.right" size={13} color={c.muted} />
              </Pressable>
            )}
            {allSorted && (
              <Text style={[styles.total, { color: c.text }]}>Everything is sorted. New photos will show up here.</Text>
            )}
            {fresh && rows.length > 0 && (
              <Text style={[styles.total, { color: c.text }]}>Pick a month below to start sorting.</Text>
            )}
            {deleted > 0 && (
              <Text style={[styles.total, { color: c.muted }]}>
                {deleted.toLocaleString('en-US')} {deleted === 1 ? 'item' : 'items'} moved to Recently Deleted so far
              </Text>
            )}
          </View>
          {rows.length === 0 &&
          (loadFailed ? (
            <View style={{ alignItems: 'center' }}>
              <Text style={[styles.empty, { color: c.muted }]}>Couldn’t read your photo library.</Text>
              <Pressable
                onPress={() => reload()}
                accessibilityRole="button"
                hitSlop={8}
                style={({ pressed }) => [styles.retry, { borderColor: c.line, opacity: pressed ? 0.6 : 1 }]}>
                <Text style={[styles.rowTitle, { color: c.text }]}>Try again</Text>
              </Pressable>
            </View>
          ) : (
            <View style={styles.emptyBox}>
              <Icon name="photo.on.rectangle" size={44} color={c.muted} />
              <Text style={[styles.emptyTitle, { color: c.text }]}>{limited ? 'No photos shared yet' : 'Nothing to sort'}</Text>
              <Text style={[styles.emptySub, { color: c.muted }]}>
                {limited ? 'Tap "Choose more" above to pick some.' : 'Photos and videos you take will show up here.'}
              </Text>
            </View>
          ))}
          {rows.map((r, i) => (
          <RowBox key={idOf(r)} guess={tops[i]} hold={el => keep(idOf(r), r, el)}>
          {r.kind === 'head' ? (
            <Text style={[styles.head, { color: c.text, marginTop: r.first ? 12 : view === 'grid' ? 6 : 26 }]} accessibilityRole="header">
              {r.title}
            </Text>
          ) : r.kind === 'fold' ? (
            <Pressable
              onPress={() => setShowSorted(!r.open)}
              accessibilityRole="button"
              accessibilityState={{ expanded: r.open }}
              aria-expanded={r.open}
              accessibilityLabel={`Sorted, ${r.count} ${r.count === 1 ? 'set' : 'sets'}`}
              accessibilityHint={r.open ? 'Hides the sets you have finished' : 'Shows the sets you have finished'}
              style={({ pressed }) => [styles.fold, { borderColor: c.line, opacity: pressed ? 0.6 : 1, marginTop: 12 }]}>
              <Icon name="checkmark.circle.fill" size={20} color={c.keep} />
              <Text style={[styles.foldTitle, { color: c.text }]}>
                Sorted <Text style={{ color: c.muted, fontWeight: '400' }}>· {r.count.toLocaleString('en-US')}</Text>
              </Text>
              <Text style={[styles.foldAction, { color: c.muted }]}>{r.open ? 'Hide' : 'Show'}</Text>
              <Icon name={r.open ? 'chevron.up' : 'chevron.down'} size={13} color={c.muted} />
            </Pressable>
          ) : r.kind === 'row' ? (
            <SessionRow t={r.t} byId={byId} onPress={() => open(r.t.s)} />
          ) : r.kind === 'quick' ? (
            <View style={styles.pair}>
              {r.tiles.map(t => (
                <QuickCard key={t.s.key} t={t} byId={byId} width={tileW} onPress={() => open(t.s)} />
              ))}
            </View>
          ) : (
            <View style={styles.pair}>
              {r.tiles.map(t => (
                <SessionTile key={t.s.key} t={t} byId={byId} width={tileW} onPress={() => open(t.s)} />
              ))}
            </View>
          )}
          </RowBox>
          ))}
        </View>
      </ScrollView>
      {bin > 0 && (
        <View
          onLayout={e => setBarH(e.nativeEvent.layout.height)}
          style={[styles.binBar, { paddingBottom: insets.bottom + 12, backgroundColor: c.bg, borderTopColor: c.line }]}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Bin, ${binCount}. Review and delete`}
            onPress={() => router.push('/bin')}
            style={({ pressed }) => [styles.binButton, { backgroundColor: c.primary, opacity: pressed ? 0.8 : 1 }]}>
            <Text style={[styles.binText, { color: c.onPrimary }]}>Review bin · {binCount}</Text>
          </Pressable>
        </View>
      )}
    </View>
  );
}

type Host = ComponentRef<typeof View>;

/** Where an element is on screen, read at once from the layout already worked out (React Native's node API; the
 *  same call in the browser). */
function rect(el: Host): { top: number; height: number } {
  return (el as unknown as { getBoundingClientRect(): { top: number; height: number } }).getBoundingClientRect();
}

type Held = Anchor & { inset: number };

/** The set at the top of the screen right now and where it sits, measured; null at the top of the list. */
function anchorNow(
  content: Host | null,
  root: Host | null,
  els: ReadonlyMap<string, { el: Host; keys: string[] }>,
  scrollY: number | null,
  header: number,
): Held | null {
  const box = content && rect(content);
  // Never scrolled since it opened: it is at the top, and stays there.
  if (!box || scrollY === null) return null;
  // How much of the list sits under the header bar (iOS 26 draws the list behind it).
  const inset = root ? Math.max(0, header - rect(root).top) : 0;
  const placed: Placed[] = [];
  for (const { el, keys } of els.values()) {
    const r = rect(el);
    placed.push({ key: keys[0], y: r.top - box.top, h: r.height });
  }
  const a = pickAnchor(placed, scrollY, inset);
  return a && { ...a, inset };
}

// Which stretch of the list is on screen, in whole screens, so rows hear about it once per screen scrolled and
// Home itself does not redraw while scrolling.
const where = { at: 0, screen: 800 };
const watchers = new Set<() => void>();
function moveNear(y: number, screen: number) {
  const at = Math.round(y / screen) * screen;
  if (at === where.at && screen === where.screen) return;
  where.at = at;
  where.screen = screen;
  watchers.forEach(f => f());
}
function watch(f: () => void) {
  watchers.add(f);
  return () => {
    watchers.delete(f);
  };
}
const isNear = (top: number) => Math.abs(top - where.at) <= where.screen * 4;
/** Whether the row this cover is in is within a few screens of what is showing. */
const Near = createContext(true);

/** One row of Home: holds its place for the view switch and tells its covers whether they are near the screen. */
function RowBox({ guess, hold, children }: { guess: number; hold: (el: Host | null) => void; children: ReactNode }) {
  const top = useRef<number | null>(null);
  const [, redraw] = useState(0);
  const near = useSyncExternalStore(
    watch,
    () => isNear(top.current ?? guess),
    () => true,
  );
  return (
    <View
      collapsable={false}
      ref={hold}
      onLayout={e => {
        const y = e.nativeEvent.layout.y;
        const was = isNear(top.current ?? guess);
        top.current = y;
        if (isNear(y) !== was) redraw(n => n + 1);
      }}>
      <Near.Provider value={near}>{children}</Near.Provider>
    </View>
  );
}

/** A row's own name in the list. */
function idOf(r: Row): string {
  return `${r.kind}:${keysOf(r)[0]}`;
}

/** Roughly how tall a row is, only to decide which covers are near enough to the screen to load. */
function roughHeight(r: Row, tileW: number, fontScale: number): number {
  if (r.kind === 'head') return 26 + 26 * fontScale;
  if (r.kind === 'fold') return 76;
  if (r.kind === 'row') return Math.max(76, 22 + 46 * fontScale);
  if (r.kind === 'quick') return Math.max(80, 24 + 40 * fontScale) + 18;
  return tileW + 34 + 37 * fontScale;
}

/** The session keys a row shows, to find it again after switching views. */
function keysOf(r: Row): string[] {
  return r.kind === 'head' ? [`h${r.title}`] : r.kind === 'fold' ? ['fold'] : r.kind === 'row' ? [r.t.s.key] : r.tiles.map(t => t.s.key);
}

type Tile = { s: Session; name: string; done: number; cover: string | undefined };

/** A photo that stands for the session: from the middle of the month, not a screenshot if there is a choice. */
function coverOf(s: Session, byId: ReadonlyMap<string, Item>): string | undefined {
  if (s.extra) return s.ids[0];
  const mid = Math.floor(s.ids.length / 2);
  for (let i = 0; i < s.ids.length; i++) {
    const id = s.ids[(mid + i) % s.ids.length];
    if (!byId.get(id)?.screenshot) return id;
  }
  return s.ids[0];
}

/** "27 photos", "20 videos", or "68 items" when a session mixes both (the long form does not fit a tile). */
function shortCount(ids: readonly string[], byId: ReadonlyMap<string, Item>): string {
  const long = countOf(ids, byId);
  if (!long.includes(' and ')) return long;
  const n = ids.filter(id => byId.has(id)).length;
  return `${n.toLocaleString('en-US')} ${n === 1 ? 'item' : 'items'}`;
}

/** How far a session has got, said as the work left ("44 left"), which a percentage does not tell you. */
function subOf(t: Tile, byId: ReadonlyMap<string, Item>) {
  const total = t.s.ids.length;
  const count = shortCount(t.s.ids, byId);
  if (t.done >= total) return { text: `${count}, sorted`, count, left: null, finished: true, pct: 100 };
  const pct = Math.floor((t.done / total) * 100);
  const left = t.done ? `${(total - t.done).toLocaleString('en-US')} left` : null;
  return { text: left ? `${count}, ${left}` : count, count, left, finished: false, pct };
}

/** The count, then "Sorted" in green or the number left. */
function SubText({ sub }: { sub: ReturnType<typeof subOf> }) {
  const c = useColors();
  if (sub.finished)
    return (
      <>
        {sub.count} · <Text style={{ color: c.keep, fontWeight: '600' }}>Sorted</Text>
      </>
    );
  return <>{sub.left ? `${sub.count} · ${sub.left}` : sub.count}</>;
}

/** A thin progress line, drawn only once a session is started and not yet finished. */
function Progress({ sub, started }: { sub: ReturnType<typeof subOf>; started: boolean }) {
  const c = useColors();
  if (sub.finished || !started) return null;
  return (
    <View style={[styles.track, { backgroundColor: c.line }]}>
      <View style={[styles.fill, { backgroundColor: c.keep, width: `${Math.max(2, sub.pct)}%` }]} />
    </View>
  );
}

function Cover({ id, size, radius: r }: { id: string | undefined; size: number; radius: number }) {
  const c = useColors();
  const near = useContext(Near);
  return (
    <View style={{ width: size, height: size, borderRadius: r, overflow: 'hidden', backgroundColor: c.photoBg }}>
      {id && near && (
        <Image
          source={{ uri: imageUri(id) }}
          recyclingKey={id}
          contentFit="cover"
          cachePolicy="memory-disk"
          transition={150}
          style={StyleSheet.absoluteFill}
          accessible={false}
        />
      )}
    </View>
  );
}

function SessionTile({ t, byId, width, onPress }: { t: Tile; byId: ReadonlyMap<string, Item>; width: number; onPress: () => void }) {
  const c = useColors();
  const sub = subOf(t, byId);
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`${t.s.title}, ${sub.text}`}
      style={({ pressed }) => ({ width, opacity: pressed ? 0.75 : 1 })}>
      <View>
        <Cover id={t.cover} size={width} radius={12} />
        {sub.finished && (
          <View style={[styles.badge, { backgroundColor: c.keep }]}>
            <Icon name="checkmark" size={13} color={c.onKeep} />
          </View>
        )}
      </View>
      <View style={styles.tileProgress}>
        <Progress sub={sub} started={t.done > 0} />
      </View>
      <Text style={[styles.tileTitle, { color: c.text }]} numberOfLines={2}>
        {t.name}
      </Text>
      <Text style={[styles.tileSub, { color: sub.finished ? c.keep : c.muted }, sub.finished && styles.sorted]} numberOfLines={2}>
        {sub.finished ? 'Sorted' : (sub.left ?? sub.count)}
      </Text>
    </Pressable>
  );
}

/** Quick sorts in the grid view: a small card with a thumbnail, so they read as tools beside the month albums. */
function QuickCard({ t, byId, width, onPress }: { t: Tile; byId: ReadonlyMap<string, Item>; width: number; onPress: () => void }) {
  const c = useColors();
  const sub = subOf(t, byId);
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`${t.s.title}, ${sub.text}`}
      style={({ pressed }) => [styles.quick, { width, backgroundColor: c.card, opacity: pressed ? 0.7 : 1 }]}>
      <Cover id={t.cover} size={44} radius={8} />
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={[styles.quickTitle, { color: c.text }]} numberOfLines={2}>
          {t.name}
        </Text>
        <Text style={[styles.quickSub, { color: sub.finished ? c.keep : c.muted }, sub.finished && styles.sorted]} numberOfLines={1}>
          {sub.finished ? 'Sorted' : (sub.left ?? sub.count)}
        </Text>
        <Progress sub={sub} started={t.done > 0} />
      </View>
    </Pressable>
  );
}

function SessionRow({ t, byId, onPress }: { t: Tile; byId: ReadonlyMap<string, Item>; onPress: () => void }) {
  const c = useColors();
  const sub = subOf(t, byId);
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`${t.s.title}, ${sub.text}`}
      style={({ pressed }) => [styles.row, { opacity: pressed ? 0.6 : 1 }]}>
      <View>
        <Cover id={t.cover} size={60} radius={10} />
        {sub.finished && (
          <View style={[styles.miniBadge, { backgroundColor: c.keep, borderColor: c.bg }]}>
            <Icon name="checkmark" size={10} color={c.onKeep} />
          </View>
        )}
      </View>
      <View style={[styles.rowBody, { borderBottomColor: c.line }]}>
        <View style={{ flex: 1, gap: 3 }}>
          <Text style={[styles.rowTitle, { color: c.text }]}>{t.name}</Text>
          <Text style={[styles.rowSub, { color: c.muted }]}>
            <SubText sub={sub} />
          </Text>
          <Progress sub={sub} started={t.done > 0} />
        </View>
        <Icon name="chevron.right" size={13} color={c.muted} />
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  banner: { borderRadius: 14, padding: 14 },
  bannerText: { fontSize: 15, lineHeight: 21 },
  total: { fontSize: 15 },
  resume: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 64, paddingHorizontal: 16, paddingVertical: 12, borderRadius: 14 },
  resumeTitle: { fontSize: 17, fontWeight: '600' },
  resumeSub: { fontSize: 15, opacity: 0.85 },
  smart: { flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 64, paddingHorizontal: 14, paddingVertical: 12, borderRadius: 14 },
  smartIcon: { width: 40, height: 40, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  smartSub: { fontSize: 15, fontVariant: ['tabular-nums'] },
  head: { fontSize: 20, fontWeight: '600', letterSpacing: 0.2, marginBottom: 12 },
  pair: { flexDirection: 'row', gap: GAP, marginBottom: 18 },
  tileTitle: { fontSize: 16, fontWeight: '600', marginTop: 6 },
  tileSub: { fontSize: 14, marginTop: 1 },
  sorted: { fontWeight: '600' },
  badge: { position: 'absolute', top: 8, right: 8, width: 26, height: 26, borderRadius: 13, alignItems: 'center', justifyContent: 'center' },
  tileProgress: { height: 9, justifyContent: 'flex-end' },
  quick: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 80, padding: 12, borderRadius: 14 },
  quickTitle: { fontSize: 15, fontWeight: '600' },
  quickSub: { fontSize: 13 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 76 },
  rowBody: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 12, alignSelf: 'stretch', paddingVertical: 8, borderBottomWidth: StyleSheet.hairlineWidth },
  miniBadge: { position: 'absolute', right: -4, bottom: -4, width: 20, height: 20, borderRadius: 10, borderWidth: 2, alignItems: 'center', justifyContent: 'center' },
  rowTitle: { fontSize: 17, fontWeight: '600' },
  rowSub: { fontSize: 15 },
  track: { height: 3, borderRadius: 1.5, overflow: 'hidden', marginTop: 3 },
  fill: { height: 3, borderRadius: 1.5 },
  empty: { fontSize: 16, textAlign: 'center', marginTop: 48, lineHeight: 22 },
  emptyBox: { alignItems: 'center', marginTop: 120, paddingHorizontal: 24, gap: 8 },
  emptyTitle: { fontSize: 20, fontWeight: '600', marginTop: 8, textAlign: 'center' },
  emptySub: { fontSize: 15, lineHeight: 21, textAlign: 'center' },
  retry: { marginTop: 16, minHeight: 48, paddingHorizontal: 20, borderRadius: 14, borderWidth: StyleSheet.hairlineWidth, justifyContent: 'center' },
  binBar: { position: 'absolute', left: 0, right: 0, bottom: 0, paddingHorizontal: 16, paddingTop: 12, borderTopWidth: StyleSheet.hairlineWidth },
  binButton: { minHeight: 54, borderRadius: 14, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 16 },
  binText: { fontSize: 17, fontWeight: '600' },
  fold: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 52, paddingVertical: 10, borderTopWidth: StyleSheet.hairlineWidth, marginBottom: 12 },
  foldTitle: { flex: 1, fontSize: 17, fontWeight: '600' },
  foldAction: { fontSize: 15 },
});
