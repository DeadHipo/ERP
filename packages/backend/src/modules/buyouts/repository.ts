import { asc, eq, inArray, isNull } from 'drizzle-orm';
import type { Db } from '../../shared/pg-db';
import { orgFree, orgRow, orgRows, orgWhere, type OrgFree, type OrgScope } from '../../shared/org-scope';
import { deals, items } from './schema';

export type DealRow = OrgFree<typeof deals.$inferSelect>;
export type ItemRow = OrgFree<typeof items.$inferSelect>;

/** All SQL of the buyouts module lives here (schema `buyouts`); every statement is of the organization `org` (D-170). */
export function createBuyoutsRepository(db: Db, org: OrgScope) {
  const orm = () => db.orm();
  const C = { deals: orgFree(deals), items: orgFree(items) };
  return {
    transaction: <T>(fn: () => Promise<T>): Promise<T> => db.transaction(fn),
    insertDeal: async (row: OrgFree<typeof deals.$inferInsert>) => {
      await orm().insert(deals).values(orgRow(org, row));
    },
    getDeal: async (id: string): Promise<DealRow | undefined> =>
      (await orm().select(C.deals).from(deals).where(orgWhere(org, deals, eq(deals.id, id))))[0],
    dealOfDocument: async (documentId: string): Promise<DealRow | undefined> =>
      (await orm().select(C.deals).from(deals).where(orgWhere(org, deals, eq(deals.documentId, documentId))))[0],
    listDeals: async (f: { ownerId?: string; ids?: string[] } = {}): Promise<DealRow[]> =>
      f.ids && f.ids.length === 0
        ? []
        : orm()
            .select(C.deals)
            .from(deals)
            .where(
              orgWhere(
                org,
                deals,
                f.ownerId ? eq(deals.ownerId, f.ownerId) : undefined,
                f.ids ? inArray(deals.id, f.ids) : undefined,
              ),
            )
            .orderBy(asc(deals.createdAt), asc(deals.id)),
    updateDeal: async (
      id: string,
      set: Partial<Pick<DealRow, 'documentId' | 'note' | 'labelId' | 'cancelledAt' | 'cancelledBy' | 'cancelReason'>>,
    ) => {
      await orm().update(deals).set(set).where(orgWhere(org, deals, eq(deals.id, id)));
    },
    insertItems: async (rows: OrgFree<typeof items.$inferInsert>[]) => {
      if (rows.length > 0) await orm().insert(items).values(orgRows(org, rows));
    },
    getItem: async (id: string): Promise<ItemRow | undefined> =>
      (await orm().select(C.items).from(items).where(orgWhere(org, items, eq(items.id, id))))[0],
    /** Items of some deals, or (filter) of an ISRC / a pseudonym; every item, cancelled ones too. */
    listItems: async (f: { dealIds?: string[]; isrc?: string; artistId?: string } = {}): Promise<ItemRow[]> =>
      f.dealIds && f.dealIds.length === 0
        ? []
        : orm()
            .select(C.items)
            .from(items)
            .where(
              orgWhere(
                org,
                items,
                f.dealIds ? inArray(items.dealId, f.dealIds) : undefined,
                f.isrc ? eq(items.isrc, f.isrc) : undefined,
                f.artistId ? eq(items.artistId, f.artistId) : undefined,
              ),
            )
            .orderBy(asc(items.isrc), asc(items.startDate), asc(items.id)),
    /** The live items with the same key (ISRC, pseudonym, buyout date) as any of the given ones. */
    liveItemsOfIsrcs: async (isrcs: string[]): Promise<ItemRow[]> =>
      isrcs.length === 0
        ? []
        : orm()
            .select(C.items)
            .from(items)
            .where(orgWhere(org, items, inArray(items.isrc, isrcs), isNull(items.cancelledAt))),
    cancelItems: async (ids: string[], set: { cancelledAt: string; cancelledBy: string; cancelReason: string }) => {
      if (ids.length === 0) return;
      await orm()
        .update(items)
        .set(set)
        .where(orgWhere(org, items, inArray(items.id, ids), isNull(items.cancelledAt)));
    },
    /** Every live item of a live deal, with the deal's fields the overlay needs (one read). */
    activeItems: async () =>
      orm()
        .select({
          itemId: items.id,
          dealId: items.dealId,
          isrc: items.isrc,
          artistId: items.artistId,
          boughtPoints: items.boughtPoints,
          buyoutDate: items.buyoutDate,
          startDate: items.startDate,
          ownerId: deals.ownerId,
          labelId: deals.labelId,
          documentId: deals.documentId,
        })
        .from(items)
        .innerJoin(deals, orgWhere(org, deals, eq(deals.id, items.dealId), isNull(deals.cancelledAt)))
        .where(orgWhere(org, items, isNull(items.cancelledAt)))
        .orderBy(asc(items.isrc), asc(items.startDate), asc(items.id)),
  };
}

export type BuyoutsRepository = ReturnType<typeof createBuyoutsRepository>;
