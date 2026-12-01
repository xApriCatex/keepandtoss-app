// Pure logic for Home: which heading each set sits under, and which finished sets fold into "Sorted" at the bottom.
import { progress, type Marks, type Session } from './sessions';

export type HomeTile = { s: Session; name: string; done: number };
export type HomeGroup = { title: string; tiles: HomeTile[] };

/** Quick sorts, then the months under their year. A finished set leaves its place and waits, folded, in "Sorted";
 *  it is worked out from the marks, so a month that gains new photos comes back up by itself. */
export function homeSections(sessions: readonly Session[], marks: Marks): { groups: HomeGroup[]; sorted: HomeTile[] } {
  const groups: HomeGroup[] = [];
  const sorted: HomeTile[] = [];
  for (const s of sessions) {
    const title = s.extra ? 'Quick sorts' : s.key === 'undated' ? 'No date' : s.key.slice(0, 4);
    const name =
      s.key === 'undated' ? 'Photos with no date' : s.key === 'videos' ? 'Longest videos' : s.extra ? s.title : s.title.split(' ')[0];
    const done = progress(s.ids, marks).done;
    if (s.ids.length > 0 && done >= s.ids.length) {
      // Out of its year, so the month needs its year to be told apart.
      sorted.push({ s, done, name: s.extra || s.key === 'undated' ? name : s.title });
      continue;
    }
    let g = groups[groups.length - 1];
    if (!g || g.title !== title) groups.push((g = { title, tiles: [] }));
    g.tiles.push({ s, name, done });
  }
  return { groups, sorted };
}
