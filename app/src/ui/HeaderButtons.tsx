// Header buttons. They live in the layout and subscribe to the store themselves, so screens never push header
// options on every render (which loops the navigator). They navigate with router.push, not <Link asChild>, which
// rejects array styles on web.
import { useRouter } from 'expo-router';
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';

import { countOf } from '@/lib/sessions';
import { useStore } from '@/lib/store';
import { setView, useShownView } from '@/lib/viewPref';

import { Icon } from './Icon';
import { useColors } from './theme';

/** Home: switch between photo tiles and a list, then Settings. */
export function HomeButtons() {
  const c = useColors();
  // L1 (rule 40v): the layout on screen, not the saved one; large text always shows the list, so the switch is off.
  const { view, forced } = useShownView();
  const next = view === 'grid' ? 'list' : 'grid';
  return (
    <View style={styles.pair}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="List view"
        accessibilityState={{ selected: view === 'list', disabled: forced }}
        aria-selected={view === 'list'}
        aria-disabled={forced}
        disabled={forced}
        accessibilityHint={
          forced
            ? 'Large text always shows the list'
            : next === 'list'
              ? 'Shows your sets as a list'
              : 'Shows your sets as photo tiles'
        }
        hitSlop={10}
        style={styles.gear}
        onPress={() => {
          if (!forced) setView(next);
        }}>
        <Icon name={next === 'list' ? 'list.bullet' : 'square.grid.2x2'} color={forced ? c.muted : c.text} />
      </Pressable>
      <SettingsButton />
    </View>
  );
}

export function SettingsButton() {
  const c = useColors();
  const router = useRouter();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Settings"
      hitSlop={12}
      style={styles.gear}
      onPress={() => router.push('/settings')}>
      <Icon name="gearshape" color={c.text} />
    </Pressable>
  );
}

export function BinChip() {
  const c = useColors();
  const router = useRouter();
  const tossed = useStore(s => s.tossed);
  const byId = useStore(s => s.byId);
  const ids = tossed.filter(id => byId.has(id));
  const bin = ids.length;
  if (!bin) return null;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Bin, ${countOf(ids, byId)}`}
      hitSlop={10}
      onPress={() => router.push('/bin')}
      style={[styles.chip, { backgroundColor: GLASS ? 'transparent' : c.card }]}>
      <Icon name="trash" size={15} color={c.toss} />
      <Text style={[styles.chipText, { color: c.text }]}>{bin.toLocaleString('en-US')}</Text>
    </Pressable>
  );
}

/** iOS 26 puts header buttons in its own glass bubble; a second background inside it looks doubled. */
const GLASS = Platform.OS === 'ios' && parseInt(String(Platform.Version), 10) >= 26;

const styles = StyleSheet.create({
  gear: { padding: 4 },
  pair: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 12, paddingVertical: 6, borderRadius: 16 },
  chipText: { fontSize: 15, fontWeight: '600', fontVariant: ['tabular-nums'] },
});
