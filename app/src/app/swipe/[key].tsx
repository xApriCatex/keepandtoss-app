// The swiping screen: one set (a month, a quick sort or a Smart Clear pile), top three cards, Toss / Undo / Later / Keep underneath.
import { useLocalSearchParams, useRouter } from "expo-router";
import { useHeaderHeight } from "expo-router/react-navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  Alert,
  AppState,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from "react-native";
import {
  useSafeAreaInsets,
} from "react-native-safe-area-context";

import { FREE_PER_DAY, left as quotaLeft } from "@/lib/quota";
import { countOf, deck, progress, type Session } from "@/lib/sessions";
import { useResults } from "@/lib/smartclear/results";
import { useScan } from "@/lib/smartclear/scanner";
import { kindOf, PILE_INFO, pileDeck } from "@/lib/smartclear/view";
import {
  DELETING_MESSAGE,
  dayDate,
  decide,
  getState,
  protectedNow,
  retrySave,
  saveBlocked,
  unmark,
  useSessions,
  useStore,
} from "@/lib/store";
import { setLast } from "@/lib/viewPref";
import { isUnlimited, useUnlock } from "@/lib/unlock";
import { Button } from "@/ui/Button";
import { DoneArt } from "@/ui/DoneArt";
import { Icon } from "@/ui/Icon";
import { SaveBanner } from "@/ui/SaveBanner";
import { SwipeCard, type CardHandle, type Decision } from "@/ui/SwipeCard";
import { haptic, useColors } from "@/ui/theme";

const UNDO_DEPTH = 50;
/** The swipe-direction hint shows until someone has made this many decisions in all. */
const HINT_UNTIL = 10;

export default function Swipe() {
  const c = useColors();
  const insets = useSafeAreaInsets();
  // The header is see-through and drawn over this screen (headerTransparent, set in _layout), as on iOS 26 anyway;
  // its height includes the status bar, so padding by it keeps everything below the title.
  const headerH = useHeaderHeight();
  const router = useRouter();
  const { width } = useWindowDimensions();
  const { key } = useLocalSearchParams<{ key: string }>();
  const months = useSessions();
  // A Smart Clear pile (blurry, dark, screenshots, videos): its photos are fixed when the screen opens, so the
  // progress count stays put while the pile itself shrinks behind it.
  const smartKind = kindOf(key);
  const [frozen, setFrozen] = useState<readonly string[] | null>(null);
  const smart = useResults(!!smartKind && frozen === null);
  const live = smartKind ? (smart.piles.find((p) => p.kind === smartKind)?.ids ?? null) : null;
  // Set during render (React's "adjust state when a prop changes" pattern), so the first frame already has it.
  if (frozen === null && live) setFrozen(live);
  const smartIds = frozen ?? live;
  // The scan may be days old: a photo made a favourite, edited, hidden or deleted in Photos since leaves the pile.
  // The deck waits for the first answer (null until then), and Photos is asked again each time the app comes back
  // to the front. A photo already decided here stays as decided, so Undo and the count are not disturbed.
  const [stale, setStale] = useState<ReadonlySet<string> | null>(null);
  // Protected photos already decided: they stay counted (the "2 of 3" never moves back) but can never be dealt again,
  // so Undo cannot bring one back with Toss on.
  const [locked, setLocked] = useState<ReadonlySet<string>>(() => new Set());
  // H1 (rule 41c): when Photos cannot be asked, the pile pauses with a Try again instead of offering unchecked
  // photos for the bin. `asks` is bumped by Try again to ask once more.
  const [checkFailed, setCheckFailed] = useState(false);
  const [asks, setAsks] = useState(0);
  // H1, round 2 (rule 41c): from the moment the app leaves the front until Photos has answered again on return, the
  // cards are inactive: a photo made a favourite meanwhile cannot be tossed on the old answer.
  const [rechecking, setRechecking] = useState(false);
  // Round 3: the same flag, set at once (a swipe already in flight reads it before the screen redraws).
  const recheckRef = useRef(false);
  // Round 4: what the newest answer protects, and whether it failed, also set at once, for a swipe that started
  // before the app left and finishes after the answer.
  const blockedRef = useRef<{ failed: boolean; stale: Set<string> }>({ failed: false, stale: new Set() });
  useEffect(() => {
    if (!frozen) return;
    let on = true;
    // Only the newest question's answer turns the cards back on (round 3): an answer to an older one (an earlier
    // return to the app) still adds what it protects, but says nothing about photos changed since.
    let asked = 0;
    const hold = () => {
      // Round 4: leaving the app also outdates a question still out, so its late answer cannot turn the cards on.
      asked++;
      recheckRef.current = true;
      setRechecking(true);
    };
    const ask = () => {
      const me = ++asked;
      return protectedNow(frozen).then(
        (s) => {
          if (!on) return;
          // Re-read 4: a protected photo already decided is locked too, so Undo cannot bring it back with Toss on.
          // Only undecided ones leave the pile, so the count does not move back (round 5 re-read).
          const st = getState();
          const all = [...s];
          const out = all.filter((id) => !st.kept.has(id) && !st.tossedSet.has(id));
          for (const id of all) blockedRef.current.stale.add(id);
          if (all.length > out.length)
            setLocked((was) => (all.every((id) => was.has(id)) ? was : new Set([...was, ...all])));
          if (me === asked) {
            blockedRef.current.failed = false;
            recheckRef.current = false;
            setRechecking(false);
            setCheckFailed(false);
          }
          setStale((was) => (was && out.every((id) => was.has(id)) ? was : new Set([...(was ?? []), ...out])));
        },
        // Photos could not be asked: the pile pauses until it can be.
        () => {
          if (!on || me !== asked) return;
          blockedRef.current.failed = true;
          recheckRef.current = false;
          setRechecking(false);
          setCheckFailed(true);
        },
      );
    };
    void ask();
    // Inactive from the moment the app leaves the front, and on any return (even one with no "left" event before
    // it), until the newest answer is in.
    const sub = AppState.addEventListener("change", (s) => {
      hold();
      if (s === "active") void ask();
    });
    return () => {
      on = false;
      sub.remove();
    };
  }, [frozen, asks]);
  const smartDeck = useMemo(
    () => (smartKind ? pileDeck(smartIds, stale, checkFailed) : null),
    [smartKind, smartIds, stale, checkFailed],
  );
  const session = useMemo<Session | undefined>(
    () =>
      smartKind
        ? Array.isArray(smartDeck)
          ? { key, title: PILE_INFO[smartKind].title, ids: smartDeck, extra: true }
          : undefined
        : months.find((s) => s.key === key),
    [smartKind, smartDeck, months, key],
  );
  const byId = useStore((s) => s.byId);
  const kept = useStore((s) => s.kept);
  const tossedSet = useStore((s) => s.tossedSet);
  const tossed = useStore((s) => s.tossed);
  const quota = useStore((s) => s.quota);
  const today = useStore((s) => s.today);
  const ready = useStore((s) => s.ready);
  const deleted = useStore((s) => s.deleted);
  // The free count is not known (the keychain's or the copy in the saved choices could not be read): free swipes pause.
  const quotaUnread = useStore((s) => s.quotaUnread || s.marksLocked);
  const scanning = useScan((s) => s.status === "scanning");
  const { unlimited, price: shownPrice, product } = useUnlock();
  // Round 4: a price being fetched again is not shown (the storefront may have changed).
  const price = product === "ready" ? shownPrice : null;
  const top = useRef<CardHandle>(null);
  const [history, setHistory] = useState<
    { id: string; kind: Decision; charged: string | null; v: number }[]
  >([]);
  const [back, setBack] = useState<{ id: string; kind: Decision } | null>(null);
  // The card on its way off screen: its decision is not in the history yet, so Undo waits for it.
  const [flying, setFlying] = useState<string | null>(null);
  const [stageH, setStageH] = useState(0);
  // "Later": cards sent to the back of this set for now. Nothing is marked and no free swipe is used.
  const [later, setLater] = useState<string[]>([]);
  // Bumped when a decision is refused while the cards are inactive, so the card that flew off is dealt back.
  const [deal, setDeal] = useState(0);

  useEffect(() => {
    if (session && !session.extra) setLast(session.key);
  }, [session]);

  const marks = useMemo(() => ({ kept, tossed: tossedSet }), [kept, tossedSet]);
  const ids = useMemo(() => session?.ids ?? [], [session]);
  const left = useMemo(() => {
    const open = deck(ids, marks).filter((id) => byId.has(id) && !locked.has(id));
    if (!later.length) return open;
    const back = new Set(later);
    const here = new Set(open);
    return [
      ...open.filter((id) => !back.has(id)),
      ...later.filter((id) => here.has(id)),
    ];
  }, [ids, marks, byId, later, locked]);
  const { done, total } = progress(ids, marks);
  // Computed from selected values, never by calling into the store or reading the clock here: the React Compiler
  // caches calls whose inputs don't change, which once froze this count and let free users swipe past the cap.
  // `today` moves on at midnight, so a capped screen opens up again by itself.
  const free = unlimited ? Infinity : quotaLeft(quota, dayDate(today));
  const capped = !unlimited && free <= 0 && left.length > 0;
  // Today's free count could not be read (rule 43bn): free swipes pause, with Try again, until it can be.
  const paused = !unlimited && quotaUnread && left.length > 0;
  const recheck = !!smartKind && rechecking;
  const inactive = capped || paused || recheck;
  const binList = tossed.filter((id) => byId.has(id));
  const bin = binList.length;
  const binCount = countOf(binList, byId);
  // Undo only offers decisions whose photos still exist (the bin may have been emptied since) and still carry that
  // choice: one rescued from the bin since keeps its rescue (rule 43cg).
  const undoable = history.filter(
    (h) => byId.has(h.id) && (h.kind === 'keep' ? kept.has(h.id) : tossedSet.has(h.id)),
  );
  const undoReady = undoable.length > 0 && !(flying && left.includes(flying));
  const laterReady = left.length > 1 && !inactive && flying !== left[0];
  const newcomer = kept.size + tossed.length + deleted < HINT_UNTIL;

  // The card fills the room left between the counter and the buttons (which grow with larger text).
  const maxW = width - 32;
  const room = Math.max(0, stageH - 28);
  const cardH = Math.min(room, maxW * 1.45);
  const cardW = Math.min(maxW, cardH / 1.3);

  const onDecide = async (id: string, kind: Decision) => {
    // A card already on its way when the cards went inactive: not decided, dealt back instead.
    const b = blockedRef.current;
    const held = !!smartKind && (recheckRef.current || b.failed || b.stale.has(id));
    // Unlimited read now, not from the last drawing: a swipe begun before a purchase or refund uses the answer of now.
    // The choice shows once it is saved (a moment); one that could not be saved is dealt back, with the save warning.
    const r = recheck || held ? false : await decide(id, kind, isUnlimited());
    setFlying((f) => (f === id ? null : f));
    if (!r) {
      setBack({ id, kind });
      setDeal((n) => n + 1);
      return;
    }
    setBack(null);
    // The photo already had a choice (a saved one read in while the card was moving): nothing new to undo, so the
    // saved choice can never be taken back by this swipe's Undo (re-read 2026-11-25).
    const v = r.v;
    if (v !== null)
      setHistory((h) => [
        ...h.slice(-(UNDO_DEPTH - 1)),
        { id, kind, charged: r.charged, v },
      ]);
    const s = getState();
    if (deck(ids, { kept: s.kept, tossed: s.tossedSet }).length === 0)
      haptic.done();
  };

  const undo = async () => {
    if (!undoReady) return;
    const last = undoable[undoable.length - 1];
    // Photos is deleting this photo right now: the Undo waits, kept in the history (the re-read 3 of 2026-11-25).
    const r = await unmark(last.id, last.charged, last.kind, last.v);
    if (r === "deleting") {
      Alert.alert("Not yet", DELETING_MESSAGE);
      return;
    }
    // Not saved: the choice stands, and so does its Undo (the save warning says why).
    if (r === false && saveBlocked(getState())) return;
    setHistory((h) => h.filter((x) => x !== last));
    setLater((l) => l.filter((x) => x !== last.id));
    setBack({ id: last.id, kind: last.kind });
  };

  const press = (kind: Decision) => {
    if (!inactive) top.current?.fling(kind);
  };

  const putOff = () => {
    if (!laterReady) return;
    const id = left[0];
    setBack(null);
    setLater((l) => [...l.filter((x) => x !== id), id]);
    haptic.edge();
  };

  if (!session) {
    // Opened by a link before the library has loaded: wait quietly instead of saying the photos are gone.
    if (smartDeck === "unchecked")
      return (
        <View style={[styles.center, { backgroundColor: c.bg, paddingTop: headerH + 24 }]}>
          <SaveBanner style={{ marginBottom: 20, alignSelf: "stretch" }} />
          <Text style={[styles.big, { color: c.text }]}>Couldn’t check these photos with Photos</Text>
          <Text style={[styles.body, { color: c.muted }]}>
            Nothing goes to the bin until Photos confirms none of them is a favourite or edited.
          </Text>
          <Button label="Try again" onPress={() => setAsks((n) => n + 1)} style={{ marginTop: 20 }} />
          <Button label="Back" kind="secondary" onPress={() => router.back()} style={{ marginTop: 12 }} />
        </View>
      );
    // A Smart Clear pile that no longer exists (its last photo sorted, deleted or protected since): once the library
    // is ready and no scan is running it says so, never a blank screen (round 2). Its photos would freeze it the moment they arrive.
    const noPile = !!smartKind && ready && !scanning && smartIds === null;
    if (!ready || (smartDeck === "waiting" && !noPile)) return <View style={{ flex: 1, backgroundColor: c.bg }} />;
    return (
      <View
        style={[styles.center, { backgroundColor: c.bg, paddingTop: headerH + 24 }]}
      >
        <SaveBanner style={{ marginBottom: 20, alignSelf: "stretch" }} />
        <Text style={[styles.big, { color: c.text }]}>
          {noPile ? "Nothing left here" : "These photos are gone."}
        </Text>
        <Button
          label="Back"
          kind="secondary"
          onPress={() => router.back()}
          style={{ marginTop: 20 }}
        />
      </View>
    );
  }

  return (
    <View
      style={{
        flex: 1,
        paddingTop: headerH,
        backgroundColor: c.bg,
        paddingBottom: insets.bottom + 8,
      }}
    >
      <Text
        style={[styles.count, { color: c.muted }]}
        // no-announce: the position changes with every swipe; spoken each time it would cut over the next card being read.
        accessibilityLiveRegion="polite"
      >
        {left.length
          ? `${Math.min(done + 1, total).toLocaleString("en-US")} of ${total.toLocaleString("en-US")}`
          : " "}
      </Text>

      <View
        style={styles.stage}
        testID="swipe-stage"
        onLayout={(e) => setStageH(e.nativeEvent.layout.height)}
      >
        {capped ? (
          <Limit price={price} bin={bin} binCount={binCount} />
        ) : paused ? (
          <Paused />
        ) : left.length === 0 ? (
          <Finished
            bin={bin}
            binCount={binCount}
            onBack={() => router.back()}
          />
        ) : cardH <= 0 ? null : (
          <View
            style={{ width: cardW, height: cardH }}
            pointerEvents={recheck ? "none" : "auto"}
            accessibilityState={{ disabled: recheck }}
          >
            {left
              .slice(0, 3)
              .map((id, depth) => (
                <SwipeCard
                  key={`${id}:${deal}`}
                  ref={depth === 0 ? top : undefined}
                  item={byId.get(id)!}
                  depth={depth}
                  width={cardW}
                  enterFrom={back?.id === id ? back.kind : undefined}
                  onDecide={onDecide}
                  onLeaving={setFlying}
                />
              ))
              .reverse()}
          </View>
        )}
      </View>

      <View style={styles.footer}>
        <SaveBanner />
        {newcomer && !inactive && left.length > 0 && (
          <Text style={[styles.free, { color: c.text }]}>
            ← Swipe left to toss · Swipe right to keep →
          </Text>
        )}
        {!unlimited && !capped && !paused && left.length > 0 && (
          <Text style={[styles.free, { color: free <= 10 ? c.text : c.muted }]}>
            {free} of {FREE_PER_DAY} free swipes left today
          </Text>
        )}
        <View style={styles.buttons}>
          <Round
            label="Toss"
            icon="xmark"
            color={c.toss}
            disabled={inactive || left.length === 0}
            onPress={() => press("toss")}
          />
          <Round
            label="Undo"
            icon="arrow.uturn.backward"
            color={c.muted}
            small
            disabled={!undoReady}
            onPress={undo}
          />
          <Round
            label="Later"
            icon="clock"
            color={c.muted}
            small
            disabled={!laterReady}
            hint="Puts this one at the back of the pile for now"
            onPress={putOff}
          />
          <Round
            label="Keep"
            icon="checkmark"
            color={c.keep}
            disabled={inactive || left.length === 0}
            onPress={() => press("keep")}
          />
        </View>
      </View>
    </View>
  );
}

function Round({
  label,
  icon,
  color,
  small,
  disabled,
  hint,
  onPress,
}: {
  label: string;
  icon: "xmark" | "checkmark" | "arrow.uturn.backward" | "clock";
  color: string;
  small?: boolean;
  disabled?: boolean;
  hint?: string;
  onPress: () => void;
}) {
  const c = useColors();
  const size = small ? 56 : 72;
  return (
    <View style={styles.roundWrap}>
      {/* Every button sits in a slot as tall as the big ones, so all four labels share one line. */}
      <View style={styles.roundSlot}>
        <Pressable
          onPress={onPress}
          disabled={disabled}
          testID={`btn-${label.toLowerCase()}`}
          accessibilityRole="button"
          accessibilityLabel={label}
          accessibilityHint={hint}
          accessibilityState={{ disabled }}
          hitSlop={8}
          style={({ pressed }) => [
            styles.round,
            {
              width: size,
              height: size,
              borderRadius: size / 2,
              backgroundColor: c.card,
              borderColor: color,
              opacity: disabled ? 0.35 : pressed ? 0.6 : 1,
              transform: [{ scale: pressed ? 0.94 : 1 }],
            },
          ]}
        >
          <Icon name={icon} size={small ? 22 : 30} color={color} />
        </Pressable>
      </View>
      <Text
        style={[styles.roundLabel, { color: disabled ? c.muted : c.text }]}
        importantForAccessibility="no"
        accessible={false}
      >
        {label}
      </Text>
    </View>
  );
}

function Limit({
  price,
  bin,
  binCount,
}: {
  price: string | null;
  bin: number;
  binCount: string;
}) {
  const c = useColors();
  const router = useRouter();
  return (
    <ScrollView
      // no-header-inset: a panel inside the deck, which already sits below the header.
      style={styles.panelScroll}
      contentContainerStyle={[styles.panel, { backgroundColor: c.card }]}
    >
      <Text style={[styles.big, { color: c.text }]} accessibilityRole="header">
        That’s today’s {FREE_PER_DAY} free swipes.
      </Text>
      <Text style={[styles.body, { color: c.muted }]}>
        {price
          ? `${FREE_PER_DAY} more free swipes at midnight. Or get Unlimited for ${price}, once, and keep going now.`
          : `${FREE_PER_DAY} more free swipes at midnight. Or get Unlimited, a one-time purchase, and keep going now.`}
      </Text>
      <Button
        label="Get Unlimited"
        onPress={() => router.push("/unlock")}
        style={{ marginTop: 20, alignSelf: "stretch" }}
      />
      {bin > 0 && (
        <Button
          label="Review bin"
          kind="secondary"
          onPress={() => router.push("/bin")}
          style={{ marginTop: 10, alignSelf: "stretch" }}
        />
      )}
    </ScrollView>
  );
}

/** Today's free count could not be read: free swipes wait for it (rule 43bn). */
function Paused() {
  const c = useColors();
  return (
    <ScrollView
      // no-header-inset: a panel inside the deck, which already sits below the header.
      style={styles.panelScroll}
      contentContainerStyle={[styles.panel, { backgroundColor: c.card }]}
    >
      <Text style={[styles.big, { color: c.text }]} accessibilityRole="header">
        Free swipes are paused
      </Text>
      <Text style={[styles.body, { color: c.muted }]}>
        Couldn’t read today’s free swipes. Your choices so far are kept.
      </Text>
      <Button label="Try again" onPress={() => retrySave()} style={{ marginTop: 20, alignSelf: "stretch" }} />
    </ScrollView>
  );
}

function Finished({
  bin,
  binCount,
  onBack,
}: {
  bin: number;
  binCount: string;
  onBack: () => void;
}) {
  const c = useColors();
  const router = useRouter();
  return (
    <ScrollView
      // no-header-inset: a panel inside the deck, which already sits below the header.
      style={styles.panelScroll}
      contentContainerStyle={[styles.panel, { backgroundColor: c.card }]}
    >
      <DoneArt />
      <Text
        style={[styles.big, { color: c.text, marginTop: 16 }]}
        accessibilityRole="header"
      >
        All sorted
      </Text>
      {bin > 0 ? (
        <>
          <Text style={[styles.body, { color: c.muted }]}>
            {binCount} waiting in the bin. Nothing is deleted until you say so.
          </Text>
          <Button
            label="Review bin"
            onPress={() => router.push("/bin")}
            style={{ marginTop: 20, alignSelf: "stretch" }}
          />
          <Button
            label="Back to my photos"
            kind="plain"
            onPress={onBack}
            style={{ marginTop: 6, alignSelf: "stretch" }}
          />
        </>
      ) : (
        <Button
          label="Back to my photos"
          kind="secondary"
          onPress={onBack}
          style={{ marginTop: 20, alignSelf: "stretch" }}
        />
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  center: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: 24,
  },
  count: {
    textAlign: "center",
    fontSize: 15,
    lineHeight: 20,
    fontVariant: ["tabular-nums"],
    marginTop: 4,
    marginBottom: 12,
  },
  stage: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 16,
  },
  footer: { paddingHorizontal: 24, paddingTop: 16, gap: 12 },
  free: { textAlign: "center", fontSize: 14, lineHeight: 19 },
  buttons: {
    flexDirection: "row",
    justifyContent: "space-evenly",
    alignItems: "flex-start",
  },
  roundWrap: { alignItems: "center", gap: 6, minWidth: 72 },
  roundSlot: { height: 72, justifyContent: "center" },
  round: { alignItems: "center", justifyContent: "center", borderWidth: 2 },
  roundLabel: { fontSize: 14, lineHeight: 19, fontWeight: "600" },
  panelScroll: { alignSelf: "stretch", flexGrow: 0 },
  panel: { borderRadius: 18, padding: 24, alignItems: "center" },
  big: { fontSize: 24, lineHeight: 30, fontWeight: "700", textAlign: "center" },
  body: { fontSize: 16, lineHeight: 22, textAlign: "center", marginTop: 8 },
});
