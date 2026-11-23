/**
 * The pseudonym a song of publishing v2 lands on (D-280), pure. The owner is the operator's decision (the link of the
 * song, else of its songwriter); the pseudonym is read from the song's confirmed ISRCs (D-184): the pseudonyms of that
 * owner on the split rows and participations of those ISRCs, any period. The shares of the splits decide nothing, and
 * the pseudonyms of other owners are ignored: the split only says which of the owner's own pseudonyms the song is.
 * - exactly one pseudonym of the owner → `artist`: the money lands on that pseudonym's position;
 * - none (no confirmed ISRC, or no pseudonym of the owner on them) → `none`: the owner's own position, as before;
 * - several → `several`: the owner's own position, nothing is guessed.
 */
export type SongArtistState =
  | { kind: 'artist'; artistId: string }
  | { kind: 'none' }
  | { kind: 'several'; artistIds: string[] };

export function songArtistOf(
  isrcs: readonly string[],
  ownerId: string,
  pseudonymsOfIsrc: (isrc: string) => readonly string[],
  artist: (id: string) => { id: string; ownerId: string | null } | undefined,
  resolveOwner: (id: string) => string,
): SongArtistState {
  const found = new Set<string>();
  for (const isrc of isrcs)
    for (const raw of pseudonymsOfIsrc(isrc)) {
      const a = artist(raw);
      if (!a || a.ownerId === null || resolveOwner(a.ownerId) !== ownerId) continue;
      found.add(a.id); // the surviving id of a merged pseudonym
    }
  if (found.size === 0) return { kind: 'none' };
  if (found.size === 1) return { kind: 'artist', artistId: [...found][0] as string };
  return { kind: 'several', artistIds: [...found].sort() };
}
