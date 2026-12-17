// The rows a track gives a song (P32, the source «Трек»): each row's share is the percent of the whole B17 line the
// pseudonym receives; the label's part of the line comes from the API (`labelShare` / `trackLabelShare`, computed from
// the exact shares on the server: the screen computes nothing, R1).

/** The rows of a track as one text: `A 50 % + B 20 %, лейблу 30 %` (no label part when the API gives none or 0). */
export function trackRowsText(
  rows: readonly { pseudonym: string; share: string }[],
  labelShare: string | null,
  labelPart: (share: string) => string,
): string {
  const text = rows.map((r) => `${r.pseudonym} ${r.share} %`).join(' + ');
  return labelShare === null || labelShare === '0' ? text : `${text}, ${labelPart(labelShare)}`;
}

/** D-387: why a track gives nobody anything, as the API names it (`empty` / `trackEmpty`). */
export type TrackEmpty = 'no_split' | 'no_artists' | 'all_bought';

/**
 * What a track gives a song as one text: the rows with the label's part, or, when nobody receives, the sentence of the
 * reason the API gives (`nothing` when it gives none). A lookup only: the reason is decided on the server.
 */
export function trackGivesText(
  track: { rows: readonly { pseudonym: string; share: string }[]; labelShare: string | null; empty: TrackEmpty | null },
  words: { labelPart: (share: string) => string; empty: Record<TrackEmpty, string>; nothing: string },
): string {
  if (track.rows.length > 0) return trackRowsText(track.rows, track.labelShare, words.labelPart);
  return track.empty ? words.empty[track.empty] : words.nothing;
}
