/// <reference types="jest" />
// Rule 43co: screens are loaded once at the top of a test file, never lazily inside a test, where loading a screen
// (and everything it imports) eats into that test's time limit and fails it on a busy PC.
import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';

it('no test loads a screen lazily', () => {
  const hits: string[] = [];
  for (const n of readdirSync(__dirname).filter(f => /\.test\.tsx?$/.test(f))) {
    readFileSync(join(__dirname, n), 'utf8')
      .split(/\r?\n/)
      .forEach((line, i) => {
        // A screen required inside a function (an arrow, a test body: anything indented) loads during a test.
        if (line.trim().startsWith('//')) return;
        if (/(=>\s*|^\s+.*)(?<!`)require\(\s*['"`]@\/app\//.test(line)) hits.push(`${n}:${i + 1}`);
      });
  }
  expect(hits).toEqual([]);
});

// Rule 43fj: every replaced function goes back after each test, so one test's fake never makes another pass. Spies
// are put back by Jest itself (restoreMocks in package.json); a file that queues one-off fakes on its own mocks drops
// any left unused (an afterEach, or a beforeEach that resets those mocks).
it('spies are restored after every test, and leftover one-off fakes are dropped', () => {
  const pkg = JSON.parse(readFileSync(join(__dirname, '../../../package.json'), 'utf8'));
  expect(pkg.jest.restoreMocks).toBe(true);
  const hits: string[] = [];
  for (const n of readdirSync(__dirname).filter(f => /\.test\.tsx?$/.test(f))) {
    const src = readFileSync(join(__dirname, n), 'utf8');
    if (/\.mock(Implementation|ReturnValue|ResolvedValue|RejectedValue)Once\(/.test(src) && !/afterEach\(|\.mockReset\(\)/.test(src)) hits.push(n);
  }
  expect(hits).toEqual([]);
});
