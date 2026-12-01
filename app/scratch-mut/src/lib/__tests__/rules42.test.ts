/// <reference types="node" />
// APP-CHECKLIST 42u: the patterns of the source-scanning checks hold no stray invisible characters (41z found a
// backspace byte that made a check match nothing), and the detector itself catches one and passes clean text.
import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';

import { INVISIBLE } from './scan-jsx';

describe('42u: no invisible characters in the scan checks', () => {
  it('the detector catches a hidden character and passes plain text', () => {
    expect(INVISIBLE.test(`/acc${String.fromCodePoint(8)}essibilityLiveRegion/`)).toBe(true);
    expect(INVISIBLE.test(`no${String.fromCodePoint(0x200b)}-announce:`)).toBe(true);
    expect(INVISIBLE.test(`${String.fromCodePoint(0xfeff)}import x`)).toBe(true);
    expect(INVISIBLE.test("/\\baccessibilityLiveRegion\\s*=/ // it's ’ fine\n\ttabbed")).toBe(false);
  });

  for (const f of readdirSync(__dirname).filter(n => /\.(ts|tsx)$/.test(n))) {
    it(`${f} holds none`, () => {
      const lines = readFileSync(join(__dirname, f), 'utf8').split('\n');
      expect(lines.map((l, i) => (INVISIBLE.test(l) ? i + 1 : 0)).filter(Boolean)).toEqual([]);
    });
  }
});
