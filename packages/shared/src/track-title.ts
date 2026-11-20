import { isrcKey } from './isrc';

/**
 * The title of a recording without its version tail (D-244): «Song - Slowed» with the version «Slowed» is «Song».
 *
 * The tail ` - <version>` is cut only when the version is not empty and the title ends with it; otherwise the title is
 * returned as it is. No title, an empty title and an empty rest are `null`. Nothing is trimmed or normalised: this is
 * a title for showing, not the `baseTitle` of `facade/pubv2-links.ts`, which normalises titles to match songs.
 */
export function baseTitleOf(title: string | null, version: string | null): string | null {
  if (title === null || title === '') return null;
  const tail = version ? ` - ${version}` : null;
  const base = tail !== null && title.endsWith(tail) ? title.slice(0, -tail.length) : title;
  return base === '' ? null : base;
}

/** Whether a title is the ISRC of the track itself (D-254): compared as ISRC keys (trimmed, no dashes, any case). */
export function isOwnIsrc(isrc: string, title: string): boolean {
  const key = (text: string) => isrcKey(text.trim()) ?? text.trim().toUpperCase();
  return key(title) === key(isrc);
}

/**
 * The title a track is shown under (D-250), the one rule for the screen and, since D-262, for the sort of the
 * catalog: the title of the meta without its version tail (`baseTitle`, D-244), else our catalog title, else the
 * title of the reports; `null` = none. A title that is the ISRC of the track itself is no title (D-254).
 */
export function displayTitleOf(track: {
  isrc: string;
  meta?: { baseTitle: string | null } | null;
  catalogTitle: string | null;
  reportTitle: string | null;
}): string | null {
  return [track.meta?.baseTitle, track.catalogTitle, track.reportTitle].find((title) => title != null && !isOwnIsrc(track.isrc, title)) ?? null;
}
