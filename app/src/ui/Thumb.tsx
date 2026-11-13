// A small square picture of one photo, for grids.
import { Image, type ImageStyle } from 'expo-image';
import { useCallback, useEffect, useState } from 'react';
import type { StyleProp } from 'react-native';

import { usePhoto } from '@/lib/photo';

export type Shown = 'wait' | 'ok' | 'failed';

/**
 * For the button around a Thumb: whether its picture has really appeared, as a name the robot test of the real app
 * can read (`testID`: photo-wait, photo-ok, photo-failed). A person never sees it. See App Pipeline/PLAYBOOK-qa.md.
 */
export function useShown(id: string): [string, (s: Shown) => void] {
  const [got, setGot] = useState<{ id: string; s: Shown }>({ id, s: 'wait' });
  const report = useCallback((s: Shown) => setGot({ id, s }), [id]);
  return [`photo-${got.id === id ? got.s : 'wait'}`, report];
}

export function Thumb({
  id,
  style,
  onShown,
}: {
  id: string;
  style?: StyleProp<ImageStyle>;
  onShown?: (s: Shown) => void;
}) {
  const photo = usePhoto(id, 512);
  useEffect(() => {
    if (photo.failed) onShown?.('failed');
  }, [photo.failed, onShown]);
  return (
    <Image
      source={photo.uri ? { uri: photo.uri } : null}
      recyclingKey={id}
      contentFit="cover"
      cachePolicy="memory-disk"
      onLoad={() => onShown?.('ok')}
      onError={() => onShown?.('failed')}
      style={style}
    />
  );
}
