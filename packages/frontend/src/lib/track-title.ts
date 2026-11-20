import type { TrackView } from '@erp/shared/api-responses';
import { displayTitleOf, isOwnIsrc } from '@erp/shared/track-title';

/**
 * The title a track is shown under (D-250): the rule `displayTitleOf` of `@erp/shared/track-title` (shared since
 * D-262, the catalog sorts by it): the meta title without its version tail, else our catalog title, else the title of
 * the reports; `null` = none (the caller shows the ISRC once, D-243); a title that is the ISRC itself is no title (D-254).
 */
export function displayTitle(track: TrackView | null | undefined): string | null {
  return track ? displayTitleOf(track) : null;
}

export { isOwnIsrc };

/**
 * The title `TrackName` shows while it has no track (D-256): the `fallbackTitle` of the row (only P5 passes one)
 * as it is; an empty one and one that is the ISRC of the row itself are no title (`null`: the ISRC is shown once).
 */
export function fallbackTitleOf(isrc: string, fallbackTitle: string | null | undefined): string | null {
  return fallbackTitle && !isOwnIsrc(isrc, fallbackTitle) ? fallbackTitle : null;
}

/**
 * The text a grid sorts and filters a track column by (D-254): «title · version · ISRC», the parts the cell shows
 * (`TrackName`); only the ISRC until the track arrives and for a track without a title.
 */
export function trackText(isrc: string, track: TrackView | null | undefined): string {
  return [displayTitle(track), track?.meta?.version, isrc].filter(Boolean).join(' · ');
}
