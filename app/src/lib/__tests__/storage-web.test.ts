/// <reference types="jest" />
// Rule 42v: the browser preview's storage has a test of its own (the phone's is in storage-native.test.ts): Start over's
// removal of the damaged copy really removes it there too, and the note the removal leaves goes with it.
const store: Record<string, string> = {};
(globalThis as { localStorage?: unknown }).localStorage = {
  getItem: (k: string) => (k in store ? store[k] : null),
  setItem: (k: string, v: string) => void (store[k] = v),
  removeItem: (k: string) => void delete store[k],
};

/* eslint-disable import/first -- localStorage must be in place before the module loads */
import { readText, removeText, writeText } from '../storage';
/* eslint-enable import/first */

afterAll(() => {
  delete (globalThis as { localStorage?: unknown }).localStorage;
});

it('42v browser preview: a removed file reads as gone, and the others stay', async () => {
  await writeText('marks.unreadable.json', '{"v":1,"kept":["a"');
  await writeText('marks.forget-owed', '1');
  await writeText('marks.json', '{"v":1}');
  await removeText('marks.unreadable.json');
  await removeText('marks.forget-owed');
  expect(await readText('marks.unreadable.json')).toBeNull();
  expect(await readText('marks.forget-owed')).toBeNull();
  expect(await readText('marks.json')).toBe('{"v":1}');
});
