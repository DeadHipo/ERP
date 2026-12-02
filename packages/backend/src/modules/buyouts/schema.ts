import { date, numeric, pgSchema, text } from 'drizzle-orm/pg-core';
import { isoTimestamp } from '../../shared/pg-db';

// The registry of master buyouts (D-321): a deal (the party of the contract, a document of kind `buyout` or «waiting
// for the contract») and its items, one pair ISRC × the seller's pseudonym each. An item never writes a split version:
// the money reads it through `calculate()` as the layer `facade/layers/buyout.ts` (section C). The DDL is
// migrations/postgres/0046_buyouts.sql (schema `buyouts`); change both.

const s = pgSchema('buyouts');

export const deals = s.table('deals', {
  orgId: text('org_id').notNull(),
  id: text('id').primaryKey(),
  /** The owner who sold (owners.owners), the party of the contract. */
  ownerId: text('owner_id').notNull(),
  /** The buying label (of the document). */
  labelId: text('label_id'),
  /** A document of kind `buyout` (owners.documents); null = «waiting for the contract». */
  documentId: text('document_id'),
  note: text('note'),
  createdAt: isoTimestamp('created_at').notNull(),
  createdBy: text('created_by').notNull(),
  cancelledAt: isoTimestamp('cancelled_at'),
  cancelledBy: text('cancelled_by'),
  cancelReason: text('cancel_reason'),
});

export const items = s.table('items', {
  orgId: text('org_id').notNull(),
  id: text('id').primaryKey(),
  dealId: text('deal_id').notNull(),
  isrc: text('isrc').notNull(),
  /** The seller's pseudonym (owners.artists). */
  artistId: text('artist_id').notNull(),
  /** Points of the seller's share bought (0 < p ≤ 100); null = the whole share. */
  boughtPoints: numeric('bought_points'),
  /** The day of the buyout (any day). */
  buyoutDate: date('buyout_date', { mode: 'string' }).notNull(),
  /** From when it acts (≤ buyoutDate); the money takes its whole month (M52); 1970-01-01 = from the start. */
  startDate: date('start_date', { mode: 'string' }).notNull(),
  source: text('source', { enum: ['manual', 'migration'] }).notNull(),
  createdAt: isoTimestamp('created_at').notNull(),
  createdBy: text('created_by').notNull(),
  cancelledAt: isoTimestamp('cancelled_at'),
  cancelledBy: text('cancelled_by'),
  cancelReason: text('cancel_reason'),
});
