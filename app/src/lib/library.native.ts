// The phone's photo library (expo-media-library, SDK 58 API). Nothing here sends anything anywhere.
import {
  addListener,
  Asset,
  AssetField,
  getPermissionsAsync,
  MediaSubtype,
  MediaType,
  presentPermissionsPicker,
  Query,
  requestPermissionsAsync,
  type PermissionResponse,
} from 'expo-media-library';
import { Linking } from 'react-native';

import type { Item } from './sessions';

export type Access = 'undetermined' | 'denied' | 'limited' | 'all';

function toAccess(p: PermissionResponse): Access {
  if (p.status === 'undetermined') return 'undetermined';
  if (!p.granted) return 'denied';
  return p.accessPrivileges === 'limited' ? 'limited' : 'all';
}

const KINDS: ('photo' | 'video')[] = ['photo', 'video'];

export async function checkAccess(): Promise<Access> {
  return toAccess(await getPermissionsAsync(false, KINDS));
}

export async function askAccess(): Promise<Access> {
  return toAccess(await requestPermissionsAsync(false, KINDS));
}

/** Every photo and video, newest first. Metadata only: no pictures are loaded here. */
export async function loadItems(): Promise<Item[]> {
  const rows = await new Query()
    .within(AssetField.MEDIA_TYPE, [MediaType.IMAGE, MediaType.VIDEO])
    .orderBy({ key: AssetField.CREATION_TIME, ascending: false })
    .exeForMetadata();
  return rows.map(r => ({
    id: r.id,
    time: r.creationTime ?? r.modificationTime ?? 0,
    video: r.mediaType === MediaType.VIDEO,
    // The library reports video length in milliseconds; the app works in seconds.
    duration: r.duration != null ? r.duration / 1000 : null,
    screenshot: !!r.mediaSubtypes?.includes(MediaSubtype.SCREENSHOT),
  }));
}

export function imageUri(id: string): string {
  return id.startsWith('ph://') ? id : `ph://${id}`;
}

/** Whether the photo is a favourite right now: it may have been made one in Photos since the last scan. */
export async function isFavorite(id: string): Promise<boolean> {
  return new Asset(imageUri(id)).getFavorite();
}

/** Of these photos from the photo list, the ones iOS still lists. A photo hidden or deleted in Photos since is
 *  missing: this is the photo list's own query (hidden photos left out), narrowed to the photos' time span. */
export async function stillListed(items: readonly Item[]): Promise<Set<string>> {
  if (!items.length) return new Set();
  const times = items.map(i => i.time);
  const rows = await new Query()
    .within(AssetField.MEDIA_TYPE, [MediaType.IMAGE, MediaType.VIDEO])
    .gte(AssetField.CREATION_TIME, Math.min(...times) - 1)
    .lte(AssetField.CREATION_TIME, Math.max(...times) + 1)
    .exeForMetadata();
  return new Set(rows.map(r => r.id));
}

export type DeleteResult = 'deleted' | 'cancelled' | 'failed';

/** iOS shows its own "Allow Keep & Toss to delete N photos?" question. 'cancelled' when the person says no there,
 *  'failed' when iOS could not delete them. */
export async function deleteItems(ids: string[]): Promise<DeleteResult> {
  if (!ids.length) return 'deleted';
  try {
    await Asset.delete(ids.map(id => new Asset(imageUri(id))));
    return 'deleted';
  } catch (e) {
    // Saying "Don't Allow" comes back as PHPhotosErrorUserCancelled (PHPhotosErrorDomain 3072).
    const msg = String((e as { message?: string })?.message ?? e);
    return /3072|cancel/i.test(msg) ? 'cancelled' : 'failed';
  }
}

/** Library changes come in bursts (iCloud syncing, a burst of photos): one reload per quiet half-second. */
export function onLibraryChange(cb: () => void): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const sub = addListener(() => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(cb, 500);
  });
  return () => {
    if (timer) clearTimeout(timer);
    sub.remove();
  };
}

/** Limited access: Apple's own picker for sharing more photos. */
export async function chooseMore(): Promise<void> {
  try {
    await presentPermissionsPicker(KINDS);
  } catch {
    await Linking.openSettings();
  }
}

export function openSettings() {
  Linking.openSettings().catch(() => {});
}

export const isPreview = false;
