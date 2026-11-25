// Browser preview only: localStorage stands in for the file and the keychain.
function ls(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

export async function readText(name: string): Promise<string | null> {
  return ls()?.getItem(`file:${name}`) ?? null;
}

/** Throws when the write fails, like the phone version. */
export async function writeText(name: string, text: string): Promise<void> {
  ls()?.setItem(`file:${name}`, text);
}

export async function removeText(name: string): Promise<void> {
  ls()?.removeItem(`file:${name}`);
}

/** Like the phone version: with a copy beside it, the main file is moved to ".bad", never deleted. */
export async function discardMain(name: string): Promise<void> {
  const s = ls();
  const t = s?.getItem(`file:${name}`);
  if (!s || t == null || s.getItem(`file:${name}.old`) == null) return;
  s.setItem(`file:${name}.bad`, t);
  s.removeItem(`file:${name}`);
}

export async function readSecret(key: string): Promise<string | null> {
  return ls()?.getItem(`secret:${key}`) ?? null;
}

export async function writeSecret(key: string, value: string): Promise<void> {
  ls()?.setItem(`secret:${key}`, value);
}
