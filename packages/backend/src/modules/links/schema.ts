import { boolean, date, numeric, pgSchema, text } from 'drizzle-orm/pg-core';
import { isoTimestamp } from '../../shared/pg-db';

// The links between modules (D-183): an operator's decisions that belong to no module, since modules do not know each
// other. The ids are opaque text with no foreign key (D-121). The DDL is migrations/postgres/0024_links.sql, 0025_song_isrc.sql, 0026_publishing_terms.sql, 0027_terms_cancel.sql, 0029_isrc_terms.sql, 0033_sublabels.sql, 0041_song_owner.sql, 0042_song_splits.sql, 0044_zero_participants.sql and 0050_song_isrc_shared.sql: change both.

const s = pgSchema('links');

export const songwriterOwner = s.table('songwriter_owner', {
  orgId: text('org_id').notNull(),
  songwriterId: text('songwriter_id').notNull(),
  ownerId: text('owner_id').notNull(),
  source: text('source', { enum: ['recommended', 'manual'] }).notNull(),
  decidedBy: text('decided_by').notNull(),
  decidedAt: isoTimestamp('decided_at').notNull(),
  /** D-313: the rights-holder is a registrar of the label: its songs take their shares from their track, else are the label's. */
  registrar: boolean('registrar').notNull().default(false),
  /** D-313: the pseudonym the songwriter's own lines land on when the track of the song names none. */
  artistId: text('artist_id'),
});

export const songIsrc = s.table('song_isrc', {
  orgId: text('org_id').notNull(),
  songId: text('song_id').notNull(),
  // the songwriter of the song (D-191); since D-386 (0050_song_isrc_shared.sql) one ISRC may stand under two songs of one
  // songwriter (one work spelt twice): no unique index, the facade warns (`sharedIsrc`)
  songwriterId: text('songwriter_id').notNull(),
  isrc: text('isrc').notNull(),
  source: text('source', { enum: ['recommended', 'manual'] }).notNull(),
  decidedBy: text('decided_by').notNull(),
  decidedAt: isoTimestamp('decided_at').notNull(),
});

/**
 * The owner of one song (D-279, 0041_song_owner.sql): for this song it takes the place of the link of its songwriter,
 * which stays for the other songs. One row per song; a new decision replaces it.
 */
export const songOwner = s.table('song_owner', {
  orgId: text('org_id').notNull(),
  songId: text('song_id').notNull(),
  songwriterId: text('songwriter_id').notNull(),
  ownerId: text('owner_id').notNull(),
  source: text('source', { enum: ['recommended', 'manual'] }).notNull(),
  decidedBy: text('decided_by').notNull(),
  decidedAt: isoTimestamp('decided_at').notNull(),
});

/**
 * A version of the split of one song (D-287, 0042_song_splits.sql): from `validFrom` (a month start) to `validTo`
 * (exclusive) the money of the song is shared by the pseudonyms of its rows; no row = the whole song is the label's.
 * While a version is in force it takes the place of the song's own owner (D-279) and of its songwriter's link.
 */
export const songSplits = s.table('song_splits', {
  orgId: text('org_id').notNull(),
  id: text('id').primaryKey(),
  songId: text('song_id').notNull(),
  songwriterId: text('songwriter_id').notNull(),
  validFrom: date('valid_from', { mode: 'string' }).notNull(),
  validTo: date('valid_to', { mode: 'string' }),
  source: text('source', { enum: ['manual', 'import'] }).notNull(),
  note: text('note'),
  decidedBy: text('decided_by').notNull(),
  createdAt: isoTimestamp('created_at').notNull(),
});

/** A row of a song split (D-287): the pseudonym and its share of the song in percent (the rest is the label's). */
export const songSplitRows = s.table('song_split_rows', {
  orgId: text('org_id').notNull(),
  splitId: text('split_id').notNull(),
  artistId: text('artist_id').notNull(),
  share: numeric('share', { precision: 9, scale: 6 }).notNull(),
});

export const publishingTerms = s.table('publishing_terms', {
  orgId: text('org_id').notNull(),
  id: text('id').primaryKey(),
  ownerId: text('owner_id').notNull(),
  percent: numeric('percent').notNull(),
  validFrom: date('valid_from', { mode: 'string' }).notNull(),
  validTo: date('valid_to', { mode: 'string' }),
  documentId: text('document_id'),
  /** D-192: the track the term is about; null = the owner's own percent. */
  isrc: text('isrc'),
  /** D-192: what the term rests on (the contract, the share sold), free text. */
  basis: text('basis'),
  decidedBy: text('decided_by').notNull(),
  createdAt: isoTimestamp('created_at').notNull(),
  /** A cancelled term never counts (D-188); the row stays for the history. */
  cancelledAt: isoTimestamp('cancelled_at'),
  cancelledBy: text('cancelled_by'),
  cancelReason: text('cancel_reason'),
});

/**
 * The term of a sublabel on a track (D-217, 0033_sublabels.sql): `percent` of the label share after the artists and
 * the participations, for a period, on a document. The same rules as the publishing terms: one live term per ISRC at a
 * month, a new one closes the open one, only the latest is cancelled. The money does not read it yet.
 */
export const sublabelTerms = s.table('sublabel_terms', {
  orgId: text('org_id').notNull(),
  id: text('id').primaryKey(),
  sublabelId: text('sublabel_id').notNull(),
  isrc: text('isrc').notNull(),
  percent: numeric('percent', { precision: 9, scale: 6 }).notNull(),
  validFrom: date('valid_from', { mode: 'string' }).notNull(),
  validTo: date('valid_to', { mode: 'string' }),
  documentId: text('document_id'),
  note: text('note'),
  decidedBy: text('decided_by').notNull(),
  decidedAt: isoTimestamp('decided_at').notNull(),
  /** A document attached later to a term that had none: the one allowed change of a term. */
  documentBy: text('document_by'),
  documentAt: isoTimestamp('document_at'),
  cancelledAt: isoTimestamp('cancelled_at'),
  cancelledBy: text('cancelled_by'),
  cancelReason: text('cancel_reason'),
});

/**
 * A participant of the splits of zero-erp → a pseudonym of the ERP (D-302, 0044_zero_participants.sql): the key that
 * lets the splits of zero-erp be compared and carried over by id, not by name. One row per participant; a new
 * decision replaces it. The money never reads it.
 */
export const zeroParticipant = s.table('zero_participant', {
  orgId: text('org_id').notNull(),
  zeroParticipantId: text('zero_participant_id').notNull(),
  zeroName: text('zero_name').notNull(),
  artistId: text('artist_id').notNull(),
  source: text('source', { enum: ['name_isrc', 'name', 'manual'] }).notNull(),
  decidedBy: text('decided_by').notNull(),
  decidedAt: isoTimestamp('decided_at').notNull(),
});
