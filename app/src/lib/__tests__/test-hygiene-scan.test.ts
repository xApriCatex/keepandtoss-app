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
