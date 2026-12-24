import { and, desc, eq, gt, gte, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import type { Db } from '../../shared/pg-db';
import { orgFree, orgRows, orgWhere, type OrgFree, type OrgScope } from '../../shared/org-scope';
import { expenses, recoupTerms } from './schema';

export type ExpenseRow = OrgFree<typeof expenses.$inferSelect>;
export type RecoupTermRow = OrgFree<typeof recoupTerms.$inferSelect>;

export interface ExpenseFilter {
  isrc?: string;
  isrcs?: string[];
  /** Inclusive months as first days YYYY-MM-01. */
  from?: string;
  to?: string;
  active?: boolean;
  /** The payer (D-169): an own label id. */
  labelId?: string;
  /** The book charged (D-425). */
  bookId?: string;
}

export interface TermFilter {
  artistId?: string;
  isrc?: string;
  isrcs?: string[];
  /** A first day YYYY-MM-01: the terms in force that month. */
  at?: string;
  bearerSublabelId?: string;
  includeCancelled?: boolean;
}

/** All SQL of the ads module lives here (schema `ads`); every statement is of the organization `org` (D-170). */
export function createAdsRepository(db: Db, org: OrgScope) {
  const orm = () => db.orm();
  const C = orgFree(expenses);
  const T = orgFree(recoupTerms);
  return {
    transaction: <R>(fn: () => Promise<R>): Promise<R> => db.transaction(fn),
    insert: async (rows: OrgFree<typeof expenses.$inferInsert>[]) => {
      if (rows.length > 0) await orm().insert(expenses).values(orgRows(org, rows));
    },
    get: async (id: string): Promise<ExpenseRow | undefined> =>
      (await orm().select(C).from(expenses).where(orgWhere(org, expenses, eq(expenses.id, id))))[0],
    /** Newest month first. */
    list: (f: ExpenseFilter = {}) =>
      orm()
        .select(C)
        .from(expenses)
        .where(
          orgWhere(
            org,
            expenses,
            f.isrc ? eq(expenses.isrc, f.isrc) : undefined,
            f.isrcs ? inArray(expenses.isrc, f.isrcs.length ? f.isrcs : ['']) : undefined,
            f.from ? gte(expenses.month, f.from) : undefined,
            f.to ? lte(expenses.month, f.to) : undefined,
            f.labelId === undefined ? undefined : eq(expenses.labelId, f.labelId),
            f.bookId === undefined ? undefined : eq(expenses.bookId, f.bookId),
            f.active === undefined
              ? undefined
              : f.active
                ? isNull(expenses.deactivatedAt)
                : sql`${expenses.deactivatedAt} is not null`,
          ),
        )
        .orderBy(desc(expenses.month), desc(expenses.createdAt), expenses.id),
    update: async (id: string, set: Partial<Pick<ExpenseRow, 'deactivatedAt' | 'deactivatedReason' | 'labelId' | 'bookId' | 'comment'>>) => {
      await orm().update(expenses).set(set).where(orgWhere(org, expenses, eq(expenses.id, id)));
    },

    insertTerms: async (rows: OrgFree<typeof recoupTerms.$inferInsert>[]) => {
      if (rows.length > 0) await orm().insert(recoupTerms).values(orgRows(org, rows));
    },
    getTerm: async (id: string): Promise<RecoupTermRow | undefined> =>
      (await orm().select(T).from(recoupTerms).where(orgWhere(org, recoupTerms, eq(recoupTerms.id, id))))[0],
    /** Oldest first per (artist, ISRC). */
    listTerms: (f: TermFilter = {}) =>
      orm()
        .select(T)
        .from(recoupTerms)
        .where(
          orgWhere(
            org,
            recoupTerms,
            f.artistId ? eq(recoupTerms.artistId, f.artistId) : undefined,
            f.isrc ? eq(recoupTerms.isrc, f.isrc) : undefined,
            f.isrcs ? inArray(recoupTerms.isrc, f.isrcs.length ? f.isrcs : ['']) : undefined,
            f.at ? and(lte(recoupTerms.validFrom, f.at), or(isNull(recoupTerms.validTo), gt(recoupTerms.validTo, f.at))) : undefined,
            f.bearerSublabelId ? eq(recoupTerms.bearerSublabelId, f.bearerSublabelId) : undefined,
            f.includeCancelled ? undefined : isNull(recoupTerms.cancelledAt),
          ),
        )
        .orderBy(recoupTerms.isrc, recoupTerms.artistId, recoupTerms.validFrom, recoupTerms.createdAt, recoupTerms.id),
    updateTerm: async (
      id: string,
      set: Partial<Pick<RecoupTermRow, 'validTo' | 'closedAt' | 'closedBy' | 'cancelledAt' | 'cancelledBy' | 'cancelReason' | 'comment'>>,
    ) => {
      await orm().update(recoupTerms).set(set).where(orgWhere(org, recoupTerms, eq(recoupTerms.id, id)));
    },
  };
}

export type AdsRepository = ReturnType<typeof createAdsRepository>;
