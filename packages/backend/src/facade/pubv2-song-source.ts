import { Decimal } from '../shared/money';

/**
 * Where the shares of a song of publishing v2 come from at a report date (D-313), pure. One rule for the calculation
 * (`publishing-source.ts`), the preview of a file and the screens. The first that applies:
 * - `buyout`: a song split in force without rows: the whole song is the label's;
 * - `manual`: a song split in force with rows (D-287): the pseudonyms and their shares as the operator set them;
 * - `owner`: the song has an owner of its own (D-279);
 * - `track`: the rights-holder is a registrar and the song has exactly one ISRC whose master split at the date has
 *   rows that are not MC rows: the pseudonyms of the master split share the line in proportion to their master
 *   percents (the label's part of the master split takes no part); the part of an MC row goes to nobody and stays the
 *   label's (D-348; `total` = the percent of the line the rows cover, 100 without an MC row);
 * - `label`: the rights-holder is a registrar and nothing above applies: the song is the label's;
 * - `author`: the songwriter's own link (D-183), or none (the line waits).
 */
export type SongSource =
  | { kind: 'buyout'; versionId: string }
  | { kind: 'manual'; versionId: string; rows: SourceRow[] }
  | { kind: 'owner' }
  | { kind: 'track'; isrc: string; splitId: string; rows: SourceRow[]; total: Decimal }
  | { kind: 'label' }
  | { kind: 'author' };

/** A pseudonym and its share of the song in percent. */
export interface SourceRow {
  artistId: string;
  share: Decimal;
}

export interface MasterSplitAt {
  splitId: string;
  shares: readonly { artistId: string; percent: Decimal | string; isMc?: boolean }[];
}

const largestFirst = (a: SourceRow, b: SourceRow) => b.share.cmp(a.share) || a.artistId.localeCompare(b.artistId);

/** The rows by the surviving pseudonym (a merge joins two rows), the largest share first, zero shares left out. */
function joined(rows: readonly { artistId: string; share: Decimal }[], survivor: (artistId: string) => string): SourceRow[] {
  const shares = new Map<string, Decimal>();
  for (const r of rows) {
    const id = survivor(r.artistId);
    shares.set(id, (shares.get(id) ?? new Decimal(0)).add(r.share));
  }
  return [...shares].map(([artistId, share]) => ({ artistId, share })).filter((r) => r.share.gt(0)).sort(largestFirst);
}

export function songSourceOf(input: {
  /** The song split in force at the report date, if any. */
  version: { id: string; rows: readonly { artistId: string; share: string }[] } | undefined;
  /** The song has an owner of its own (D-279). */
  hasOwnOwner: boolean;
  /** The rights-holder of the line is a registrar. */
  registrar: boolean;
  /** The ISRCs of the song (D-184); the track decides only when there is exactly one. */
  isrcs: readonly string[];
  /** The master split of an ISRC in force at the report date. */
  masterAt: (isrc: string) => MasterSplitAt | undefined;
  survivor: (artistId: string) => string;
}): SongSource {
  const { version } = input;
  if (version) {
    const rows = joined(version.rows.map((r) => ({ artistId: r.artistId, share: new Decimal(r.share) })), input.survivor);
    return rows.length === 0 ? { kind: 'buyout', versionId: version.id } : { kind: 'manual', versionId: version.id, rows };
  }
  if (input.hasOwnOwner) return { kind: 'owner' };
  if (!input.registrar) return { kind: 'author' };
  const rest: SongSource = { kind: 'label' };
  const [isrc] = input.isrcs;
  const master = isrc !== undefined && input.isrcs.length === 1 ? input.masterAt(isrc) : undefined;
  if (isrc === undefined || !master) return rest;
  const share = (mc: boolean) => joined(master.shares.filter((s) => Boolean(s.isMc) === mc).map((s) => ({ artistId: s.artistId, share: new Decimal(s.percent) })), input.survivor);
  const artists = share(false);
  const sum = (rows: SourceRow[]) => rows.reduce((a, r) => a.add(r.share), new Decimal(0));
  const mcTotal = sum(share(true));
  const all = sum(artists).add(mcTotal);
  if (artists.length === 0 || sum(artists).isZero()) return rest;
  // each share is its part of the sum of every pseudonym of the track, in percent of the line; an MC row's part is nobody's
  const rows = artists.map((r) => ({ artistId: r.artistId, share: r.share.mul(100).div(all) })).sort(largestFirst);
  return { kind: 'track', isrc, splitId: master.splitId, rows, total: mcTotal.isZero() ? new Decimal(100) : sum(artists).mul(100).div(all) };
}
