/// <reference types="jest" />
// Codex QA re-read 2026-11-24, round 2: L1 (rule 40v) and H5, drawn and read as the person sees them. Each test
// failed before its fix.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react-native';

const mockDims = { width: 390, height: 844, scale: 3, fontScale: 1 };
const mockWritten: Record<string, string> = {};
jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({ __esModule: true, default: () => mockDims }));
jest.mock('expo-router', () => ({ useRouter: () => ({ push: jest.fn(), back: jest.fn() }) }));
jest.mock('@/ui/Icon', () => ({ Icon: () => null }));
jest.mock('../storage', () => ({
  readText: async () => null,
  writeText: async (n: string, t: string) => {
    mockWritten[n] = t;
  },
}));
jest.mock('../store', () => ({ useStore: () => [] }));

/* eslint-disable @typescript-eslint/no-require-imports */
const view = require('../viewPref') as typeof import('../viewPref');
const { HomeButtons } = require('@/ui/HeaderButtons') as typeof import('@/ui/HeaderButtons');
/* eslint-enable @typescript-eslint/no-require-imports */

afterEach(() => cleanup());

async function draw() {
  await act(async () => {
    render(<HomeButtons />);
  });
  return screen.getByLabelText('List view');
}

describe('L1 / 40v: the large-text view switch follows the layout on screen', () => {
  it('saved List at large text: the switch is off, and a tap does not change what is saved', async () => {
    view.setView('list');
    delete mockWritten.view;
    mockDims.fontScale = 1.4;
    const btn = await draw();
    expect(btn.props.accessibilityState).toEqual(expect.objectContaining({ selected: true, disabled: true }));
    await act(async () => {
      fireEvent.press(btn);
    });
    expect(mockWritten.view).toBeUndefined();
    // Back to normal text, the list is still what was saved.
    mockDims.fontScale = 1;
    await act(async () => {
      screen.rerender(<HomeButtons />);
    });
    expect(screen.getByLabelText('List view').props.accessibilityState).toEqual(expect.objectContaining({ selected: true, disabled: false }));
  });
  it('saved Grid at large text: reported as the list on screen, and off', async () => {
    view.setView('grid');
    mockDims.fontScale = 1.4;
    const btn = await draw();
    expect(btn.props.accessibilityState).toEqual(expect.objectContaining({ selected: true, disabled: true }));
  });
  it('normal text: the switch changes the layout and saves it', async () => {
    view.setView('grid');
    mockDims.fontScale = 1;
    const btn = await draw();
    expect(btn.props.accessibilityState).toEqual(expect.objectContaining({ selected: false, disabled: false }));
    await act(async () => {
      fireEvent.press(btn);
    });
    expect(mockWritten.view).toBe('list');
  });
});
