// SF Symbols on the phone; a plain character in the browser preview.
import { SymbolView, type SFSymbol } from 'expo-symbols';
import { Text } from 'react-native';

const FALLBACK: Record<string, string> = {
  xmark: '✕',
  checkmark: '✓',
  'arrow.uturn.backward': '↺',
  gearshape: '⚙',
  'lock.fill': '🔒',
  trash: '🗑',
  'chevron.right': '›',
  'play.fill': '▶',
  'square.grid.2x2': '▦',
  'list.bullet': '☰',
  'checkmark.circle.fill': '✓',
  'photo.on.rectangle': '🖼',
  clock: '◷',
  'chevron.up': '⌃',
  'chevron.down': '⌄',
  sparkles: '✦',
  'square.stack': '❐',
  'plus.square.on.square': '⧉',
  'square.stack.3d.down.right': '❏',
  'camera.metering.unknown': '◌',
  moon: '☾',
  iphone: '▯',
  'record.circle': '◉',
  film: '🎞',
};

export function Icon({ name, size = 22, color }: { name: SFSymbol; size?: number; color: string }) {
  return (
    <SymbolView
      name={name}
      size={size}
      tintColor={color}
      weight="semibold"
      fallback={<Text style={{ fontSize: size * 0.85, color, lineHeight: size * 1.1 }}>{FALLBACK[name] ?? '•'}</Text>}
    />
  );
}
