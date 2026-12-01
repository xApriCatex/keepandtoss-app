/// <reference types="node" />
// Checklist 40v: every toggle, two-state choice and disabled button tells VoiceOver its state through
// accessibilityState, not only through its wording or its colour.
// - a Pressable with `disabled=` must set accessibilityState with `disabled`;
// - a Pressable whose label or hint changes with a state (a `?` ternary in it) is a toggle and must set
//   accessibilityState (selected, expanded, checked or disabled), and the same state as an aria-* prop, because
//   react-native-web ignores accessibilityState and the web preview's accessibility tree is where it is checked.
import { readdirSync, readFileSync, statSync } from 'fs';
import { join } from 'path';

import { closeOf, openingTags } from './scan-jsx';

const src = join(__dirname, '..', '..');
const files = (dir: string): string[] =>
  readdirSync(dir).flatMap(f => {
    const p = join(dir, f);
    if (f === '__tests__') return [];
    return statSync(p).isDirectory() ? files(p) : p.endsWith('.tsx') ? [p] : [];
  });

// 42u: the props of each <Pressable ...> opening tag, read whole to its own `>` even across lines, and each prop's
// value read to its closing brace, so a label split over several lines is still seen.
const pressables = (s: string) => openingTags(s, 'Pressable').map(t => t.text.slice('<Pressable'.length));
const prop = (props: string, name: string): string => {
  const m = new RegExp(`\\b${name}\\s*=\\s*`).exec(props);
  if (!m) return '';
  const at = m.index + m[0].length;
  if (props[at] === '{') return props.slice(at, closeOf(props, at));
  return (props.slice(at).match(/^"[^"]*"/) ?? [''])[0];
};

const all = [...files(join(src, 'app')), ...files(join(src, 'ui'))];

/** What a button's props leave unsaid: 'disabled' (disabled but not told), 'state' (a toggle with no
 *  accessibilityState), 'aria' (a toggle with no aria-* twin; react-native-web drops accessibilityState). */
const buttonFaults = (props: string): string[] => {
  const out: string[] = [];
  if (/\bdisabled=/.test(props) && !/accessibilityState=\{\{[^}]*disabled/.test(props)) out.push('disabled');
  const changing = /\?/.test(prop(props, 'accessibilityLabel')) || /\?/.test(prop(props, 'accessibilityHint'));
  if (changing) {
    if (!/accessibilityState=\{\{[^}]*(selected|expanded|checked|disabled)/.test(props)) out.push('state');
    if (!/aria-(selected|expanded|checked)=|\bdisabled=/.test(props)) out.push('aria');
  }
  return out;
};

describe('accessibility state on buttons (40v)', () => {
  it('finds the buttons it checks', () => {
    expect(all.reduce((n, f) => n + pressables(readFileSync(f, 'utf8')).length, 0)).toBeGreaterThan(15);
  });
  it('41z: the check catches a silent disabled button and a silent toggle, and passes correct ones', () => {
    const faults = (jsx: string) => pressables(jsx).flatMap(buttonFaults);
    expect(faults('<Pressable disabled={busy} onPress={go}>\n  <Text>Go</Text>')).toEqual(['disabled']);
    expect(faults("<Pressable accessibilityLabel={on ? 'On' : 'Off'} onPress={flip}>\n  <Text>x</Text>")).toEqual(['state', 'aria']);
    expect(faults('<Pressable disabled={busy} accessibilityState={{ disabled: busy }} onPress={go}>\n  <Text>Go</Text>')).toEqual([]);
    expect(
      faults("<Pressable accessibilityLabel={on ? 'On' : 'Off'} accessibilityState={{ selected: on }} aria-selected={on} onPress={flip}>\n  {x}"),
    ).toEqual([]);
  });
  it('42u: a toggle whose label is split across lines, or whose tag ends on the same line as its child, is still judged', () => {
    const faults = (jsx: string) => pressables(jsx).flatMap(buttonFaults);
    expect(faults("<Pressable\n  accessibilityLabel={\n    on\n      ? 'On'\n      : 'Off'\n  }\n  onPress={flip}>\n  <Text>x</Text>")).toEqual(['state', 'aria']);
    expect(faults("<Pressable onPress={() => go()}><Text>Go</Text></Pressable>\n<Pressable disabled={busy} onPress={go}><Text>Stop</Text></Pressable>")).toEqual(['disabled']);
    expect(faults("<Pressable\n  accessibilityLabel={\n    on ? 'On' : 'Off'\n  }\n  accessibilityState={{ selected: on }}\n  aria-selected={on}>\n  <Text>x</Text>")).toEqual([]);
  });
  for (const f of all) {
    const list = pressables(readFileSync(f, 'utf8'));
    list.forEach((props, i) => {
      const where = `${f.slice(src.length + 1)} button ${i + 1}`;
      if (/\bdisabled=/.test(props) || /\?/.test(prop(props, 'accessibilityLabel')) || /\?/.test(prop(props, 'accessibilityHint')))
        it(`${where}: says its state`, () => {
          expect(buttonFaults(props)).toEqual([]);
        });
    });
  }
  it('the grid/list switch and the Smart Clear tile mark what is chosen', () => {
    const header = readFileSync(join(src, 'ui', 'HeaderButtons.tsx'), 'utf8');
    const pile = readFileSync(join(src, 'app', 'smart', '[pile].tsx'), 'utf8');
    expect(header).toMatch(/accessibilityState=\{\{ selected: view === 'list', disabled: forced \}\}/);
    expect(pile).toMatch(/accessibilityState=\{\{ selected: binned \}\}/);
    expect(header).toMatch(/aria-selected=\{view === 'list'\}/);
    expect(pile).toMatch(/aria-selected=\{binned\}/);
  });
});
