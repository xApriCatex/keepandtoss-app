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
