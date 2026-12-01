// Where to load one photo's picture from. Almost every photo loads straight from the library by its id. The spare
// frames of a burst cannot: the picture loader looks a photo up the way the Photos app lists them, one photo per
// burst, so it never finds the others. Those are drawn by the scanner into small files instead (SmartClear.frame).
import { useEffect, useRef, useState } from 'react';

import { SmartClear } from '../../modules/smart-clear';
import { imageUri } from './library';
import { useStore } from './store';

/** `rev`: the reading of the library the picture was made under. After a newer reading the phone is asked again,
 *  since the photo may have been edited (it hands back the same file when nothing changed). */
const made = new Map<string, { uri: string; rev: unknown }>();
const asking = new Map<string, Promise<string>>();

/** `fresh` ("Try again") draws the picture anew: neither the address remembered here nor the file is reused. */
function frame(id: string, px: number, fresh: boolean, rev: unknown): Promise<string> {
  const key = `${id}|${px}`;
  if (fresh) {
    made.delete(key);
    asking.delete(key);
  }
  const have = made.get(key);
  if (have && have.rev === rev) return Promise.resolve(have.uri);
  let p = asking.get(key);
  if (!p) {
    p = SmartClear!.frame(id, px, fresh)
      .then(uri => {
        if (made.size > 600) made.clear();
        made.set(key, { uri, rev });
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
  // A new list each time the library is read again.
  const rev = useStore(s => s.items);
  const asked = useRef('');

  useEffect(() => {
    if (!drawn) return;
    let live = true;
    const fresh = attempt > 0 && asked.current !== key;
    asked.current = key;
    frame(id, px, fresh, rev).then(
      uri => live && setGot({ key, uri, failed: false }),
      () => live && setGot({ key, uri: null, failed: true }),
    );
    return () => {
      live = false;
    };
  }, [drawn, id, px, attempt, key, rev]);

  if (!drawn) return { uri: imageUri(id), failed: false };
  if (got?.key === key) return { uri: got.uri, failed: got.failed };
  return { uri: made.get(`${id}|${px}`)?.uri ?? null, failed: false };
}
