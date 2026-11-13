// One photo shown big, with a spinner while it loads and a way to try again if it can't be shown.
import { Image } from 'expo-image';
import { useEffect, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';

import { usePhoto } from '@/lib/photo';

import { Button } from './Button';
import { useColors } from './theme';

export function LookPhoto({ id, label }: { id: string; label: string }) {
  const c = useColors();
  const [picture, setPicture] = useState<'loading' | 'ok' | 'failed'>('loading');
  const [attempt, setAttempt] = useState(0);
  const photo = usePhoto(id, 2048, attempt);
  useEffect(() => {
    if (photo.failed) setPicture('failed');
  }, [photo.failed]);
  return (
    <View style={[styles.photo, { backgroundColor: c.photoBg }]}>
      {picture === 'loading' && <ActivityIndicator style={StyleSheet.absoluteFill} color={c.muted} />}
      <Image
        key={attempt}
        source={photo.uri ? { uri: photo.uri } : null}
        recyclingKey={`${id}-${attempt}`}
        contentFit="contain"
        cachePolicy="memory-disk"
        onLoad={() => setPicture('ok')}
        onError={() => setPicture('failed')}
        style={StyleSheet.absoluteFill}
        accessible
        accessibilityLabel={label}
      />
      {picture === 'failed' && (
        <View style={styles.failed}>
          <Text style={[styles.body, { color: c.muted }]}>
            Couldn’t show this one. If it lives in iCloud, check your connection.
          </Text>
          <Button
            label="Try again"
            kind="secondary"
            onPress={() => {
              setPicture('loading');
              setAttempt(a => a + 1);
            }}
            style={{ marginTop: 16, alignSelf: 'center' }}
          />
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  photo: { flex: 1, borderRadius: 16, overflow: 'hidden' },
  failed: { ...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center', padding: 32 },
  body: { fontSize: 16, lineHeight: 22, textAlign: 'center' },
});
