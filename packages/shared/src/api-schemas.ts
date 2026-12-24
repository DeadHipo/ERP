import { z } from 'zod';
import { TRACK_PLATFORMS, TRACK_PLATFORM_STATUSES } from './track-platforms';
import { RELEASE_TYPES } from './release-types';
import { DOCUMENT_KINDS } from './document-kinds';
import { LABEL_SOURCES, OPERATION_KINDS } from './operation-kinds';
import { BUYOUT_DEAL_STATES } from './buyouts';

// Request schemas of the JSON API. Shared by the Express routes (validation) and the React client (typed calls).
// This file must only depend on zod (and the plain lists of this package) so the browser bundle can import it.

const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'expected YYYY-MM');
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'expected YYYY-MM-DD');
const percent = z.string().regex(/^\d+(\.\d+)?$/, 'expected a decimal percent');
const usd = z.string().regex(/^-?\d+(\.\d{1,2})?$/, 'expected USD with up to 2 decimals');

export const periodQuery = z.object({
  from: month.optional().describe('First month of the period, YYYY-MM'),
  to: month.optional().describe('Last month of the period, YYYY-MM'),
  basis: z.enum(['report', 'sales']).optional().describe('report: months of the reports (default); sales: months of the sales'),
});
export type PeriodQuery = z.infer<typeof periodQuery>;

/**
 * The label view (D-168): the id of an own label. The answer is restricted to the label's book (its units, the
 * pseudonyms and owners visible under it, the operations and advertising under it); without it: «Все» (every label).
 */
export const labelQuery = z.object({
  label: z.string().optional().describe('Id of an own label: the answer restricted to that label (D-168); 404 unknown'),
});
/** D-425: one book of the label (the money is kept per book). */
export const bookQuery = z.object({
  book: z.string().optional().describe('Id of a book of the label (D-425): the money of that book alone; without it every book of the label; a book of another label is 400 book_not_of_label, unknown 404'),
});
export const labelPeriodQuery = periodQuery.extend(labelQuery.shape).extend(bookQuery.shape);
/** `GET /zero/participants/:id/balance` (D-304, D-307): `detail=1` adds the breakdown (tracks, publishing, operations, advances, ads). */
export const zeroBalanceQuery = labelQuery.extend({
  detail: z.enum(['0', '1']).optional().describe('1 = also the breakdown of the position (D-307)'),
});
/**
 * The paging of the long lists (D-177). Without both the answer of a session is the whole list as before; with one of
 * them, and always for the read token, it is a page with `total`, `limit`, `offset`.
 */
export const pageQuery = z.object({
  limit: z.coerce.number().int().min(1).max(500).optional().describe('Rows of the page, 1-500 (default 50 when paged)'),
  offset: z.coerce.number().int().min(0).optional().describe('Rows to skip from the start of the list (default 0)'),
});
export type LabelQuery = z.infer<typeof labelQuery>;

export const createOwnerBody = z.object({
  name: z.string().min(1),
  kind: z.enum(['label', 'person']),
  ipi: z.string().nullish(),
  aliases: z.array(z.string()).optional(),
  /** Create even if records with the same name exist (operator chose "add new"). */
  force: z.boolean().optional(),
});

export const createArtistBody = z.object({
  pseudonym: z.string().min(1),
  ownerId: z.string().nullish(),
  force: z.boolean().optional(),
});

export const assignOwnerBody = z.object({ ownerId: z.string() });

export const createTrackBody = z.object({
  title: z.string().min(1),
  isrc: z.string().nullish(),
  upc: z.string().nullish(),
});

/** Identifiers and/or the free note of a track; send what changes (a null/empty note clears it). */
export const updateTrackBody = z
  .object({
    isrc: z.string().nullable().optional(),
    upc: z.string().nullable().optional(),
    note: z.string().nullable().optional(),
  })
  .refine(
    (b) => b.isrc !== undefined || b.upc !== undefined || b.note !== undefined,
    'isrc, upc or note is required',
  )
  .refine((b) => (b.isrc === undefined) === (b.upc === undefined), 'isrc and upc are sent together');

/** The kinds of a document (`document-kinds.ts`, D-172: + `label_decision`). */
export const documentKind = z.enum(DOCUMENT_KINDS);

export const createDocumentBody = z.object({
  kind: documentKind,
  title: z.string().min(1),
  fileRef: z.string().nullish(),
  ownerId: z.string().nullish(),
  requiresApproval: z.boolean(),
  labelId: z
    .string()
    .min(1)
    .nullish()
    .describe('The own label of the document (D-169); none = any label. 404 unknown, 400 label_not_own'),
});
/** `PATCH /documents/:id`: sets or clears (null = any label) the own label of a document (D-169). */
export const setDocumentLabelBody = z.object({
  labelId: z.string().min(1).nullable().describe('Id of an own label; null = any label'),
});

export const attachFileBody = z.object({ fileRef: z.string().min(1) });
export const approveBody = z.object({ by: z.string().min(1).default('manager') });

export const createContractBody = z.object({
  ownerId: z.string(),
  documentId: z.string(),
  number: z.string().nullish(),
  artistIds: z.array(z.string()),
  /** D-176: the payout threshold of the contract in cents; empty = the organization's default. */
  payoutThresholdCents: z.number().int().min(0).nullish(),
});

export const shareSpec = z
  .object({
    artistId: z.string().optional().describe('Only this pseudonym (id)'),
    newArtistPseudonym: z.string().optional(),
    percent,
    documentId: z.string().nullish(),
    isMc: z.boolean().optional().describe('D-216: an MC row: it keeps its percent but does not bear the pool carves of other MCs (default false)'),
  })
  .refine((s) => !!s.artistId || !!s.newArtistPseudonym, 'artistId or newArtistPseudonym is required');

export const createSplitBody = z.object({
  isrc: z.string().min(1),
  validFrom: date,
  validTo: date.nullish(),
  shares: z.array(shareSpec),
  documentId: z.string().nullish(),
  note: z.string().nullish(),
});

export const changeSplitBody = z.object({
  isrc: z.string().min(1),
  from: date,
  shares: z.array(shareSpec),
  documentId: z.string().min(1),
  note: z.string().nullish(),
});

// ---- the buyout registry of the master (D-321, D-322) ----

export const buyoutsQuery = z.object({
  ownerId: z.string().optional().describe('The deals of this owner (the party of the contract)'),
  artistId: z.string().optional().describe('The deals with an item of this pseudonym (live or cancelled)'),
  isrc: z.string().optional().describe('The deals with an item on this ISRC (live or cancelled)'),
  state: z.enum(BUYOUT_DEAL_STATES).optional().describe('The computed state of the deal'),
});

/** One pair ISRC × the seller's pseudonym of a deal. */
export const buyoutItemSpec = z.object({
  isrc: z.string().min(1),
  artistId: z.string().min(1).describe('The pseudonym of the seller: of the owner of the deal'),
  boughtPoints: percent.nullish().describe('Points of the seller\'s share bought (0 < p ≤ 100, up to 6 decimals); absent / null = the whole share'),
  buyoutDate: date.describe('The date of the buyout (any day)'),
  startDate: date.nullish().describe('From when it acts (the money takes its whole month); default the buyout date; 1970-01-01 = «с самого начала»; never after the buyout date'),
});

export const createBuyoutBody = z.object({
  ownerId: z.string().min(1).describe('The owner who sells: the party of the contract'),
  buyerLabelId: z.string().nullish().describe('The buying own label (not the label the request acts under: the registry is of the organization)'),
  documentId: z.string().nullish().describe('A document of kind buyout of the same owner or of no owner; absent = «ждёт договора»'),
  note: z.string().nullish(),
  items: z.array(buyoutItemSpec).optional().describe('Items added with the deal (all or nothing)'),
});

export const updateBuyoutBody = z.object({
  documentId: z.string().nullish().describe('null = «ждёт договора» again'),
  note: z.string().nullish(),
  buyerLabelId: z.string().nullish().describe('The buying own label; null clears it'),
});

export const addBuyoutItemsBody = z.object({ items: z.array(buyoutItemSpec).min(1) });

export const cancelBuyoutBody = z.object({ reason: z.string().trim().min(1).describe('Why it is cancelled (required)') });

/** `POST /buyouts/:id/closing` (D-335): the closing of one seller in one book; 0 removes it. */
export const setBuyoutClosingBody = z.object({
  artistId: z.string().min(1).describe('The seller (a pseudonym of a live item of the deal)'),
  bookLabelId: z.string().min(1).optional().describe('The own label of the book the closing lands in (its only book; with several books name bookId)'),
  bookId: z.string().min(1).optional().describe('The book the closing lands in (D-425)'),
  amount: z.string().regex(/^\d+(\.\d{1,2})?$/, 'expected a non-negative USD amount with up to 2 decimals').describe('What the seller\'s position gains (USD ≥ 0; 0 removes the closing)'),
  comment: z.string().trim().max(500).nullish(),
});

export const confirmSplitBody = z.object({ documentId: z.string().min(1) });

export const publishingTermsBody = z.object({
  ownerId: z.string(),
  percent,
  validFrom: date,
  documentId: z.string().nullish(),
  operationType: z.string().min(1).optional(),
});

export const scopeSchema = z.object({
  kind: z.enum(['any', 'master', 'publishing', 'master_publishing', 'isrcs']),
  isrcs: z.array(z.string()).optional(),
  excludeIsrcs: z.array(z.string()).optional(),
});

export const createOperationBody = z.object({
  kind: z
    .enum(['payout', 'advance', 'deduction', 'credit', 'return', 'forgiveness', 'buyout', 'writeoff', 'adjustment'])
    .optional()
    .describe(
      'The kind (D-173); without it the kind is derived from direction, sign, scope and ref as before; buyout, writeoff and adjustment only explicitly. A payout only migrated (else 422 use_payout_button), a return and a forgiveness only by their actions (400 use_return_action / use_forgive_action); 400 kind_direction, kind_sign, owner_required, artist_required, scope_required, scope_forbidden, writeoff_area, document_kind; 422 writeoff_exceeds',
    ),
  direction: z.enum(['in', 'out']),
  amount: usd,
  artistId: z.string().nullish().describe('The pseudonym the operation belongs to (D-362): required for every kind, 400 artist_required without it; its owner becomes the owner of the operation (422 artist_without_owner)'),
  ownerId: z.string().nullish().describe('Optional cross-check: must be the owner of the pseudonym'),
  date,
  period: z.string().nullish(),
  scope: scopeSchema.nullish(),
  documentId: z.string().nullish(),
  paymentProofId: z.string().nullish(),
  operationRef: z.string().nullish(),
  comment: z.string().min(1),
  labelId: z.string().nullish().describe('The own label the operation belongs to (D-168): required (or bookId), 400 label_required without it'),
  bookId: z.string().nullish().describe('The book of the label the record goes into (D-425); a label with one book needs none, with several 400 book_required; a book of another label 400 book_not_of_label'),
  area: z
    .enum(['master', 'publishing'])
    .optional()
    .describe('The area of the book (D-173): master by default; a write-off is always publishing (400 writeoff_area otherwise)'),
  cutId: z.string().nullish().describe('The cut the operation is attributed to (D-198): a cut of its label (409 cut_label_mismatch); it enters that cut and every later one whatever its date'),
});

export const createPayoutBody = z.object({
  labelId: z.string().optional().describe('The own label the payout is made under (D-168): pays the payable of its book; 400 label_required without it'),
  bookId: z.string().optional().describe('The book that is paid (D-425): each book is paid by its own payout; a label with several books needs it (400 book_required)'),
  comment: z.string().optional(),
  area: z
    .enum(['master', 'publishing', 'all'])
    .optional()
    .describe('The area paid (D-173): all by default (the whole position of the pseudonym, D-291); master / publishing pay min(position in the area, the whole position) floored to cents'),
  artistId: z
    .string()
    .min(1)
    .optional()
    .describe('D-291, D-362: the pseudonym of the owner that is paid (required, 400 artist_required without it): its position in the book (both areas unless area is named), recorded on the pseudonym; the checks of the owner apply'),
});
/** `PATCH /settlements/operations/:id` (D-168): the label of an existing operation; the reason is required (D-173). */
export const setOperationLabelBody = z.object({
  labelId: z.string().min(1),
  bookId: z.string().min(1).optional().describe('The book of that label the operation moves to (D-425); a label with one book needs none'),
  reason: z.string().optional().describe('Why the label changes (D-173): required, 400 reason_required without it; kept in the audit summary'),
});
export const proofBody = z.object({ fileRef: z.string().min(1), title: z.string().optional() });
export const deactivateBody = z.object({ reason: z.string().min(1), transferFailed: z.boolean().optional() });
export const deferredBody = z.object({ deferred: z.boolean() });
export const returnBody = z.object({ fileRef: z.string().min(1), date, comment: z.string().min(1) });
/**
 * `POST /settlements/operations/:id/forgive` (D-173): the forgiveness of an advance from a date. The amount is at most
 * the unrecouped part (422 forgiveness_exceeds), the date not before the advance (422 forgiveness_before_advance).
 */
export const forgiveBody = z.object({
  amount: usd.describe('Positive USD, at most the unrecouped part of the advance'),
  date,
  documentId: z.string().min(1).describe('The basis: adjustment_basis, contract, other or label_decision of the owner'),
  comment: z.string().min(1),
});

export const queueQuery = z.object({
  account: z.string().optional().describe('The Believe account'),
  month: month.optional().describe('One report month, YYYY-MM'),
  ownerId: z.string().optional().describe('Only this owner (id)'),
  q: z.string().optional().describe('Text to find: a case-insensitive part of the name or title'),
  limit: z.coerce.number().int().min(1).max(500).default(50).describe('Rows of the page'),
  offset: z.coerce.number().int().min(0).default(0).describe('Rows to skip from the start of the list'),
  ...periodQuery.shape,
  ...labelQuery.shape,
});

export const listQuery = z.object({
  limit: z.coerce.number().int().min(1).max(5000).optional().describe('Rows of the page'),
  isrc: z.string().optional().describe('Only this ISRC'),
  artistId: z.string().optional().describe('Only this pseudonym (id)'),
  ownerId: z.string().optional().describe('Only this owner (id)'),
  /** Paging of `/splits` and `/participations` (N18). */
  offset: z.coerce.number().int().min(0).optional().describe('Rows to skip from the start of the list'),
  /** `/splits` only: `unconfirmed` = the document is missing or not approved. */
  status: z.enum(['unconfirmed']).optional().describe('unconfirmed: the document is missing or not approved'),
});

/**
 * `GET /participations` (D-285, P16): the filters of `listQuery` plus `q` (a substring of the ISRC without dashes and
 * spaces, of the title of the track meta or catalog, of the pseudonym or of the pseudonym it comes from) and `document`
 * (`approved`; `unconfirmed` = attached but not approved; `none` = no document).
 */
export const participationsQuery = listQuery.extend({
  q: z.string().optional().describe('A substring of the ISRC, the track title, the pseudonym or the source pseudonym'),
  document: z
    .enum(['approved', 'unconfirmed', 'none'])
    .optional()
    .describe('approved | unconfirmed (attached, not approved) | none (no document)'),
});

/** `GET /documents` (N12): all filters optional; `q` is a case-insensitive substring of the title. */
export const documentsQuery = z.object({
  ownerId: z.string().optional().describe('Only this owner (id)'),
  status: z.enum(['not_attached', 'not_approved', 'approved']).optional().describe('Only documents in this state'),
  kind: documentKind.optional().describe('Only documents of this kind'),
  q: z.string().optional().describe('Text to find: a case-insensitive part of the name or title'),
  ...pageQuery.shape,
  ...labelQuery.shape,
});

const flag = z.enum(['true', 'false']);

/** `GET /settlements/operations` (N14): filters; `from` / `to` are inclusive operation dates. */
export const operationsQuery = z.object({
  ownerId: z.string().optional().describe('Only this owner (id)'),
  artistId: z.string().optional().describe('Only this pseudonym (id)'),
  meaning: z
    .enum(['payout', 'recoupable_payout', 'deduction', 'credit', 'return'])
    .optional()
    .describe('The alias of `kind` (D-173): `recoupable_payout` = `advance`; `kind` wins when both are given'),
  kind: z.enum(OPERATION_KINDS).optional().describe('The stored kind (D-173)'),
  labelSource: z
    .enum([...LABEL_SOURCES, 'none'])
    .optional()
    .describe('Who set the label (D-173): one, default (the history put under 0to8 by default, D-168), operator, payout; none = not marked'),
  direction: z.enum(['in', 'out']).optional().describe('in or out'),
  needsProof: flag.optional().describe('true: payouts (out) that are active and have no payment proof'),
  active: flag.optional().describe('true: only active rows; false: only deactivated'),
  from: date.optional().describe('First day or month of the period'),
  to: date.optional().describe('Last day or month of the period'),
  ...pageQuery.shape,
  ...labelQuery.shape,
  ...bookQuery.shape,
});

/** `GET /owners`, `GET /artists`: the list, restricted to the owners / pseudonyms visible under a label (D-168). */
export const ownersQuery = labelQuery.extend(pageQuery.shape);
export const artistsQuery = labelQuery.extend(pageQuery.shape);
/**
 * `GET /artists/catalog` (D-336, P11): one page of the pseudonyms, found, filtered and sorted on the server, as the
 * catalogs of the tracks and the releases; their master money is `POST /money/master/query` (scope artists, grain artist).
 */
export const artistCatalogQuery = labelQuery.extend({
  ...pageQuery.shape,
  q: z.string().max(200).optional().describe('D-336: text to find (any case) in the pseudonym or the name of its owner'),
  status: z.enum(['no_owner', 'unconfirmed', 'confirmed']).optional().describe('D-336: only the pseudonyms of this status'),
  sublabel: z
    .string()
    .max(64)
    .optional()
    .describe('D-336: only the pseudonyms with a split row or a participation (any period) on an ISRC of a live term of this sublabel; 404 unknown'),
  sort: z.enum(['pseudonym', 'owner', 'tracks']).optional().describe('D-336: the order: by pseudonym (default), by the name of the owner (none last) or by the number of tracks'),
  dir: z.enum(['asc', 'desc']).optional().describe('D-336: the direction of the order (default asc)'),
});

/** `GET /search` (N10): `kinds` is a comma list of owners, artists, tracks, documents, labels. */
export const searchQuery = z.object({
  q: z.string().trim().min(1).describe('Text to find: part of a name, alias, pseudonym, title, ISRC or UPC'),
  kinds: z.string().optional().describe('Comma-separated: owners, artists, tracks, documents, labels; without it every kind'),
});

/** Lines of the Believe report files (the `lines` view). `fileId` is a comma-separated list of file ids. */
export const sourceLinesQuery = z.object({
  fileId: z.string().optional().describe('Only these Believe files: comma-separated ids'),
  isrc: z.string().optional().describe('Only this ISRC'),
  upc: z.string().optional().describe('Only this UPC'),
  platform: z.string().optional().describe('Only this store'),
  country: z.string().optional().describe('Only this country'),
  /** '(none)' asks for the empty subscription type. */
  subscriptionType: z.string().optional().describe('Only this subscription type'),
  salesType: z.string().optional().describe('Only this sales type'),
  releaseType: z.string().optional().describe('Only this release type'),
  salesFrom: month.optional().describe('First sales month, YYYY-MM'),
  salesTo: month.optional().describe('Last sales month, YYYY-MM'),
  sort: z.enum(['net', 'gross', 'quantity', 'reportingMonth', 'salesMonth', 'isrc']).optional().describe('The column to sort by'),
  dir: z.enum(['asc', 'desc']).optional().describe('The direction of the sort'),
  limit: z.coerce.number().int().min(1).max(1000).optional().describe('Rows of the page'),
  offset: z.coerce.number().int().min(0).optional().describe('Rows to skip from the start of the list'),
  ...labelQuery.shape,
});
export type SourceLinesQuery = z.infer<typeof sourceLinesQuery>;

export const sourceFacetsQuery = z.object({ fileId: z.string().optional().describe('Only these Believe files: comma-separated ids'), ...labelQuery.shape });

/** `GET /sources/files`: under a label (`label=`) the files and statements loaded under it (D-169). */
export const sourceFilesQuery = labelQuery;

/**
 * `POST /sources/believe`: the own label the file is loaded under (D-169). Optional here so that
 * a missing label is the facade's 400 `label_required`, not a `validation_error`; checked before the body is received.
 */
export const uploadLabelQuery = z.object({
  label: z
    .string()
    .optional()
    .describe('Id of the own label the file is loaded under (D-169); 400 label_required without it, 404 unknown'),
  book: z
    .string()
    .optional()
    .describe('Id of the book of the label the file goes into (D-425); a label with one book needs none, with several 400 book_required'),
});

/** The operator's decision (D-183): this songwriter of publishing v2 is this owner. */
export const pubV2LinkBody = z.object({
  songwriterId: z.string().min(1),
  ownerId: z.string().min(1),
  artistId: z
    .string()
    .min(1)
    .nullable()
    .optional()
    .describe('D-313: the pseudonym of that owner the songwriter\'s own lines land on; null takes it away; absent = kept'),
  registrar: z
    .boolean()
    .optional()
    .describe('D-313: the rights-holder is a registrar of the label: its songs take their shares from the master split of their track, else are the label\'s; absent = kept'),
});

/** A new percent of an owner from a date (D-185): the open term closes. */
export const pubV2TermBody = z.object({
  ownerId: z.string().min(1),
  percent: z.string().min(1),
  validFrom: z.string().min(1),
  documentId: z.string().nullable().optional(),
  isrc: z.string().nullable().optional().describe('D-192: the term of one track (a buyout, special terms); absent = the owner\'s own percent'),
  basis: z.string().nullable().optional().describe('D-192: what the term rests on (the contract, the share sold)'),
});

/** The cancellation of a mistaken term (D-188): why. */
export const pubV2TermCancelBody = z.object({ reason: z.string().min(1) });

/** The operator's decision (D-184): the whole set of ISRCs of a song; an empty list clears it. */
export const pubV2SongIsrcsBody = z.object({ isrcs: z.array(z.string().min(1)) });

/**
 * D-279: the owner of one song (its songwriter's link stays for the other songs); null takes the song's own link away.
 */
export const pubV2SongOwnerBody = z.object({
  ownerId: z.string().min(1).nullable().describe('Id of a person-owner; null = the songwriter\'s link decides again'),
});

/**
 * D-287: a new version of the split of one song from a month; `rows: null` removes every version of the song.
 */
export const pubV2SongSplitBody = z.object({
  validFrom: date.optional().describe('The first month the version acts in (floored to the month start); required with rows'),
  rows: z
    .array(
      z.object({
        artistId: z.string().min(1).describe('Id of a pseudonym whose owner is a person'),
        share: z.string().min(1).describe('The share of the song in percent: above 0, up to 100, 6 decimals'),
      }),
    )
    .nullable()
    .describe('The pseudonyms and their shares (sum up to 100, the rest is the label\'s; empty = the whole song is the label\'s); null = remove every version'),
  note: z.string().optional(),
});

/**
 * D-317: the source of the shares of one song, set as one decision. `track` = the song follows the master split of
 * this ISRC (a registrar's song only); `manual` = a song split from a month; `buyout` = the whole song is the label's
 * from a month; `default` = nothing of its own: the songwriter's link, or the label for a registrar's song.
 */
export const pubV2SongSourceBody = z.object({
  kind: z.enum(['track', 'manual', 'buyout', 'default']),
  isrc: z.string().min(1).optional().describe('track: the one ISRC of the song (its original release)'),
  validFrom: date.optional().describe('manual and buyout: the first month the version acts in (floored to the month start)'),
  rows: z
    .array(
      z.object({
        artistId: z.string().min(1).describe('Id of a pseudonym whose owner is a person'),
        share: z.string().min(1).describe('The share of the song in percent: above 0, up to 100'),
      }),
    )
    .optional()
    .describe('manual: the pseudonyms and their shares (sum up to 100, the rest is the label\'s)'),
  note: z.string().optional(),
});

/** The upload of a report summary (D-182): `replace=1` takes the quarters over from the loaded files of the label. */
export const pubV2UploadQuery = uploadLabelQuery.extend({
  replace: z
    .enum(['0', '1'])
    .default('0')
    .describe('1 = the quarters already loaded under the label are replaced by this file; 0 = 409 period_loaded'),
  expectReplaces: z
    .string()
    .optional()
    .describe(
      'D-312: the ids (comma-separated, empty = none) of the files the preview said this load replaces (`replaces` of POST /publishing-v2/files/preview); when the loaded files of the quarter differ, 409 preview_stale and nothing is written. Omitted = no check',
    ),
});

/**
 * `POST /splits/import` (D-172): the own label of the import and the mode; `dryRun=1` (default) is the preview, `0` the
 * apply. The label is optional here so that a missing one is the facade's 400 `label_required`.
 */
export const splitImportQuery = z.object({
  ...uploadLabelQuery.shape,
  dryRun: z.enum(['0', '1']).default('1').describe('1 = preview (nothing is written, no audit row), 0 = apply (all or nothing)'),
});

export const mapWriterBody = z.object({ ownerId: z.string().nullish(), createNew: z.boolean().optional() });

// ---- labels (D-125, D-129) ----

/** An own label (D-232: the only kind; a sublabel is the register, D-217). */
export const createLabelBody = z.object({ name: z.string().min(1) });
export const addAliasBody = z.object({ alias: z.string().min(1) });
/** `POST /labels/:id/accounts` (D-168): a Believe account of an own label. */
export const addAccountBody = z.object({ account: z.string().min(1) });
/** `POST /labels/:id/books` (D-425): a new book of a label, empty; its cabinets are Believe accounts of the label. */
export const createBookBody = z.object({
  name: z.string().trim().min(1).max(200).describe('The name of the book, unique in the organization'),
  cabinets: z.array(z.string().trim().min(1)).max(50).optional().describe('The Believe accounts whose reports may be loaded into the book'),
});
/** `PATCH /labels/books/:id` (D-425). */
export const renameBookBody = z.object({ name: z.string().trim().min(1).max(200) });
export const closeValidToBody = z.object({ validTo: date });

// ---- participations (D-126, D-129) ----

export const participationBase = z.enum(['net', 'bucket']);
export const fundedFrom = z.enum(['top', 'artist_pool', 'artist_share', 'label_share']);
export const createParticipationBody = z.object({
  isrc: z.string().min(1),
  artistId: z.string().min(1),
  percent,
  base: participationBase,
  fundedFrom,
  fromArtistId: z.string().nullish(),
  validFrom: date,
  validTo: date.nullish(),
  documentId: z.string().nullish(),
  note: z.string().nullish(),
});

// ---- audit (D-140) ----

export const auditQuery = z.object({
  entityId: z.string().optional().describe('Only the writes that touched this record (id)'),
  limit: z.coerce.number().int().min(1).max(500).optional().describe('Rows of the page'),
  label: z
    .string()
    .optional()
    .describe('Id of an own label: only the writes recorded under it (D-169; writes without a label only without it); 404 unknown'),
});
export type AuditQuery = z.infer<typeof auditQuery>;

// ---- money aggregates (D-142) ----

/** `GET /owners/payables`: the period only shapes `waitingBreakdown`; the totals are all-time like the balance. */
export const payablesQuery = labelPeriodQuery.extend({
  ...pageQuery.shape,
  ids: z
    .string()
    .optional()
    .describe('Comma-separated owner ids (at most 200): only these owners, from a calculation of the units of their reach (D-163)'),
});

/** `GET /artists/balances` (P11, D-167): the money of a list of pseudonyms from one calculation of their union reach. */
export const artistBalancesQuery = labelPeriodQuery.extend({
  ...pageQuery.shape,
  ids: z
    .string()
    .optional()
    .describe('Comma-separated artist ids (at most 200): only these pseudonyms, from a calculation of the units of their reach (D-167); without it every pseudonym from the full calculation'),
});

/** `GET /tracks/summary`: only the units of one Believe account and/or one report month. */
export const trackSummaryQuery = z.object({
  ...pageQuery.shape,
  account: z.string().optional().describe('The Believe account'),
  month: month.optional().describe('One report month, YYYY-MM'),
  isrcs: z
    .string()
    .optional()
    .describe('Comma-separated ISRCs (at most 500): only these tracks, from a calculation of their units alone (D-162)'),
  ...labelQuery.shape,
});
/** `POST /tracks/query` (D-246): the ISRCs whose directory is asked; a read, sent as a POST for the length of the list. */
export const tracksQueryBody = z.object({
  isrcs: z
    .array(z.string().max(32))
    .min(1)
    .max(1000)
    .describe('The ISRCs to describe, 1 to 1000 (dashes, spaces and case are ignored; a repeated one counts once in the answer)'),
});
/**
 * `POST /money/master/query?label=` (D-248): which master money is asked (a release or a list of ISRCs), how the rows
 * are grouped and the report months; a read, sent as a POST for the length of the list. The label is in the query
 * ONLY: every object is strict, so a key the route does not read (a `labelId`, an `items[]`, which the label check of
 * the chain would count as the label of the request) is `400 validation_error`, never ignored.
 */
export const masterQueryBody = z.strictObject({
  scope: z.discriminatedUnion('kind', [
    z.strictObject({
      kind: z.literal('release').describe('release: the money of the lines of one UPC that carry an ISRC'),
      upc: z.string().min(1).max(32).describe('The UPC of the release'),
    }),
    z.strictObject({
      kind: z.literal('upcs').describe('upcs (D-272): the money of a list of UPCs, each as the scope release of that UPC'),
      upcs: z
        .array(z.string().min(1).max(32))
        .max(5000)
        .describe('The UPCs, at most 5000 (a repeated one counts once); [] = no rows, no calculation'),
    }),
    z.strictObject({
      kind: z.literal('artists').describe('artists (D-336): the money of the units of the reach of a list of pseudonyms (their split rows, participations and advertising), or of every ISRC when the list is not given'),
      ids: z
        .array(z.string().min(1).max(64))
        .max(500)
        .optional()
        .describe('The pseudonym ids, at most 500 (a merged id stands for its survivor; an unknown one is ignored); not given = every pseudonym; [] = no rows, no calculation. At the grain artist only these pseudonyms have rows'),
    }),
    z.strictObject({
      kind: z.literal('isrcs').describe('isrcs: the money of a list of ISRCs, or of every ISRC when the list is not given'),
      isrcs: z
        .array(z.string().max(32))
        .max(5000)
        .optional()
        .describe(
          'The ISRCs, at most 5000 (dashes, spaces and case are ignored; a repeated one counts once); not given = every ISRC, under a label every ISRC of its files; [] = no rows, no calculation',
        ),
    }),
  ]),
  grain: z
    .enum(['isrc', 'month', 'isrc,month', 'upc', 'artist', 'artist,isrc'])
    .describe(
      'What a row is: isrc = one per ISRC, month = one per report month, isrc,month = one per ISRC and report month, upc = one per UPC (D-272), artist = one per pseudonym with an allocation: its own B and C after the splits, the carves and the buyouts, net = B + C, ours 0 (D-336); artist,isrc = the same per pseudonym and ISRC (D-337)',
    ),
  period: z
    .strictObject({
      from: month.optional().describe('First report month, YYYY-MM, inclusive; none = no lower bound'),
      to: month.optional().describe('Last report month, YYYY-MM, inclusive; none = no upper bound; before `from` = no rows'),
    })
    .optional(),
  sublabelId: z
    .string()
    .min(1)
    .max(64)
    .optional()
    .describe('D-336: only the units of an ISRC in a report month of a live term of this sublabel (from inclusive, to exclusive); 404 unknown'),
});
export type MasterQueryBody = z.infer<typeof masterQueryBody>;
export const masterQueryQuery = labelQuery;
export const trackCatalogQuery = labelQuery.extend({
  ...pageQuery.shape,
  q: z
    .string()
    .max(200)
    .optional()
    .describe('D-262: text to find (any case) in the title of the track meta, a pseudonym of a split row or participation, or the ISRC (dashes and spaces ignored)'),
  sort: z.enum(['isrc', 'title']).optional().describe('D-262: the order of the list: by ISRC (default) or by the shown title (`displayTitleOf`); a track without a title is last'),
  dir: z.enum(['asc', 'desc']).optional().describe('D-262: the direction of the order (default asc); a track without a title stays last'),
});

/** `GET /splits/catalog` (D-283, P15): one page of the ISRCs of the splits page, found, filtered and sorted on the server. */
export const splitCatalogQuery = trackCatalogQuery.extend({
  artistId: z.string().max(64).optional().describe('D-283: only the ISRCs with a split row or a participation of this pseudonym (id), any period'),
  state: z
    .enum(['split', 'unconfirmed', 'none', 'participation'])
    .optional()
    .describe('D-283: split = has a split; unconfirmed = a split whose document is missing or not approved; none = no split; participation = has a participation'),
});

/** `POST /splits/query` (D-283): the splits and participations of some ISRCs. */
export const splitsQueryBody = z.object({
  isrcs: z
    .array(z.string().max(32))
    .min(1)
    .max(1000)
    .describe('The ISRCs to describe, 1 to 1000 (dashes, spaces and case are ignored; a repeated one counts once)'),
});

/** `GET /releases/catalog` (D-271): one page of the UPCs of the catalog of the releases. */
export const releaseCatalogQuery = labelQuery.extend({
  ...pageQuery.shape,
  q: z.string().max(200).optional().describe('D-271: text to find (any case) in the shown title of the release or in the UPC (spaces and dashes ignored)'),
  sort: z
    .enum(['upc', 'title', 'date'])
    .optional()
    .describe('D-271: the order: by UPC (default), by the shown title (`displayReleaseTitleOf`) or by the release date (the meta, else the registry row); no title or date last'),
  dir: z.enum(['asc', 'desc']).optional().describe('D-271: the direction of the order (default asc); no title or date stays last'),
});
/** `POST /releases/query` (D-271): the UPCs whose directory is asked; a read, sent as a POST for the length of the list. */
export const releasesQueryBody = z.object({
  upcs: z.array(z.string().max(32)).min(1).max(1000).describe('The UPCs to describe, 1 to 1000 (11 to 14 digits; a repeated one counts once)'),
});

export const releaseQuery = labelQuery;

// ---- advertising expenses (D-155, D-156, D-340) ----

/** A USD amount of an expense: > 0, up to 12 decimals (the precision of the money, D-340). */
export const adAmount = z.string().regex(/^\d+(\.\d{1,12})?$/, 'expected a positive USD amount with up to 12 decimals');
export const recoveryPercent = z.string().regex(/^\d+(\.\d{1,2})?$/, 'expected 0..100 with up to 2 decimals');

export const adExpenseInput = z
  .object({
    isrc: z.string().describe('The track the expense is bound to (its split decides the parts), required (row error isrc_required)'),
    month: month.describe('The month of the expense, YYYY-MM'),
    amount: adAmount.describe('USD, > 0, up to 12 decimals'),
    labelId: z.string().optional().describe('The payer (D-169): the own label whose book the expense charges; required (row error label_required)'),
    bookId: z.string().optional().describe('The book of the payer the expense charges (D-425); a label with one book needs none (row error book_required with several)'),
    comment: z.string().max(2000).optional().describe('Free text'),
  })
  .strict();
/**
 * `POST /ads/preview` and `POST /ads/apply` (D-342): a batch of expenses (facts). The fields of the old record
 * (percent, pseudonym, scope, external ref, bearer) are refused by the strict item (400).
 */
export const adsBatchBody = z.strictObject({
  items: z.array(adExpenseInput).min(1).max(20000).describe('The expenses, 1 to 20000; the apply writes all of them or none'),
});
export const updateAdBody = z
  .object({
    labelId: z.string().min(1).optional().describe('The payer (D-169): an own label'),
    bookId: z.string().min(1).optional().describe('The book the expense charges (D-425)'),
    comment: z.string().optional().describe('Free text'),
  })
  .strict()
  .refine((b) => b.labelId !== undefined || b.bookId !== undefined || b.comment !== undefined, 'labelId, bookId or comment');
export const deactivateAdBody = z.object({ reason: z.string().min(1).describe('Why the record is deactivated (not kept in the audit)') });
export const adsQuery = z.object({
  isrc: z.string().optional().describe('Only this ISRC'),
  from: month.optional().describe('First month of the period'),
  to: month.optional().describe('Last month of the period'),
  includeInactive: z.enum(['true', 'false']).optional().describe('true: deactivated records too'),
  limit: z.coerce.number().int().min(1).max(5000).optional().describe('Rows of the page'),
  offset: z.coerce.number().int().min(0).optional().describe('Rows to skip from the start of the list'),
  ...labelQuery.shape,
  ...bookQuery.shape,
});
/** `GET /ads/catalog` (D-342): one page of the ISRCs with active expenses, found, filtered and sorted on the server. */
export const adsCatalogQuery = labelQuery.extend({
  ...pageQuery.shape,
  q: z
    .string()
    .max(200)
    .optional()
    .describe('Text to find (any case) in the title of the track meta, a pseudonym of a split row or participation, or the ISRC (dashes and spaces ignored), as GET /tracks/catalog'),
  artistId: z.string().max(64).optional().describe('Only the ISRCs where this pseudonym has a split row in any version (the way from the artist card)'),
  from: month.optional().describe('Only the expenses of this month or later, YYYY-MM'),
  to: month.optional().describe('Only the expenses of this month or earlier, YYYY-MM'),
  hasTerm: z.enum(['true', 'false']).optional().describe('true: only the ISRCs with a no-recoup rule (in force or closed, not cancelled); false: only those without'),
  sort: z.enum(['isrc', 'title', 'spend']).optional().describe('The order: by ISRC (default), by the shown title (no title last) or by the sum of the expenses'),
  dir: z.enum(['asc', 'desc']).optional().describe('The direction of the order (default asc)'),
});
export const ADS_MONEY_GRAINS = ['isrc', 'month', 'isrc,month', 'artist', 'artist,isrc', 'artist,isrc,month', 'bearer'] as const;
/** `POST /money/ads/query` (D-342): the allocation of the advertising as rows; a read sent as a POST. */
export const adsMoneyQueryQuery = labelQuery;
export const adsMoneyQueryBody = z.strictObject({
  isrcs: z
    .array(z.string().max(32))
    .min(1)
    .max(1000)
    .optional()
    .describe('The ISRCs, 1 to 1000 (a repeated one counts once); absent = every ISRC with an expense under the other filters (the totals of the page)'),
  from: month.optional().describe('Only the expenses of this month or later, YYYY-MM'),
  to: month.optional().describe('Only the expenses of this month or earlier, YYYY-MM'),
  artistIds: z
    .array(z.string().max(64))
    .min(1)
    .max(1000)
    .optional()
    .describe('Only the parts of these pseudonyms (the rows without a pseudonym, no_split / no_artist, are left out)'),
  grain: z.enum(ADS_MONEY_GRAINS).describe('The rows: per ISRC, month, ISRC and month, pseudonym, pseudonym and ISRC, pseudonym, ISRC and month, or bearer of the unrecovered part'),
});
/** `GET /ads/recoup-terms` (D-342): the no-recoup rules. */
export const recoupTermsQuery = z.object({
  artistId: z.string().max(64).optional().describe('Only the rules of this pseudonym'),
  isrc: z.string().max(32).optional().describe('Only the rules of this ISRC'),
  at: month.optional().describe('Only the rules in force this month, YYYY-MM'),
  bearerSublabelId: z.string().max(64).optional().describe('Only the rules whose bearer is this sublabel'),
  includeCancelled: z.enum(['true', 'false']).optional().describe('true: the cancelled rules too'),
  ...pageQuery.shape,
});
const recoupTermSetAction = z.strictObject({
  action: z.literal('set').describe('set: a new rule (it may replace an open one from its first month)'),
  artistId: z.string().min(1).max(64).describe('The pseudonym whose part the rule recovers (404 when unknown)'),
  isrc: z.string().max(32).describe('The ISRC of the rule (required)'),
  recoveryPercent: recoveryPercent.describe('What the pseudonym recovers of its part, 0..100 (0 = nothing), up to 2 decimals'),
  from: month.describe('The first month, YYYY-MM'),
  to: month.nullable().optional().describe('The last month in force, inclusive, YYYY-MM; absent or null = open'),
  bearerSublabelId: z.string().max(64).nullable().optional().describe('Who bears the unrecovered part in the reports: a sublabel of the register (404 when unknown); absent = the sublabel of the ISRC, else the payer'),
  comment: z.string().max(2000).optional().describe('The basis of the rule, free text'),
});
const recoupTermCloseAction = z.strictObject({
  action: z.literal('close').describe('close: the rule ends after a month'),
  id: z.string().min(1).max(64).describe('The rule to close'),
  lastMonth: month.describe('The last month in force, inclusive, YYYY-MM'),
});
const recoupTermCancelAction = z.strictObject({
  action: z.literal('cancel').describe('cancel: the rule never acted (the past is recalculated)'),
  id: z.string().min(1).max(64).describe('The rule to cancel'),
  reason: z.string().min(1).max(2000).describe('Why the rule is cancelled'),
});
export const recoupTermAction = z.discriminatedUnion('action', [recoupTermSetAction, recoupTermCloseAction, recoupTermCancelAction]);
export const RECOUP_TERM_CLASSES = ['new', 'replaces', 'unchanged', 'overlap', 'closes', 'cancels', 'error'] as const;
export const recoupTermsPreviewBody = z.strictObject({
  items: z.array(recoupTermAction).min(1).max(1000).describe('The actions, 1 to 1000, in order: each sees the earlier ones'),
});
export const recoupTermsApplyBody = z.strictObject({
  items: recoupTermsPreviewBody.shape.items,
  expected: z
    .array(z.enum(RECOUP_TERM_CLASSES))
    .describe('The class of every action as the preview showed it, in the order of items (another class now: 409 recoup_terms_changed)'),
});
export const updateRecoupTermBody = z.strictObject({ comment: z.string().max(2000).describe('The new basis of the rule (money unchanged)') });

// ---- the login and the organizations (stage 2, D-170) ----

/**
 * `POST /auth/login`: the login is compared in lower case; `orgId` chooses the organization of a user with several
 * memberships (D-171: without it `409 org_choice_required`).
 */
export const loginBody = z.object({
  login: z.string().trim().toLowerCase().min(1).max(64),
  password: z.string().min(1).max(200),
  orgId: z.string().min(1).max(64).optional(),
});
/** `POST /orgs`: the name is unique without regard to case (409 org_name_taken); the id comes from the server. */
export const createOrgBody = z.object({ name: z.string().trim().min(1).max(200) });
/** `POST /auth/password` (D-171): the user's own password; the other sessions are revoked. */
export const changeOwnPasswordBody = z.object({
  current: z.string().min(1).max(200),
  next: z.string().min(1).max(200),
});
/** The role of a member of an organization (D-171). */
export const memberRole = z.enum(['org_admin', 'label_manager']);
/**
 * `POST /orgs/:id/users` (D-171): a new user as a member of that organization with a role; a `label_manager` needs at
 * least one own label, an `org_admin` none (409 login_taken, 404 not_found for a label).
 */
export const createMemberUserBody = z.object({
  login: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9._-]{3,64}$/),
  password: z.string().min(1).max(200),
  role: memberRole,
  labelIds: z.array(z.string().min(1)).default([]),
});
const loginOf = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9._-]{3,64}$/);
/**
 * `POST /orgs/:id/members` (D-171): an existing user (by login) becomes a member (404 not_found for an unknown login,
 * 409 already_member, 400 validation_error for a system administrator).
 */
export const addMemberBody = z.object({
  login: loginOf,
  role: memberRole,
  labelIds: z.array(z.string().min(1)).default([]),
});
/**
 * `PATCH /users/:id`, `PATCH /orgs/:id/users/:userId` (D-171): the role, the labels of a manager (replaced as a whole)
 * and `active` (the membership; false suspends it and ends its sessions in this organization). 409 last_org_admin.
 */
export const updateMemberBody = z
  .object({
    role: memberRole.optional(),
    labelIds: z.array(z.string().min(1)).optional(),
    active: z.boolean().optional(),
  })
  .refine((b) => b.role !== undefined || b.labelIds !== undefined || b.active !== undefined, {
    message: 'Nothing to change: role, labelIds or active',
  });
/** `POST /users/:id/password`, `POST /system/users/:id/password` (D-171): a new password; every session ends. */
export const setPasswordBody = z.object({ password: z.string().min(1).max(200) });
/** `PATCH /system/users/:id` (D-171): disable (every session ends) or enable a user everywhere. */
export const updateSystemUserBody = z.object({ disabled: z.boolean() });
/**
 * `POST /support` (D-171): the organization administrator grants a system administrator (by login) support access until
 * `expiresAt` (at most 7 days ahead; default 24 h); `write` allows writes (never approve, pay or admin).
 */
export const grantSupportBody = z.object({
  login: loginOf,
  expiresAt: z.iso.datetime({ offset: true }).optional(),
  write: z.boolean().default(false),
});

// ---- the label history of an ISRC (D-172) ----

/** `POST /tracks/:isrc/label` (D-172): an operator interval `[from, to)` floored to the month start (M52); the same `from` as an operator interval replaces it. */
// ---- the metadata of a recording (D-238): navigation, not money ----

const trackPlatformEnum = z.enum(TRACK_PLATFORMS);
const httpUrlField = z.string().max(2000).regex(/^https?:\/\/\S+$/i, 'expected an http(s) link');
const durationMs = z.number().int().positive().max(24 * 3600 * 1000);

/** `PATCH /tracks/:isrc/meta`: the fields sent are set (null clears one), the fields left out keep their value. */
export const trackMetaBody = z.object({
  title: z.string().max(500).nullable().optional().describe('The title as on the platforms, with the version'),
  version: z.string().max(200).nullable().optional().describe('The version, like «Slowed»'),
  artists: z.string().max(1000).nullable().optional(),
  durationMs: durationMs.nullable().optional().describe('Milliseconds'),
  explicit: z.boolean().nullable().optional(),
  releaseDate: date.nullable().optional(),
  coverUrl: httpUrlField.nullable().optional(),
  primaryPlatform: trackPlatformEnum.nullable().optional().describe('The platform the shown values come from'),
});

const trackPlatformFields = {
  platformId: z.string().max(200).nullable().optional().describe('The id of the track on the platform'),
  url: httpUrlField.nullable().optional(),
  albumId: z.string().max(200).nullable().optional(),
  albumUrl: httpUrlField.nullable().optional(),
  upc: z.string().max(20).nullable().optional(),
  title: z.string().max(500).nullable().optional(),
  artists: z.string().max(1000).nullable().optional(),
  durationMs: durationMs.nullable().optional(),
  explicit: z.boolean().nullable().optional(),
  releaseDate: date.nullable().optional(),
  coverUrl: httpUrlField.nullable().optional(),
  status: z.enum(TRACK_PLATFORM_STATUSES).optional().describe('found (default), not_found, error'),
  source: z.string().max(100).optional().describe('Who brought it: manual (default), isrc-lookup, …'),
  raw: z.unknown().optional().describe('The original answer of the lookup, kept as it is'),
  fetchedAt: z.string().max(40).nullable().optional().describe('When it was looked up (ISO 8601)'),
};
/** `POST /tracks/:isrc/platforms`: a platform entry. */
export const trackPlatformBody = z.object({ platform: trackPlatformEnum, ...trackPlatformFields });
/** `PATCH /tracks/platforms/:id`: the fields sent change (null clears one). */
export const trackPlatformPatchBody = z.object({ platform: trackPlatformEnum.optional(), ...trackPlatformFields });

// ---- the metadata of a release (D-265, D-266): navigation, not money ----

const releaseTypeEnum = z.enum(RELEASE_TYPES);
const trackCount = z.number().int().positive().max(1000);

/** `PATCH /releases/:upc/meta`: the fields sent are set (null clears one), the fields left out keep their value. */
export const releaseMetaBody = z.object({
  title: z.string().max(500).nullable().optional().describe('The title of the release as on the platforms (kept as given, no version cut off)'),
  artists: z.string().max(1000).nullable().optional().describe('The artists of the release, as on the platforms'),
  releaseType: releaseTypeEnum.nullable().optional().describe('single, album or compilation'),
  trackCount: trackCount.nullable().optional().describe('The number of tracks of the release'),
  releaseDate: date.nullable().optional(),
  coverUrl: httpUrlField.nullable().optional(),
  primaryPlatform: trackPlatformEnum.nullable().optional().describe('The platform the shown values come from'),
});

const releasePlatformFields = {
  platformId: z.string().max(200).nullable().optional().describe('The id of the release on the platform'),
  url: httpUrlField.nullable().optional().describe('The link to the release on the platform'),
  title: z.string().max(500).nullable().optional(),
  artists: z.string().max(1000).nullable().optional(),
  releaseType: releaseTypeEnum.nullable().optional(),
  trackCount: trackCount.nullable().optional(),
  releaseDate: date.nullable().optional(),
  coverUrl: httpUrlField.nullable().optional(),
  status: z.enum(TRACK_PLATFORM_STATUSES).optional().describe('found (default), not_found, error'),
  source: z.string().max(100).optional().describe('Who brought it: manual (default), isrc-lookup, …'),
};
/** `POST /releases/:upc/platforms`: a platform entry of a release. */
export const releasePlatformBody = z.object({ platform: trackPlatformEnum, ...releasePlatformFields });
/** `PATCH /releases/platforms/:id`: the fields sent change (null clears one). */
export const releasePlatformPatchBody = z.object({ platform: trackPlatformEnum.optional(), ...releasePlatformFields });

export const setTrackLabelBody = z.object({
  labelId: z.string().min(1),
  from: date,
  to: date.nullish(),
  note: z.string().max(500).nullish(),
});

// ---- the assumption (D-172) ----

/**
 * `POST /splits/assume` (D-172): one `assumption` document under the own label `labelId` for the splits of a group
 * without a document; the group is exactly one of `isrcs` (every version of each ISRC) or `splitIds`. The reason is the
 * document title («Допущение: …», at most 200 characters), never copied to the audit.
 */
export const assumeSplitsBody = z
  .object({
    /** Required: missing = `400 label_required` (the facade's answer, as for an operation). */
    labelId: z.string().optional(),
    isrcs: z.array(z.string().min(1)).max(5000).optional(),
    splitIds: z.array(z.string().min(1)).max(5000).optional(),
    reason: z.string().trim().min(3).max(2000),
  })
  .refine((b) => (b.isrcs === undefined) !== (b.splitIds === undefined), 'Exactly one of isrcs or splitIds');

// ---- the release registry (D-172) ----

/** `GET /releases/registry`: under a label its rows (`label=`), under «Все» every label's; `q` filters UPC, title, version, artist, catalog number. */
// ---- the release registry: preview and apply (D-195) ----

/** `POST /releases/preview`: the label of the registry and the reader of the file. */
export const releasePreviewQuery = uploadLabelQuery.extend({
  source: z.enum(['believe']).default('believe').describe('The format of the export (D-195): believe = the Believe release export'),
});

const releaseUpc = z.string().regex(/^[0-9]{8,14}$/, 'expected the digits of a UPC');
/** The fields of one release, as the preview gives them and the apply writes them. */
export const releaseFields = z.object({
  releaseTitle: z.string(),
  version: z.string().nullable(),
  artistString: z.string().nullable(),
  labelString: z.string().nullable(),
  releasedAt: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/, 'expected YYYY-MM-DDTHH:MM:SS')
    .nullable()
    .describe('The release time of the export, no zone (D-195)'),
  trackCount: z.number().int().min(0).nullable(),
  catalogNumber: z.string().nullable(),
  territories: z.number().int().nullable(),
  stores: z.number().int().nullable(),
});
/** `POST /releases/preview/apply`: the changes of the preview the operator accepted. */
export const releaseApplyBody = z.object({
  changes: z
    .array(
      z.object({
        upc: releaseUpc,
        action: z.enum(['create', 'update']),
        release: releaseFields,
        before: releaseFields.nullable().describe('The registry row the preview saw (null for a create): a row changed since is 409 release_changed'),
      }),
    )
    .min(1)
    .max(20_000),
});

export const releaseRegistryQuery = z.object({ q: z.string().optional().describe('Text to find in the title, the artist or the UPC'), ...labelQuery.shape });

// ---- the onboarding checklist (D-172) ----

/** `GET /onboarding`: the label is required (under «Все» = `400 label_required`). */
export const onboardingQuery = labelQuery;

// ---- the operation import (D-173 §1.5) ----

/** `POST /settlements/operations/import`: the label (checked before the body), the preview flag, a default basis document. */
export const operationImportQuery = z.object({
  ...uploadLabelQuery.shape,
  dryRun: z.enum(['0', '1']).default('1').describe('1 = preview (nothing is written, no audit row), 0 = apply (all or nothing)'),
  documentId: z
    .string()
    .optional()
    .describe('The basis document of the rows without a `document` cell whose kind takes one (advance, deduction, credit, buyout, writeoff, adjustment)'),
});

// ---- the admission (D-176) ----

export const admissionQuery = z.object({
  ownerId: z.string().optional().describe('Only this owner (id)'),
  label: z.string().optional().describe('Id of an own label: the owners of the book and the holds / answers of it (or of every book); a manager must name one'),
  active: z.enum(['true', 'false']).optional().describe('true (default): only the active rows; false: every row'),
  ...bookQuery.shape,
});
export const setPayeeBody = z.object({
  ownerId: z.string(),
  channel: z.enum(['tipalti', 'easystaff', 'other']),
  payeeRef: z.string().trim().max(200).nullish(),
  status: z.enum(['confirmed', 'proposed']).optional(),
  basis: z.string().trim().min(1).max(2000),
  validFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'expected YYYY-MM-DD'),
  source: z.string().max(200).nullish(),
});
export const createHoldBody = z.object({
  ownerId: z.string(),
  artistId: z.string().min(1).nullish().describe('D-292, D-362: the pseudonym of the owner the hold is on (required, 400 artist_required without it): it closes the payout of this pseudonym'),
  labelId: z.string().nullish().describe('The label the hold acts in; empty = every book'),
  bookId: z.string().nullish().describe('The book the hold acts in (D-425); a label with one book needs none'),
  kind: z.enum(['decision', 'artist_request', 'question', 'dispute']),
  blocks: z.boolean().optional().describe('Default: true, a dispute false'),
  reason: z.string().trim().min(1).max(4000),
  releaseWhen: z.string().trim().max(2000).nullish(),
  amount: usd.nullish(),
  period: z.string().trim().max(100).nullish(),
  reviewOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'expected YYYY-MM-DD').nullish(),
  since: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'expected YYYY-MM-DD').optional(),
  source: z.string().max(200).nullish(),
});
export const createAnswerBody = z.object({
  ownerId: z.string(),
  artistId: z.string().min(1).nullish().describe('D-362: the pseudonym of the owner whose payout the answer lets through (required, 400 artist_required without it)'),
  labelId: z.string().nullish(),
  due: usd.describe('The payable amount the answer holds for'),
  decision: z.enum(['pay', 'pay_task']),
  why: z.string().trim().min(1).max(4000),
  about: z.string().trim().max(2000).default(''),
  answeredBy: z.string().trim().min(1).max(200),
  source: z.string().max(200).nullish(),
});
export const reasonBody = z.object({ reason: z.string().trim().min(1).max(2000) });
export const contractThresholdBody = z.object({ payoutThresholdCents: z.number().int().min(0).nullable() });


// ---- the payroll stage: asOf, the area, the payroll export (D-173) ----

const asOfShape = {
  asOf: month
    .optional()
    .describe('YYYY-MM (D-173): the balance as of the end of that month: units and statements of report months ≤ asOf, operations and positions dated ≤ its last day, advertising of months ≤ asOf; document statuses are those of now'),
};
const readArea = z
  .enum(['master', 'publishing', 'all'])
  .optional()
  .describe('The area of the payout gate (D-173): without it all (the book); master / publishing: the gate pays min(payable of the area, payable of the book); the money fields stay the book');

/** `GET /owners/:id/balance` (D-173): the label period query with `asOf` and the area of the gate. */
export const balanceQuery = labelPeriodQuery.extend({
  ...asOfShape,
  area: readArea,
  cut: z.string().optional().describe('Id of a cut (D-208): the balance at that cut, the book of its label (its bounds, the operations up to its date or attributed to it); never with asOf'),
});
/** `GET /owners/payables` (D-173): with `asOf` and the area of the gate (the money fields of a row stay the book, FIX-7). */
export const payablesAsOfQuery = payablesQuery.extend({ ...asOfShape, area: readArea });

export const PAYROLL_SHEETS = ['payroll', 'waiting', 'buyouts', 'control'] as const;
/** `GET /owners/payroll` (D-173 §1.4): the payroll of one label; json or csv (one sheet). */
export const payrollQuery = z.object({
  ...pageQuery.shape,
  label: z.string().optional().describe('Id of an own label (required: 400 label_required; the payroll is the book of a label)'),
  ...bookQuery.shape,
  ...asOfShape,
  area: z.enum(['master', 'publishing', 'all']).default('master').describe('The area of the payroll: master by default (the button), publishing, all'),
  format: z.enum(['json', 'csv']).default('json').describe('json: every sheet; csv: one sheet (UTF-8 with BOM, `;`, every field quoted, decimal point)'),
  sheet: z.enum(PAYROLL_SHEETS).default('payroll').describe('The sheet of the csv'),
});
export type PayrollQuery = z.infer<typeof payrollQuery>;

// ---- the cuts (D-198): a label's book at a moment ----

/** `GET /settlements/cuts`: the cuts of one book, or of every book. */
export const cutListQuery = z.object({ label: z.string().optional().describe('Id of an own label; without it every book'), ...bookQuery.shape });

const cutBounds = {
  masterTo: date.optional().describe('Believe: report months before this day are inside (floored to the first day of its month; default the month of cutDate)'),
  publishingTo: date.optional().describe('Publishing: report months (a quarter by its last month) before this day are inside (default the month of cutDate)'),
  adsTo: date.optional().describe('Advertising: months before this day are inside (default masterTo)'),
  comment: z.string().trim().max(2000).optional(),
};

/** `POST /settlements/cuts`: a new cut of a book; the bounds default from the date. */
export const createCutBody = z.object({
  labelId: z.string().min(1).describe('Id of an own label: the book of the cut'),
  bookId: z.string().min(1).optional().describe('The book of the cut (D-425); a label with one book needs none'),
  name: z.string().trim().min(1).max(200),
  cutDate: date.describe('The moment: operations dated up to this day are inside'),
  ...cutBounds,
});

/** `PATCH /settlements/cuts/:id`: the name, the date, the bounds, the comment (the label never changes). */
export const updateCutBody = z
  .object({ name: z.string().trim().min(1).max(200).optional(), cutDate: date.optional(), ...cutBounds })
  .refine((b) => Object.keys(b).length > 0, 'nothing to change');

/** `GET /settlements/cuts/:id/state`: `all=true` lists the settled positions too. */
export const cutStateQuery = z.object({
  all: z.enum(['true', 'false']).optional().describe('true: every position; default: only |balance| ≥ 0.01'),
  ids: z.string().optional().describe('Comma-separated owner ids (at most 200, D-206): only these owners of the book, calculated over the units of their reach; total and unsettled are then of them'),
});

/** `POST /settlements/operations/:id/cut`: attribute the operation to a cut of its label, or take it back (null). */
export const setOperationCutBody = z.object({ cutId: z.string().min(1).nullable() });

/** `POST /settlements/cuts/:id/transfer`: move a position's balance at the cut to after it, as two adjustments. */
export const cutTransferBody = z.object({
  ownerId: z.string().min(1),
  artistId: z.string().min(1).nullish().describe("The pseudonym of the position; without it the owner's own position"),
  documentId: z.string().min(1).describe('The basis document of the two adjustments (D-173); both rows are dated the day after the cut'),
  comment: z.string().trim().max(2000).optional(),
});

// ---- The sublabels (D-217, D-218): a register of names and the terms of a sublabel on a track ----

/** A new sublabel or a new name: unique in the organization without case. */
export const sublabelNameBody = z.object({ name: z.string().min(1).max(200) });

/** The terms: of one sublabel, of one ISRC (the history of a track), in force in a month, without a document. */
export const sublabelTermsQuery = z.object({
  sublabel: z.string().min(1).optional().describe('Id of a sublabel'),
  isrc: z.string().min(1).optional().describe('One track: its history'),
  month: month.optional().describe('Only the terms in force on the first day of this month'),
  noDocument: z.enum(['0', '1']).optional().describe('1 = only the terms without a document (their money waits)'),
  withCancelled: z.enum(['0', '1']).optional().describe('1 = the cancelled terms too'),
});

/** The preview or the apply of a batch of terms (D-218). */
export const sublabelTermsAddQuery = z.object({
  dryRun: z.enum(['0', '1']).default('1').describe('1 = preview (nothing is written, no audit row), 0 = apply (all or nothing)'),
});

/**
 * A batch of terms of one sublabel: the percent of the label share after the artists and the participations and the
 * first month, for every track or per track; a date is floored to its month (M52); one document for the batch (none =
 * the money waits). At most 5 000 tracks.
 */
export const sublabelTermsBody = z.object({
  documentId: z.string().min(1).nullable().optional(),
  percent: z.string().min(1).describe('Percent of the label share, above 0, at most 100'),
  validFrom: z.string().min(1).describe('YYYY-MM or YYYY-MM-DD, floored to the month'),
  validTo: z.string().min(1).nullable().optional().describe('Exclusive end, floored to the month; none = open'),
  note: z.string().max(2000).nullable().optional(),
  items: z
    .array(
      z.object({
        isrc: z.string().min(1),
        percent: z.string().min(1).nullable().optional(),
        validFrom: z.string().min(1).nullable().optional(),
        validTo: z.string().min(1).nullable().optional(),
      }),
    )
    .min(1)
    .max(5000),
});

/** The end of an open term (exclusive, floored to the month). */
export const sublabelTermCloseBody = z.object({ validTo: z.string().min(1).describe('YYYY-MM or YYYY-MM-DD') });

/** The cancellation of a mistaken term: why. */
export const sublabelTermCancelBody = z.object({ reason: z.string().min(1).max(2000) });

/** A document attached to terms that have none. */
export const sublabelTermsDocumentBody = z.object({ ids: z.array(z.string().min(1)).min(1).max(5000), documentId: z.string().min(1) });

/** The report of a sublabel by its terms (D-219): a report-month range; csv = one sheet. */
export const sublabelReportQuery = z.object({
  from: month.optional().describe('First report month, YYYY-MM'),
  to: month.optional().describe('Last report month, YYYY-MM'),
  format: z.enum(['json', 'csv']).default('json').describe('json, or csv: one sheet (UTF-8 with BOM, `;`, every field quoted)'),
});

/** The hints (D-219, D-224): the tracks under a sublabel's label string in months no term covers. */
export const sublabelSuggestionsQuery = z.object({ month: month.optional().describe('One report month, YYYY-MM; none = every loaded month (D-224)') });
