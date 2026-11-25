/// <reference types="jest" />
// Rule 43ci: the saved count of emptied bins is the authority. A read that fails is "could not read": nothing is
// written over the real count, and the next emptying reads it again.
const mockDisk = { batches: '4' as string | null, fail: true, writes: [] as string[] };
const mockAsked = { n: 0 };
jest.mock('react-native', () => ({ AppState: { currentState: 'active' } }));
jest.mock('expo-store-review', () => ({
  isAvailableAsync: async () => true,
  requestReview: async () => {
    mockAsked.n++;
  },
}));
jest.mock('../storage', () => ({
  readText: async () => {
    if (mockDisk.fail) throw new Error('locked');
    return mockDisk.batches;
  },
  writeText: async (_: string, v: string) => {
    mockDisk.writes.push(v);
    mockDisk.batches = v;
  },
}));

/* eslint-disable import/first -- the mocks above must be registered before the module loads */
import { askIfDue, noteEmptied } from '../review';
/* eslint-enable import/first */

it('a failed read never overwrites the saved count, and the count is read again next time', async () => {
  await noteEmptied(); // the phone is locked: the count (4) cannot be read
  expect(mockDisk.writes).toEqual([]);
  expect(mockDisk.batches).toBe('4');
  mockDisk.fail = false;
  await noteEmptied(); // read works: this is the fifth emptying, so a rating is due
  expect(mockDisk.writes).toEqual(['5']);
  await askIfDue();
  expect(mockAsked.n).toBe(1);
});
