import { ActivityIndicator, Pressable, StyleSheet, Text, type StyleProp, type ViewStyle } from 'react-native';

import { useColors } from './theme';

type Props = {
  label: string;
  onPress: () => void;
  kind?: 'primary' | 'secondary' | 'danger' | 'plain';
  busy?: boolean;
  disabled?: boolean;
  hint?: string;
  style?: StyleProp<ViewStyle>;
};

export function Button({ label, onPress, kind = 'primary', busy, disabled, hint, style }: Props) {
  const c = useColors();
  const bg = kind === 'primary' ? c.primary : kind === 'danger' ? c.toss : kind === 'secondary' ? c.card : 'transparent';
  const fg = kind === 'primary' ? c.onPrimary : kind === 'danger' ? c.onToss : c.text;
  const off = disabled || busy;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={hint}
      accessibilityState={{ disabled: !!off, busy: !!busy }}
      aria-busy={!!busy}
      disabled={off}
      onPress={onPress}
      style={({ pressed }) => [
        styles.base,
        { backgroundColor: bg, opacity: off ? 0.5 : pressed ? 0.75 : 1 },
        kind === 'secondary' && { borderWidth: StyleSheet.hairlineWidth, borderColor: c.line },
        style,
      ]}>
      {busy ? (
        <ActivityIndicator color={fg} />
      ) : (
        <Text style={[styles.label, { color: fg, textDecorationLine: kind === 'plain' ? 'underline' : 'none' }]}>{label}</Text>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  base: { minHeight: 52, borderRadius: 14, paddingHorizontal: 20, paddingVertical: 12, alignItems: 'center', justifyContent: 'center' },
  label: { fontSize: 17, fontWeight: '600', textAlign: 'center' },
});
