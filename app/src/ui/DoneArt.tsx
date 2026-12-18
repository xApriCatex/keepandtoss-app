// The drawing on a finish page: three fanned photo prints, with a green tick once something is done. Plain shapes in
// the app's own colours, so it follows light and dark. Decoration only: VoiceOver skips it.
import { StyleSheet, View } from 'react-native';
import Animated, { ReduceMotion, ZoomIn } from 'react-native-reanimated';

import { Icon } from './Icon';
import { useColors } from './theme';

export function DoneArt({ done = true }: { done?: boolean }) {
  const c = useColors();
  const print = { backgroundColor: c.card, borderColor: c.line };
  return (
    <View style={styles.stage} accessible={false} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <View style={[styles.print, print, { transform: [{ translateX: -44 }, { translateY: 6 }, { rotate: '-13deg' }] }]}>
        <View style={[styles.picture, { backgroundColor: c.photoBg }]} />
      </View>
      <View style={[styles.print, print, { transform: [{ translateX: 44 }, { translateY: 6 }, { rotate: '13deg' }] }]}>
        <View style={[styles.picture, { backgroundColor: c.photoBg }]} />
      </View>
      <View style={[styles.print, print]}>
        <View style={[styles.picture, styles.scene, { backgroundColor: done ? c.banner : c.photoBg }]}>
          <View style={[styles.sun, { backgroundColor: done ? c.primary : c.line }]} />
          <View style={[styles.hill, { backgroundColor: done ? c.keep : c.line }]} />
        </View>
      </View>
      {done && (
        <Animated.View
          entering={ZoomIn.duration(320).delay(120).reduceMotion(ReduceMotion.System)}
          style={[styles.tick, { backgroundColor: c.keep, borderColor: c.bg }]}>
          <Icon name="checkmark" size={22} color={c.onKeep} />
        </Animated.View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  stage: { width: 220, height: 156, alignItems: 'center', justifyContent: 'center', alignSelf: 'center' },
  print: { position: 'absolute', width: 96, height: 120, borderRadius: 8, borderWidth: 1, padding: 7 },
  picture: { height: 86, borderRadius: 4, overflow: 'hidden' },
  scene: { justifyContent: 'flex-end' },
  sun: { position: 'absolute', top: 14, right: 16, width: 18, height: 18, borderRadius: 9 },
  hill: { width: 120, height: 120, borderRadius: 60, marginLeft: -26, marginBottom: -82 },
  tick: { position: 'absolute', right: 42, bottom: 2, width: 46, height: 46, borderRadius: 23, borderWidth: 3, alignItems: 'center', justifyContent: 'center' },
});
