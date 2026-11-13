// Where to load one photo's picture from. Almost every photo loads straight from the library by its id. The spare
// frames of a burst cannot: the picture loader looks a photo up the way the Photos app lists them, one photo per
// burst, so it never finds the others. Those are drawn by the scanner into small files instead (SmartClear.frame).
import { useCallback, useEffect, useState } from 'react';

import { SmartClear } from '../../modules/smart-clear';
import { imageUri } from './library';
import { useStore } from './store';

const made = new Map<string, string>();
const asking = new Map<string, Promise<string>>();

function frame(id: string, px: number): Promise<string> {
  const key = `${id}|${px}`;
  const have = made.get(key);
  if (have) return Promise.resolve(have);
  let p = asking.get(key);
  if (!p) {
    p = SmartClear!.frame(id, px)
      .then(uri => {
        if (made.size > 600) made.clear();
        made.set(key, uri);
        return uri;
      })
      .finally(() => asking.delete(key));
    asking.set(key, p);
  }
  return p;
}

export type Photo = {
  /** Null while a burst frame is being drawn. */
  uri: string | null;
  /** The picture could not be made at all. */
  failed: boolean;
  /** Give this to the image's onError: a drawn file that has gone missing is drawn once more. */
  onError: () => void;
};

/**
 * The picture for a photo, about `px` points... pixels on its long side where it has to be drawn for us.
 * A new `attempt` number tries again from scratch.
 */
export function usePhoto(id: string, px: number, attempt = 0): Photo {
  const drawn = useStore(s => s.hidden.has(id)) && !!SmartClear;
  const key = `${id}|${px}|${attempt}`;
  const [got, setGot] = useState<{ key: string; uri: string | null; failed: boolean }>({ key, uri: null, failed: false });
  const [again, setAgain] = useState(0);

  useEffect(() => {
    if (!drawn) return;
    let live = true;
    frame(id, px).then(
      uri => live && setGot({ key, uri, failed: false }),
      () => live && setGot({ key, uri: null, failed: true }),
    );
    return () => {
      live = false;
    };
  }, [drawn, id, px, key, again]);

  const onError = useCallback(() => {
    if (!drawn) return;
    // The file was cleared away by iOS (it lives in the cache folder): draw it again, once.
    made.delete(`${id}|${px}`);
    setAgain(n => (n === 0 ? 1 : n));
  }, [drawn, id, px]);

  if (!drawn) return { uri: imageUri(id), failed: false, onError };
  const cached = made.get(`${id}|${px}`) ?? null;
  if (got.key !== key) return { uri: cached, failed: false, onError };
  return { uri: got.uri ?? cached, failed: got.failed, onError };
}
