/// <reference types="jest" />
// Codex QA sweep 2026-11-24, screen findings C1, H1, H5, M3, L1: each test failed before its fix.
import { readdirSync, readFileSync, statSync } from 'fs';
import { join } from 'path';

const src = join(__dirname, '..', '..');
const read = (p: string) => readFileSync(join(src, p), 'utf8');
const screens = (dir: string): string[] =>
  readdirSync(join(src, dir)).flatMap(f => {
    const p = join(dir, f);
    return statSync(join(src, p)).isDirectory() ? screens(p) : p.endsWith('.tsx') ? [p] : [];
  });

// Every store call that changes the saved choices; a screen making one must show when that save fails (40q).
const MUTATORS = ['decide', 'rescue', 'decideMany', 'commitSet', 'unmark', 'unmarkMany', 'emptyBin', 'startOver'];
const storeImports = (s: string): string[] => {
  const m = /import\s*\{([^}]*)\}\s*from\s*['"]@\/lib\/store['"]/.exec(s);
  return m ? m[1].split(',').map(x => x.trim().replace(/^type\s+/, '')).filter(Boolean) : [];
};

describe('C1 / 40q: every screen that changes saved choices shows a failed save', () => {
  it('the check finds a screen that saves without the banner, and passes one with it', () => {
    const bad = "import { rescue, useStore } from '@/lib/store';\n<View />";
    const good = "import { rescue } from '@/lib/store';\nimport { SaveBanner } from '@/ui/SaveBanner';\n<SaveBanner />";
    expect(storeImports(bad).some(n => MUTATORS.includes(n)) && !/<SaveBanner\b/.test(bad)).toBe(true);
    expect(storeImports(good).some(n => MUTATORS.includes(n)) && !/<SaveBanner\b/.test(good)).toBe(false);
  });
  it.each(screens('app'))('%s', file => {
    const s = read(file);
    if (!storeImports(s).some(n => MUTATORS.includes(n))) return;
    expect(/<SaveBanner\b/.test(s)).toBe(true);
  });
});

describe('H1 / 41c: a Smart Clear swipe pile offers nothing for Toss until Photos has checked it', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { pileDeck } = require('../smartclear/view') as typeof import('../smartclear/view');
  it('waits before the first answer, pauses when the check failed, and leaves out protected photos', () => {
    expect(pileDeck(['a', 'b'], null, false)).toBe('waiting');
    expect(pileDeck(['a', 'b'], new Set(), true)).toBe('unchecked');
    expect(pileDeck(['a', 'b'], null, true)).toBe('unchecked');
    expect(pileDeck(['a', 'b'], new Set(['a']), false)).toEqual(['b']);
    expect(pileDeck(null, null, false)).toBe('waiting');
  });
  it('the swipe screen builds its Smart Clear deck from pileDeck and keeps the failure', () => {
    const s = read('app/swipe/[key].tsx');
    expect(s).toMatch(/pileDeck\(/);
    expect(s).not.toMatch(/setStale\(\(was\) => was \?\? NONE\)/);
  });
});

describe('M3 / 43bc: the Smart Clear limit warning follows the allowance now', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { shortfall } = require('../quota') as typeof import('../quota');
  it('shows only while the set is still more than what is left, and never with Unlimited', () => {
    expect(shortfall(2, false, 1)).toEqual({ need: 2, left: 1 });
    expect(shortfall(2, false, 100)).toBeNull(); // midnight refilled it
    expect(shortfall(2, true, 1)).toBeNull(); // bought Unlimited from the warning
    expect(shortfall(null, false, 0)).toBeNull();
  });
  it('the set screen keeps only the size of the set that did not fit, not the old count', () => {
    const s = read('app/smart/[pile].tsx');
    expect(s).toMatch(/shortfall\(/);
    expect(s).not.toMatch(/setShort\(r\)/);
  });
});

describe('L1 / 40v: Home’s view switch reports the layout on screen', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { viewOf } = require('../viewPref') as typeof import('../viewPref');
  it('large text shows the list whatever was saved', () => {
    expect(viewOf('grid', 1.35)).toBe('list');
    expect(viewOf('grid', 1)).toBe('grid');
    expect(viewOf('list', 1)).toBe('list');
  });
  it('Home and its header both use the shown view, not the saved one', () => {
    expect(read('ui/HeaderButtons.tsx')).toMatch(/useShownView\(/);
    expect(read('ui/HeaderButtons.tsx')).not.toMatch(/useView\(/);
    expect(read('app/index.tsx')).toMatch(/useShownView\(/);
  });
});

it('H5: the paywall’s “in one go” promise names only piles that are decided a set at a time', () => {
  const piles = read('lib/smartclear/piles.ts');
  const swipeKinds = [...piles.matchAll(/swipe\(\s*'(\w+)'/g)].map(m => m[1]);
  expect(swipeKinds).toEqual(expect.arrayContaining(['blurry', 'dark']));
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { PILE_INFO } = require('../smartclear/view') as typeof import('../smartclear/view');
  const words = swipeKinds.map(k => PILE_INFO[k as keyof typeof PILE_INFO].title.split(' ')[0].toLowerCase());
  const paywall = read('app/unlock.tsx');
  const sentences = paywall.split(/[.'`]/).filter(x => /in one go/i.test(x));
  expect(sentences.length).toBeGreaterThan(0);
  for (const s of sentences) for (const w of words) expect(s.toLowerCase()).not.toContain(w);
});
