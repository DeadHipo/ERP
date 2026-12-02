import { readFileSync, statSync } from 'node:fs';
import { ConflictError } from '../shared/errors';
import { normalizeIsrc } from '../shared/identifiers';
import { Decimal } from '../shared/money';
import type { LinksService } from '../modules/links';
import type { OwnersService } from '../modules/owners';
import type { ShareRow, SplitRow, SplitsRepository } from '../modules/splits';

// D-303 (development): the splits of the ISRCs of a zero-erp download read from the download, not from the splits
// module. `ZERO_SPLITS_FILE` = the jsonl of `scripts/zero-sync/fetch-history.ts`. Every reader of splits (the screens,
// the artist page, the money) then sees the percents of zero-erp, the people through `links.zero_participant`
// (D-302). An ISRC outside the download keeps the splits of the module; participations are always the module's.
// The splits of a zero ISRC are read-only here (`409 splits_from_zero`).
// D-320 (development): `ZERO_BUYOUTS_FILE` = a csv `isrc;artist_id;…` (`scripts/zero-sync/buyouts-from-rp.ts`, the
// buyout list of the report processor): the row of that pseudonym on that ISRC is left out of every version of
// zero-erp (the whole share, every month; its share is the label's), as the report processor withholds it.

/** The title of the one approved document the versions of zero-erp carry («документы не нужны»). */
export const ZERO_SPLITS_DOCUMENT_TITLE = 'Сплиты из zero-erp';

export interface ZeroTrackLine {
  isrc: string | null;
  splits: {
    id: string;
    version: number;
    status: string;
    effectiveFrom: string;
    effectiveTo: string | null;
    createdAt: string;
    participants: { participantId: string | null; sharePercent: string; isLabelShare: boolean }[];
  }[];
}

export interface ZeroConvertDeps {
  /** The pseudonym of a participant of zero-erp (resolved through a merge), or undefined. */
  artistOf: (zeroParticipantId: string) => string | undefined;
  isMc: (artistId: string) => boolean;
  /**
   * The pseudonym has a participation of the module on this ISRC in force during the version `[from, to)` (one or the
   * other, D-126; D-319: a closed participation no longer hides the row of a later version).
   */
  hasParticipation: (isrc: string, artistId: string, from: string, to: string | null) => boolean;
  /** D-320: the pseudonym's share of this ISRC is bought out (every version). */
  boughtOut?: (isrc: string, artistId: string) => boolean;
  documentId: string | null;
}

export interface ZeroSplitStats {
  tracks: number;
  versions: number;
  /** Versions dropped because a later one starts in the same month. */
  sameMonth: number;
  rows: number;
  unmappedRows: number;
  participationRows: number;
  /** D-320: rows left out as bought out. */
  boughtOutRows: number;
}

const monthOf = (iso: string): string => (iso < '1970-02' ? '1970-01-01' : `${iso.slice(0, 7)}-01`);

/**
 * The versions of zero-erp as split rows of the module (pure). A version starts on the first day of its month (the
 * epoch = always); of two in one month the later one wins; a version holds until the next one starts, the last one
 * until its own end. A row: a participant that is not the label share, with a share above 0, translated to its
 * pseudonym; a participant without one, or with a participation of the module on the ISRC, is left out (its share is
 * the label's) and counted.
 */
export function zeroSplitRows(lines: readonly ZeroTrackLine[], deps: ZeroConvertDeps) {
  const splits: SplitRow[] = [];
  const shares: ShareRow[] = [];
  const stats: ZeroSplitStats = { tracks: 0, versions: 0, sameMonth: 0, rows: 0, unmappedRows: 0, participationRows: 0, boughtOutRows: 0 };
  for (const line of lines) {
    if (!line.isrc) continue;
    const isrc = normalizeIsrc(line.isrc);
    const live = line.splits
      .filter((v) => v.status === 'current' || v.status === 'superseded')
      .sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom) || a.version - b.version);
    const byMonth = new Map<string, (typeof live)[number]>();
    for (const v of live) {
      if (byMonth.has(monthOf(v.effectiveFrom))) stats.sameMonth++;
      byMonth.set(monthOf(v.effectiveFrom), v);
    }
    const versions = [...byMonth].sort((a, b) => a[0].localeCompare(b[0]));
    if (versions.length === 0) continue;
    stats.tracks++;
    versions.forEach(([from, v], i) => {
      const next = versions[i + 1]?.[0] ?? null;
      const ownEnd = v.effectiveTo ? monthOf(v.effectiveTo) : null;
      const validTo = next ?? (ownEnd && ownEnd > from ? ownEnd : null);
      const id = `zero:${v.id}`;
      splits.push({ id, isrc, validFrom: from, validTo, documentId: deps.documentId, origin: 'zero', note: `zero-erp v${v.version}`, createdAt: v.createdAt });
      stats.versions++;
      const sum = new Map<string, Decimal>();
      for (const p of v.participants) {
        if (p.isLabelShare || !p.participantId) continue;
        const share = new Decimal(p.sharePercent);
        if (share.isZero()) continue;
        const artistId = deps.artistOf(p.participantId);
        if (!artistId) {
          stats.unmappedRows++;
          continue;
        }
        if (deps.boughtOut?.(isrc, artistId)) {
          stats.boughtOutRows++;
          continue;
        }
        if (deps.hasParticipation(isrc, artistId, from, validTo)) {
          stats.participationRows++;
          continue;
        }
        sum.set(artistId, (sum.get(artistId) ?? new Decimal(0)).add(share));
      }
      for (const [artistId, percent] of sum) {
        shares.push({ splitId: id, artistId, percent: percent.toFixed(), documentId: null, isMc: deps.isMc(artistId) });
        stats.rows++;
      }
    });
  }
  return { splits, shares, stats };
}

interface ZeroData {
  isrcs: Set<string>;
  splits: SplitRow[];
  byId: Map<string, SplitRow>;
  byIsrc: Map<string, SplitRow[]>;
  shares: Map<string, ShareRow[]>;
  /** The module's own splits of the ISRCs of the download: hidden. */
  hidden: Set<string>;
  stats: ZeroSplitStats;
}

const cache = new Map<string, { mtimeMs: number; data: Promise<ZeroData> }>();

/** D-320: the pairs `isrc|artist_id` of a buyout csv (header `isrc;artist_id;…`, `;`-separated). */
export function readBuyoutPairs(text: string): { isrc: string; artistId: string }[] {
  const [head, ...lines] = text.replace(/^\uFEFF/, '').split(/\r?\n/).filter((l) => l.trim());
  const cols = (head ?? '').split(';').map((c) => c.trim());
  const i = cols.indexOf('isrc');
  const a = cols.indexOf('artist_id');
  if (i < 0 || a < 0) throw new Error('the buyout file needs the columns isrc;artist_id');
  return lines.map((l) => l.split(';')).map((c) => ({ isrc: normalizeIsrc(c[i] ?? ''), artistId: (c[a] ?? '').trim() })).filter((p) => p.isrc && p.artistId);
}

async function load(file: string, buyoutsFile: string | undefined, base: SplitsRepository, m: { links: LinksService; owners: OwnersService }): Promise<ZeroData> {
  const lines = readFileSync(file, 'utf8')
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l) as ZeroTrackLine);
  const [map, index, allShares, parts, docs] = await Promise.all([
    m.links.zeroParticipants(),
    m.owners.artistIndex(),
    base.allShares(),
    base.allParticipations(),
    m.owners.listDocuments({ status: 'approved', kind: 'label_decision', q: ZERO_SPLITS_DOCUMENT_TITLE }),
  ]);
  const resolve = (id: string) => index.get(id)?.id ?? id;
  const artist = new Map(map.map((r) => [r.zeroParticipantId, resolve(r.artistId)]));
  const mc = new Set(allShares.filter((s) => s.isMc).map((s) => resolve(s.artistId)));
  const part = new Map<string, { validFrom: string; validTo: string | null }[]>();
  for (const p of parts) {
    const k = `${p.isrc}|${resolve(p.artistId)}`;
    part.set(k, [...(part.get(k) ?? []), { validFrom: p.validFrom, validTo: p.validTo }]);
  }
  const bought = new Set(buyoutsFile ? readBuyoutPairs(readFileSync(buyoutsFile, 'utf8')).map((p) => `${p.isrc}|${resolve(p.artistId)}`) : []);
  const doc = docs.find((d) => d.title === ZERO_SPLITS_DOCUMENT_TITLE) ?? null;
  if (!doc) console.warn(`[zero-splits] no approved label_decision «${ZERO_SPLITS_DOCUMENT_TITLE}»: the rows of zero-erp wait as split_unconfirmed`);
  const { splits, shares, stats } = zeroSplitRows(lines, {
    artistOf: (id) => artist.get(id),
    isMc: (id) => mc.has(id),
    boughtOut: (isrc, id) => bought.has(`${isrc}|${id}`),
    hasParticipation: (isrc, id, from, to) =>
      (part.get(`${isrc}|${id}`) ?? []).some((p) => (to === null || p.validFrom < to) && (p.validTo === null || p.validTo > from)),
    documentId: doc?.id ?? null,
  });
  const isrcs = new Set(splits.map((s) => s.isrc));
  const byIsrc = new Map<string, SplitRow[]>();
  for (const s of splits) byIsrc.set(s.isrc, [...(byIsrc.get(s.isrc) ?? []), s]);
  const byShare = new Map<string, ShareRow[]>();
  for (const sh of shares) byShare.set(sh.splitId, [...(byShare.get(sh.splitId) ?? []), sh]);
  const hidden = new Set((await base.allSplits([...isrcs])).map((s) => s.id));
  console.log(`[zero-splits] ${file}${buyoutsFile ? ` + ${buyoutsFile} (${bought.size} buyout pairs)` : ''}: ${JSON.stringify(stats)}, ${hidden.size} module splits hidden`);
  return { isrcs, splits, byId: new Map(splits.map((s) => [s.id, s])), byIsrc, shares: byShare, hidden, stats };
}

/** Wraps the reads of the splits module with the download (one load per organization and file version). */
export function zeroSplitsWrap(file: string, orgId: string, m: { links: LinksService; owners: OwnersService }, buyoutsFile?: string) {
  return (base: SplitsRepository): SplitsRepository => {
    const data = (): Promise<ZeroData> => {
      const mtimeMs = statSync(file).mtimeMs + (buyoutsFile ? statSync(buyoutsFile).mtimeMs : 0);
      const key = `${orgId}|${file}|${buyoutsFile ?? ''}`;
      const hit = cache.get(key);
      if (hit && hit.mtimeMs === mtimeMs) return hit.data;
      const fresh = { mtimeMs, data: load(file, buyoutsFile, base, m) };
      fresh.data.catch(() => cache.delete(key));
      cache.set(key, fresh);
      return fresh.data;
    };
    const refuse = () => {
      throw new ConflictError('The splits of this ISRC come from zero-erp; change them there', 'splits_from_zero');
    };
    const byOrder = (a: SplitRow, b: SplitRow) => a.isrc.localeCompare(b.isrc) || a.validFrom.localeCompare(b.validFrom);
    return {
      ...base,
      getSplit: async (id) => {
        const z = await data();
        if (z.byId.has(id)) return z.byId.get(id);
        const row = await base.getSplit(id);
        return row && z.isrcs.has(row.isrc) ? undefined : row;
      },
      splitsOfIsrc: async (isrc) => {
        const z = await data();
        return z.isrcs.has(isrc) ? [...(z.byIsrc.get(isrc) ?? [])] : base.splitsOfIsrc(isrc);
      },
      allSplits: async (isrcs) => {
        const z = await data();
        const own = (await base.allSplits(isrcs)).filter((s) => !z.isrcs.has(s.isrc));
        const want = isrcs ? new Set(isrcs) : null;
        const theirs = want ? z.splits.filter((s) => want.has(s.isrc)) : z.splits;
        return [...own, ...theirs].sort(byOrder);
      },
      sharesOf: async (ids) => {
        const z = await data();
        const own = ids.filter((id) => !z.byId.has(id) && !z.hidden.has(id));
        return [...(own.length > 0 ? await base.sharesOf(own) : []), ...ids.flatMap((id) => z.shares.get(id) ?? [])];
      },
      allShares: async () => {
        const z = await data();
        return [...(await base.allShares()).filter((s) => !z.hidden.has(s.splitId)), ...[...z.shares.values()].flat()];
      },
      splitIdsOfArtist: async (artistId) => {
        const z = await data();
        const own = (await base.splitIdsOfArtist(artistId)).filter((id) => !z.hidden.has(id));
        const theirs = [...z.shares.values()].flat().filter((s) => s.artistId === artistId).map((s) => s.splitId);
        return [...own, ...theirs];
      },
      insertSplit: async (row) => {
        if ((await data()).isrcs.has(row.isrc)) refuse();
        return base.insertSplit(row);
      },
      insertShares: async (rows) => {
        const z = await data();
        if (rows.some((r) => z.byId.has(r.splitId) || z.hidden.has(r.splitId))) refuse();
        return base.insertShares(rows);
      },
      setValidTo: async (id, validTo) => {
        const z = await data();
        if (z.byId.has(id) || z.hidden.has(id)) refuse();
        return base.setValidTo(id, validTo);
      },
      setDocument: async (id, documentId) => {
        const z = await data();
        if (z.byId.has(id) || z.hidden.has(id)) refuse();
        return base.setDocument(id, documentId);
      },
    };
  };
}
