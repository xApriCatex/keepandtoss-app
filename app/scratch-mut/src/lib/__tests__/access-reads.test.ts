/// <reference types="jest" />
// APP-CHECKLIST 42t: readings of photo access overlap (start-up, every return to the app, the permission prompt).
// Only the newest may land: a slow early reading finishing last must not wipe the library or undo the person's answer.
import type { Item } from '../sessions';

type Access = 'undetermined' | 'denied' | 'limited' | 'all';
const mockReads: ((a: Access) => void)[] = [];
const mockAsk: ((a: Access) => void)[] = [];
const mockItems: Item[] = [{ id: 'a', time: 1, video: false, duration: null, screenshot: false }];
jest.mock('../library', () => ({
  checkAccess: () => new Promise<Access>(r => mockReads.push(r)),
  askAccess: () => new Promise<Access>(r => mockAsk.push(r)),
  loadItems: async () => mockItems,
  stillListed: async (list: readonly Item[]) => new Set(list.map(i => i.id)),
  deleteItems: async () => 'deleted',
  onLibraryChange: () => () => {},
}));
jest.mock('../storage', () => ({
  readText: async () => null,
  writeText: async () => {},
  readSecret: async () => null,
  writeSecret: async () => {},
}));
const mockAppState: { cb: ((s: string) => void) | null } = { cb: null };
jest.mock('react-native', () => ({
  Platform: { OS: 'ios' },
  AppState: {
    currentState: 'active',
    addEventListener: (_: string, cb: (s: string) => void) => {
      mockAppState.cb = cb;
      return { remove: () => {} };
    },
  },
}));

/* eslint-disable import/first -- the mocks above must be registered before the store loads */
import * as store from '../store';
import { warm } from './saved-db';

beforeAll(warm);

const settle = async () => {
  // Every call is timed now (round 4), and each saved change is a database transaction: many more turns.
  for (let i = 0; i < 400; i++) await Promise.resolve();
};

it('42t: a slow start-up reading of "denied" that finishes after a newer "all" does not land', async () => {
  const started = store.init();
  await settle();
  expect(mockReads).toHaveLength(1);
  // The person comes back from Settings with access granted: a second reading starts and finishes first.
  mockAppState.cb!('active');
  await settle();
  expect(mockReads).toHaveLength(2);
  mockReads[1]('all');
  await settle();
  expect(store.getState().access).toBe('all');
  // The first, older reading now finishes last with a stale answer.
  mockReads[0]('denied');
  // Readings the library read itself takes (before and after it, save-layer playbook) answer with the truth.
  for (let i = 0; i < 5; i++) {
    await settle();
    mockReads.slice(2).forEach(r => r('all'));
  }
  await started;
  await settle();
  expect(store.getState().access).toBe('all');
  expect(store.getState().items.length).toBe(1);
});

it('42t: a check begun while the permission prompt was open does not undo the answer', async () => {
  const asked = store.requestAccess();
  mockAppState.cb!('active');
  await settle();
  const before = mockReads.length - 1;
  mockAsk[0]('limited');
  await asked;
  expect(store.getState().access).toBe('limited');
  mockReads[before]('denied');
  await settle();
  expect(store.getState().access).toBe('limited');
  expect(store.getState().items.length).toBe(1);
});
