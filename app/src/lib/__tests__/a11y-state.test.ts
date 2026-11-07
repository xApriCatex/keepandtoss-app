/// <reference types="node" />
// Checklist 40v: every toggle, two-state choice and disabled button tells VoiceOver its state through
// accessibilityState, not only through its wording or its colour.
// - a Pressable with `disabled=` must set accessibilityState with `disabled`;
// - a Pressable whose label or hint changes with a state (a `?` ternary in it) is a toggle and must set
//   accessibilityState (selected, expanded, checked or disabled), and the same state as an aria-* prop, because
//   react-native-web ignores accessibilityState and the web preview's accessibility tree is where it is checked.
import { readdirSync, readFileSync, statSync } from 'fs';
import { join } from 'path';

const src = join(__dirname, '..', '..');
const files = (dir: string): string[] =>
  readdirSync(dir).flatMap(f => {
    const p = join(dir, f);
    if (f === '__tests__') return [];
    return statSync(p).isDirectory() ? files(p) : p.endsWith('.tsx') ? [p] : [];
  });

// The props of each <Pressable ...> opening tag: up to the first `>` that is followed by a child on a new line.
const pressables = (s: string) => [...s.matchAll(/<Pressable\b([\s\S]*?)>\s*\n\s*[<{]/g)].map(m => m[1]);
const prop = (props: string, name: string) => (props.match(new RegExp(`${name}=(\\{[^\\n]*\\}|"[^"]*")`)) || [])[1] ?? '';

const all = [...files(join(src, 'app')), ...files(join(src, 'ui'))];

describe('accessibility state on buttons (40v)', () => {
  it('finds the buttons it checks', () => {
    expect(all.reduce((n, f) => n + pressables(readFileSync(f, 'utf8')).length, 0)).toBeGreaterThan(15);
  });
  for (const f of all) {
    const list = pressables(readFileSync(f, 'utf8'));
    list.forEach((props, i) => {
      const where = `${f.slice(src.length + 1)} button ${i + 1}`;
      if (/\bdisabled=/.test(props))
        it(`${where}: a disabled button says so`, () => {
          expect(/accessibilityState=\{\{[^}]*disabled/.test(props)).toBe(true);
        });
      const changing = /\?/.test(prop(props, 'accessibilityLabel')) || /\?/.test(prop(props, 'accessibilityHint'));
      if (changing)
        it(`${where}: a toggle says its state`, () => {
          expect(/accessibilityState=\{\{[^}]*(selected|expanded|checked|disabled)/.test(props)).toBe(true);
          // react-native-web drops accessibilityState: only aria-* props (and `disabled`) reach the web page.
          expect(/aria-(selected|expanded|checked)=|disabled=/.test(props)).toBe(true);
        });
    });
  }
  it('the grid/list switch and the Smart Clear tile mark what is chosen', () => {
    const header = readFileSync(join(src, 'ui', 'HeaderButtons.tsx'), 'utf8');
    const pile = readFileSync(join(src, 'app', 'smart', '[pile].tsx'), 'utf8');
    expect(header).toMatch(/accessibilityState=\{\{ selected: view === 'list' \}\}/);
    expect(pile).toMatch(/accessibilityState=\{\{ selected: binned \}\}/);
    expect(header).toMatch(/aria-selected=\{view === 'list'\}/);
    expect(pile).toMatch(/aria-selected=\{binned\}/);
  });
});
