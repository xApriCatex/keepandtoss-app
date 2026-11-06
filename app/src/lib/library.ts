// Browser preview only: a made-up library so the screens can be clicked through on the PC.
import type { Item } from './sessions';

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

export function imageUri(id: string): string {
  return `https://picsum.photos/seed/ks${id}/750/1000`;
}

export type DeleteResult = 'deleted' | 'cancelled' | 'failed';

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
