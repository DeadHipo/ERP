import { ConflictError, NotFoundError, ValidationError } from '../../shared/errors';
import { assertIsrc, newId } from '../../shared/identifiers';
import { assertDate, nowIso, type IsoDate } from '../../shared/dates';
import { Decimal } from '../../shared/money';
import type { Db } from '../../shared/pg-db';
import type { OrgScope } from '../../shared/org-scope';
import { createBuyoutsRepository, type DealRow, type ItemRow } from './repository';

export type BuyoutSource = 'manual' | 'migration';

/** «From the start» (the checkbox of the screen): the item acts on every month. */
export const BUYOUT_FROM_START: IsoDate = '1970-01-01';

export interface BuyoutItemView {
  id: string;
  dealId: string;
  isrc: string;
  artistId: string;
  /** Points of the seller's share bought, canonical decimal text; null = the whole share. */
  boughtPoints: string | null;
  buyoutDate: IsoDate;
  startDate: IsoDate;
  source: BuyoutSource;
  createdAt: string;
  createdBy: string;
  active: boolean;
  cancelledAt: string | null;
  cancelledBy: string | null;
  cancelReason: string | null;
}

export interface BuyoutDealView {
  id: string;
  ownerId: string;
  labelId: string | null;
  /** A document of kind `buyout`; null = «waiting for the contract». */
  documentId: string | null;
  note: string | null;
  createdAt: string;
  createdBy: string;
  active: boolean;
  cancelledAt: string | null;
  cancelledBy: string | null;
  cancelReason: string | null;
  items: BuyoutItemView[];
}

/** A live item of a live deal, with the deal's fields the money needs (`activeItems`). */
export interface ActiveBuyoutItem {
  itemId: string;
  dealId: string;
  isrc: string;
  artistId: string;
  boughtPoints: string | null;
  buyoutDate: IsoDate;
  startDate: IsoDate;
  ownerId: string;
  labelId: string | null;
  documentId: string | null;
}

export interface BuyoutItemInput {
  isrc: string;
  artistId: string;
  /** Points of the share bought (0 < p ≤ 100, up to 6 decimals); absent / null = the whole share. */
  boughtPoints?: string | null;
  buyoutDate: string;
  /** Default: the buyout date; `1970-01-01` = from the start. Never after the buyout date. */
  startDate?: string | null;
  source?: BuyoutSource;
}

export interface BuyoutDealFilter {
  ownerId?: string;
  /** The deals with an item (live or cancelled) of this pseudonym / ISRC. */
  artistId?: string;
  isrc?: string;
  /** `active`: not cancelled; `cancelled`: cancelled. */
  state?: 'active' | 'cancelled';
}

const HUNDRED = new Decimal(100);
const canonical = (p: string | null): string | null => (p === null ? null : new Decimal(p).toFixed());

function parsePoints(raw: string | null | undefined): string | null {
  if (raw === null || raw === undefined || String(raw).trim() === '') return null;
  const t = String(raw).trim();
  if (!/^\d+(\.\d{1,6})?$/.test(t)) throw new ValidationError(`Invalid bought points "${raw}" (0 < p ≤ 100, up to 6 decimals)`, { boughtPoints: raw }, 'invalid_points');
  const d = new Decimal(t);
  if (!d.gt(0) || d.gt(HUNDRED)) throw new ValidationError(`Bought points ${raw} must be above 0 and at most 100`, { boughtPoints: raw }, 'invalid_points');
  return d.toFixed();
}

function required(v: string | null | undefined, what: string, code: string): string {
  const t = (v ?? '').trim();
  if (!t) throw new ValidationError(`${what} is required`, undefined, code);
  return t;
}

const itemView = (r: ItemRow): BuyoutItemView => ({
  id: r.id,
  dealId: r.dealId,
  isrc: r.isrc,
  artistId: r.artistId,
  boughtPoints: canonical(r.boughtPoints),
  buyoutDate: r.buyoutDate,
  startDate: r.startDate,
  source: r.source,
  createdAt: r.createdAt,
  createdBy: r.createdBy,
  active: r.cancelledAt === null,
  cancelledAt: r.cancelledAt,
  cancelledBy: r.cancelledBy,
  cancelReason: r.cancelReason,
});

const dealView = (d: DealRow, its: ItemRow[]): BuyoutDealView => ({
  id: d.id,
  ownerId: d.ownerId,
  labelId: d.labelId,
  documentId: d.documentId,
  note: d.note,
  createdAt: d.createdAt,
  createdBy: d.createdBy,
  active: d.cancelledAt === null,
  cancelledAt: d.cancelledAt,
  cancelledBy: d.cancelledBy,
  cancelReason: d.cancelReason,
  items: its.filter((i) => i.dealId === d.id).map(itemView),
});

/** A unique violation of PostgreSQL (drizzle may wrap the driver error in `cause`). */
const isUnique = (e: unknown): boolean => {
  const x = e as { code?: string; cause?: { code?: string } };
  return x.code === '23505' || x.cause?.code === '23505';
};

/**
 * The registry of master buyouts (D-321). It records deals and items and checks their shape; it knows neither the
 * owners nor the splits (the facade checks the owner, the pseudonym and the document, and lays the live items over
 * the money as the layer `facade/layers/buyout.ts` through `calculate()`, section C). An item has no end: a wrong one is cancelled, which
 * recalculates the past too. Cancelling a deal cancels its items.
 */
export function createBuyoutsService(db: Db, org: OrgScope) {
  const repo = createBuyoutsRepository(db, org);

  async function liveDeal(id: string): Promise<DealRow> {
    const d = await repo.getDeal(id);
    if (!d) throw new NotFoundError('Buyout deal', id);
    if (d.cancelledAt !== null) throw new ConflictError(`The buyout deal ${id} is cancelled`, 'buyout_cancelled');
    return d;
  }

  async function assertDocumentFree(documentId: string, dealId?: string) {
    const other = await repo.dealOfDocument(documentId);
    if (other && other.id !== dealId)
      throw new ConflictError(`The document ${documentId} already carries the buyout deal ${other.id}`, 'buyout_document_used', { dealId: other.id });
  }

  const service = {
    async createDeal(input: { ownerId: string; labelId?: string | null; documentId?: string | null; note?: string | null; createdBy: string }): Promise<BuyoutDealView> {
      const ownerId = required(input.ownerId, 'The owner of a buyout deal', 'owner_required');
      const createdBy = required(input.createdBy, 'The operator', 'operator_required');
      const documentId = input.documentId?.trim() || null;
      return repo.transaction(async () => {
        if (documentId) await assertDocumentFree(documentId);
        const id = newId();
        try {
          await repo.insertDeal({
            id,
            ownerId,
            labelId: input.labelId?.trim() || null,
            documentId,
            note: input.note?.trim() || null,
            createdAt: nowIso(),
            createdBy,
            cancelledAt: null,
            cancelledBy: null,
            cancelReason: null,
          });
        } catch (e) {
          if (isUnique(e)) throw new ConflictError(`The document ${documentId ?? ''} already carries a buyout deal`, 'buyout_document_used');
          throw e;
        }
        return service.getDeal(id);
      });
    },

    /** The document (null = «waiting for the contract» again), the note and the buying label of a live deal. */
    async updateDeal(id: string, input: { documentId?: string | null; note?: string | null; labelId?: string | null }): Promise<BuyoutDealView> {
      return repo.transaction(async () => {
        await liveDeal(id);
        const set: { documentId?: string | null; note?: string | null; labelId?: string | null } = {};
        if (input.documentId !== undefined) {
          const documentId = input.documentId?.trim() || null;
          if (documentId) await assertDocumentFree(documentId, id);
          set.documentId = documentId;
        }
        if (input.note !== undefined) set.note = input.note?.trim() || null;
        if (input.labelId !== undefined) set.labelId = input.labelId?.trim() || null;
        if (Object.keys(set).length > 0) await repo.updateDeal(id, set);
        return service.getDeal(id);
      });
    },

    /** Cancels a deal and every live item of it (the reason is required). */
    async cancelDeal(id: string, input: { by: string; reason: string }): Promise<BuyoutDealView> {
      const by = required(input.by, 'The operator', 'operator_required');
      const reason = required(input.reason, 'The reason of a cancellation', 'reason_required');
      return repo.transaction(async () => {
        await liveDeal(id);
        const at = nowIso();
        const live = (await repo.listItems({ dealIds: [id] })).filter((i) => i.cancelledAt === null);
        await repo.cancelItems(live.map((i) => i.id), { cancelledAt: at, cancelledBy: by, cancelReason: reason });
        await repo.updateDeal(id, { cancelledAt: at, cancelledBy: by, cancelReason: reason });
        return service.getDeal(id);
      });
    },

    /**
     * Adds items to a live deal, all or nothing. Refused: a live item with the same key (ISRC, pseudonym, buyout date)
     * already in the registry or twice in the list (`buyout_item_exists`), a start after the buyout date
     * (`start_after_buyout`), bad points (`invalid_points`).
     */
    async addItems(dealId: string, inputs: BuyoutItemInput[], createdBy: string): Promise<BuyoutItemView[]> {
      const by = required(createdBy, 'The operator', 'operator_required');
      if (inputs.length === 0) throw new ValidationError('No buyout items given', undefined, 'items_required');
      const now = nowIso();
      const rows = inputs.map((i, n) => {
        try {
          const isrc = assertIsrc(i.isrc);
          const artistId = required(i.artistId, 'The pseudonym of the seller', 'artist_required');
          const buyoutDate = assertDate(i.buyoutDate);
          const startDate = i.startDate ? assertDate(i.startDate) : buyoutDate;
          if (startDate > buyoutDate)
            throw new ValidationError(`The start ${startDate} is after the buyout date ${buyoutDate}`, { startDate, buyoutDate }, 'start_after_buyout');
          const source: BuyoutSource = i.source ?? 'manual';
          if (source !== 'manual' && source !== 'migration') throw new ValidationError(`Unknown source "${String(source)}" (manual, migration)`, { source }, 'invalid_source');
          return {
            id: newId(),
            dealId,
            isrc,
            artistId,
            boughtPoints: parsePoints(i.boughtPoints),
            buyoutDate,
            startDate,
            source,
            createdAt: now,
            createdBy: by,
            cancelledAt: null,
            cancelledBy: null,
            cancelReason: null,
          };
        } catch (e) {
          if (e instanceof ValidationError) throw new ValidationError(`Item ${n + 1}: ${e.message}`, e.details, e.code);
          throw e;
        }
      });
      return repo.transaction(async () => {
        await liveDeal(dealId);
        const key = (r: { isrc: string; artistId: string; buyoutDate: string }) => `${r.isrc}|${r.artistId}|${r.buyoutDate}`;
        const taken = new Set((await repo.liveItemsOfIsrcs([...new Set(rows.map((r) => r.isrc))])).map(key));
        for (const r of rows) {
          if (taken.has(key(r)))
            throw new ConflictError(`A live buyout item of ${r.artistId} on ${r.isrc} at ${r.buyoutDate} exists`, 'buyout_item_exists', { isrc: r.isrc, artistId: r.artistId, buyoutDate: r.buyoutDate });
          taken.add(key(r));
        }
        try {
          for (let i = 0; i < rows.length; i += 2000) await repo.insertItems(rows.slice(i, i + 2000));
        } catch (e) {
          if (isUnique(e)) throw new ConflictError('A live buyout item with the same key exists', 'buyout_item_exists');
          throw e;
        }
        return rows.map((r) => itemView(r));
      });
    },

    /** Cancels one live item (the reason is required); the money of every month is recalculated without it. */
    async cancelItem(id: string, input: { by: string; reason: string }): Promise<BuyoutItemView> {
      const by = required(input.by, 'The operator', 'operator_required');
      const reason = required(input.reason, 'The reason of a cancellation', 'reason_required');
      return repo.transaction(async () => {
        const it = await repo.getItem(id);
        if (!it) throw new NotFoundError('Buyout item', id);
        if (it.cancelledAt !== null) throw new ConflictError(`The buyout item ${id} is cancelled`, 'buyout_cancelled');
        await repo.cancelItems([id], { cancelledAt: nowIso(), cancelledBy: by, cancelReason: reason });
        const after = await repo.getItem(id);
        if (!after) throw new NotFoundError('Buyout item', id);
        return itemView(after);
      });
    },

    async getDeal(id: string): Promise<BuyoutDealView> {
      const d = await repo.getDeal(id);
      if (!d) throw new NotFoundError('Buyout deal', id);
      return dealView(d, await repo.listItems({ dealIds: [id] }));
    },

    async listDeals(filter: BuyoutDealFilter = {}): Promise<BuyoutDealView[]> {
      return db.snapshot(async () => {
        let ids: string[] | undefined;
        if (filter.artistId || filter.isrc) {
          const its = await repo.listItems({
            ...(filter.isrc ? { isrc: assertIsrc(filter.isrc) } : {}),
            ...(filter.artistId ? { artistId: filter.artistId } : {}),
          });
          ids = [...new Set(its.map((i) => i.dealId))];
        }
        const ds = (await repo.listDeals({ ...(filter.ownerId ? { ownerId: filter.ownerId } : {}), ...(ids ? { ids } : {}) })).filter(
          (d) => !filter.state || (filter.state === 'active') === (d.cancelledAt === null),
        );
        const its = await repo.listItems({ dealIds: ds.map((d) => d.id) });
        return ds.map((d) => dealView(d, its));
      });
    },

    /** Every live item of a live deal (any document state: the facade decides which act). */
    async activeItems(): Promise<ActiveBuyoutItem[]> {
      return (await repo.activeItems()).map((r) => ({ ...r, boughtPoints: canonical(r.boughtPoints) }));
    },
  };
  return service;
}

export type BuyoutsService = ReturnType<typeof createBuyoutsService>;
