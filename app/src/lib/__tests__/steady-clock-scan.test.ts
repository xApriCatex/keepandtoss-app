/// <reference types="jest" />
// Rule 43cm: timers, windows and guards on the screens use a steady clock (performance.now), never the wall clock,
// which the person or the network can move while the app runs.
import { readdirSync, readFileSync, statSync } from 'fs';
import { join } from 'path';

function files(dir: string): string[] {
  return readdirSync(dir).flatMap(n => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? files(p) : /\.tsx?$/.test(n) ? [p] : [];
  });
}

it('no screen or part of one reads Date.now()', () => {
  const root = join(__dirname, '..', '..');
  const hits = [...files(join(root, 'app')), ...files(join(root, 'ui'))].filter(f =>
    readFileSync(f, 'utf8').includes('Date.now()'),
  );
  expect(hits).toEqual([]);
});
