import { Decimal, ZERO } from '../../shared/money';
import type { IsoDate } from '../../shared/dates';
import { canonical, reportDate } from './allocation';
import { distributeCapped, q, sumOf } from './exact';
import type { Allocation, BuyoutAt, Layer } from './types';

// The buyout of the master as a layer (section C of docs/идеи/выкупы/SPEC.md, the owner's task of 2026-12-03): the
// split is read as signed at every step and the buyout acts last, after the carves. Who is bought, from when and how
// much is the registry `buyouts` (D-321); `calculate()` reads it in its one snapshot and hands the layer the pure
// `ctx.buyoutsAt(isrc, date)` built here by `buyoutIndex`. The share-level rule (`boughtOfShare`) is the one the screens
// show (the marks of the split reads of the registry API) and the advertising applies (`facade/ads.ts`).

/** One item of the registry as the money reads it (the live items of live deals, read by `calculate()`). */
export interface BuyoutRegistryItem {
  itemId: string;
  dealId: string;
  isrc: string;
  artistId: string;
  /** Canonical points bought; null = the whole share. */
  boughtPoints: string | null;
  startDate: IsoDate;
  documentId: string | null;
}

/** What the money reads of a document (`owners.documentInfo`). */
export interface BuyoutDocumentInfo {
  status: string;
  kind: string;
}

/** The bound of an item: the first day of the month of its start date (M52; 1970-01-01 = from the start), no end. */
export const buyoutBound = (startDate: string): IsoDate => `${startDate.slice(0, 7)}-01`;

/**
 * A deal's document confirms its items by the very rule that confirms a split document in the money
 * (`categorise.ts` over `owners.documentInfo`): not of kind `assumption`, and `status === 'approved'`.
 */
export const buyoutDocumentConfirms = (d: BuyoutDocumentInfo | undefined): boolean =>
  d !== undefined && d.kind !== 'assumption' && d.status === 'approved';

/**
 * The acting items by ISRC (pure): an item acts when its deal has no document («waiting for the contract») or its
 * document confirms; at a date it acts from its bound on. The seller stays as stored: the layer resolves merges.
 */
export function buyoutIndex(
  items: readonly BuyoutRegistryItem[],
  documentInfo: (documentId: string) => BuyoutDocumentInfo | undefined,
): (isrc: string, date: IsoDate) => readonly BuyoutAt[] {
  const byIsrc = new Map<string, { bound: IsoDate; at: BuyoutAt }[]>();
  for (const i of items) {
    if (i.documentId !== null && !buyoutDocumentConfirms(documentInfo(i.documentId))) continue;
    const list = byIsrc.get(i.isrc) ?? [];
    list.push({
      bound: buyoutBound(i.startDate),
      at: { itemId: i.itemId, dealId: i.dealId, artistId: i.artistId, boughtPoints: i.boughtPoints === null ? null : new Decimal(i.boughtPoints) },
    });
    byIsrc.set(i.isrc, list);
  }
  const none: readonly BuyoutAt[] = [];
  return (isrc, date) => {
    const list = byIsrc.get(isrc);
    return list ? list.filter((x) => x.bound <= date).map((x) => x.at) : none;
  };
}

/**
 * The share-level rule (one for the layer, the screens and the advertising): of the seller's signed share `signed`
 * (Σ of the seller's rows in the split in force, every id merged into the seller), the items bought: a whole item → the
 * whole share; parts add up (tranches) and never exceed the share. 0 when the seller has no share.
 */
export function boughtOfShare(signed: Decimal, items: readonly { boughtPoints: Decimal | null }[]): Decimal {
  if (!signed.gt(0) || items.length === 0) return ZERO;
  if (items.some((i) => i.boughtPoints === null)) return signed;
  return Decimal.min(signed, sumOf(items.map((i) => i.boughtPoints as Decimal)));
}

/** The effective share of the seller for display (the signed share minus what is bought, never below 0). */
export const effectiveShare = (signed: Decimal, items: readonly { boughtPoints: Decimal | null }[]): Decimal =>
  signed.sub(boughtOfShare(signed, items));

/**
 * The part of `amount` the buyout takes: all of it when the whole share is bought, else `amount × bought / signed`
 * quantised to 12 decimals once (10 §3 "Exactness"); 0 when nothing is bought.
 */
export function takeBought(amount: Decimal, signed: Decimal, bought: Decimal): Decimal {
  if (bought.isZero() || !signed.gt(0)) return ZERO;
  if (bought.gte(signed)) return amount;
  return q(amount.mul(bought).div(signed));
}

/**
 * Layer 6 (after the carves, before the categories): the acting items of the unit's ISRC at the report date move the
 * money of the seller's split rows (`kind: 'row'`, merges resolved) to the label share. The whole share: the seller's
 * rows leave the unit and their amount goes to the label share. A part: `q(Σ rows × bought / signed)` (the signed share
 * from `ctx.splitAt`), taken off the seller's rows pro rata to their amounts (one row: all of it; residue to the
 * largest, no row crosses zero), the rest stays the seller's. The moved money takes the category of the label share
 * (ours or its C reason). The top, the participations and what the carves took from the seller are untouched. No
 * acting item: the state comes back as it is (byte for byte the result before the layer existed).
 */
export const buyout: Layer = (s, ctx) => {
  const date = reportDate(s.unit);
  const items = ctx.buyoutsAt(s.unit.isrc, date);
  if (items.length === 0) return s;
  const sp = ctx.splitAt(s.unit.isrc, date);
  if (!sp) return s;
  const bySeller = new Map<string, BuyoutAt[]>();
  for (const it of items) {
    const seller = canonical(ctx, it.artistId);
    bySeller.set(seller, [...(bySeller.get(seller) ?? []), it]);
  }
  let rows: (Allocation | null)[] = [...s.rows];
  let labelShare = s.labelShare;
  let changed = false;
  for (const [seller, its] of bySeller) {
    const signed = sumOf(sp.shares.filter((sh) => canonical(ctx, sh.artistId) === seller).map((sh) => sh.percent));
    const bought = boughtOfShare(signed, its);
    if (bought.isZero()) continue;
    const idx = rows.flatMap((r, i) => (r !== null && r.kind === 'row' && r.artistId === seller ? [i] : []));
    if (idx.length === 0) continue;
    const of = (i: number) => rows[i] as Allocation;
    const total = sumOf(idx.map((i) => of(i).amount));
    const moved = takeBought(total, signed, bought);
    changed = true;
    labelShare = labelShare.add(moved);
    if (bought.gte(signed)) {
      // the whole share: the seller's rows leave the unit (as a bought row of 0 before, D-321)
      rows = rows.map((r, i) => (idx.includes(i) ? null : r));
      continue;
    }
    const parts =
      idx.length === 1
        ? [moved]
        : distributeCapped(
            moved,
            idx.map((i) => ({ key: of(i).ruleId + '|' + String(i), weight: of(i).amount })),
            idx.map((i) => of(i).amount),
          );
    rows = rows.map((r, i) => {
      const k = idx.indexOf(i);
      return k < 0 || r === null ? r : { ...r, amount: r.amount.sub(parts[k] as Decimal) };
    });
  }
  if (!changed) return s;
  return { ...s, rows: rows.filter((r): r is Allocation => r !== null), labelShare };
};
