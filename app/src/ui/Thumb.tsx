// A small square picture of one photo, for grids.
import { Image, type ImageStyle } from 'expo-image';
import type { StyleProp } from 'react-native';

import { usePhoto } from '@/lib/photo';

export function Thumb({ id, style }: { id: string; style?: StyleProp<ImageStyle> }) {
  const photo = usePhoto(id, 512);
  return (
    <Image
      source={photo.uri ? { uri: photo.uri } : null}
      recyclingKey={id}
      contentFit="cover"
      cachePolicy="memory-disk"
      style={style}
    />
  );
}
