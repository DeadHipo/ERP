import { Decimal } from '../shared/money';
import { q, sumOf } from './layers/exact';

/**
 * Where the shares of a song of publishing v2 come from at a report date (D-313), pure. One rule for the calculation
 * (`publishing-source.ts`), the preview of a file and the screens. The first that applies:
 * - `buyout`: a song split in force without rows: the whole song is the label's;
 * - `manual`: a song split in force with rows (D-287): the pseudonyms and their shares as the operator set them;
 * - `owner`: the song has an owner of its own (D-279);
 * - `track`: the rights-holder is a registrar and the song has exactly one ISRC whose master split at the date gives
 *   some artist a part of the line (the rule of 17.12.2026, `docs/идеи/паблишинг_деление_строк/SPEC.md` §3; it
 *   replaces the proportional stretch of D-313, the MC part of D-348 and answer 7 of D-326): every row that is not an
 *   MC row gets its own master percent **of the whole line** plus its part of the MC rows' percents in proportion to
 *   the artists' percents; a seller with an acting buyout of the registry on the ISRC at the date gets nothing (its
 *   whole share, with its part of the MC rows, is the label's; `boughtPoints` is not read); `label` = 100 − Σ shares
 *   (the label's part of the master split and what was bought). No stretching: participations are not read;
 *   D-387: a registrar's song with exactly one ISRC is always `track`, even when nobody receives (no split of the
 *   track at the date, the split has no artist row that receives — only MC or zero rows —, or every artist is bought
 *   out by the registry): `rows: []`, `label` 100 and the reason in `empty`; the money is the label's whole line;
 * - `label`: the rights-holder is a registrar and the song has no ISRC or several: the song is the label's;
 * - `author`: the songwriter's own link (D-183), or none (the line waits).
 */
export type SongSource =
  | { kind: 'buyout'; versionId: string }
  | { kind: 'manual'; versionId: string; rows: SourceRow[] }
  | { kind: 'owner' }
  /**
   * `rows[].share` = the percent of the whole line (12 decimals); `label` = 100 − Σ shares, the label's part. `empty`
   * (D-387) = why nobody receives (`rows` empty, `label` 100), null when some row receives; `splitId` null = no split.
   */
  | { kind: 'track'; isrc: string; splitId: string | null; rows: SourceRow[]; label: Decimal; empty: TrackEmpty | null }
  | { kind: 'label' }
  | { kind: 'author' };

/**
 * D-387: why a track gives nobody anything: `no_split` = the track has no master split at the date; `no_artists` = the
 * split has no artist row that receives (only MC or zero rows); `all_bought` = every artist is bought out by the registry.
 */
export type TrackEmpty = 'no_split' | 'no_artists' | 'all_bought';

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
  /**
   * The seller (any id, merges resolved by the caller through `survivor`) has an acting buyout of the registry on the
   * ISRC at the report date (`buyoutIndex` of `layers/buyout.ts`, through `boughtAtOf`): its whole share is the label's.
   */
  boughtAt: (isrc: string, artistId: string) => boolean;
}): SongSource {
  const { version } = input;
  if (version) {
    const rows = joined(version.rows.map((r) => ({ artistId: r.artistId, share: new Decimal(r.share) })), input.survivor);
    return rows.length === 0 ? { kind: 'buyout', versionId: version.id } : { kind: 'manual', versionId: version.id, rows };
  }
  if (input.hasOwnOwner) return { kind: 'owner' };
  if (!input.registrar) return { kind: 'author' };
  // a registrar's song follows a track only with exactly one ISRC; none or several: the label's
  const [isrc] = input.isrcs;
  if (isrc === undefined || input.isrcs.length !== 1) return { kind: 'label' };
  // D-387: bound to a track and nobody receives: still the track, the whole line the label's, with the reason
  const nobody = (splitId: string | null, empty: TrackEmpty): SongSource => ({ kind: 'track', isrc, splitId, rows: [], label: new Decimal(100), empty });
  const master = input.masterAt(isrc);
  if (!master) return nobody(null, 'no_split');
  const parts = (mc: boolean) =>
    joined(master.shares.filter((s) => Boolean(s.isMc) === mc).map((s) => ({ artistId: s.artistId, share: new Decimal(s.percent) })), input.survivor);
  const sum = (rows: readonly SourceRow[]) => rows.reduce((a, r) => a.add(r.share), new Decimal(0));
  const artists = parts(false);
  const S = sum(artists);
  if (artists.length === 0 || !S.gt(0)) return nobody(master.splitId, 'no_artists');
  const M = sum(parts(true));
  // gross_i = p_i + M × p_i / S: each MC part quantised to 12 decimals right after its multiplication, the residue
  // (M − Σ parts, by subtraction) to the largest row (`artists` is largest first), so Σ MC parts = M exactly; shared over
  // every artist first, then a bought seller's gross (with its MC part) is dropped: the label's
  const mcParts = artists.map((r) => q(M.mul(r.share).div(S)));
  mcParts[0] = (mcParts[0] as Decimal).add(M.sub(sumOf(mcParts)));
  const gross = artists.map((r, i) => ({ artistId: r.artistId, share: r.share.add(mcParts[i] as Decimal) }));
  const kept = gross.filter((r) => !input.boughtAt(isrc, r.artistId));
  const rows = kept.filter((r) => r.share.gt(0)).sort(largestFirst);
  if (rows.length === 0) return nobody(master.splitId, kept.length < gross.length ? 'all_bought' : 'no_artists');
  return { kind: 'track', isrc, splitId: master.splitId, rows, label: new Decimal(100).sub(sum(rows)), empty: null };
}

/**
 * The sellers bought on an ISRC at a date as `songSourceOf` reads them: the acting items of `buyoutsAt`
 * (`buyoutIndex` of `layers/buyout.ts`), the seller and the asked pseudonym resolved through `survivor`.
 */
export function boughtAtOf(
  buyoutsAt: (isrc: string, date: string) => readonly { artistId: string }[],
  date: string,
  survivor: (artistId: string) => string,
): (isrc: string, artistId: string) => boolean {
  return (isrc, artistId) => {
    const id = survivor(artistId);
    return buyoutsAt(isrc, date).some((b) => survivor(b.artistId) === id);
  };
}
