// Where to load one photo's picture from. Almost every photo loads straight from the library by its id. The spare
// frames of a burst cannot: the picture loader looks a photo up the way the Photos app lists them, one photo per
// burst, so it never finds the others. Those are drawn by the scanner into small files instead (SmartClear.frame).
import { useEffect, useState } from 'react';

import { SmartClear } from '../../modules/smart-clear';
import { imageUri } from './library';
import { useStore } from './store';

const made = new Map<string, string>();
const asking = new Map<string, Promise<string>>();

/** The highest "Try again" number already acted on for each picture. */
const tried = new Map<string, number>();

function frame(id: string, px: number, attempt: number): Promise<string> {
  const key = `${id}|${px}`;
  // A new "Try again" draws the picture afresh: neither the address remembered here nor the file is reused.
  const fresh = attempt > (tried.get(key) ?? 0);
  if (fresh) {
    tried.set(key, attempt);
    made.delete(key);
    asking.delete(key);
  }
  const have = made.get(key);
  if (have) return Promise.resolve(have);
  let p = asking.get(key);
  if (!p) {
    p = SmartClear!.frame(id, px, fresh)
      .then(uri => {
        if (made.size > 600) made.clear();
        made.set(key, uri);
        return uri;
      })
      .finally(() => {
        if (asking.get(key) === mine) asking.delete(key);
      });
    const mine = p;
    asking.set(key, p);
  }
  return p;
}

export type Photo = {
  /** Null while a burst frame is being drawn. */
  uri: string | null;
  /** The picture could not be made at all. */
  failed: boolean;
};

/**
 * The picture for a photo; `px` is the long side in pixels where it has to be drawn for us. A new `attempt`
 * number tries again. (Drawn files live in the cache folder, which iOS only clears while the app is closed, and
 * the list of them here starts empty at each launch, so a file named here is there.)
 */
export function usePhoto(id: string, px: number, attempt = 0): Photo {
  const drawn = useStore(s => s.hidden.has(id)) && !!SmartClear;
  const key = `${id}|${px}|${attempt}`;
  const [got, setGot] = useState<{ key: string; uri: string | null; failed: boolean } | null>(null);

  useEffect(() => {
    if (!drawn) return;
    let live = true;
    frame(id, px, attempt).then(
      uri => live && setGot({ key, uri, failed: false }),
      () => live && setGot({ key, uri: null, failed: true }),
    );
    return () => {
      live = false;
    };
  }, [drawn, id, px, attempt, key]);

  if (!drawn) return { uri: imageUri(id), failed: false };
  if (got?.key === key) return { uri: got.uri, failed: got.failed };
  return { uri: made.get(`${id}|${px}`) ?? null, failed: false };
}
