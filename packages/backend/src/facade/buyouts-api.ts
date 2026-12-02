import { NotFoundError, RuleViolationError } from '../shared/errors';
import { assertIsrc, normalizeIsrc } from '../shared/identifiers';
import { Decimal } from '../shared/money';
import type { BuyoutDealState, BuyoutItemState } from '@erp/shared/buyouts';
import type { ActiveBuyoutItem, BuyoutDealFilter, BuyoutDealView, BuyoutItemInput, BuyoutItemView, BuyoutsService } from '../modules/buyouts';
import type { SplitView } from '../modules/splits';
import type { OperationView } from '../modules/settlements';
import type { ArtistIndexEntry, FacadeContext } from './context';
import { boughtOfShare, buyoutBound as boundOf, buyoutDocumentConfirms as documentConfirms, type BuyoutDocumentInfo as DocumentInfo } from './layers';

// D-322: the API of the buyout registry (D-321) and the buyout marks of the split reads. The registry is an input of
// the money through `calculate()` (the layer `layers/buyout.ts` and the advertising, section C of the buyouts SPEC);
// this file checks and writes the deals and items, computes the states of the screen, and shows on a split row of the
// seller the effective share by the very share-level rule of the layer (`boughtOfShare`), the signed share beside it,
// so an edit form never saves an effective share as signed. No money is computed here.

/** The mark of a split row (`R.buyoutMarkSchema`). */
export interface BuyoutMark {
  dealId: string;
  itemId: string;
  buyoutDate: string;
  startDate: string;
  boughtPoints: string | null;
  signedPercent: string;
  state: BuyoutItemState;
}

/** Every artist id that stands for the same live pseudonym (D-095), by live id. */
function idsByLive(index: ReadonlyMap<string, ArtistIndexEntry>): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const [k, v] of index) out.set(v.id, (out.get(v.id) ?? new Set([v.id])).add(k));
  return out;
}
function sellerIdsOf(artistId: string, index: ReadonlyMap<string, ArtistIndexEntry>, byLive: ReadonlyMap<string, Set<string>>): Set<string> {
  const live = index.get(artistId)?.id ?? artistId;
  return new Set([live, artistId, ...(byLive.get(live) ?? [])]);
}

/** Does a period `[validFrom, validTo)` reach the month of a bound (it overlaps `[bound, ∞)`)? */
const reaches = (s: { validTo: string | null }, bound: string) => s.validTo === null || s.validTo > bound;
const byFrom = (a: { validFrom: string }, b: { validFrom: string }) => (a.validFrom < b.validFrom ? -1 : a.validFrom > b.validFrom ? 1 : 0);

/** The state of a deal: cancelled → no document (acts, marked) → approved (acts) → not approved (does not act). */
function dealStateOf(d: { cancelledAt: string | null; documentId: string | null }, info: DocumentInfo | undefined): BuyoutDealState {
  if (d.cancelledAt !== null) return 'cancelled';
  if (d.documentId === null) return 'waiting_document';
  return documentConfirms(info) ? 'active' : 'inactive_document';
}

/** The seller's signed share in the version in force at the bound, else the first version after it; null = no row. */
function splitPercentOf(versions: readonly SplitView[], sellerIds: ReadonlySet<string>, bound: string): string | null {
  const ordered = versions.filter((v) => reaches(v, bound)).sort(byFrom);
  const at = ordered.find((v) => v.validFrom <= bound) ?? ordered[0];
  const rows = at ? at.shares.filter((s) => sellerIds.has(s.artistId)) : [];
  if (rows.length === 0) return null;
  return rows.reduce((sum, r) => sum.add(new Decimal(r.percent)), new Decimal(0)).toFixed();
}

/** The state of an item for the screen (the deal's state first, then what the signed splits say). */
function itemStateOf(
  item: { cancelledAt: string | null; startDate: string },
  dealState: BuyoutDealState,
  versions: readonly SplitView[],
  sellerIds: ReadonlySet<string>,
): BuyoutItemState {
  if (item.cancelledAt !== null || dealState === 'cancelled') return 'cancelled';
  if (dealState === 'inactive_document') return 'inactive_document';
  if (versions.length === 0) return 'no_split';
  const bound = boundOf(item.startDate);
  if (!versions.some((v) => reaches(v, bound) && v.shares.some((s) => sellerIds.has(s.artistId)))) return 'seller_not_in_split';
  return dealState === 'waiting_document' ? 'waiting_document' : 'active';
}

/**
 * The buyout marks of split rows (D-322). The rows are the signed versions, already filtered by the viewer; a share of
 * a seller with a live item reaching the version (`validTo` after the bound) gets `buyout` with its signed share, and
 * its `percent` becomes the effective share for display (section C of the buyouts SPEC): the seller's signed Σ (every
 * id merged into the seller) less `boughtOfShare` of the acting items reaching the version (the rule of the layer),
 * spread over the seller's rows pro rata to their signed share (one row: all of it). The version is not cut: a version
 * that starts before the bound shows the effective share with the mark «выкуплено с …» of the item; the money takes it
 * from the month of the bound. Call it inside the snapshot of the read.
 */
export function buyoutMarks(ctx: FacadeContext, buyouts: BuyoutsService) {
  const { owners } = ctx;
  return async function annotate<T extends { id: string; isrc: string; validTo: string | null; shares: { artistId: string; percent: string }[] }>(
    rows: readonly T[],
  ): Promise<(Omit<T, 'shares'> & { shares: (T['shares'][number] & { buyout?: BuyoutMark })[] })[]> {
    if (rows.length === 0) return [...rows];
    const isrcs = new Set(rows.map((r) => r.isrc));
    const items = (await buyouts.activeItems()).filter((i) => isrcs.has(i.isrc));
    if (items.length === 0) return [...rows];
    const docIds = [...new Set(items.flatMap((i) => (i.documentId ? [i.documentId] : [])))];
    const infos = docIds.length > 0 ? await owners.documentInfo(docIds) : new Map<string, DocumentInfo>();
    const index = await owners.artistIndex();
    const byLive = idsByLive(index);
    const byIsrc = new Map<string, { item: ActiveBuyoutItem; ids: Set<string>; bound: string; state: BuyoutItemState }[]>();
    for (const item of items) {
      const st = dealStateOf({ cancelledAt: null, documentId: item.documentId }, item.documentId ? infos.get(item.documentId) : undefined);
      const state: BuyoutItemState = st === 'inactive_document' ? 'inactive_document' : st === 'waiting_document' ? 'waiting_document' : 'active';
      const list = byIsrc.get(item.isrc) ?? [];
      list.push({ item, ids: sellerIdsOf(item.artistId, index, byLive), bound: boundOf(item.startDate), state });
      byIsrc.set(item.isrc, list);
    }
    // an acting item first, then the earliest start, then the earliest buyout
    const rank = (s: BuyoutItemState) => (s === 'inactive_document' ? 1 : 0);
    const cmp = (a: { bound: string; state: BuyoutItemState; item: ActiveBuyoutItem }, b: typeof a) =>
      rank(a.state) - rank(b.state) || (a.bound < b.bound ? -1 : a.bound > b.bound ? 1 : 0) || (a.item.buyoutDate < b.item.buyoutDate ? -1 : a.item.buyoutDate > b.item.buyoutDate ? 1 : 0);
    return rows.map((r) => {
      const own = (byIsrc.get(r.isrc) ?? []).filter((p) => reaches(r, p.bound));
      if (own.length === 0) return r;
      // the effective share per row (display only): per seller, the rule of the layer over the acting items
      const effective = new Map<number, string>();
      for (const ids of new Set(own.filter((p) => p.state !== 'inactive_document').map((p) => p.ids))) {
        const acting = own.filter((p) => p.state !== 'inactive_document' && [...p.ids].some((id) => ids.has(id)));
        const idx = r.shares.flatMap((s, i) => (ids.has(s.artistId) ? [i] : []));
        if (idx.length === 0 || idx.some((i) => effective.has(i))) continue;
        const signed = idx.map((i) => new Decimal((r.shares[i] as { percent: string }).percent));
        const total = signed.reduce((a, b) => a.add(b), new Decimal(0));
        const bought = boughtOfShare(
          total,
          acting.map((p) => ({ boughtPoints: p.item.boughtPoints === null ? null : new Decimal(p.item.boughtPoints) })),
        );
        if (bought.isZero()) continue;
        let left = bought;
        idx.forEach((i, k) => {
          // pro rata to the signed shares; the last row takes the rest, so Σ = the seller's effective share exactly
          const take = k === idx.length - 1 ? left : Decimal.min(left, bought.mul(signed[k] as Decimal).div(total).toDecimalPlaces(6));
          left = left.sub(take);
          effective.set(i, (signed[k] as Decimal).sub(take).toFixed());
        });
      }
      return {
        ...r,
        shares: r.shares.map((sh, i) => {
          const hit = own.filter((p) => p.ids.has(sh.artistId)).sort(cmp)[0];
          if (!hit) return sh;
          const mark: BuyoutMark = {
            dealId: hit.item.dealId,
            itemId: hit.item.itemId,
            buyoutDate: hit.item.buyoutDate,
            startDate: hit.item.startDate,
            boughtPoints: hit.item.boughtPoints,
            signedPercent: sh.percent,
            state: hit.state,
          };
          return { ...sh, percent: effective.get(i) ?? sh.percent, buyout: mark };
        }),
      };
    });
  };
}

export type BuyoutMarks = ReturnType<typeof buyoutMarks>;

/** `POST /buyouts`, `POST /buyouts/:id/items`: the warnings of the items added (never refusals). */
export interface BuyoutWarning {
  code: 'no_split' | 'seller_not_in_split';
  isrc: string;
  artistId: string;
}

type DocumentStatusOrMissing = 'not_attached' | 'not_approved' | 'approved' | 'missing';

/** The registry of master buyouts through the API (D-322): `GET/POST/PATCH /buyouts…`. */
export function buyoutsApi(ctx: FacadeContext, buyouts: BuyoutsService) {
  const { db, owners, splits, settlements, assertOwnLabel } = ctx;

  /** A document of a deal: kind `buyout`, of the deal's owner or of no owner (422 otherwise; 404 unknown). */
  async function checkDocument(documentId: string, ownerId: string) {
    const doc = await owners.getDocument(documentId);
    if (doc.kind !== 'buyout')
      throw new RuleViolationError(`The document ${documentId} is of kind "${doc.kind}": a buyout deal takes a document of kind "buyout"`, 'buyout_document_kind', { kind: doc.kind });
    // owners compared after their merges (D-095): a document of a merged owner belongs to the survivor
    if (doc.ownerId !== null && (await owners.resolveOwnerId(doc.ownerId)) !== (await owners.resolveOwnerId(ownerId)))
      throw new RuleViolationError(`The document ${documentId} belongs to another owner than the deal's`, 'buyout_document_owner', { documentOwnerId: doc.ownerId });
  }

  /**
   * The checks of new items of a deal of `ownerId` (inside the write transaction): the pseudonym is the owner's
   * (`422 artist_without_owner` / `artist_of_other_owner`), no `artist_share` participation funded from the seller
   * reaches the start (`422 buyout_funds_participation`, plan в6); an ISRC without a split, or without a row of the
   * seller from the start, is a warning. The items come back with the live id of the seller (merges resolved, D-095).
   */
  async function checkItems(ownerId: string, inputs: readonly BuyoutItemInput[]): Promise<{ items: BuyoutItemInput[]; warnings: BuyoutWarning[] }> {
    const index = await owners.artistIndex();
    const byLive = idsByLive(index);
    const resolveOwner = await owners.ownerResolver();
    const dealOwner = resolveOwner(ownerId);
    const warnings: BuyoutWarning[] = [];
    const items: BuyoutItemInput[] = [];
    const isrcs = [...new Set(inputs.map((i) => assertIsrc(i.isrc)))];
    const versions = isrcs.length > 0 ? await splits.listSplits({ isrcs }) : [];
    for (const [n, input] of inputs.entries()) {
      const isrc = assertIsrc(input.isrc);
      const entry = index.get(input.artistId);
      if (!entry) await owners.getArtist(input.artistId); // 404 for an unknown pseudonym
      const live = entry?.id ?? input.artistId;
      const artistOwner = entry?.ownerId ?? null;
      if (artistOwner === null)
        throw new RuleViolationError(`Item ${n + 1}: the pseudonym ${input.artistId} has no owner: a buyout is bought from an owner`, 'artist_without_owner', { artistId: input.artistId });
      if (resolveOwner(artistOwner) !== dealOwner)
        throw new RuleViolationError(`Item ${n + 1}: the pseudonym ${input.artistId} belongs to another owner than the deal's`, 'artist_of_other_owner', { artistId: input.artistId, ownerId: artistOwner });
      const ids = sellerIdsOf(live, index, byLive);
      const bound = boundOf(input.startDate || input.buyoutDate);
      const funding = (await splits.listParticipations({ isrc })).filter(
        (p) => p.fundedFrom === 'artist_share' && p.fromArtistId !== null && ids.has(p.fromArtistId) && reaches(p, bound),
      );
      if (funding.length > 0)
        throw new RuleViolationError(
          `Item ${n + 1}: a participation on ${isrc} is funded from the share of the seller after the start: close it first`,
          'buyout_funds_participation',
          { isrc, artistId: live, participationIds: funding.map((p) => p.id) },
        );
      const own = versions.filter((v) => v.isrc === isrc);
      if (own.length === 0) warnings.push({ code: 'no_split', isrc, artistId: live });
      else if (!own.some((v) => reaches(v, bound) && v.shares.some((s) => ids.has(s.artistId)))) warnings.push({ code: 'seller_not_in_split', isrc, artistId: live });
      items.push({ ...input, isrc, artistId: live });
    }
    return { items, warnings };
  }

  /** The deals with their states, names and prices (one read of each source). */
  async function views(deals: readonly BuyoutDealView[]) {
    const docIds = [...new Set(deals.flatMap((d) => (d.documentId ? [d.documentId] : [])))];
    const docs = new Map<string, { title: string; status: DocumentStatusOrMissing; kind: string }>();
    for (const id of docIds) {
      try {
        const d = await owners.getDocument(id);
        docs.set(id, { title: d.title, status: d.status, kind: d.kind });
      } catch (e) {
        if (!(e instanceof NotFoundError)) throw e;
      }
    }
    const ownerNames = new Map((await owners.listOwners()).map((o) => [o.id, o.name]));
    const resolveOwner = await owners.ownerResolver();
    const docSet = new Set(docIds);
    const prices = docIds.length > 0 ? (await settlements.listOperations({ kind: 'buyout' })).filter((o) => o.documentId !== null && docSet.has(o.documentId)) : [];
    return deals.map((d) => {
      const doc = d.documentId ? docs.get(d.documentId) : undefined;
      const priceOperations: OperationView[] = d.documentId ? prices.filter((o) => o.documentId === d.documentId) : [];
      const state = dealStateOf(d, doc ? { status: doc.status, kind: doc.kind } : undefined);
      return {
        deal: d,
        state,
        base: {
          id: d.id,
          // a deal stored under a merged owner is shown under the survivor (D-095)
          ownerId: resolveOwner(d.ownerId),
          ownerName: ownerNames.get(resolveOwner(d.ownerId)) ?? null,
          buyerLabelId: d.labelId,
          documentId: d.documentId,
          documentTitle: doc?.title ?? null,
          documentStatus: d.documentId ? (doc?.status ?? 'missing') : null,
          note: d.note,
          state,
          createdAt: d.createdAt,
          createdBy: d.createdBy,
          cancelledAt: d.cancelledAt,
          cancelledBy: d.cancelledBy,
          cancelReason: d.cancelReason,
          priceCents: priceOperations.filter((o) => o.active).reduce((s, o) => s + o.amountCents, 0),
        },
        priceOperations,
      };
    });
  }

  /** One deal for its card: the items with the track, the pseudonym, the signed share and the state, the price operations. */
  async function dealCard(id: string) {
    return db.snapshot(async () => {
      const deal = await buyouts.getDeal(id);
      const [v] = await views([deal]);
      if (!v) throw new NotFoundError('Buyout deal', id);
      const index = await owners.artistIndex();
      const byLive = idsByLive(index);
      const isrcs = [...new Set(deal.items.map((i) => i.isrc))];
      const versions = isrcs.length > 0 ? await splits.listSplits({ isrcs }) : [];
      const titles = new Map<string, string>();
      if (isrcs.length > 0) {
        for (const t of await owners.listTracks({ isrcs })) if (t.isrc && t.title) titles.set(t.isrc, t.title);
        for (const m of await owners.trackMeta.of(isrcs)) if (m.title) titles.set(m.isrc, m.title);
      }
      const items = deal.items.map((i: BuyoutItemView) => {
        const ids = sellerIdsOf(i.artistId, index, byLive);
        const own = versions.filter((s) => s.isrc === i.isrc);
        return {
          id: i.id,
          dealId: i.dealId,
          isrc: i.isrc,
          title: titles.get(i.isrc) ?? null,
          artistId: i.artistId,
          pseudonym: index.get(i.artistId)?.pseudonym ?? '?',
          boughtPoints: i.boughtPoints,
          splitPercent: splitPercentOf(own, ids, boundOf(i.startDate)),
          buyoutDate: i.buyoutDate,
          startDate: i.startDate,
          source: i.source,
          state: itemStateOf(i, v.state, own, ids),
          createdAt: i.createdAt,
          createdBy: i.createdBy,
          cancelledAt: i.cancelledAt,
          cancelledBy: i.cancelledBy,
          cancelReason: i.cancelReason,
        };
      });
      return { ...v.base, items, priceOperations: v.priceOperations };
    });
  }

  return {
    /** `GET /buyouts`: the deals with owner, document, counts, state and price; the filters of the module plus the state. */
    async listBuyouts(filter: Omit<BuyoutDealFilter, 'state'> & { state?: BuyoutDealState | undefined } = {}) {
      return db.snapshot(async () => {
        const { state, ...rest } = filter;
        // the owner filter matches every deal stored under an id that resolves to the same survivor (merges, D-095)
        const resolveOwner = await owners.ownerResolver();
        const ownerId = rest.ownerId ? resolveOwner(rest.ownerId) : null;
        const isrc = rest.isrc ? normalizeIsrc(rest.isrc) : '';
        const deals = (
          await buyouts.listDeals({
            ...(rest.artistId ? { artistId: rest.artistId } : {}),
            ...(isrc ? { isrc } : {}),
            ...(state === 'cancelled' ? { state: 'cancelled' as const } : state ? { state: 'active' as const } : {}),
          })
        ).filter((d) => ownerId === null || resolveOwner(d.ownerId) === ownerId);
        const index = await owners.artistIndex();
        const out = (await views(deals)).filter((v) => !state || v.state === state);
        return {
          items: out.map((v) => {
            const live = v.deal.items.filter((i) => i.active);
            return {
              ...v.base,
              itemCount: v.deal.items.length,
              activeItemCount: live.length,
              isrcs: [...new Set(live.map((i) => i.isrc))].sort(),
              pseudonyms: [...new Set(live.map((i) => index.get(i.artistId)?.pseudonym ?? '?'))].sort(),
            };
          }),
        };
      });
    },

    /** `GET /buyouts/:id`. */
    getBuyout: dealCard,

    /** `POST /buyouts`: a deal (and its first items, all or nothing). */
    async createBuyout(
      input: { ownerId: string; labelId?: string | null | undefined; documentId?: string | null | undefined; note?: string | null | undefined; items?: BuyoutItemInput[] | undefined },
      operator: string,
    ) {
      const { id, warnings } = await db.transaction(async () => {
        // the deal is stored under the surviving owner (a merged id resolves, D-095); 404 for an unknown one
        const ownerId = await owners.resolveOwnerId(input.ownerId);
        await owners.getOwner(ownerId);
        if (input.labelId) await assertOwnLabel(input.labelId);
        if (input.documentId) await checkDocument(input.documentId, ownerId);
        const deal = await buyouts.createDeal({
          ownerId,
          labelId: input.labelId ?? null,
          documentId: input.documentId ?? null,
          note: input.note ?? null,
          createdBy: operator,
        });
        let found: BuyoutWarning[] = [];
        if (input.items && input.items.length > 0) {
          const checked = await checkItems(ownerId, input.items);
          found = checked.warnings;
          await buyouts.addItems(deal.id, checked.items.map((i) => ({ ...i, source: 'manual' as const })), operator);
        }
        return { id: deal.id, warnings: found };
      });
      return { ...(await dealCard(id)), warnings };
    },

    /** `PATCH /buyouts/:id`: the document (null = «ждёт договора»), the note, the buying label of a live deal. */
    async updateBuyout(id: string, input: { documentId?: string | null | undefined; note?: string | null | undefined; labelId?: string | null | undefined }) {
      await db.transaction(async () => {
        const deal = await buyouts.getDeal(id);
        if (input.documentId) await checkDocument(input.documentId, deal.ownerId);
        if (input.labelId) await assertOwnLabel(input.labelId);
        await buyouts.updateDeal(id, {
          ...(input.documentId !== undefined ? { documentId: input.documentId } : {}),
          ...(input.note !== undefined ? { note: input.note } : {}),
          ...(input.labelId !== undefined ? { labelId: input.labelId } : {}),
        });
      });
      return dealCard(id);
    },

    /** `POST /buyouts/:id/items`: pairs ISRC × pseudonym of the deal's owner, all or nothing; the warnings beside. */
    async addBuyoutItems(dealId: string, inputs: BuyoutItemInput[], operator: string) {
      const warnings = await db.transaction(async () => {
        const deal = await buyouts.getDeal(dealId);
        const checked = await checkItems(deal.ownerId, inputs);
        await buyouts.addItems(dealId, checked.items.map((i) => ({ ...i, source: 'manual' as const })), operator);
        return checked.warnings;
      });
      return { ...(await dealCard(dealId)), warnings };
    },

    /** `POST /buyouts/:id/cancel`: the deal and its live items (the reason is required); the money of every month without them. */
    async cancelBuyout(id: string, reason: string, operator: string) {
      await buyouts.cancelDeal(id, { by: operator, reason });
      return dealCard(id);
    },

    /** `POST /buyouts/items/:id/cancel`: one item (the reason is required); answers the deal after it. */
    async cancelBuyoutItem(id: string, reason: string, operator: string) {
      const item = await buyouts.cancelItem(id, { by: operator, reason });
      return dealCard(item.dealId);
    },
  };
}
