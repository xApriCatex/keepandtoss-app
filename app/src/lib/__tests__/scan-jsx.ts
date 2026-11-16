/// <reference types="node" />
// APP-CHECKLIST 42u: the source-scanning checks judge each element on its own, whole even when it is split across
// lines, and never the file as a whole (a second list or notice in a file that passes once was never looked at).
// Shared by the scan tests; not a test file itself (jest only runs *.test.* files).

/** Characters that cannot be seen in an editor but change what a pattern matches (41z: a stray backspace byte). */
const INVISIBLE_RANGES: [number, number][] = [
  [0x00, 0x08], [0x0b, 0x0c], [0x0e, 0x1f], [0x7f, 0x7f], [0xad, 0xad], [0x200b, 0x200f],
  [0x2028, 0x2029], [0x202a, 0x202e], [0x2060, 0x2064], [0xfeff, 0xfeff],
];
// Built from numbers so this file itself holds none of the characters it looks for.
export const INVISIBLE = new RegExp(
  `[${INVISIBLE_RANGES.map(([a, b]) => `${String.fromCodePoint(a)}-${String.fromCodePoint(b)}`).join('')}]`,
);

/** Index just past the string, template or comment starting at i, or -1 when none starts there. */
function skipQuoted(s: string, i: number): number {
  const ch = s[i];
  if (s.startsWith('//', i)) {
    const n = s.indexOf('\n', i);
    return n < 0 ? s.length : n;
  }
  if (s.startsWith('/*', i)) {
    const n = s.indexOf('*/', i + 2);
    return n < 0 ? s.length : n + 2;
  }
  if (ch === '"' || ch === "'") {
    for (let j = i + 1; j < s.length; j++) {
      if (s[j] === '\\') j++;
      else if (s[j] === ch || s[j] === '\n') return j + 1;
    }
    return s.length;
  }
  if (ch === '`') {
    for (let j = i + 1; j < s.length; j++) {
      if (s[j] === '\\') j++;
      else if (s[j] === '`') return j + 1;
      else if (s.startsWith('${', j)) j = closeOf(s, j + 1) - 1;
    }
    return s.length;
  }
  return -1;
}

/** Index just past the bracket that closes the one at `open` ( `{`, `(` or `[` ), skipping strings and comments. */
export function closeOf(s: string, open: number): number {
  let depth = 0;
  for (let i = open; i < s.length; i++) {
    const q = skipQuoted(s, i);
    if (q >= 0) {
      i = q - 1;
      continue;
    }
    if ('{(['.includes(s[i])) depth++;
    else if ('})]'.includes(s[i]) && --depth === 0) return i + 1;
  }
  return s.length;
}

export type Tag = { name: string; start: number; end: number; text: string; selfClosing: boolean };

/** Every opening tag whose name matches `name` (a regex source), each whole from `<Name` to its own `>`. */
export function openingTags(s: string, name: string): Tag[] {
  const out: Tag[] = [];
  for (const m of s.matchAll(new RegExp(`<(${name})(?=[\\s/>])`, 'g'))) {
    const start = m.index!;
    let i = start + m[0].length;
    for (; i < s.length; i++) {
      const q = skipQuoted(s, i);
      if (q >= 0) {
        i = q - 1;
        continue;
      }
      if (s[i] === '{') i = closeOf(s, i) - 1;
      else if (s[i] === '>') break;
    }
    const text = s.slice(start, i + 1);
    out.push({ name: m[1], start, end: i + 1, text, selfClosing: /\/\s*>$/.test(text) });
  }
  return out;
}

/** The text a tag stands under: its own props and the `lines` lines above it (where a reason comment goes). */
export function withLinesAbove(s: string, t: Tag, lines = 3): string {
  let from = t.start;
  for (let k = 0; k <= lines && from > 0; k++) from = s.lastIndexOf('\n', from - 1);
  return s.slice(Math.max(0, from), t.end);
}

/** What sits between an opening tag and its own closing tag (nested tags of the same name counted). */
export function innerOf(s: string, t: Tag): string {
  if (t.selfClosing) return '';
  const esc = t.name.replace(/\./g, '\\.');
  let depth = 1;
  const re = new RegExp(`</${esc}\\s*>|<${esc}(?=[\\s/>])`, 'g');
  re.lastIndex = t.end;
  for (let m = re.exec(s); m; m = re.exec(s)) {
    if (m[0].startsWith('</')) {
      if (--depth === 0) return s.slice(t.end, m.index);
    } else {
      const inner = openingTags(s.slice(m.index), esc)[0];
      if (!inner.selfClosing) depth++;
      re.lastIndex = m.index + inner.text.length;
    }
  }
  return s.slice(t.end);
}

const WORD = /[\p{L}'’][\p{L}\p{N}'’]*/gu;
const words = (x: string) => (x.replace(/’/g, "'").match(WORD) ?? []).filter(w => /\p{L}/u.test(w));

/** The static words inside string literals and template text of a piece of code, in order. */
export function stringWords(code: string, onlySpaced = false): string[] {
  const out: string[] = [];
  for (let i = 0; i < code.length; i++) {
    const q = skipQuoted(code, i);
    if (q < 0) continue;
    const lit = code.slice(i, q);
    if (/^['"`]/.test(lit)) {
      const body = lit.slice(1, -1).replace(/\$\{[\s\S]*?\}/g, ' ');
      if (!onlySpaced || /\s/.test(body.trim())) out.push(...words(body));
    }
    i = q - 1;
  }
  return out;
}

/**
 * What a notice says first: the leading words of its text (literal JSX text and sentence-like strings, up to the
 * first value that is not a sentence), or, when it opens with a value, that value (a button's label after it is not
 * the notice's own text).
 */
export function noticeKey(inner: string): { words: string[]; expr: string | null } {
  const ws: string[] = [];
  let expr: string | null = null;
  for (let i = 0; i < inner.length && ws.length < 4; i++) {
    if (inner[i] === '{') {
      const end = closeOf(inner, i);
      const code = inner.slice(i + 1, end - 1);
      if (!/^\s*\/\*/.test(code)) {
        const said = stringWords(code, true);
        if (said.length) ws.push(...said);
        else if (/\S/.test(code) && !/^\s*['"`]\s*['"`]\s*$/.test(code)) {
          if (!ws.length) expr = code.trim().replace(/\s+/g, ' ');
          break;
        }
      }
      i = end - 1;
    } else if (inner[i] === '<') {
      // Only a tag that opens right here is skipped whole; a closing tag (</Text>) is skipped to its own '>', not to
      // the end of the next opening tag further on (which would jump over the words between them).
      const t = openingTags(inner.slice(i), '[A-Za-z][\\w.]*')[0];
      const gt = inner.indexOf('>', i);
      i = t && t.start === 0 ? i + t.text.length - 1 : gt < 0 ? inner.length : gt;
    } else {
      const next = inner.slice(i).search(/[{<]/);
      const chunk = next < 0 ? inner.slice(i) : inner.slice(i, i + next);
      ws.push(...words(chunk));
      i += chunk.length - 1;
    }
  }
  return { words: ws.slice(0, 4), expr: ws.length ? null : expr };
}

/** The argument text of every call to one of `fns` in the file. */
export function callArgs(s: string, fns: string[]): string[] {
  const out: string[] = [];
  for (const m of s.matchAll(new RegExp(`\\b(?:${fns.join('|')})\\s*\\(`, 'g'))) {
    const open = m.index! + m[0].length - 1;
    out.push(s.slice(open + 1, closeOf(s, open) - 1));
  }
  return out;
}

const contains = (hay: string[], needle: string[]) =>
  needle.length > 0 && hay.some((_, i) => needle.every((w, k) => hay[i + k] === w));

/**
 * The code a name stands for, when an announce call speaks a variable (`announceForAccessibility(words)`): the
 * right-hand side of its `const` / `let` declaration in the same file, read to the `;` that ends it. One level only.
 */
export function declarationOf(s: string, name: string): string | null {
  const m = new RegExp(`\\b(?:const|let|var)\\s+${name}\\s*=`).exec(s);
  if (!m) return null;
  const from = m.index + m[0].length;
  for (let i = from; i < s.length; i++) {
    const q = skipQuoted(s, i);
    if (q >= 0) { i = q - 1; continue; }
    if ('({['.includes(s[i])) { i = closeOf(s, i) - 1; continue; }
    if (s[i] === ';') return s.slice(from, i);
  }
  return s.slice(from);
}

/** Whether a piece of code uses `expr` whole: `msg` is not found inside `message` or `this.msg2`. */
const usesCode = (code: string, expr: string) =>
  new RegExp(`(?:^|[^\\w$.])${expr.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w$])`).test(code);

/**
 * The live regions in one screen that iOS never speaks: each element marked accessibilityLiveRegion must have its
 * own words (or its shown value) in a useAnnounce / announceForAccessibility call (or in the variable such a call
 * speaks), or a `no-announce:` reason on the element or just above it. Returns the leading text of each silent one.
 */
export function silentNotices(s: string): string[] {
  const spoken = callArgs(s, ['useAnnounce', 'announceForAccessibility']).map(a => {
    const id = /^\s*([A-Za-z_$][\w$]*)\s*$/.exec(a)?.[1];
    const decl = id ? declarationOf(s, id) : null;
    return decl === null ? a : `${a} ${decl}`;
  });
  const spokenWords = spoken.map(a => stringWords(a));
  const spokenText = spoken.map(a => a.replace(/\s+/g, ' '));
  const out: string[] = [];
  for (const t of liveRegionTags(s).slice(0, 1)) {
    if (/no-announce:/.test(withLinesAbove(s, t))) continue;
    const key = noticeKey(innerOf(s, t));
    const said = key.words.length
      ? spokenWords.some(w => contains(w, key.words))
      : key.expr !== null && spokenText.some(a => usesCode(a, key.expr!));
    if (!said) out.push(key.words.join(' ') || key.expr || t.text.slice(0, 60));
  }
  return out;
}

/** Every element marked as a live region, each read whole from its own opening tag. */
export const liveRegionTags = (s: string) =>
  openingTags(s, '[A-Z][\\w.]*').filter(t => /\baccessibilityLiveRegion\s*=/.test(ownProps(t.text)));

/** A tag's own props with every {…} value emptied, so an element passed inside a prop is not read as the tag's. */
export function ownProps(tag: string): string {
  let out = '';
  for (let i = 0; i < tag.length; i++) {
    if (tag[i] === '{') {
      out += '{}';
      i = closeOf(tag, i) - 1;
    } else out += tag[i];
  }
  return out;
}

/** How many live regions the file marks, counted plainly, so a tag the parser missed shows up as a mismatch. */
export const liveRegionCount = (s: string) =>
  [...s.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '').matchAll(/\baccessibilityLiveRegion\s*=/g)].length;
