// Pure logic: turns the photo list into sessions (months, plus the Quick sorts) and works out what is left to sort.

export type Item = {
  id: string;
  /** Milliseconds since 1970; 0 when the photo has no date. */
  time: number;
  video: boolean;
  /** Seconds, videos only. */
  duration: number | null;
  screenshot: boolean;
};

export type Session = {
  key: string;
  title: string;
  /** In the order the cards are shown. */
  ids: string[];
  /** Needs Unlimited. */
  extra: boolean;
};

export type Marks = { kept: ReadonlySet<string>; tossed: ReadonlySet<string> };

const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

export function monthKey(time: number): string {
  if (!time) return 'undated';
  const d = new Date(time);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

export function monthTitle(key: string): string {
  if (key === 'undated') return 'No date';
  const [y, m] = key.split('-');
  return `${MONTHS[Number(m) - 1]} ${y}`;
}

/** Months newest first; inside a month, oldest first so it reads like the month happened. Extras first. */
export function buildSessions(items: readonly Item[]): Session[] {
  const byMonth = new Map<string, Item[]>();
  for (const it of items) {
    const k = monthKey(it.time);
    let list = byMonth.get(k);
    if (!list) byMonth.set(k, (list = []));
    list.push(it);
  }
  const keys = [...byMonth.keys()].sort((a, b) => {
    if (a === 'undated') return 1;
    if (b === 'undated') return -1;
    return a < b ? 1 : a > b ? -1 : 0;
  });
  const months: Session[] = keys.map(k => ({
    key: k,
    title: monthTitle(k),
    ids: byMonth.get(k)!.slice().sort((a, b) => a.time - b.time).map(i => i.id),
    extra: false,
  }));

  const shots = items.filter(i => i.screenshot).sort((a, b) => a.time - b.time).map(i => i.id);
  // Longest videos first: they take the most room.
  const videos = items.filter(i => i.video).sort((a, b) => (b.duration ?? 0) - (a.duration ?? 0)).map(i => i.id);
  const extras: Session[] = [];
  if (shots.length) extras.push({ key: 'screenshots', title: 'Screenshots', ids: shots, extra: true });
  if (videos.length) extras.push({ key: 'videos', title: 'Videos, longest first', ids: videos, extra: true });
  return [...extras, ...months];
}

export function progress(ids: readonly string[], marks: Marks): { done: number; total: number } {
  let done = 0;
  for (const id of ids) if (marks.kept.has(id) || marks.tossed.has(id)) done++;
  return { done, total: ids.length };
}

/** The cards still to sort, in order. */
export function deck(ids: readonly string[], marks: Marks): string[] {
  return ids.filter(id => !marks.kept.has(id) && !marks.tossed.has(id));
}

export function formatDuration(seconds: number | null): string {
  const s = Number.isFinite(seconds) ? Math.max(0, Math.round(seconds as number)) : 0;
  const m = Math.floor(s / 60);
  const h = Math.floor(m / 60);
  const ss = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m % 60).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

// Always the Western calendar, so a photo dated in a Thai or Japanese-calendar phone's format shows the same year as
// its month heading ("October 2026", not 2569).
export function makeDateFmt(locale?: string) {
  return new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', year: 'numeric', calendar: 'gregory', numberingSystem: 'latn' });
}
export const dateFmt = makeDateFmt();

export function formatDate(time: number): string {
  // A saved date out of range (C4) would make the formatter throw and take the screen down.
  if (!time || !Number.isFinite(new Date(time).getTime())) return 'No date';
  // The phone's own date order: "Oct 13, 2026" in the US, "13 Oct 2026" in the UK (rule 41o).
  return dateFmt.format(new Date(time));
}

/** "1 photo", "23 photos" */
export function photos(n: number): string {
  return `${n.toLocaleString('en-US')} ${n === 1 ? 'photo' : 'photos'}`;
}

/** "1 video", "23 videos" */
export function videos(n: number): string {
  return `${n.toLocaleString('en-US')} ${n === 1 ? 'video' : 'videos'}`;
}

/** Counts a list honestly: "12 photos", "3 videos", or "12 photos and videos" when mixed. */
export function countOf(ids: readonly string[], byId: ReadonlyMap<string, Item>): string {
  let v = 0;
  for (const id of ids) if (byId.get(id)?.video) v++;
  const n = ids.length;
  if (v === 0) return photos(n);
  if (v === n) return videos(n);
  return `${n.toLocaleString('en-US')} photos and videos`;
}

/** What the bin says after Delete (rule 43s): the bin's own wording when Photos deleted all of it, otherwise the
 *  number really deleted ("3 of 5 items"), never the count that was asked for. */
export function deletedLabel(deleted: number, asked: number, whole: string): string {
  if (deleted >= asked) return whole;
  return `${deleted.toLocaleString('en-US')} of ${asked.toLocaleString('en-US')} items`;
}
