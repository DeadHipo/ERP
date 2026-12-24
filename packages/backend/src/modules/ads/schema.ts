import { bigint, date, numeric, pgSchema, text } from 'drizzle-orm/pg-core';
import { isoTimestamp } from '../../shared/pg-db';

// Advertising (D-155, D-156, D-340). An expense is only a fact: ISRC, month, amount (pico-USD), the payer label and a
// comment; only the payer, the comment and the deactivation change. A recoup term (no-recoup rule) says how much of
// its part of an ISRC's expenses a pseudonym recovers in a period. The DDL is migrations/postgres/0012_ads.sql, 0014,
// 0016 and 0048_ads_fact_and_recoup_terms.sql (schema `ads`); change both.

const s = pgSchema('ads');

export const expenses = s.table('expenses', {
  orgId: text('org_id').notNull(),
  id: text('id').primaryKey(),
  isrc: text('isrc').notNull(),
  /** First day of the month of the expense. */
  month: date('month', { mode: 'string' }).notNull(),
  /** The amount in pico-USD (12 decimals, like the report amounts). */
  amountPico: bigint('amount_pico', { mode: 'bigint' }).notNull(),
  comment: text('comment').notNull(),
  createdAt: isoTimestamp('created_at').notNull(),
  deactivatedAt: isoTimestamp('deactivated_at'),
  deactivatedReason: text('deactivated_reason'),
  /** The payer (D-169, R9): the own label whose book the expense charges. */
  labelId: text('label_id').notNull(),
  /** The book the expense charges (D-425): a book of `labelId`. */
  bookId: text('book_id').notNull(),
});

export const recoupTerms = s.table('recoup_terms', {
  orgId: text('org_id').notNull(),
  id: text('id').primaryKey(),
  artistId: text('artist_id').notNull(),
  isrc: text('isrc').notNull(),
  recoveryPercent: numeric('recovery_percent').notNull(),
  /** First day of the first month. */
  validFrom: date('valid_from', { mode: 'string' }).notNull(),
  /** First day of the month after the last one (exclusive, D-025); null = open. */
  validTo: date('valid_to', { mode: 'string' }),
  /** Who bears the unrecovered part in the reports (a sublabel of the register); null = the default. */
  bearerSublabelId: text('bearer_sublabel_id'),
  comment: text('comment').notNull(),
  createdAt: isoTimestamp('created_at').notNull(),
  createdBy: text('created_by').notNull(),
  closedAt: isoTimestamp('closed_at'),
  closedBy: text('closed_by'),
  cancelledAt: isoTimestamp('cancelled_at'),
  cancelledBy: text('cancelled_by'),
  cancelReason: text('cancel_reason'),
});
