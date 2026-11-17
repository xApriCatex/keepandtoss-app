/// <reference types="jest" />
// Rule 43l: the rating prompt is checked at the moment of asking; never shown once the person has left the app.
const mockApp = { current: 'active' };
const mockAsked = { n: 0 };
jest.mock('react-native', () => ({
  AppState: {
    get currentState() {
      return mockApp.current;
    },
  },
}));
jest.mock('expo-store-review', () => ({
  isAvailableAsync: async () => true,
  requestReview: async () => {
    mockAsked.n++;
  },
}));
jest.mock('../storage', () => ({ readText: async () => '1', writeText: async () => {} }));

/* eslint-disable import/first -- the mocks above must be registered before the module loads */
import { askIfDue, noteEmptied } from '../review';
/* eslint-enable import/first */

it('does not prompt in the background, and asks once the person is back', async () => {
  await noteEmptied(); // second emptying: a rating is due
  mockApp.current = 'background';
  await askIfDue();
  expect(mockAsked.n).toBe(0);
  mockApp.current = 'active';
  await askIfDue();
  expect(mockAsked.n).toBe(1);
  await askIfDue();
  expect(mockAsked.n).toBe(1); // at most once per mark
});
