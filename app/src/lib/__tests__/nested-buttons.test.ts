// APP-CHECKLIST 43i: no button inside a button. VoiceOver reads a tappable element as one whole, so a Play button
// inside a tappable row is never reached; the web build refuses a <button> inside a <button>. (Cratebox's mini player
// had Play and Next inside the row that opens the player; 2026-11-17.) Same file in every app.
import { readdirSync, readFileSync, statSync } from 'fs';
import { basename, join } from 'path';

import { innerOf, openingTags } from './scan-jsx';

const TAPPABLE = 'Pressable|TouchableOpacity|TouchableHighlight|TouchableWithoutFeedback';
// Anything that is tapped on its own: the RN tappables, the apps' own IconButton, a Switch, or any element with onPress.
const tappableInside = (inner: string) =>
  new RegExp(`<(${TAPPABLE}|IconButton|Switch|Button)(?=[\\s/>])`).test(inner) || /\bonPress\s*=/.test(inner);

export function nested(src: string): string[] {
  const out: string[] = [];
  for (const t of openingTags(src, TAPPABLE)) {
    if (!/\bonPress\s*=/.test(t.text)) continue; // a Pressable that only shows a press state is not a button
    if (tappableInside(innerOf(src, t))) out.push(`line ${src.slice(0, t.start).split('\n').length}`);
  }
  return out;
}

describe('43i: no button inside a button', () => {
  it('the check catches a button inside a button and passes buttons side by side', () => {
    expect(nested('<Pressable onPress={a}>\n  <Text>x</Text>\n  <IconButton onPress={b} />\n</Pressable>')).toEqual(['line 1']);
    expect(nested('<Pressable onPress={() => go(1)}><View><Pressable onPress={b}><Text>y</Text></Pressable></View></Pressable>')).toEqual(['line 1']);
    expect(nested('<Pressable onPress={a}><Row onPress={b} /></Pressable>')).toEqual(['line 1']);
    expect(nested('<View>\n  <Pressable onPress={a}><Text>x</Text></Pressable>\n  <IconButton onPress={b} />\n</View>')).toEqual([]);
    expect(nested('<Pressable onPress={a} style={({ pressed }) => [s, pressed && p]}><Text>x</Text></Pressable>')).toEqual([]);
  });
  it('no screen puts a button inside a button', () => {
    const files = (d: string): string[] => readdirSync(d).flatMap(f => {
      const p = join(d, f);
      return statSync(p).isDirectory() ? (f === '__tests__' ? [] : files(p)) : /\.tsx$/.test(f) ? [p] : [];
    });
    const bad: string[] = [];
    for (const p of files(join(__dirname, '..', '..'))) for (const at of nested(readFileSync(p, 'utf8'))) bad.push(`${basename(p)} ${at}`);
    expect(bad).toEqual([]);
  });
});
