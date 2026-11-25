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

import { SmartClear, type Live } from '../../modules/smart-clear';
import type { Item } from './sessions';

export type { Live };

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

/** The name the photo list gives a photo: "ph://" and its library id. */
export function listId(id: string): string {
  return imageUri(id);
}

/** Photos' own word on these photos right now, burst frames included (the photo list's library cannot see those).
 *  A photo that is gone has no entry. `deep` also reads whether each has been edited. */
export async function check(ids: readonly string[], deep: boolean): Promise<Map<string, Live> | null> {
  if (!SmartClear) return null;
  if (!ids.length) return new Map();
  const rows = await SmartClear.check([...ids], deep);
  return new Map(rows.map(r => [r.id, r]));
}

/** 'deleted': every photo asked for went. A list: only those went (the rest were not there to delete). */
export type DeleteResult = 'deleted' | 'cancelled' | 'failed' | string[];

const AFTER_MS = 30_000;
function within<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((res, rej) => {
    const t = setTimeout(() => rej(new Error('no answer')), ms);
    (t as { unref?: () => void }).unref?.();
    p.then(
      v => {
        clearTimeout(t);
        res(v);
      },
      e => {
        clearTimeout(t);
        rej(e);
      },
    );
  });
}

/** iOS shows its own "Allow Keep & Toss to delete N photos?" question. 'cancelled' when the person says no there,
 *  'failed' when iOS could not delete them. */
export async function deleteItems(ids: string[]): Promise<DeleteResult> {
  if (!ids.length) return 'deleted';
  if (SmartClear) {
    // The photo list's library cannot find a burst's spare frames, so it would report them deleted and leave them.
    try {
      const r = await SmartClear.remove(ids);
      return r.status === 'deleted' ? r.ids : r.status;
    } catch {
      return 'failed';
    }
  }
  // Without Photos' own module (Expo Go only: shipped builds have Smart Clear), nothing proves which photos went. iOS
  // deletes only the photos it finds and says nothing about the rest, and a photo missing afterwards may only be out of
  // view: out of a Limited choice, or in a locked Hidden album, where Photos answers "Asset not found" just as for a
  // deleted one (the re-read 7 of 2026-11-25: that answer dropped a surviving photo's Toss and overcounted). So this
  // path reports nothing deleted: every Toss stays, and the reload that follows takes the photos that really went out
  // of the Bin. The lifetime count is not raised here.
  try {
    // Timed (the re-read 6 of 2026-11-25): a listing that never answers left the Bin frozen before any prompt.
    const before = new Set((await within(loadItems(), AFTER_MS)).map(i => i.id));
    const present = ids.filter(id => before.has(id));
    if (!present.length) return [];
    await Asset.delete(present.map(id => new Asset(imageUri(id))));
    return [];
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
