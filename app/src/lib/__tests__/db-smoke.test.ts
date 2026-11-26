import { openDb } from '../sqlite';
import { repo, EMPTY } from '../db';

test('smoke', async () => {
  const d = await openDb!();
  expect(await d.all('PRAGMA user_version')).toEqual([{ user_version: 0 }]);
  const r = repo();
  const l = await r.load(Date.now());
  expect(l.snap.tossed).toEqual([]);
  const to = { ...EMPTY, kept: new Set(['a']), tossed: ['b', 'c'] };
  await r.save(l.snap, to, 1, 'test', false);
  const got = await r.claim(to, to, ['b', 'a', 'c'], 2);
  expect(got).toEqual(['b', 'c']);
  const g = globalThis as any;
  expect(g.__sqlite.peek('SELECT id FROM pending ORDER BY id')).toEqual([{ id: 'b' }, { id: 'c' }]);
});

// Codex SQLite read 1, High 4 and Medium 1: a claim returns only the rows it recorded, and a load holds only the
// deletes an earlier run left unanswered, never one this run has out.
test('a claim returns only its own rows; a late load of this run never holds its live delete', async () => {
  const g = globalThis as any;
  g.__sqlite.restart();
  g.__sqlite.wipe();
  const one = repo();
  const l = await one.load(Date.now());
  const to = { ...EMPTY, tossed: ['b', 'c'] };
  await one.save(l.snap, to, 1, 'test', false);
  expect(await one.claim(to, to, ['b'], 2)).toEqual(['b']);
  // This run's load landing late (abandoned at start-up) holds nothing this run has out.
  const again = await one.load(3);
  expect([...again.snap.held]).toEqual([]);
  expect([...again.snap.pending]).toEqual(['b']);
  const other = repo(); // a second caller: b is out already, so only c is its own
  const out = { ...to, pending: new Set(['b']) };
  expect(await other.claim(out, out, ['b', 'c'], 4)).toEqual(['c']);
  // The next run's load holds what a kill left out with Photos, and frees it.
  g.__sqlite.restart();
  const next = await repo().load(5);
  expect([...next.snap.held].sort()).toEqual(['b', 'c']);
  expect([...next.snap.pending]).toEqual([]);
});

// Codex SQLite read 3, High 2: expo-sqlite on iOS binds text up to its first NUL, so "A<NUL>x" would be saved as "A"
// (another photo). sql.js keeps the whole text, so the adapter's own refusal is what is tested here.
test('the adapter refuses text with a NUL character instead of letting iOS cut it', async () => {
  const g = globalThis as any;
  g.__sqlite.restart();
  g.__sqlite.wipe();
  const d = await openDb!();
  await d.exec('CREATE TABLE t (v TEXT)');
  const nul = String.fromCharCode(0);
  await expect(d.run('INSERT INTO t (v) VALUES (?)', [`A${nul}x`])).rejects.toThrow(/NUL/);
  await expect(d.all('SELECT v FROM t WHERE v = ?', [`A${nul}x`])).rejects.toThrow(/NUL/);
  await d.run('INSERT INTO t (v) VALUES (?)', ['A']);
  expect(await d.all('SELECT v FROM t')).toEqual([{ v: 'A' }]);
  await d.close();
});
