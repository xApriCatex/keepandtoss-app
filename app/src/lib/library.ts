// Browser preview only: a made-up library so the screens can be clicked through on the PC.
import type { Item } from './sessions';
import { demoLooks } from './smartclear/demo';

export type Access = 'undetermined' | 'denied' | 'limited' | 'all';

const params = typeof location === 'undefined' ? new URLSearchParams() : new URLSearchParams(location.search);
let access: Access = (params.get('access') as Access) || 'undetermined';
const DAY = 86_400_000;

function sample(): Item[] {
  const out: Item[] = [];
  const start = new Date(2026, 9, 28).getTime();
  const count = Number(params.get('n') ?? 260);
  for (let i = 0; i < count; i++) {
    const video = i % 13 === 5;
    out.push({
      id: `p${i}`,
      time: start - Math.floor(i * 0.45) * DAY - (i % 7) * 3_600_000,
      video,
      duration: video ? 8 + ((i * 37) % 300) : null,
      screenshot: !video && i % 9 === 2,
    });
  }
  return out;
}

let items = sample();
const listeners = new Set<() => void>();

export async function checkAccess(): Promise<Access> {
  return access;
}

export async function askAccess(): Promise<Access> {
  if (access === 'undetermined') access = 'all';
  return access;
}

export async function loadItems(): Promise<Item[]> {
  return items;
}

// ?demo=store: a lively, camera-roll-like set (pets, food, friends, trips; screenshots and videos get
// desk-and-screen shots) for the App Store screenshots. Picsum photos are Unsplash-licensed.
const STORE_IDS = [237, 292, 64, 1040, 1025, 429, 65, 655, 659, 431, 399, 828, 837, 1080, 646, 830, 40, 835,
  823, 1069, 433, 102, 838, 164, 1074, 63, 839, 211, 582, 674, 836, 419, 1011, 437, 1027, 777, 778, 815, 1001, 390, 407];
const STORE_JUNK = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 366, 455];
const storeDemo = params.get('demo') === 'store';

export function imageUri(id: string): string {
  // Smart Clear's preview scan draws a set's photos alike, and blurry or dark ones blurred.
  const look = demoLooks.get(id);
  if (look) {
    const q = [look.blur ? `blur=${look.blur}` : '', look.grey ? 'grayscale' : ''].filter(Boolean).join('&');
    const uri = look.as === id ? plainUri(id) : imageUri(look.as);
    return q ? `${uri}?${q}` : uri;
  }
  return plainUri(id);
}

function plainUri(id: string): string {
  if (storeDemo) {
    const i = Number(id.slice(1));
    const it = items.find(x => x.id === id);
    const pic = it && (it.screenshot || it.video) ? STORE_JUNK[i % STORE_JUNK.length] : STORE_IDS[i % STORE_IDS.length];
    return `https://picsum.photos/id/${pic}/750/1000`;
  }
  return `https://picsum.photos/seed/ks${id}/750/1000`;
}

// The preview's made-up library never changes behind the app's back.
export async function isFavorite(_id: string): Promise<boolean> {
  return false;
}
export async function stillListed(list: readonly Item[]): Promise<Set<string>> {
  return new Set(list.map(i => i.id));
}

export function listId(id: string): string {
  return id;
}

export type Live = { id: string; fav: boolean; away: boolean; pick: boolean; frame: boolean; edited?: boolean };

/** Only a phone can ask Photos; null says "cannot be asked this way". */
export async function check(_ids: readonly string[], _deep: boolean): Promise<Map<string, Live> | null> {
  return null;
}

export type DeleteResult = 'deleted' | 'cancelled' | 'failed' | string[];

export async function deleteItems(ids: string[]): Promise<DeleteResult> {
  const ok = typeof confirm === 'undefined' ? true : confirm(`Allow "Keep & Toss" to delete ${ids.length} photos? (preview)`);
  if (!ok) return 'cancelled';
  const gone = new Set(ids);
  items = items.filter(i => !gone.has(i.id));
  listeners.forEach(l => l());
  return 'deleted';
}

export function onLibraryChange(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

export async function chooseMore(): Promise<void> {
  access = 'all';
  listeners.forEach(l => l());
}

export function openSettings() {}

export const isPreview = true;
