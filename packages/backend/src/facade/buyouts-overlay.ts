import { ConflictError } from '../shared/errors';
import { Decimal } from '../shared/money';
import type { Db } from '../shared/pg-db';
import type { ActiveBuyoutItem, BuyoutsService } from '../modules/buyouts';
import type { OwnersService } from '../modules/owners';
import type { ShareRow, SplitRow, SplitsRepository } from '../modules/splits';

// D-321: the registry of master buyouts laid over the answers of the splits module when they are read. A buyout never
// writes a split version: the split stays as it was signed, and every reader of the overlaid service (the money, the
// reports, the read screens) sees the seller's row with the share it still has. The writes of the facade and the
// edit forms read `splitsRaw` (the same chain without this wrap), so a form never writes an overlaid share as a
// signed one. The chain (`facade/modules.ts`): the repository → `zeroSplitsWrap` (D-303, D-320) → `buyoutsWrap`.
//
// The rule per version `[a, b)` of an ISRC with acting items:
//  - the bound of an item is the first day of the month of its `start_date` (M52; 1970-01-01 = from the start), no end;
//  - the version is cut at every bound strictly inside (a, b): the first piece keeps the id of the version, the later
//    ones get the synthetic id `<id>~<YYYY-MM>` (deterministic); `getSplit` / `sharesOf` know them, a write on one is
//    refused (`409 split_id_synthetic`);
//  - in a piece, for every item whose bound is not after the start of the piece, the seller's rows (every id that
//    resolves to the seller, D-095): the whole share → every row `0`; a part → the seller's total minus the Σ of the
//    points (never below 0), taken off the rows in the order of their ids (tranches add up); the row stays with its
//    document and MC mark, the version keeps its document; the share set free is nobody's row = the label's;
//  - a seller without a row in the piece: nothing.

/** One acting item as the overlay sees it. */
export interface OverlayPosition {
  itemId: string;
  dealId: string;
  isrc: string;
  /** The live id of the seller (merges resolved, D-095). */
  seller: string;
  /** Every artist id that stands for the seller (the live one and those merged into it). */
  sellerIds: ReadonlySet<string>;
  /** Canonical points of the share bought; null = the whole share. */
  boughtPoints: string | null;
  /** The bound: the first day of the month of `start_date`. */
  from: string;
}

const SEP = '~';

/** A piece of a version cut by a buyout bound (`<id>~<YYYY-MM>`, D-321). */
export const isSyntheticSplitId = (id: string): boolean => id.includes(SEP);
/** The id of the version a piece was cut from (the id itself for a version). */
export const baseSplitId = (id: string): string => id.split(SEP)[0] ?? id;
const pieceId = (id: string, from: string): string => `${id}${SEP}${from.slice(0, 7)}`;

export function refuseSyntheticWrite(id: string): void {
  if (isSyntheticSplitId(id))
    throw new ConflictError(
      `The split ${id} is a piece of a version cut by a buyout (D-321): change the version ${baseSplitId(id)} or the buyout`,
      'split_id_synthetic',
    );
}

/** The bound of an item: the first day of the month of its start date (M52). */
export const boundOf = (startDate: string): string => `${startDate.slice(0, 7)}-01`;

/** What the money reads of a document (`owners.documentInfo`, as `calculate()` reads it). */
export interface DocumentInfo {
  status: string;
  kind: string;
}

/**
 * A deal's document confirms its items by the very rule that confirms a split document in the money
 * (`layers/categorise.ts` over `owners.documentInfo`): not of kind `assumption`, and `status === 'approved'`.
 */
export const documentConfirms = (d: DocumentInfo | undefined): boolean => d !== undefined && d.kind !== 'assumption' && d.status === 'approved';

/**
 * The acting items (pure): a live item of a live deal acts when the deal has no document («waiting for the contract»)
 * or its document confirms (`documentConfirms`). The seller is resolved through the pseudonym index (every id merged
 * into the same live one stands for the seller).
 */
export function actingPositions(
  items: readonly ActiveBuyoutItem[],
  documentInfo: (documentId: string) => DocumentInfo | undefined,
  index: ReadonlyMap<string, { id: string }>,
): OverlayPosition[] {
  const idsOf = new Map<string, Set<string>>();
  for (const [k, v] of index) idsOf.set(v.id, (idsOf.get(v.id) ?? new Set()).add(k));
  return items
    .filter((i) => i.documentId === null || documentConfirms(documentInfo(i.documentId)))
    .map((i) => {
      const seller = index.get(i.artistId)?.id ?? i.artistId;
      return {
        itemId: i.itemId,
        dealId: i.dealId,
        isrc: i.isrc,
        seller,
        sellerIds: new Set([seller, i.artistId, ...(idsOf.get(seller) ?? [])]),
        boughtPoints: i.boughtPoints,
        from: boundOf(i.startDate),
      };
    });
}

/** The shares of one piece with the items acting on it (pure; `splitId` = the id of the piece). */
function applyPositions(shares: readonly ShareRow[], acting: readonly OverlayPosition[], splitId: string): ShareRow[] {
  const changed = new Map<string, string>();
  const bySeller = new Map<string, { ids: ReadonlySet<string>; whole: boolean; bought: Decimal }>();
  for (const p of acting) {
    const g = bySeller.get(p.seller) ?? { ids: p.sellerIds, whole: false, bought: new Decimal(0) };
    if (p.boughtPoints === null) g.whole = true;
    else g.bought = g.bought.add(new Decimal(p.boughtPoints));
    bySeller.set(p.seller, g);
  }
  for (const g of bySeller.values()) {
    const rows = shares.filter((s) => g.ids.has(s.artistId)).sort((x, y) => (x.artistId < y.artistId ? -1 : x.artistId > y.artistId ? 1 : 0));
    if (rows.length === 0) continue; // the seller is not in this piece
    if (g.whole) {
      for (const r of rows) changed.set(r.artistId, '0');
      continue;
    }
    let left = g.bought;
    for (const r of rows) {
      const has = new Decimal(r.percent);
      const take = Decimal.min(has, left);
      left = left.sub(take);
      if (!take.isZero()) changed.set(r.artistId, has.sub(take).toFixed());
    }
  }
  return shares.map((s) => {
    const percent = changed.get(s.artistId);
    return percent === undefined && s.splitId === splitId ? s : { ...s, splitId, percent: percent ?? s.percent };
  });
}

/**
 * One version with the items of its ISRC (pure): the pieces cut at the bounds strictly inside the version, each with
 * its shares. A version no item touches comes back as it is.
 */
export function cutVersion(
  split: SplitRow,
  shares: readonly ShareRow[],
  positions: readonly OverlayPosition[],
): { split: SplitRow; shares: ShareRow[] }[] {
  const a = split.validFrom;
  const b = split.validTo;
  const own = positions.filter((p) => p.isrc === split.isrc);
  const cuts = [...new Set(own.map((p) => p.from))].filter((g) => g > a && (b === null || g < b)).sort();
  const starts = [a, ...cuts];
  return starts.map((from, i) => {
    const to = starts[i + 1] ?? b;
    const id = i === 0 ? split.id : pieceId(split.id, from);
    const piece = i === 0 && to === b ? split : { ...split, id, validFrom: from, validTo: to };
    return { split: piece, shares: applyPositions(shares, own.filter((p) => p.from <= from), id) };
  });
}

/** Every version of `splits` with the items (pure): the overlaid versions and their shares. */
export function overlaySplits(
  splits: readonly SplitRow[],
  shares: readonly ShareRow[],
  positions: readonly OverlayPosition[],
): { splits: SplitRow[]; shares: ShareRow[] } {
  const byIsrc = new Map<string, OverlayPosition[]>();
  for (const p of positions) byIsrc.set(p.isrc, [...(byIsrc.get(p.isrc) ?? []), p]);
  const sharesOf = new Map<string, ShareRow[]>();
  for (const s of shares) sharesOf.set(s.splitId, [...(sharesOf.get(s.splitId) ?? []), s]);
  const out = { splits: [] as SplitRow[], shares: [] as ShareRow[] };
  for (const s of splits) {
    for (const piece of cutVersion(s, sharesOf.get(s.id) ?? [], byIsrc.get(s.isrc) ?? [])) {
      out.splits.push(piece.split);
      out.shares.push(...piece.shares);
    }
  }
  return out;
}

/** What one read of the overlay knows: the acting items and the versions of their ISRCs it has seen so far. */
interface OverlayRead {
  byIsrc: Map<string, OverlayPosition[]>;
  /** The versions on the ISRCs with items, by id (read so far). */
  rows: Map<string, SplitRow>;
  /** Ids known to be on an ISRC without items (or unknown): read as they are. */
  plain: Set<string>;
  /** Every version of the ISRCs with items has been read. */
  complete: boolean;
  /** version id → its pieces with their shares (computed when shares are asked for). */
  pieces: Map<string, { split: SplitRow; shares: ShareRow[] }[]>;
}

/** Above this many unknown ids a read takes every version of the bought ISRCs in one query instead of one per id. */
const ONE_BY_ONE = 50;

/**
 * Wraps the reads of the splits module with the acting buyout items (D-321). What it reads (the items, the document
 * infos, the pseudonym index, the versions and shares of the bought ISRCs it was asked about) is kept for the life of
 * one read-only snapshot (`db.readSnapshotKey()`; the service runs every read that makes several repository calls in
 * one snapshot) and read again by every call outside one or inside a write transaction, so an item or an approval
 * committed a moment before is always seen. A read asks only for the versions of the ids / ISRCs it names.
 */
export function buyoutsWrap(db: Db, m: { buyouts: Pick<BuyoutsService, 'activeItems'>; owners: OwnersService }) {
  return (base: SplitsRepository): SplitsRepository => {
    const perSnapshot = new WeakMap<object, Promise<OverlayRead>>();

    async function load(): Promise<OverlayRead> {
      const items = await m.buyouts.activeItems();
      const byIsrc = new Map<string, OverlayPosition[]>();
      if (items.length > 0) {
        const docIds = [...new Set(items.flatMap((i) => (i.documentId ? [i.documentId] : [])))];
        const infos = docIds.length > 0 ? await m.owners.documentInfo(docIds) : new Map<string, DocumentInfo>();
        const index = await m.owners.artistIndex();
        for (const p of actingPositions(items, (id) => infos.get(id), index)) byIsrc.set(p.isrc, [...(byIsrc.get(p.isrc) ?? []), p]);
      }
      return { byIsrc, rows: new Map(), plain: new Set(), complete: false, pieces: new Map() };
    }

    const read = (): Promise<OverlayRead> => {
      const key = db.readSnapshotKey();
      if (!key) return load();
      const hit = perSnapshot.get(key);
      if (hit) return hit;
      const fresh = load();
      perSnapshot.set(key, fresh);
      return fresh;
    };

    /** Remembers the versions a read saw (those on a bought ISRC). */
    const note = (o: OverlayRead, rows: readonly SplitRow[]) => {
      for (const r of rows) {
        if (o.byIsrc.has(r.isrc)) o.rows.set(r.id, r);
        else o.plain.add(r.id);
      }
    };

    /** Makes sure the versions of these ids are known (one per id, or every version of the bought ISRCs at once). */
    async function know(o: OverlayRead, ids: readonly string[]) {
      if (o.complete) return;
      const missing = [...new Set(ids)].filter((id) => !o.rows.has(id) && !o.plain.has(id));
      if (missing.length === 0) return;
      if (missing.length <= ONE_BY_ONE) {
        for (const id of missing) {
          const r = await base.getSplit(id);
          if (r) note(o, [r]);
          else o.plain.add(id);
        }
        return;
      }
      note(o, await base.allSplits([...o.byIsrc.keys()]));
      o.complete = true;
    }

    /** The pieces of these versions (all on bought ISRCs), their shares read once. */
    async function piecesOf(o: OverlayRead, ids: readonly string[], shares?: readonly ShareRow[]) {
      const todo = [...new Set(ids)].filter((id) => o.rows.has(id) && !o.pieces.has(id));
      if (todo.length === 0) return;
      const own = shares ?? (await base.sharesOf(todo));
      const byId = new Map<string, ShareRow[]>();
      for (const s of own) byId.set(s.splitId, [...(byId.get(s.splitId) ?? []), s]);
      for (const id of todo) {
        const r = o.rows.get(id) as SplitRow;
        o.pieces.set(id, cutVersion(r, byId.get(id) ?? [], o.byIsrc.get(r.isrc) ?? []));
      }
    }

    const cut = (rows: SplitRow[], o: OverlayRead): SplitRow[] => {
      if (o.byIsrc.size === 0) return rows;
      note(o, rows);
      return rows.flatMap((r) => {
        const ps = o.byIsrc.get(r.isrc);
        return ps ? cutVersion(r, [], ps).map((p) => p.split) : [r];
      });
    };

    return {
      ...base,
      getSplit: async (id) => {
        const o = await read();
        if (o.byIsrc.size === 0) return isSyntheticSplitId(id) ? undefined : base.getSplit(id);
        const row = await base.getSplit(baseSplitId(id));
        if (!row) return undefined;
        return cut([row], o).find((p) => p.id === id);
      },
      splitsOfIsrc: async (isrc) => cut(await base.splitsOfIsrc(isrc), await read()),
      allSplits: async (isrcs) => {
        const o = await read();
        const out = cut(await base.allSplits(isrcs), o);
        if (!isrcs) o.complete = true;
        return out;
      },
      sharesOf: async (ids) => {
        const o = await read();
        if (o.byIsrc.size === 0) return base.sharesOf(ids.filter((id) => !isSyntheticSplitId(id)));
        const versions = [...new Set(ids.map(baseSplitId))];
        await know(o, versions);
        await piecesOf(o, versions);
        const plain = ids.filter((id) => !isSyntheticSplitId(id) && !o.rows.has(id));
        const out = plain.length > 0 ? await base.sharesOf(plain) : [];
        for (const id of ids) {
          const pieces = o.pieces.get(baseSplitId(id));
          if (pieces) out.push(...(pieces.find((p) => p.split.id === id)?.shares ?? []));
        }
        return out;
      },
      allShares: async () => {
        const o = await read();
        const all = await base.allShares();
        if (o.byIsrc.size === 0) return all;
        if (!o.complete) {
          note(o, await base.allSplits([...o.byIsrc.keys()]));
          o.complete = true;
        }
        await piecesOf(o, [...o.rows.keys()], all.filter((s) => o.rows.has(s.splitId)));
        return [...all.filter((s) => !o.rows.has(s.splitId)), ...[...o.rows.keys()].flatMap((id) => (o.pieces.get(id) ?? []).flatMap((p) => p.shares))];
      },
      splitIdsOfArtist: async (artistId) => {
        const o = await read();
        const ids = await base.splitIdsOfArtist(artistId);
        if (o.byIsrc.size === 0) return ids;
        await know(o, ids);
        // a row stays in every piece of its version (a bought one with 0)
        return ids.flatMap((id) => {
          const r = o.rows.get(id);
          return r ? cut([r], o).map((p) => p.id) : [id];
        });
      },
      insertShares: async (rows) => {
        for (const r of rows) refuseSyntheticWrite(r.splitId);
        return base.insertShares(rows);
      },
      setValidTo: async (id, validTo) => {
        refuseSyntheticWrite(id);
        return base.setValidTo(id, validTo);
      },
      setDocument: async (id, documentId) => {
        refuseSyntheticWrite(id);
        return base.setDocument(id, documentId);
      },
    };
  };
}
