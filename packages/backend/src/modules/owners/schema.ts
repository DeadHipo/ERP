import { bigint, boolean, date, integer, jsonb, pgSchema, primaryKey, text } from 'drizzle-orm/pg-core';
import { isoTimestamp, localTimestamp } from '../../shared/pg-db';

// Module 1: owners, artists (pseudonyms), tracks, documents and contracts.
// The document registry lives here and is referenced by id from every other module.
// The DDL is migrations/postgres/0003_owners.sql, 0007, 0015, 0018 and 0039 (schema `owners`); change both.

const s = pgSchema('owners');

export const owners = s.table('owners', {
  orgId: text('org_id').notNull(),
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  nameNorm: text('name_norm').notNull(),
  kind: text('kind', { enum: ['label', 'person'] }).notNull(),
  ipi: text('ipi'),
  mergedInto: text('merged_into'),
  createdAt: isoTimestamp('created_at').notNull(),
  origin: text('origin').notNull(),
});

export const ownerAliases = s.table(
  'owner_aliases',
  {
    orgId: text('org_id').notNull(),
    ownerId: text('owner_id').notNull(),
    alias: text('alias').notNull(),
    aliasNorm: text('alias_norm').notNull(),
  },
  (t) => [primaryKey({ columns: [t.aliasNorm, t.ownerId] })],
);

export const artists = s.table('artists', {
  orgId: text('org_id').notNull(),
  id: text('id').primaryKey(),
  pseudonym: text('pseudonym').notNull(),
  pseudonymNorm: text('pseudonym_norm').notNull(),
  ownerId: text('owner_id'),
  mergedInto: text('merged_into'),
  createdAt: isoTimestamp('created_at').notNull(),
  origin: text('origin').notNull(),
});

export const tracks = s.table('tracks', {
  orgId: text('org_id').notNull(),
  id: text('id').primaryKey(),
  isrc: text('isrc'),
  upc: text('upc'),
  title: text('title').notNull(),
  note: text('note'),
  createdAt: isoTimestamp('created_at').notNull(),
});


export const documents = s.table('documents', {
  orgId: text('org_id').notNull(),
  id: text('id').primaryKey(),
  kind: text('kind').notNull(),
  title: text('title').notNull(),
  fileRef: text('file_ref'),
  ownerId: text('owner_id'),
  requiresApproval: boolean('requires_approval').notNull(),
  approvedAt: isoTimestamp('approved_at'),
  approvedBy: text('approved_by'),
  migration: boolean('migration').notNull(),
  createdAt: isoTimestamp('created_at').notNull(),
  /** The own label of the document (D-169, 0015); null = any label. Read from stage 1 commit 4 on. */
  labelId: text('label_id'),
});

export const contracts = s.table('contracts', {
  orgId: text('org_id').notNull(),
  id: text('id').primaryKey(),
  ownerId: text('owner_id').notNull(),
  documentId: text('document_id').notNull(),
  number: text('number'),
  createdAt: isoTimestamp('created_at').notNull(),
  /** The payout threshold of the contract in cents (D-176); null = the default of the organization. */
  payoutThresholdCents: bigint('payout_threshold_cents', { mode: 'number' }),
});

export const contractArtists = s.table(
  'contract_artists',
  {
    orgId: text('org_id').notNull(),
    contractId: text('contract_id').notNull(),
    artistId: text('artist_id').notNull(),
  },
  (t) => [primaryKey({ columns: [t.contractId, t.artistId] })],
);

export const merges = s.table('merges', {
  orgId: text('org_id').notNull(),
  id: text('id').primaryKey(),
  entity: text('entity', { enum: ['owner', 'artist'] }).notNull(),
  fromId: text('from_id').notNull(),
  intoId: text('into_id').notNull(),
  reason: text('reason').notNull(),
  at: isoTimestamp('at').notNull(),
});

/**
 * The label history of an ISRC (D-172, 0018): intervals `[validFrom, validTo)` from the first of a month (M52), no
 * overlap within the organization (`track_labels_no_overlap`). Navigation only: the calculation never reads it.
 */
export const trackLabels = s.table('track_labels', {
  orgId: text('org_id').notNull(),
  id: text('id').primaryKey(),
  isrc: text('isrc').notNull(),
  labelId: text('label_id').notNull(),
  validFrom: date('valid_from', { mode: 'string' }).notNull(),
  validTo: date('valid_to', { mode: 'string' }),
  source: text('source', { enum: ['files', 'operator', 'import'] }).notNull(),
  note: text('note'),
  createdAt: isoTimestamp('created_at').notNull(),
});

/** The release registry of a label (D-172, D-195), keyed `(org, label, upc)`: no file, no money; the audit keeps who changed it. */
export const releases = s.table(
  'releases',
  {
    orgId: text('org_id').notNull(),
    labelId: text('label_id').notNull(),
    upc: text('upc').notNull(),
    releaseTitle: text('release_title').notNull(),
    version: text('version'),
    artistString: text('artist_string'),
    labelString: text('label_string'),
    releasedAt: localTimestamp('released_at'),
    trackCount: integer('track_count'),
    catalogNumber: text('catalog_number'),
    territories: integer('territories'),
    stores: integer('stores'),
    createdAt: isoTimestamp('created_at').notNull(),
    updatedAt: isoTimestamp('updated_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.orgId, t.labelId, t.upc] })],
);

/**
 * The metadata of a recording (D-238, 0039): one row per ISRC, what the screens show; no history. Navigation only: the
 * calculation never reads it.
 */
export const trackMeta = s.table(
  'track_meta',
  {
    orgId: text('org_id').notNull(),
    isrc: text('isrc').notNull(),
    title: text('title'),
    version: text('version'),
    artists: text('artists'),
    durationMs: integer('duration_ms'),
    explicit: boolean('explicit'),
    releaseDate: date('release_date', { mode: 'string' }),
    coverUrl: text('cover_url'),
    primaryPlatform: text('primary_platform'),
    updatedAt: isoTimestamp('updated_at').notNull(),
    updatedBy: text('updated_by').notNull(),
  },
  (t) => [primaryKey({ columns: [t.orgId, t.isrc] })],
);

/** What was found on each platform for an ISRC (D-238, 0039): 1 : N, unique by (isrc, platform, platform id). */
export const trackPlatforms = s.table('track_platforms', {
  orgId: text('org_id').notNull(),
  id: text('id').primaryKey(),
  isrc: text('isrc').notNull(),
  platform: text('platform').notNull(),
  platformId: text('platform_id'),
  url: text('url'),
  albumId: text('album_id'),
  albumUrl: text('album_url'),
  upc: text('upc'),
  title: text('title'),
  artists: text('artists'),
  durationMs: integer('duration_ms'),
  explicit: boolean('explicit'),
  releaseDate: date('release_date', { mode: 'string' }),
  coverUrl: text('cover_url'),
  status: text('status', { enum: ['found', 'not_found', 'error'] }).notNull(),
  source: text('source').notNull(),
  raw: jsonb('raw').$type<unknown>(),
  fetchedAt: isoTimestamp('fetched_at'),
  updatedAt: isoTimestamp('updated_at').notNull(),
  updatedBy: text('updated_by').notNull(),
});

/**
 * The metadata of a release (D-265, 0040): one row per UPC, what the screens show; the title as the platform gives it
 * (no version cut off); no history. Navigation only: the calculation never reads it.
 */
export const releaseMeta = s.table(
  'release_meta',
  {
    orgId: text('org_id').notNull(),
    upc: text('upc').notNull(),
    title: text('title'),
    artists: text('artists'),
    releaseType: text('release_type'),
    trackCount: integer('track_count'),
    releaseDate: date('release_date', { mode: 'string' }),
    coverUrl: text('cover_url'),
    primaryPlatform: text('primary_platform'),
    updatedAt: isoTimestamp('updated_at').notNull(),
    updatedBy: text('updated_by').notNull(),
  },
  (t) => [primaryKey({ columns: [t.orgId, t.upc] })],
);

/** What was found on each platform for a release (D-265, 0040): 1 : N, unique by (upc, platform, platform id). */
export const releasePlatforms = s.table('release_platforms', {
  orgId: text('org_id').notNull(),
  id: text('id').primaryKey(),
  upc: text('upc').notNull(),
  platform: text('platform').notNull(),
  platformId: text('platform_id'),
  url: text('url'),
  title: text('title'),
  artists: text('artists'),
  releaseType: text('release_type'),
  trackCount: integer('track_count'),
  releaseDate: date('release_date', { mode: 'string' }),
  coverUrl: text('cover_url'),
  status: text('status', { enum: ['found', 'not_found', 'error'] }).notNull(),
  source: text('source').notNull(),
  updatedAt: isoTimestamp('updated_at').notNull(),
  updatedBy: text('updated_by').notNull(),
});
