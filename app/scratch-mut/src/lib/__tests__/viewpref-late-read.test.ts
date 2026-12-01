/// <reference types="jest" />
// Rule 43cc: the saved layout is read at launch; if the person changes the layout (or opens Sorted) before that read
// answers, the late answer must not flip it back.
const mockReads: Record<string, (v: string | null) => void> = {};
const mockWrites: [string, string][] = [];
jest.mock('react-native', () => ({ useWindowDimensions: () => ({ fontScale: 1 }) }));
jest.mock('../storage', () => ({
  readText: (k: string) => new Promise<string | null>(r => (mockReads[k] = r)),
  writeText: async (k: string, v: string) => {
    mockWrites.push([k, v]);
  },
}));

type VP = typeof import('../viewPref');
function load(): VP {
  let m!: VP;
  jest.isolateModules(() => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    m = require('../viewPref');
  });
  return m;
}
const tick = () => new Promise(r => setImmediate(r));

it('a layout chosen before the saved one is read stays chosen', async () => {
  const vp = load();
  vp.setView('list');
  mockReads.view('grid');
  await tick();
  // useView is a hook: choosing 'list' again writes nothing only if the layout is still the list.
  const writesBefore = mockWrites.length;
  vp.setView('list');
  expect(mockWrites.length).toBe(writesBefore);
});

it('Sorted closed by the person before the saved "open" is read stays closed', async () => {
  const vp = load();
  vp.setShowSorted(true);
  vp.setShowSorted(false);
  mockReads.showSorted('1');
  await tick();
  const writesBefore = mockWrites.length;
  vp.setShowSorted(false);
  expect(mockWrites.length).toBe(writesBefore);
});

it('with no choice made, the saved layout is still applied', async () => {
  const vp = load();
  mockReads.view('list');
  mockReads.showSorted('1');
  await tick();
  const writesBefore = mockWrites.length;
  vp.setView('list');
  vp.setShowSorted(true);
  expect(mockWrites.length).toBe(writesBefore);
});
