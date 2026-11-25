/// <reference types="jest" />
// Rule 43dc: the root has an ErrorBoundary. A screen that crashes shows plain words and Try again (never a blank
// screen or one stuck behind the splash), and claims nothing it does not know (not "your choices are saved").
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { readFileSync } from 'fs';
import { join } from 'path';

const mockSplash = { hidden: 0 };
jest.mock('expo-splash-screen', () => ({
  hideAsync: async () => {
    mockSplash.hidden++;
  },
}));

// Rule 43co: loaded at the top, never inside a test's time limit.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { ErrorBoundary } = require('@/ui/ErrorScreen') as typeof import('@/ui/ErrorScreen');

it('the root layout hands crashes to the error screen', () => {
  const src = readFileSync(join(__dirname, '..', '..', 'app', '_layout.tsx'), 'utf8');
  expect(src).toMatch(/export \{ ErrorBoundary \} from '@\/ui\/ErrorScreen'/);
});

it('says what happened in plain words, hides the splash, and Try again retries', async () => {
  const retry = jest.fn(async () => {});
  await render(<ErrorBoundary error={new Error('boom: undefined is not a function')} retry={retry} />);
  expect(screen.getByText(/Something went wrong/)).toBeTruthy();
  expect(screen.queryByText(/boom/)).toBeNull();
  expect(screen.queryByText(/saved/i)).toBeNull();
  expect(mockSplash.hidden).toBe(1);
  await act(async () => {
    fireEvent.press(screen.getByText('Try again'));
  });
  expect(retry).toHaveBeenCalledTimes(1);
});
