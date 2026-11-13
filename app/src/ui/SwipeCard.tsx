// One photo card. The top card follows the finger; past ~30% of the width (or a quick flick) it decides.
import { Image } from 'expo-image';
import { useEffect, useImperativeHandle, useState, type Ref } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { GestureDetector, usePanGesture } from 'react-native-gesture-handler';
import Animated, {
  Extrapolation,
  interpolate,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

import { usePhoto } from '@/lib/photo';
import { formatDate, formatDuration, type Item } from '@/lib/sessions';

import { haptic, radius, useColors } from './theme';

export type Decision = 'keep' | 'toss';
export type CardHandle = { fling: (kind: Decision) => void };

type Props = {
  item: Item;
  depth: number;
  width: number;
  /** Undo brings a card back from the side it left by. */
  enterFrom?: Decision;
  onDecide: (id: string, kind: Decision) => void;
  /** The card has committed to leaving (its fly-off animation has started). */
  onLeaving?: (id: string) => void;
  ref?: Ref<CardHandle>;
};

const FLICK = 800;
// Mass is set on purpose: Reanimated 4 defaults it to 4, which turns these numbers into a 2-second wobble.
// Critically damped-ish (ratio ~0.75): settles in about a third of a second with one small overshoot.
const SETTLE = { mass: 1, damping: 26, stiffness: 300 };

export function SwipeCard({ item, depth, width, enterFrom, onDecide, onLeaving, ref }: Props) {
  const c = useColors();
  const reduce = useReducedMotion();
  const isTop = depth === 0;
  const threshold = width * 0.3;
  const start = enterFrom ? (enterFrom === 'keep' ? 1 : -1) * width * 1.3 : 0;
  const x = useSharedValue(reduce ? 0 : start);
  const y = useSharedValue(0);
  const past = useSharedValue(0);
  const gone = useSharedValue(false);
  const depthSV = useSharedValue(depth);
  const [shown, setPicture] = useState<'loading' | 'ok' | 'failed'>('loading');
  const [attempt, setAttempt] = useState(0);
  const photo = usePhoto(item.id, 2048, attempt);
  const picture = photo.failed ? 'failed' : shown;

  useEffect(() => {
    depthSV.set(reduce ? depth : withTiming(depth, { duration: 180 }));
  }, [depth, depthSV, reduce]);

  useEffect(() => {
    if (start) x.set(withSpring(0, SETTLE));
    // Only on arrival.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const finish = (kind: Decision) => onDecide(item.id, kind);
  const leaving = () => onLeaving?.(item.id);

  const fling = (kind: Decision) => {
    if (gone.get()) return;
    gone.set(true);
    leaving();
    haptic.decide();
    const to = (kind === 'keep' ? 1 : -1) * width * 1.4;
    if (reduce) {
      finish(kind);
      return;
    }
    x.set(withTiming(to, { duration: 200 }, done => {
      if (done) scheduleOnRN(finish, kind);
    }));
  };

  useImperativeHandle(ref, () => ({ fling }));

  const pan = usePanGesture({
    enabled: isTop,
    activeOffsetX: [-8, 8],
    onUpdate: e => {
      'worklet';
      if (gone.get()) return;
      x.set(e.translationX);
      y.set(e.translationY * 0.3);
      const side = e.translationX > threshold ? 1 : e.translationX < -threshold ? -1 : 0;
      if (side !== past.get()) {
        past.set(side);
        if (side !== 0) scheduleOnRN(haptic.edge);
      }
    },
    onDeactivate: e => {
      'worklet';
      if (gone.get()) return;
      if (e.canceled) {
        x.set(withSpring(0, SETTLE));
        y.set(withSpring(0, SETTLE));
        past.set(0);
        return;
      }
      const right = e.translationX > threshold || (e.velocityX > FLICK && e.translationX > 0);
      const left = e.translationX < -threshold || (e.velocityX < -FLICK && e.translationX < 0);
      if (right || left) {
        gone.set(true);
        const kind: Decision = right ? 'keep' : 'toss';
        scheduleOnRN(leaving);
        scheduleOnRN(haptic.decide);
        x.set(withTiming((right ? 1 : -1) * width * 1.4, { duration: 180 }, done => {
          if (done) scheduleOnRN(finish, kind);
        }));
        y.set(withTiming(y.get() * 2, { duration: 180 }));
      } else {
        x.set(withSpring(0, SETTLE));
        y.set(withSpring(0, SETTLE));
        past.set(0);
      }
    },
  });

  const cardStyle = useAnimatedStyle(() => ({
    transform: [
      { translateX: x.get() },
      { translateY: y.get() + depthSV.get() * 14 },
      { rotate: `${interpolate(x.get(), [-width, 0, width], [-10, 0, 10], Extrapolation.CLAMP)}deg` },
      { scale: 1 - depthSV.get() * 0.05 },
    ],
  }));
  const keepStyle = useAnimatedStyle(() => ({
    opacity: interpolate(x.get(), [0, threshold * 0.8], [0, 1], Extrapolation.CLAMP),
  }));
  const tossStyle = useAnimatedStyle(() => ({
    opacity: interpolate(x.get(), [-threshold * 0.8, 0], [1, 0], Extrapolation.CLAMP),
  }));

  const what = item.video ? `Video, ${formatDuration(item.duration)}` : item.screenshot ? 'Screenshot' : 'Photo';
  return (
    <GestureDetector gesture={pan}>
      <Animated.View
        testID={`card-${picture}`}
        style={[styles.card, { backgroundColor: c.photoBg, zIndex: 10 - depth }, cardStyle]}
        pointerEvents={isTop ? 'auto' : 'none'}
        accessible={isTop}
        importantForAccessibility={isTop ? 'yes' : 'no-hide-descendants'}
        accessibilityElementsHidden={!isTop}
        accessibilityLabel={`${what}, ${formatDate(item.time)}`}
        accessibilityHint="Swipe up or down to pick Keep or Toss, then double-tap. Or use the buttons below."
        accessibilityActions={[
          { name: 'keep', label: 'Keep' },
          { name: 'toss', label: 'Toss' },
        ]}
        onAccessibilityAction={e => fling(e.nativeEvent.actionName === 'keep' ? 'keep' : 'toss')}>
        {/* The wrapper keeps the picture from taking the touch (on web an <img> starts its own drag and kills the swipe). */}
        <View style={styles.noTouch}>
          {picture === 'loading' && <ActivityIndicator style={StyleSheet.absoluteFill} color={c.muted} />}
          <Image
            onLoad={() => setPicture('ok')}
            onError={() => setPicture('failed')}
            source={photo.uri ? { uri: photo.uri } : null}
            key={attempt}
            recyclingKey={item.id}
            contentFit="contain"
            cachePolicy="memory-disk"
            priority={isTop ? 'high' : 'normal'}
            transition={0}
            style={StyleSheet.absoluteFill}
          />
        </View>
        {picture === 'failed' && (
          <View style={styles.failed}>
            <Text style={[styles.failedText, { color: c.muted }]}>
              Couldn’t show this one. It may still be downloading from iCloud.
            </Text>
            {isTop && (
              <Pressable
                onPress={() => {
                  setPicture('loading');
                  setAttempt(a => a + 1);
                }}
                accessibilityRole="button"
                hitSlop={8}
                style={({ pressed }) => [styles.retry, { borderColor: c.line, opacity: pressed ? 0.6 : 1 }]}>
                <Text style={[styles.retryText, { color: c.text }]}>Try again</Text>
              </Pressable>
            )}
            <Text style={[styles.failedText, { color: c.muted, marginTop: 12 }]}>You can still keep it, toss it, or leave it for later.</Text>
          </View>
        )}
        {item.time > 0 && (
          <View style={styles.date} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
            <Text style={styles.badgeText} maxFontSizeMultiplier={1.6}>
              {formatDate(item.time)}
            </Text>
          </View>
        )}
        {item.video && (
          <View style={styles.badge}>
            <Text style={styles.badgeText} maxFontSizeMultiplier={1.6}>
              ▶ {formatDuration(item.duration)}
            </Text>
          </View>
        )}
        {isTop && (
          <>
            <Animated.View style={[styles.stamp, styles.stampLeft, { borderColor: c.keep, backgroundColor: c.card }, keepStyle]} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
              <Text style={[styles.stampText, { color: c.keep }]} maxFontSizeMultiplier={1.4}>
                KEEP
              </Text>
            </Animated.View>
            <Animated.View style={[styles.stamp, styles.stampRight, { borderColor: c.toss, backgroundColor: c.card }, tossStyle]} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
              <Text style={[styles.stampText, { color: c.toss }]} maxFontSizeMultiplier={1.4}>
                TOSS
              </Text>
            </Animated.View>
          </>
        )}
      </Animated.View>
    </GestureDetector>
  );
}

const styles = StyleSheet.create({
  noTouch: { ...StyleSheet.absoluteFill, pointerEvents: 'none' },
  card: { ...StyleSheet.absoluteFill, borderRadius: radius, overflow: 'hidden' },
  failed: { ...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center', padding: 32, pointerEvents: 'box-none' },
  retry: { marginTop: 16, minHeight: 44, paddingHorizontal: 20, borderRadius: 14, borderWidth: 1, justifyContent: 'center' },
  retryText: { fontSize: 16, fontWeight: '600' },
  date: {
    position: 'absolute',
    right: 12,
    bottom: 12,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 10,
    backgroundColor: 'rgba(0,0,0,0.62)',
  },
  failedText: { fontSize: 16, lineHeight: 22, textAlign: 'center' },
  badge: {
    position: 'absolute',
    left: 12,
    bottom: 12,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 10,
    backgroundColor: 'rgba(0,0,0,0.62)',
  },
  badgeText: { color: '#fff', fontSize: 14, lineHeight: 18, fontWeight: '600', fontVariant: ['tabular-nums'] },
  stamp: { position: 'absolute', top: 18, borderWidth: 3, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 4 },
  stampLeft: { left: 16, transform: [{ rotate: '-8deg' }] },
  stampRight: { right: 16, transform: [{ rotate: '8deg' }] },
  stampText: { fontSize: 26, lineHeight: 32, fontWeight: '800', letterSpacing: 2 },
});
