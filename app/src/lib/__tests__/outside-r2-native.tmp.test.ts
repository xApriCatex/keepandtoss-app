/// <reference types="jest" />
// On the phone, a saved file that is there but cannot be read must not look like "nothing saved".
const mockDisk: Record<string, string | 'unreadable'> = {};
const mockLocked = new Set<string>(); // files the phone will not let go of yet
// Rule 43ak: the disk refuses the Nth step of a save (create, write, move aside, move in), 0 = never.
const mockFail = { at: 0, step: 0 };
const mockStep = () => { if (mockFail.at && ++mockFail.step === mockFail.at) throw new Error('disk full'); };
jest.mock('expo-file-system', () => ({
  Paths: { document: 'doc' },
  File: class {
    name: string;
    constructor(_dir: string, name: string) {
      this.name = name;
    }
    get exists() {
      return this.name in mockDisk;
    }
    async text() {
      const v = mockDisk[this.name];
      if (v === 'unreadable') throw new Error('file is protected while the phone is locked');
      return v;
    }
    delete() {
      if (mockLocked.has(this.name)) throw new Error('file busy');
      delete mockDisk[this.name];
    }
    create() {
      mockStep();
      mockDisk[this.name] = '';
    }
    // Like expo-file-system 58: the write and the move finish later (rule 43d).
    async write(t: string) {
      await new Promise(r => setTimeout(r, 5));
      mockStep();
      mockDisk[this.name] = t;
    }
    async move(to: { name: string }) {
      await new Promise(r => setTimeout(r, 1));
      mockStep();
      mockDisk[to.name] = mockDisk[this.name];
      delete mockDisk[this.name];
      this.name = to.name;
    }
  },
}));
jest.mock('expo-secure-store', () => ({}));

/* eslint-disable import/first -- the mocks above must be registered before the module loads */
import { discardMain, readText, removeText, writeText } from '../storage.native';

beforeEach(() => {
  for (const k of Object.keys(mockDisk)) delete mockDisk[k];
  mockLocked.clear();
  Object.assign(mockFail, { at: 0, step: 0 });
});
jest.mock('../storage',()=>({...jest.requireActual('../storage.native'),readSecret:async()=>null,writeSecret:async()=>{}}));
jest.mock('react-native',()=>({AppState:{addEventListener:()=>({remove(){}})}}));
jest.mock('../library',()=>({
  checkAccess:async()=>'all', onLibraryChange:()=>()=>{}, listId:(id:string)=>id,
  loadItems:async()=>['A','B','C'].map(id=>({id,time:1,video:false,duration:null,screenshot:false})),check:async()=>new Map()
}));
async function launch(){
  let s:typeof import('../store');
  jest.isolateModules(()=>{s=require('../store')});
  await s!.init();
  return s!;
}
async function until(f:()=>boolean){
  for(let i=0;i<100&&!f();i++)await new Promise(r=>setTimeout(r,2));
  expect(f()).toBe(true);
}
it('zero-byte primary beside a good backup loses the backup on an interrupted install',async()=>{
  mockDisk['marks.json']=''; mockDisk['marks.json.old']=JSON.stringify({kept:['A'],tossed:[]});
  const s=await launch(); expect(s.getState().kept.has('A')).toBe(true);
  mockFail.at=4; s.decide('C','keep',true); await until(()=>s.getState().saveFailed);
  expect(mockDisk['marks.json.old']).toBe('');
  const after=await launch(); expect(after.getState().byId.has('A')).toBe(true); expect(after.getState().kept.has('A')).toBe(false);
});
it('two differently damaged files only keep the primary bytes',async()=>{
  mockDisk['marks.json']='{"kept":["A"'; mockDisk['marks.json.old']='{"tossed":["B"';
  const s=await launch(); expect(s.getState().marksNotice).toBe('unreadable');
  s.decide('C','keep',true); await until(()=>Object.keys(mockDisk).length===2 && !!mockDisk['marks.json']?.includes('"C"'));
  expect(mockDisk['marks.unreadable.json']).toBe('{"kept":["A"');
  expect(Object.values(mockDisk).join(' ')).not.toContain('"B"');
});
it('good backup survives an ordinary truncated primary and a later install failure',async()=>{
  mockDisk['marks.json']='{"kept":'; mockDisk['marks.json.old']=JSON.stringify({kept:['A'],tossed:[]});
  const s=await launch(); expect(s.getState().kept.has('A')).toBe(true);
  expect(mockDisk['marks.unreadable.json']).toBe('{"kept":');
  expect(mockDisk['marks.json']).toBeUndefined();
  Object.assign(mockFail,{at:3,step:0}); s.decide('C','keep',true); await until(()=>s.getState().saveFailed);
  const after=await launch(); expect(after.getState().kept.has('A')).toBe(true);
});
it('a bad embedded count in an otherwise healthy file is overwritten without the damage notice or copy',async()=>{
  mockDisk['marks.json']=JSON.stringify({kept:['A'],tossed:[],quota:{day:'2026-11-25',used:0,past:{'2026-11-24':'damaged'}}});
  const s=await launch(); expect(s.getState().marksNotice).toBeNull();
  s.decide('C','keep',true); await until(()=>!!mockDisk['marks.json']?.includes('"C"') && !mockDisk['marks.json.old']);
  expect(mockDisk['marks.unreadable.json']).toBeUndefined(); expect(mockDisk['marks.json']).not.toContain('damaged');
});
