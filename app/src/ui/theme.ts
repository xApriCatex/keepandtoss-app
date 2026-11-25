import * as Haptics from 'expo-haptics';
import { Platform, useColorScheme } from 'react-native';

const light = {
  bg: '#F4F3EF',
  card: '#FFFFFF',
  photoBg: '#E6E4DE',
  text: '#191919',
  muted: '#66645F',
  line: '#DEDBD4',
  keep: '#1E7F47',
  toss: '#C8382E',
  onKeep: '#FFFFFF', // text or icons on a keep/toss fill: 4.5:1 or better in both schemes
  onToss: '#FFFFFF',
  primary: '#01401E', // the icon's bottle green: ties the app to the store page
  onPrimary: '#FFFFFF',
  banner: '#FFF4D6',
};

const dark: typeof light = {
  bg: '#0F0F0F',
  card: '#1C1C1C',
  photoBg: '#161616',
  text: '#F1F1EF',
  muted: '#A3A19C',
  line: '#2C2C2C',
  keep: '#45C07A',
  toss: '#F2675C',
  onKeep: '#0F0F0F', // white on these lighter fills is only 2.3-3:1
  onToss: '#0F0F0F',
  primary: '#FDF2E1', // the icon's cream
  onPrimary: '#01401E',
  banner: '#2E2817',
};

export type Colors = typeof light;
/** Both schemes, for the contrast test (rule 43da). */
export const themes = { light, dark };

export function useColors(): Colors {
  return useColorScheme() === 'dark' ? dark : light;
}

export const radius = 18;

function safe(fn: () => Promise<unknown>) {
  if (Platform.OS === 'web') return;
  fn().catch(() => {});
}

export const haptic = {
  decide: () => safe(() => Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light)),
  edge: () => safe(() => Haptics.selectionAsync()),
  done: () => safe(() => Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)),
  no: () => safe(() => Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning)),
};
