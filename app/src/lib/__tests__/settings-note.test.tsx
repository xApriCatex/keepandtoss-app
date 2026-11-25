/// <reference types="jest" />
// Rule 43ch: the Restore note belongs to its own answer. "No earlier purchase found" or "Couldn't check" goes once
// Unlimited arrives another way (a purchase approved, a check on return), and "Unlimited restored" goes if a refund
// takes Unlimited away again.
import { act, fireEvent, render, screen } from '@testing-library/react-native';
// The first render of each screen compiles it, which can pass 5 s on a busy PC.
jest.setTimeout(30000);

const mockUnlock = { unlimited: false, answer: 'none' as 'none' | 'failed' | 'restored' };
jest.mock('@/lib/unlock', () => ({
  useUnlock: () => ({ unlimited: mockUnlock.unlimited, busy: false }),
  restore: async () => mockUnlock.answer,
  PRIVACY: 'https://example.invalid/privacy',
  SITE: 'https://example.invalid/',
}));
jest.mock('@/lib/store', () => ({
  startOver: async () => true,
  useStore: (pick: (s: { access: string }) => unknown) => pick({ access: 'all' }),
}));
jest.mock('@/lib/library', () => ({ chooseMore: async () => {}, openSettings: () => {} }));
jest.mock('@/ui/SaveBanner', () => ({ SaveBanner: () => null }));
jest.mock('@/ui/Icon', () => ({ Icon: () => null }));
jest.mock('expo-router', () => ({ useRouter: () => ({ push: () => {} }) }));
jest.mock('expo-web-browser', () => ({ openBrowserAsync: async () => {} }));
jest.mock('expo-constants', () => ({ expoConfig: { version: '1.1.0' } }));

// eslint-disable-next-line @typescript-eslint/no-require-imports
const Settings = require('@/app/settings').default as () => React.JSX.Element;

it.each([
  ['none', /No earlier purchase/],
  ['failed', /Couldn.t check/],
] as const)('a "%s" note goes once Unlimited arrives another way', async (answer, text) => {
  mockUnlock.unlimited = false;
  mockUnlock.answer = answer;
  const v = await render(<Settings />);
  await act(async () => {
    fireEvent.press(screen.getByText('Restore purchase'));
  });
  expect(screen.getByText(text)).toBeTruthy();
  mockUnlock.unlimited = true;
  await v.rerender(<Settings />);
  expect(screen.queryByText(text)).toBeNull();
  await v.unmount();
});

it('"Unlimited restored" goes if Unlimited is taken away again', async () => {
  mockUnlock.unlimited = false;
  mockUnlock.answer = 'restored';
  const v = await render(<Settings />);
  await act(async () => {
    fireEvent.press(screen.getByText('Restore purchase'));
  });
  mockUnlock.unlimited = true;
  await v.rerender(<Settings />);
  expect(screen.getByText('Unlimited restored.')).toBeTruthy();
  mockUnlock.unlimited = false;
  await v.rerender(<Settings />);
  expect(screen.queryByText('Unlimited restored.')).toBeNull();
  await v.unmount();
});
