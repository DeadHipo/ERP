import { z } from 'zod';
import { SPLIT_IMPORT_ACTIONS, SPLIT_IMPORT_ISSUE_CODES, type SplitImportIssueCode } from './split-import';
import { LABEL_SOURCES, OPERATION_KINDS } from './operation-kinds';
import { OPERATION_IMPORT_ACTIONS, OPERATION_IMPORT_ISSUE_CODES, type OperationImportIssueCode } from './operation-import';
import { BUYOUT_DEAL_STATES, BUYOUT_ITEM_STATES } from './buyouts';

// Response bodies of the JSON API (the contract of /api/v1). Shared by the server (OpenAPI, contract tests) and the
// React client (types). Money and percents are exact decimal strings; dates are YYYY-MM-DD, months YYYY-MM.
// This file must only depend on zod (and the plain lists of this package) so the browser bundle can import it.

const money = z.string().describe('Exact decimal string');

/** What a paged answer adds (D-177): absent on the whole list of a session. */
const pageFields = {
  total: z.number().int().optional().describe('Rows of the whole list, before limit and offset (D-177)'),
  limit: z.number().int().optional().describe('The size of this page (D-177)'),
  offset: z.number().int().optional().describe('The rows skipped before this page (D-177)'),
};
/** A list that is a bare array unless paged: the whole list of a session, or the page (D-177). */
export const listOrPage = <T extends z.ZodType>(item: T) =>
  z.union([
    z.array(item),
    z.object({ total: z.number().int(), limit: z.number().int(), offset: z.number().int(), items: z.array(item) }),
  ]);
const date = z.string().describe('YYYY-MM-DD');
const month = z.string().describe('YYYY-MM');
const timestamp = z.string().describe('ISO 8601 timestamp');

/** What the fields mean, one text per name (D-178): the same field says the same thing in every answer. */
const D = {
  ownerId: 'Id of the owner: the legal side (contract, payee) of the pseudonym the record names (D-362)',
  ownerName: 'Name of the owner',
  artistId: 'Id of the pseudonym (artist)',
  pseudonym: 'The artist name in the registry',
  isrc: 'The ISRC of the recording: splits and money are per ISRC',
  upc: 'The UPC of the release',
  documentId: 'The document that confirms this record; null = none',
  isMc: 'D-216: an MC row: it keeps its percent but does not bear the pool carves of other MCs',
  documentStatus: 'not_attached | not_approved | approved | missing: only approved confirms money',
  ruleId: 'Id of the split, participation or label rule',
  reportingMonth: 'The month of the report: splits are chosen by it',
  salesMonth: 'The month of the sales inside the report',
  account: 'The Believe account of the file',
  fileId: 'Id of the Believe file',
  labelName: 'The label by name',
  labelId: 'Id of the own label',
  ourLabelId: 'Id of the own label the Believe label string leads to',
  ourLabelName: 'Name of the own label the Believe label string leads to',
  validFrom: 'First day in force (always the first day of a month)',
  validTo: 'First day no longer in force (exclusive); null = open-ended',
  net: 'Net income, USD',
  gross: 'Gross income, USD',
  quantity: 'Streams or sales of the line',
  platform: 'The store of the line',
  country: 'The country of the line',
  currency: 'The currency of the report',
  subscriptionType: 'The subscription type of the report line',
  salesType: 'The sales type of the report line',
  releaseType: 'The release type of the report line',
  artistName: 'The artist text of the report',
  trackTitle: 'The track title of the report',
  reportId: 'The report id of Believe',
  earned: 'Confirmed income (category B): allocated, with approved documents',
  waiting: 'Money that waits (category C): allocated but not confirmed, not in payable',
  recouped: 'Income kept to repay advances and deductions',
  unrecouped: 'What advances and deductions still have to recoup',
  recoupedFromMaster: 'Part of the master income of this pseudonym consumed by recoupment',
  adsCharged: 'Advertising charged, taken off payable at once (D-157)',
  paid: 'Counted payouts (with a payment proof, or migrated)',
  returns: 'Counted returns of payouts, added back to payable',
  credits: 'Counted credits, added to payable',
  buyouts: 'Counted buyouts: neither paid nor in payable',
  writtenOff: 'Counted publishing write-offs, taken off payable',
  adjustments: '−Σ counted adjustments, added to payable with their sign',
  forgiven: 'The effective forgiveness of advances: reduces what is unrecouped, not payable',
  payable: 'What can be paid today: earned − recouped − paid − adsCharged + returns + credits + adjustments − writtenOff; may be negative',
  payableShown: 'What is paid (D-181): Σ of the positive positions of the pseudonyms and of the owner\'s own; max(payable, 0) for an owner with one pseudonym',
  payableNegative: 'Some position is negative: a pseudonym\'s or the owner\'s own (computed by the backend)',
  A_received: 'A: the money received, net of the reports or payable of the statements',
  B_notOurs: 'B: confirmed money of owners',
  C_waiting: 'C: money that waits',
  ourShare: 'The share of the label that is ours',
  labelShare: 'What stays with the label on the unit',
  ours: 'The label share that is ours',
  lineCount: 'Lines of the file',
  netTotal: 'Net of the file',
  grossTotal: 'Gross of the file',
  totalPayable: 'Total Payable of the statement',
  trackCount: 'Tracks of the release',
  hasSplit: 'The ISRC has a split',
  hasParticipations: 'The ISRC has participations',
  catalogLabelName: 'Name of the label of the open label-history interval; not the book',
  bookLabelName: 'Name of the book',
  recipientPseudonym: 'The pseudonym of the sublabel that receives it',
  fromPseudonym: 'The pseudonym funding an artist_share',
  sublabelName: 'The sublabel of the Believe label string',
  writerNorm: 'The writer name as compared',
  displayName: 'The writer name as written',
  resolution: 'How the writer is linked: mapped, unmapped, ambiguous, external',
  recoveredFromArtists: 'The part charged to the pseudonyms',
  borneBySublabels: 'The unrecovered part borne by sublabels',
  borneByUs: 'The unrecovered part borne by the label',
  noSplit: 'Expenses of ISRCs without a split at the month',
  recoveryPercent: 'The part of the expense charged to the pseudonyms',
  unrecovered: 'The part not charged to the pseudonyms',
  paidAlready: 'What the owner was already paid',
  belowThreshold: 'The row is below the payout threshold',
  blockedByOtherLabel: 'A payout of another label blocks this one',
  operationId: 'Id of the operation',
  amountCents: 'Integer cents, USD',
  masterCents: 'The master part, integer cents',
  publishingCents: 'The publishing part, integer cents',
  firstMonth: 'The first report month',
  lastMonth: 'The last report month',
  bookLabelId: 'The book: the own label the file was loaded under',
  periodFrom: 'First month of the period; null = from the start',
  periodTo: 'Last month of the period; null = to the end',
  basis: 'report: months of the reports (default); sales: months of the sales',
  scopeKind: 'any, master, publishing, master_publishing, isrcs: which income may recoup it',
  A: 'A: the money received',
  B: 'B: confirmed money of owners',
  C: 'C: money that waits',
  adId: 'Id of the advertising expense',
  allowed: 'The payout can be made now',
  answeredBy: 'Who answered',
  approvedAt: 'When the document was approved',
  approvedBy: 'Who approved the document',
  area: 'master, publishing or all',
  assumptionBasis: 'Why it waits as an assumption: its document; null = not an assumption',
  bookBMatches: 'bookB equals reconciliationB',
  catalogNumber: 'The catalog number of the release',
  channel: 'The payment channel',
  confirmed: 'The owner has an approved contract or label decision',
  counted: 'The operation counts in the money',
  decision: 'pay: pay the amount; pay_task: pay after the task named in why',
  defaultLabelOperations: 'Operations under the default label of the history',
  discrepancy: 'A − B − C − ours: must be 0',
  externalRef: 'The id in the outer system; a repeat import is skipped by it',
  fundedFrom: 'The bucket the participation is funded from',
  generatedAtSource: 'The generation time as written in the statement',
  inactive: 'Deactivated rows',
  incomeBookLabelName: 'Name of the book of the ISRC income',
  isrcsInUnits: 'Distinct ISRCs of the UPC in the units',
  label: 'The label by name',
  layer: 'The name of the layer',
  mergedLines: 'How many lines of the report were summed',
  meaning: 'The alias of the kind before D-173',
  migration: 'Carried over from the old system',
  missing: 'The part the bucket could not fund: it is not money',
  operator: 'The login of the operator',
  origin: 'How the record appeared (a loader, the operator)',
  ourShareNoSplit: 'The label share of the units without a split: it waits in C no_split',
  participationId: 'Id of the participation',
  payableExact: 'payable before it was floored to cents',
  percent: 'The percent applied',
  period: 'The period it is about',
  reason: 'Why, as entered',
  recipientArtistId: 'The pseudonym of the sublabel that receives it',
  relabelledOperations: 'Operations the operator relabelled',
  releaseTitle: 'The release title of the report',
  releasedReason: 'Why the hold was released',
  reportTitle: 'The title in the report',
  role: 'holder: the rights-holder; songwriter: an author',
  rowKind: 'pseudonym: one nick, with its position and the gate of its payout (D-365); owner: the publishing of the owner without a pseudonym; total: the owner (the legal side) in the book',
  shareOfPayout: 'The part of this payout',
  source: 'Where the record came from',
  splitId: 'Id of the split',
  statementId: 'Id of the B17 statement',
  stores: 'Stores of the release',
  territories: 'Territories of the release',
  trackId: 'Id of the track',
  units: 'Units of calculation (ISRC, UPC, report month, sales month)',
  withoutIsrc: 'The part of lines without an ISRC',
  participations: 'Participations that name this artist',
  rows: 'All rows',
} as const;

// ---- category C reasons ----

/**
 * Why money waits (category C), one list for the reconciliation, the balance and the pages (D-127). Master:
 * split_unconfirmed, rule_unconfirmed, assumption, artist_without_owner, owner_unconfirmed, label_unmapped,
 * unknown_pair, no_isrc; publishing: writer_unmapped, publishing_terms_unconfirmed (owner_unconfirmed too).
 */
export const C_REASONS = [
  'split_unconfirmed',
  'rule_unconfirmed',
  'assumption',
  'artist_without_owner',
  'owner_unconfirmed',
  'label_unmapped',
  'no_split',
  'unknown_pair',
  'no_isrc',
  'publishing_terms_unconfirmed',
  'writer_unmapped',
] as const;
export const cReasonSchema = z.enum(C_REASONS);
export type CReason = z.infer<typeof cReasonSchema>;
const cBreakdown = z.partialRecord(cReasonSchema, money).describe('Category C by reason');

// ---- errors ----

export const errorBody = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    statusCode: z.number().int(),
    details: z.unknown().optional(),
    /** The id of the request (also the header `X-Request-Id`); always present on a 500 (D-170). */
    requestId: z.string().optional(),
  }),
});

// ---- module 1: owners, artists, tracks, documents, contracts ----

export const ownerSchema = z.object({
  id: z.string(),
  name: z.string(),
  kind: z.enum(['label', 'person']).describe('person, or a label: a sublabel, a company, a buyer'),
  ipi: z.string().nullable().describe('The IPI number of a writer'),
  status: z.enum(['confirmed', 'waiting_documents']).describe('confirmed: has an approved contract; waiting_documents: its money waits'),
  origin: z.string().describe('How the record appeared (a loader, the operator)'),
  aliases: z.array(z.string()).describe('Other names of the owner, used to link writers'),
  createdAt: timestamp,
});
export type Owner = z.infer<typeof ownerSchema>;

export const trackSchema = z.object({
  id: z.string(),
  isrc: z.string().nullable().describe(D.isrc),
  upc: z.string().nullable().describe(D.upc),
  title: z.string(),
  note: z.string().nullable(),
});
export type Track = z.infer<typeof trackSchema>;

export const artistSchema = z.object({
  id: z.string(),
  pseudonym: z.string().describe(D.pseudonym),
  ownerId: z.string().nullable().describe(D.ownerId),
  status: z.enum(['confirmed', 'unconfirmed', 'no_owner']).describe('The state of the owner of the pseudonym: confirmed, unconfirmed, or no owner at all'),
  origin: z.string().describe('How the record appeared (a loader, the operator)'),
});
export type Artist = z.infer<typeof artistSchema>;

/**
 * A row of P11 (D-167), without `origin`: the owner, the
 * distinct tracks it is on, its open split rows and participations, the contracts naming it, the open rows without a
 * document. No money (`GET /artists/balances`).
 */
export const artistListItemSchema = artistSchema.omit({ origin: true }).extend({
  owner: z.object({ id: z.string(), name: z.string(), status: z.enum(['confirmed', 'waiting_documents']) }).nullable(),
  tracks: z.number().int().describe('Distinct tracks the pseudonym is on: registry links, split rows and participations, by every id'),
  splitRows: z.number().int().describe('Split rows of the pseudonym not closed by today'),
  participations: z.number().int().describe('Participations of the pseudonym not closed by today'),
  contracts: z.number().int().describe('Contracts of its owner that name the pseudonym'),
  undocumented: z.number().int().describe('Open split rows and participations without a document (their money waits)'),
});
export type ArtistListItem = z.infer<typeof artistListItemSchema>;

/**
 * A pseudonym of the registry named by a catalog row (D-166): the surviving id (merges resolved) and its pseudonym.
 * The pseudonyms of an ISRC are those of its split rows and participations (any period) and its registry links.
 */
export const artistRefSchema = z.object({ id: z.string(), pseudonym: z.string().describe(D.pseudonym) });
export type ArtistRef = z.infer<typeof artistRefSchema>;
/**
 * The metadata of a recording beside an ISRC (D-238, D-242). Since D-256 only the two lists P5 searches by title
 * carry it (`GET /tracks/catalog`, `GET /tracks/summary`); every other screen reads the track of `POST /tracks/query`.
 */
export const trackMetaLiteSchema = z.object({
  isrc: z.string().describe(D.isrc),
  title: z.string().nullable().describe('The title as on the platforms, with the version'),
  version: z.string().nullable().describe('The version, like «Slowed»; null = none'),
  coverUrl: z.string().nullable().describe('The cover, a URL'),
});
export type TrackMetaLite = z.infer<typeof trackMetaLiteSchema>;
/** The meta of the ISRC of a row; null = none yet (D-242). */
const trackMetaRef = trackMetaLiteSchema.nullable().describe('D-242: the track meta of the ISRC (D-238); null = none yet');

const artistRefs = z.array(artistRefSchema).describe('The pseudonyms of the registry on the ISRC (split rows, participations, registry links), by pseudonym');

export const documentSchema = z.object({
  id: z.string(),
  kind: z.string().describe('contract, appendix, assumption (a council decision, never approved), label_decision, buyout and others'),
  title: z.string(),
  fileRef: z.string().nullable().describe('The attached file; null = not attached'),
  ownerId: z.string().nullable().describe(D.ownerId),
  requiresApproval: z.boolean().describe('A manager has to approve it'),
  status: z.enum(['not_attached', 'not_approved', 'approved']).describe('Only approved confirms money'),
  approvedAt: timestamp.nullable().describe(D.approvedAt),
  migration: z.boolean().describe('Carried over from the old system'),
  createdAt: timestamp,
  labelId: z
    .string()
    .nullable()
    .describe('The own label of the document (D-169); null = any label. A contract opens the label of its document'),
});
export type DocumentView = z.infer<typeof documentSchema>;

export const contractSchema = z.object({
  id: z.string(),
  number: z.string().nullable().describe('The number of the contract (often none)'),
  documentId: z.string().describe('The document of the contract: approved, it confirms the owner'),
  artistIds: z.array(z.string()).describe('The pseudonyms the contract names'),
});

/** `POST /contracts`: the created contract with its owner. */
export const createdContractSchema = contractSchema.extend({ ownerId: z.string().describe(D.ownerId) });

/** `details` of 409 `possible_duplicate` (`POST /owners`, `POST /artists`): the similar live records. */
export const possibleDuplicateDetailsSchema = z.object({
  similar: z.array(z.object({ id: z.string(), name: z.string(), matchedBy: z.array(z.string()) })),
});

export const publishingTermsSchema = z.object({
  id: z.string(),
  ownerId: z.string().describe(D.ownerId),
  percent: z.string().describe('The author percent'),
  validFrom: date.describe(D.validFrom),
  validTo: date.nullable().describe(D.validTo),
  documentId: z.string().nullable().describe(D.documentId),
  operationType: z.string().nullable().describe('The B17 operation type the terms apply to; null = every type'),
  createdAt: timestamp,
});

export const ownerDetailSchema = z.object({
  owner: ownerSchema,
  artists: z.array(artistSchema.extend({ tracks: z.array(trackSchema) })),
  documents: z.array(documentSchema),
  contracts: z.array(contractSchema),
  publishingTerms: z.array(publishingTermsSchema),
});
export type OwnerDetail = z.infer<typeof ownerDetailSchema>;

// ---- splits ----

export const splitSchema = z.object({
  id: z.string(),
  isrc: z.string().describe(D.isrc),
  validFrom: date.describe(D.validFrom),
  validTo: date.nullable().describe('Exclusive; null = open-ended'),
  documentId: z.string().nullable().describe(D.documentId),
  origin: z.string().describe(D.origin),
  note: z.string().nullable(),
  shares: z.array(z.object({ artistId: z.string().describe(D.artistId), percent: z.string().describe('The share of net'), documentId: z.string().nullable().describe(D.documentId), isMc: z.boolean().describe(D.isMc) })).describe('The artist rows; a row without an approved document waits'),
  ourShare: z.string().describe('100 minus the sum of the shares: the percent of the label; never stored'),
});

export const participationSchema = z.object({
  id: z.string(),
  isrc: z.string().describe(D.isrc),
  artistId: z.string().describe(D.artistId),
  percent: z.string().describe('The percent of the base'),
  base: z.enum(['net', 'bucket']).describe('net: of the net of the unit; bucket: of the bucket it is funded from'),
  fundedFrom: z.enum(['top', 'artist_pool', 'artist_share', 'label_share']).describe('Where the money comes from: off the top, the artist rows, one artist, or the label share').describe(D.fundedFrom),
  fromArtistId: z.string().nullable().describe('The pseudonym funding an artist_share'),
  validFrom: date.describe(D.validFrom),
  validTo: date.nullable().describe('Exclusive; null = open-ended'),
  documentId: z.string().nullable().describe(D.documentId),
  origin: z.string().describe(D.origin),
  note: z.string().nullable(),
});
export const participationListSchema = z.object({
  total: z.number().int(),
  items: z.array(
    participationSchema.extend({
      documentStatus: z.string().describe('not_attached | not_approved | approved | missing'),
      pseudonym: z.string().describe(D.pseudonym),
      ownerId: z.string().nullable().describe(D.ownerId),
      fromPseudonym: z.string().nullable().describe(D.fromPseudonym),
    }),
  ),
});
export type ParticipationListItem = z.infer<typeof participationListSchema>['items'][number];

// ---- labels ----

/** A book of a label (D-425): all the finances; a new book starts at zero. */
export const bookSchema = z.object({
  id: z.string(),
  labelId: z.string().describe(D.labelId),
  name: z.string().describe('The name of the book, unique in the organization; the main book is named like its label'),
  isMain: z.boolean().describe('The main book of the label: where its history lives'),
  cabinets: z.array(z.string()).describe('The Believe accounts whose reports may be loaded into the book; one account may serve several books of its label'),
  createdAt: timestamp,
});
export type Book = z.infer<typeof bookSchema>;

export const labelSchema = z.object({
  id: z.string(),
  name: z.string(),
  aliases: z.array(z.string()).describe('Believe label strings that lead to this label'),
  accounts: z.array(z.string()).describe('The Believe accounts registered under the label (D-168)'),
  books: z.array(bookSchema).describe('The books of the label (D-425), the main one first: the money is kept per book and nothing nets between books'),
});
/** Every label is an own label since D-232; the list item is the label. */
export const labelListItemSchema = labelSchema;
export type LabelListItem = z.infer<typeof labelListItemSchema>;

/**
 * The buyout mark of a split row (D-322): the item of the registry over the row of the seller. `percent` of the row is
 * the effective share (after the buyout, display only, by the rule of the money's layer); `signedPercent` is the share
 * as signed (the stored split): an edit form pre-fills and sends it.
 */
export const buyoutMarkSchema = z.object({
  dealId: z.string().describe('The deal of the item'),
  itemId: z.string().describe('The item of the registry'),
  buyoutDate: date.describe('The date of the buyout'),
  startDate: date.describe('From when it acts (the money takes its whole month); 1970-01-01 = from the start'),
  boughtPoints: z.string().nullable().describe('Points bought; null = the whole share'),
  signedPercent: z.string().describe('The share of the row as signed (the stored split, no buyout): what an edit form keeps'),
  state: z.enum(BUYOUT_ITEM_STATES).describe('The state of the item (active / waiting_document act; inactive_document does not)'),
});
export type BuyoutMark = z.infer<typeof buyoutMarkSchema>;

export const splitListItemSchema = splitSchema.extend({
  documentStatus: z.string().describe('not_attached | not_approved | approved | missing'),
  shares: z.array(
    z.object({
      artistId: z.string().describe(D.artistId),
      percent: z.string().describe('The share of net as signed, or on the row of a seller with a buyout mark the effective share after the buyout (display only: the money takes it from the month of the bound; the rule of the layer buyout, section C of the buyouts SPEC)'),
      documentId: z.string().nullable().describe(D.documentId),
      isMc: z.boolean().describe(D.isMc),
      pseudonym: z.string().describe(D.pseudonym),
      ownerId: z.string().nullable().describe(D.ownerId),
      buyout: buyoutMarkSchema.optional().describe('D-322: the buyout of the registry over this row of the seller; absent = none'),
    }),
  ),
});
export type SplitListItem = z.infer<typeof splitListItemSchema>;

export const splitListSchema = z.object({ total: z.number().int(), items: z.array(splitListItemSchema) });

/** `POST /splits/query` (D-283): by ISRC every split (oldest first) and every participation of it. */
export const splitsQueryResponseSchema = z.object({
  items: z.array(
    z.object({
      isrc: z.string().describe(D.isrc),
      splits: z.array(splitListItemSchema).describe('Every split of the ISRC, any period, oldest first'),
      participations: participationListSchema.shape.items.describe('Every participation on the ISRC, any period, oldest first'),
    }),
  ),
});
export type SplitsQueryItem = z.infer<typeof splitsQueryResponseSchema>['items'][number];

// ---- the split import (D-172, P28) ----

const importIssue = z.object({
  code: z.enum(SPLIT_IMPORT_ISSUE_CODES as [SplitImportIssueCode, ...SplitImportIssueCode[]]),
  severity: z.enum(['error', 'warning', 'info']),
  details: z.record(z.string(), z.unknown()).optional(),
});
/** One data row of the import file as read (the floored dates shown, M52) with its classes. */
export const splitImportRowSchema = z.object({
  line: z.number().int().describe('Line of the file (the header is line 1)'),
  isrc: z.string().describe(D.isrc),
  pseudonym: z.string().describe(D.pseudonym),
  artistId: z.string().nullable().describe('The existing pseudonym (by artist_id or the one exact name); null = new or unresolved'),
  percent: z.string().describe(D.percent),
  from: z.string(),
  fromFloored: date.nullable(),
  to: z.string().nullable(),
  toFloored: date.nullable(),
  owner: z.string().nullable(),
  documentId: z.string().nullable().describe(D.documentId),
  group: z.string().describe('The key of its group: ISRC|floored from'),
  issues: z.array(importIssue),
});
/** One group = one split: what the apply does with it. */
export const splitImportGroupSchema = z.object({
  key: z.string(),
  isrc: z.string().describe(D.isrc),
  from: date,
  to: date.nullable(),
  action: z.enum(SPLIT_IMPORT_ACTIONS),
  ourShare: z.string().describe(D.ourShare),
  documentId: z.string().nullable().describe('The document of the split (all rows name the same one), else null'),
  before: z
    .array(z.object({ artistId: z.string().describe(D.artistId), pseudonym: z.string().describe(D.pseudonym), percent: z.string().describe(D.percent), documentId: z.string().nullable().describe(D.documentId) }))
    .nullable()
    .describe('The rows in force at `from` that a change replaces'),
});
export const splitImportSchema = z.object({
  labelId: z.string().describe(D.labelId),
  fileName: z.string(),
  sha256: z.string(),
  dryRun: z.boolean(),
  applied: z.boolean(),
  totals: z.object({
    rows: z.number().int().describe(D.rows),
    groups: z.number().int(),
    create: z.number().int(),
    change: z.number().int(),
    unchanged: z.number().int(),
    errors: z.number().int(),
    warnings: z.number().int(),
    artistsNew: z.number().int(),
    ownersNew: z.number().int(),
  }),
  rows: z.array(splitImportRowSchema),
  groups: z.array(splitImportGroupSchema),
  result: z
    .object({ splitIds: z.array(z.string()), artistIds: z.array(z.string()), ownerIds: z.array(z.string()) })
    .nullable()
    .describe('The created records of an apply; null in a preview'),
});

/** `GET /artists/:id` (P12, D-165): the card of a pseudonym; a merged id answers for the surviving one. */
export const artistDetailSchema = z.object({
  artist: artistSchema,
  owner: ownerSchema.nullable(),
  tracks: z.array(trackSchema),
  contracts: z.array(contractSchema).describe('The contracts of the owner that name the pseudonym'),
  splits: z.array(splitListItemSchema).describe('Every split with a row of the pseudonym (any period, every id)'),
  participations: z.array(participationListSchema.shape.items.element),
  documents: z.array(documentSchema).describe('The documents the splits, rows, participations and contracts above cite'),
});
export type ArtistDetail = z.infer<typeof artistDetailSchema>;

// ---- sources (Believe) and publishing (B17) ----

export const sourceFileSchema = z.object({
  id: z.string(),
  source: z.string().describe(D.source),
  account: z.string().describe(D.account),
  reportingMonth: month.describe(D.reportingMonth),
  reportId: z.string().nullable().describe(D.reportId),
  fileName: z.string(),
  sha256: z.string(),
  status: z.enum(['loading', 'loaded', 'failed', 'superseded']),
  lineCount: z.number().int().nullable().describe(D.lineCount),
  netTotal: money.nullable().describe(D.netTotal),
  grossTotal: money.nullable().describe(D.grossTotal),
  uploadedBy: z.string().describe('The operator (X-Operator) who uploaded the file, or the loading script'),
  labelId: z.string().nullable().describe('The own label the file was loaded under (D-169); null = loaded before the labels'),
  bookId: z.string().nullable().optional().describe('The book of the record (D-425): the money is kept per book; null = without a label'),
  bookName: z.string().nullable().optional().describe('The name of the book (D-425)'),
  createdAt: timestamp,
  updatedAt: timestamp,
});

export const statementSchema = z.object({
  id: z.string(),
  source: z.string().describe(D.source),
  periods: z.array(z.string()),
  fileName: z.string(),
  sha256: z.string(),
  generatedAt: timestamp,
  generatedAtSource: z.string().describe(D.generatedAtSource),
  uploadedAt: timestamp,
  status: z
    .enum(['loaded', 'superseded', 'failed'])
    .describe('loaded = counted; superseded = replaced by a corrected file of the same quarters, its lines kept (D-173)'),
  lineCount: z.number().int().describe(D.lineCount),
  totalPayable: money.describe(D.totalPayable),
  warnings: z.array(z.string()),
  labelId: z.string().nullable().describe('The own label the statement was loaded under (D-169); null = loaded before the labels'),
  replacedBy: z.string().nullable().describe('The statement that replaced this one (D-173); null = not replaced'),
});

export const sourceFilesSchema = z.object({
  believe: z.array(sourceFileSchema),
  b17: z.array(statementSchema),
});

const fileRefSchema = z.object({
  id: z.string(),
  account: z.string().describe(D.account),
  reportingMonth: month.describe(D.reportingMonth),
  fileName: z.string(),
});

export const sourceLineSchema = z.object({
  fileId: z.string().describe(D.fileId),
  account: z.string().describe(D.account),
  reportingMonth: month.describe(D.reportingMonth),
  salesMonth: month.describe(D.salesMonth),
  platform: z.string().describe(D.platform),
  country: z.string().describe(D.country),
  isrc: z.string().describe(D.isrc),
  upc: z.string().describe(D.upc),
  currency: z.string().describe(D.currency),
  subscriptionType: z.string().describe(D.subscriptionType),
  salesType: z.string().describe(D.salesType),
  releaseType: z.string().describe(D.releaseType),
  quantity: z.string().describe(D.quantity),
  gross: money.describe(D.gross),
  net: money.describe(D.net),
  mergedLines: z.string().describe('How many lines of the report were summed into this one'),
  artistName: z.string().describe(D.artistName),
  trackTitle: z.string().describe(D.trackTitle),
});

export const sourceLinesPageSchema = z.object({
  files: z.array(fileRefSchema),
  items: z.array(sourceLineSchema),
  total: z.object({
    keys: z.string(),
    quantity: z.string().describe(D.quantity),
    gross: money.describe(D.gross),
    net: money.describe(D.net),
    mergedLines: z.string().describe(D.mergedLines),
  }),
  limit: z.number().int(),
  offset: z.number().int(),
  sort: z.string(),
  dir: z.enum(['asc', 'desc']),
});

export const sourceFacetsSchema = z.object({
  files: z.array(fileRefSchema),
  platforms: z.array(z.string()),
  countries: z.array(z.string()),
  subscriptionTypes: z.array(z.string()),
  salesTypes: z.array(z.string()),
  releaseTypes: z.array(z.string()),
});

export const publishingWriterSchema = z.object({
  writerNorm: z.string().describe(D.writerNorm),
  displayName: z.string().describe(D.displayName),
  ownerId: z.string().nullable().describe(D.ownerId),
  resolution: z.string().describe(D.resolution),
  role: z.enum(['holder', 'songwriter']).describe(D.role),
});

export const resolveWritersSchema = z.object({
  matched: z.number().int(),
  created: z.number().int(),
  ambiguous: z.number().int(),
  external: z.number().int(),
});

/** Publishing v2 (D-182): the report summaries as they are, no owner, no share. */
export const pubV2FileSchema = z.object({
  id: z.string(),
  labelId: z.string().describe(D.labelId),
  fileName: z.string(),
  sha256: z.string(),
  source: z.enum(['b17']).describe('The report the file comes from'),
  format: z.string().describe('Which layout was read: periods, blocks or flat'),
  periods: z.array(z.string()).describe('The quarters of the file, like 2026-Q2'),
  status: z.enum(['loaded', 'superseded']).describe('loaded = counted; superseded = replaced by a later file'),
  replacedBy: z.string().nullable().describe('Id of the file that replaced this one; null = none'),
  rowCount: z.number().int().describe('Rows read from the summary: one per songwriter, song and quarter'),
  payable: money.describe('Sum of the rows read, USD'),
  declaredPayable: money.nullable().describe('The total the file names itself, USD; null = it names none'),
  difference: money.nullable().describe('payable minus declaredPayable, USD: a check of the reading; null = no declared total'),
  uploadedAt: timestamp,
});

/** D-312: what a load of a B17 file would do; nothing is written. */
export const pubV2PreviewSchema = z.object({
  fileName: z.string(),
  sha256: z.string(),
  format: z.string().describe('Which layout was read: periods, blocks or flat'),
  periods: z.array(z.string()).describe('The quarters of the file, like 2026-Q3'),
  rowCount: z.number().int().describe('Rows read from the summary: one per songwriter, song and quarter'),
  payable: money.describe('Sum of the rows read, USD'),
  declaredPayable: money.nullable().describe('The total the file names itself, USD; null = it names none'),
  difference: money.nullable().describe('payable minus declaredPayable, USD; null = no declared total'),
  duplicateOf: pubV2FileSchema.nullable().describe('The loaded file of the same bytes: the load would answer 409 duplicate_file'),
  replaces: z
    .array(pubV2FileSchema)
    .describe('The loaded files of the label holding a quarter of this file: the load needs replace=1 and expectReplaces with their ids'),
  songwriters: z.object({
    total: z.number().int(),
    new: z.number().int().describe('Not known before this file: the load creates them'),
    unlinked: z.number().int().describe('Without an owner link: their money waits unless a song has its own owner or split'),
  }),
  songs: z.object({ total: z.number().int(), new: z.number().int() }),
  waiting: money.describe(
    'Σ payable of the rows with no owner: neither the song has its own owner or a split in force, nor its songwriter a link (C until linked), USD',
  ),
  writers: z
    .array(
      z.object({
        name: z.string().describe('The spelling of the file'),
        songwriterId: z.string().nullable().describe('The known songwriter; null = new, the load creates it'),
        ownerId: z.string().nullable().describe('The owner of the songwriter link; null = no link'),
        ownerName: z.string().nullable(),
        rows: z.number().int(),
        songs: z.number().int(),
        newSongs: z.number().int(),
        payable: money,
        waiting: money.describe('The part of payable with no owner (see waiting)'),
      }),
    )
    .describe('One per songwriter of the file, the largest payable first'),
});

export const pubV2RemovedSchema = z.object({ id: z.string() });

export const pubV2SongwriterSchema = z.object({
  id: z.string(),
  name: z.string(),
  aliases: z.array(z.string()).describe('Every spelling of the name seen in the reports'),
  songs: z.number().int().describe('Songs with accruals in the loaded files'),
  periods: z.array(z.string()).describe('Quarters with accruals, like 2026-Q2'),
  payable: money.describe('Sum payable by the reports over the loaded files, USD: what came in, not what is owed'),
});

export const pubV2SongwriterDetailSchema = z.object({
  id: z.string(),
  name: z.string(),
  aliases: z.array(z.string()).describe('Every spelling of the name seen in the reports'),
  periods: z
    .array(
      z.object({
        period: z.string().describe('The quarter, like 2026-Q2'),
        gross: money.nullable().describe('Gross by the report, USD; null = the report does not name it'),
        withholding: money.nullable().describe('Withholding by the report, USD; null = the report does not name it'),
        payable: money.describe('Payable by the report, USD'),
      }),
    )
    .describe('The accruals of the songwriter per quarter'),
  songs: z
    .array(
      z.object({
        id: z.string(),
        title: z.string(),
        payable: money.describe('Payable by the reports over all quarters, USD'),
        periods: z
          .array(z.object({ period: z.string().describe('The quarter, like 2026-Q2'), payable: money.describe('Payable by the report, USD') }))
          .describe('The song per quarter'),
        isrcs: z.array(z.string()).describe('The ISRCs the song is linked to (D-184, D-236), sorted; empty = none yet'),
        owner: z
          .object({ ownerId: z.string().describe(D.ownerId), ownerName: z.string().describe(D.ownerName) })
          .nullable()
          .describe('D-279: the owner of the song itself; null = the link of the songwriter decides'),
      }),
    )
    .describe('The songs of the songwriter, largest first'),
});

/** The links of publishing v2 to owners (D-183): the decision of the operator and a recommendation that decides nothing. */
export const pubV2LinkSchema = z.object({
  songwriterId: z.string().describe('Id of the songwriter of publishing v2'),
  name: z.string(),
  payable: money.describe('Sum payable by the reports over the loaded files, USD: what came in, not what is owed'),
  link: z
    .object({
      ownerId: z.string().describe(D.ownerId),
      ownerName: z.string().describe(D.ownerName),
      source: z.enum(['recommended', 'manual']).describe('recommended = the operator confirmed the suggestion; manual = chose the owner'),
      decidedBy: z.string().describe('The operator who decided'),
      decidedAt: timestamp,
      registrar: z.boolean().describe('D-313: the rights-holder is a registrar of the label: its songs take their shares from their track, else are the label\'s'),
      artistId: z.string().nullable().describe('D-313: the pseudonym the songwriter\'s own lines land on; null = none'),
      pseudonym: z.string().nullable().describe('Name of that pseudonym'),
      terms: z
        .array(
          z.object({
            id: z.string().describe('Id of the term'),
            percent: z.string().describe('The author percent, 0..100'),
            validFrom: date,
            validTo: date.nullable().describe('YYYY-MM-DD, exclusive; null = open-ended'),
            documentId: z.string().nullable().describe(D.documentId),
          }),
        )
        .describe('The terms of the owner, oldest first; a term is never edited'),
    })
    .nullable()
    .describe('The confirmed link; null = none yet'),
  recommendation: z
    .object({
      ownerId: z.string().describe(D.ownerId),
      ownerName: z.string().describe(D.ownerName),
      reason: z
        .enum(['songs', 'exact_name', 'same_words'])
        .describe('songs = the owner behind most of its songs (title → track → split → pseudonym); exact_name = one person-owner with this name or alias; same_words = one with the same words in another order'),
      hasTerms: z.boolean().describe('The suggested owner has a publishing term'),
    })
    .nullable()
    .describe('A suggestion only; null = none'),
  songs: z.number().int().describe('Songs of the songwriter in the reports'),
  songCandidates: z
    .array(
      z.object({
        ownerId: z.string().describe(D.ownerId),
        ownerName: z.string().describe(D.ownerName),
        songs: z.number().int().describe('Songs of the songwriter whose tracks have a pseudonym of this owner in the split'),
        hasTerms: z.boolean().describe('The owner has a publishing term'),
      }),
    )
    .describe('At most three owners behind the songs, the most songs first; a suggestion only'),
});

export const pubV2TermSchema = z.object({
  id: z.string(),
  ownerId: z.string(),
  percent: z.string(),
  validFrom: date,
  validTo: date.nullable(),
  documentId: z.string().nullable(),
  isrc: z.string().nullable().describe('D-192: the track of the term; null = the owner\'s own percent'),
  basis: z.string().nullable(),
  decidedBy: z.string(),
  createdAt: timestamp,
});

/** D-192: what decides the percent of a song today. */
export const pubV2SongTermsSchema = z
  .object({
    state: z
      .enum(['owner', 'isrc', 'conflict'])
      .describe('owner = the owner\'s own percent; isrc = a term of its ISRCs; conflict = its ISRCs disagree, the money waits'),
    percent: z.string().nullable().describe('The percent in force today; null = none (conflict, or no term)'),
    ownerPercent: z.string().nullable().describe('The owner\'s own percent today'),
  })
  .describe('The term of the song today (D-192)');

export const pubV2TermCancelSchema = z.object({ id: z.string(), reopened: z.string().nullable() });

export const pubV2LinkResultSchema = z.object({
  songwriterId: z.string(),
  ownerId: z.string(),
  ownerName: z.string(),
  source: z.enum(['recommended', 'manual']),
  decidedBy: z.string(),
  decidedAt: timestamp,
  registrar: z.boolean().describe('D-313: the rights-holder is a registrar of the label'),
  artistId: z.string().nullable().describe('D-313: the pseudonym its own lines land on; null = none'),
  pseudonym: z.string().nullable().describe('Name of that pseudonym'),
});

/** D-279: who the money of a song goes to, and through which link. */
const pubV2SongOwnerFields = {
  ownerId: z.string().nullable().describe('The owner the money of the song goes to: its own owner, else its songwriter\'s (D-279); null = neither'),
  ownerName: z.string().nullable().describe('Name of that owner'),
  ownerVia: z
    .enum(['song', 'songwriter'])
    .nullable()
    .describe('song = the song has an owner of its own (D-279); songwriter = the link of its songwriter; null = no link'),
  songwriterOwner: z
    .object({ ownerId: z.string().describe(D.ownerId), ownerName: z.string().describe(D.ownerName) })
    .nullable()
    .describe('The owner of the songwriter (D-183), for every song of it without an owner of its own'),
  songOwner: z
    .object({
      ownerId: z.string().describe(D.ownerId),
      ownerName: z.string().describe(D.ownerName),
      source: z.enum(['recommended', 'manual']).describe('recommended = the owner was among the suggestions; manual = chosen by the operator'),
      decidedBy: z.string().describe('The operator who decided'),
      decidedAt: timestamp,
    })
    .nullable()
    .describe('D-279: the owner of the song itself, taking the place of the songwriter\'s for this song; null = none'),
};

/** D-280: the pseudonym of the owner the money of a song lands on, read from its confirmed ISRCs. */
const pubV2SongArtistSchema = z
  .object({
    state: z
      .enum(['artist', 'none', 'several'])
      .describe('artist = one pseudonym of the owner on the confirmed ISRCs: the money lands on it; none = no confirmed ISRC or no pseudonym of the owner on them; several = two or more of the owner\'s pseudonyms. none and several: the owner\'s own position'),
    artists: z
      .array(z.object({ artistId: z.string().describe(D.artistId), pseudonym: z.string().describe('The pseudonym') }))
      .describe('The pseudonym (artist) or the pseudonyms in question (several); empty for none'),
  })
  .describe('D-280: where the money of the song lands within its owner');

/** D-387: why a track gives nobody anything (the whole line is the label's). */
const trackEmptySchema = z
  .enum(['no_split', 'no_artists', 'all_bought'])
  .nullable()
  .describe(
    'D-387: why nobody receives by the track this month (the whole line the label\'s): no_split = the track has no master split at the date; no_artists = the split has no artist row that receives (only MC or zero rows); all_bought = every artist is bought out by the buyout registry; null = some row receives (or not a track)',
  );

/** D-313: where the shares of a song come from this month (the rule of the calculation, `pubv2-song-source.ts`). */
const pubV2SongSourceSchema = z
  .object({
    kind: z
      .enum(['buyout', 'manual', 'owner', 'track', 'label', 'author', 'none'])
      .describe(
        'buyout = a song split without rows: the label\'s; manual = a song split with rows; owner = the song\'s own owner; track = a registrar\'s song with one ISRC: the master split of that ISRC, every artist its master percent of the whole line plus its part of the MC rows in proportion, a seller bought in the registry nothing, the rest the label\'s (rule of 17.12.2026); when nobody receives it stays track with no rows, label 100 and the reason in empty (D-387); label = a registrar\'s song without a track (no ISRC or several): the label\'s; author = the songwriter\'s link; none = the songwriter has no link: the money waits',
      ),
    registrar: z.boolean().describe('The songwriter of the song is a registrar of the label'),
    isrc: z.string().nullable().describe('track: the ISRC whose master split decides; else null'),
    rows: z
      .array(
        z.object({
          artistId: z.string().describe(D.artistId),
          pseudonym: z.string().describe('The pseudonym the share lands on'),
          share: z.string().describe('The share of the song in percent (track: of the whole line; the rest is the label\'s)'),
        }),
      )
      .describe('manual and track: the pseudonyms and their shares this month; else empty'),
    labelShare: z
      .string()
      .nullable()
      .describe('track: the label\'s percent of the whole line (100 − Σ shares, from the exact shares, rounded like the rows; 0 = none, 100 = nobody receives); else null'),
    empty: trackEmptySchema,
  })
  .describe('D-313: the source of the shares of the song this month');

/**
 * D-386: the other songs of the same songwriter that carry an ISRC — one work spelt two ways in the statements, so both
 * follow the same track. A warning only (never a refusal); two songwriters on one ISRC are co-authorship and not listed.
 */
const pubV2SharedIsrcSchema = z
  .array(
    z.object({
      isrc: z.string().describe(D.isrc),
      songId: z.string().describe('Id of the other song of publishing v2 of the same songwriter'),
      title: z.string().describe('Its title in the reports'),
    }),
  )
  .describe('D-386: the other songs of the same songwriter that carry this ISRC (a warning: both songs are calculated by the same track); empty = none');

/** D-317: the answer of setting the source of a song. */
export const pubV2SongSourceResultSchema = z.object({
  songId: z.string().describe('Id of the song of publishing v2'),
  source: pubV2SongSourceSchema,
  sharedIsrc: pubV2SharedIsrcSchema,
});

/** The links of the songs of publishing v2 to recordings (D-184). */
export const pubV2SongSchema = z.object({
  songId: z.string().describe('Id of the song of publishing v2'),
  title: z.string(),
  songwriterId: z.string().describe('Id of the songwriter of publishing v2'),
  songwriter: z.string().describe('The name of the songwriter in the reports'),
  ...pubV2SongOwnerFields,
  songArtist: pubV2SongArtistSchema,
  split: z
    .object({
      versions: z.number().int().describe('How many versions the split of the song has'),
      inForce: z
        .object({
          validFrom: z.string().describe('The first day of the first month the version acts in'),
          labelShare: z.string().describe('100 minus the shares of the rows: the part of the song that stays the label\'s whole'),
          rows: z.array(
            z.object({
              artistId: z.string().describe(D.artistId),
              pseudonym: z.string().describe('The pseudonym the share lands on'),
              share: z.string().describe('The share of the song in percent (track: of the whole line; the rest is the label\'s)'),
            }),
          ),
        })
        .nullable()
        .describe('The version in force this month; null = none acts now (the owner fields decide)'),
    })
    .nullable()
    .describe('D-287: the split of the song; while a version is in force the money goes to its pseudonyms and the owner fields above do not decide; null = the song has no split'),
  payable: money.describe('Sum payable by the reports over the loaded files, USD: what came in, not what is owed'),
  isrcs: z.array(z.string()).describe('The ISRCs the operator confirmed for the song'),
  sharedIsrc: pubV2SharedIsrcSchema,
  source: pubV2SongSourceSchema,
  candidates: z.number().int().describe('Tracks of the catalog with this title'),
  ownerCandidates: z.number().int().describe('Of them, tracks whose open split has a pseudonym of the owner of the song'),
  terms: pubV2SongTermsSchema,
});

export const pubV2SongCandidatesSchema = z.object({
  songId: z.string().describe('Id of the song of publishing v2'),
  title: z.string(),
  songwriterId: z.string().describe('Id of the songwriter of publishing v2'),
  songwriter: z.string().describe('The name of the songwriter in the reports'),
  ...pubV2SongOwnerFields,
  songArtist: pubV2SongArtistSchema,
  source: pubV2SongSourceSchema,
  ownerSuggestions: z
    .object({
      basis: z
        .enum(['isrcs', 'title'])
        .describe('isrcs = through the ISRCs the operator confirmed for the song; title = none confirmed yet, through the tracks of the catalog with its title'),
      isrcs: z
        .array(
          z.object({
            isrc: z.string().describe(D.isrc),
            title: z.string(),
            owners: z.array(z.string()).describe('The person-owners of the pseudonyms of its open split'),
          }),
        )
        .describe('The ISRCs the suggestion reads, sorted'),
      owners: z
        .array(
          z.object({
            ownerId: z.string().describe(D.ownerId),
            ownerName: z.string().describe(D.ownerName),
            pseudonyms: z.array(z.string()).describe('Its pseudonyms in those splits'),
            isrcs: z.array(z.string()).describe('The ISRCs that lead to it'),
            hasTerms: z.boolean().describe('The owner has a publishing term of its own'),
          }),
        )
        .describe('The owners the ISRCs lead to, the most ISRCs first'),
    })
    .describe('D-279: who the song can belong to through its ISRCs; a suggestion only'),
  terms: pubV2SongTermsSchema,
  isrcTerms: z
    .array(
      z.object({
        id: z.string(),
        isrc: z.string().describe(D.isrc),
        percent: z.string().describe('The percent of the owner on the songs of this track'),
        validFrom: date,
        validTo: date.nullable(),
        documentId: z.string().nullable().describe('The document of the term; without an approved one the money waits'),
        basis: z.string().nullable().describe('What the term rests on (the contract, the share sold)'),
        decidedBy: z.string().describe('Who set the term'),
      }),
    )
    .describe('D-192: the live terms of the owner on the confirmed ISRCs of the song, by ISRC and date'),
  candidates: z
    .array(
      z.object({
        isrc: z.string().describe(D.isrc),
        title: z.string(),
        artists: z.array(z.string()).describe('The pseudonyms of the open split of the track'),
        releaseDate: z.string().nullable().describe('The release date of the track (its meta, D-238); null = unknown. The earliest is the original'),
        trackRows: z
          .array(z.object({ pseudonym: z.string().describe('The pseudonym the share lands on'), share: z.string().describe('The share of the whole line in percent') }))
          .describe('D-317: who would share the song by the master split of this track this month (each its percent of the whole line, rule of 17.12.2026); empty = nobody: the label (the reason in trackEmpty)'),
        trackLabelShare: z
          .string()
          .nullable()
          .describe('The label\'s percent of the whole line under those rows (from the exact shares, rounded like the rows; 0 = none, 100 = nobody receives)'),
        trackEmpty: trackEmptySchema,
        reason: z.enum(['owner', 'title']).describe('owner = a pseudonym of the linked owner is in the split; title = only the title matches'),
        coAuthors: z
          .array(z.string())
          .describe('Other songwriters whose songs the operator already linked to this ISRC (co-authorship, D-191)'),
        sharedIsrc: pubV2SharedIsrcSchema,
      }),
    )
    .describe('Tracks of the catalog with this title: the linked owner first, then those of a co-author; a suggestion only'),
  isrcs: z
    .array(
      z.object({
        isrc: z.string().describe(D.isrc),
        title: z.string(),
        source: z.enum(['recommended', 'manual']).describe('recommended = taken from the candidates; manual = entered by the operator'),
        trackRows: z
          .array(z.object({ pseudonym: z.string().describe('The pseudonym the share lands on'), share: z.string().describe('The share of the whole line in percent') }))
          .describe('D-317: who shares the song by the master split of this track this month; empty = nobody: the label (the reason in trackEmpty)'),
        trackLabelShare: z
          .string()
          .nullable()
          .describe('The label\'s percent of the whole line under those rows (from the exact shares, rounded like the rows; 0 = none, 100 = nobody receives)'),
        trackEmpty: trackEmptySchema,
        sharedIsrc: pubV2SharedIsrcSchema,
      }),
    )
    .describe('The ISRCs the operator confirmed'),
  songwriterIsrcs: pubV2SharedIsrcSchema.describe(
    'D-386: every ISRC on the other songs of the same songwriter, with the song (by ISRC, then title), so a track found in the catalog is warned about before the save too; empty = none',
  ),
});

export const pubV2SongIsrcsResultSchema = z.object({ songId: z.string(), isrcs: z.array(z.string()), sharedIsrc: pubV2SharedIsrcSchema });

/** D-279: the owner of a song after the decision; all null but `songId` and `decidedBy` when the link was taken away. */
export const pubV2SongOwnerResultSchema = z.object({
  songId: z.string(),
  ownerId: z.string().nullable(),
  ownerName: z.string().nullable(),
  source: z.enum(['recommended', 'manual']).nullable(),
  decidedBy: z.string(),
  decidedAt: timestamp.nullable(),
});

/** D-287: the versions of the split of a song, oldest first. */
export const pubV2SongSplitSchema = z.object({
  songId: z.string().describe('Id of the song of the reports'),
  title: z.string().describe('The title of the song as the report names it'),
  versions: z.array(
    z.object({
      id: z.string(),
      validFrom: z.string().describe('The first day of the first month the version acts in'),
      validTo: z.string().nullable().describe('The first day of the month it stops at (exclusive); null = in force'),
      source: z.enum(['manual', 'import']).describe('manual: set by the operator; import: loaded from a past distribution'),
      note: z.string().nullable(),
      decidedBy: z.string().describe('The operator who set the version'),
      createdAt: timestamp,
      labelShare: z.string().describe('100 minus the shares of the rows: the part of the song that stays the label\'s whole'),
      rows: z.array(
        z.object({
          artistId: z.string().describe('Id of the pseudonym (the surviving record of a merge)'),
          pseudonym: z.string().describe('The pseudonym the share of the song lands on'),
          ownerId: z.string().nullable().describe('The owner of the pseudonym, who is paid; null = the pseudonym has none and its money waits'),
          ownerName: z.string().nullable().describe('The name of that owner'),
          share: z.string().describe('The share of the song in percent; the money of the row = this share × the percent of the owner\'s own term'),
        }),
      ),
    }),
  ),
});

export const b17UploadSchema = z.object({ statement: statementSchema, writers: resolveWritersSchema });

// ---- reports ----

export const reconciliationRowSchema = z.object({
  source: z.enum(['believe', 'b17']).describe(D.source),
  account: z.string().describe('Believe account of the files; "b17" for publishing'),
  month,
  A_received: money.describe(D.A_received),
  B_notOurs: money.describe(D.B_notOurs),
  C_waiting: money.describe(D.C_waiting),
  C_breakdown: cBreakdown,
  ourShare: money.describe('Σ of the label shares that are ours (the layer state)'),
  ourShareByLabel: z.record(z.string(), money).describe('ourShare per our label of record (name)'),
  ourShareNoSplit: money.describe('The label share of the units without a split: in C `no_split` since D-175 (before: part of ourShare)'),
  discrepancy: money.describe('A − B − C − ours: must be 0'),
  fileTotal: money.nullable().describe('The total of the files of the row; null = unknown'),
  fileDiscrepancy: money.nullable().describe('A_received − fileTotal; null without a file total'),
  byLabel: z
    .record(z.string(), z.object({ A_received: money.describe(D.A_received), B_notOurs: money.describe(D.B_notOurs), C_waiting: money.describe(D.C_waiting), ourShare: money.describe(D.ourShare), ourShareNoSplit: money.describe(D.ourShareNoSplit) }))
    .describe(
      "The row per book (by name, '?' = without a label): a Believe row is the book of the label its files were loaded under, one key (D-169); Σ over the books = the row (D-168)",
    ),
});
export type ReconciliationRow = z.infer<typeof reconciliationRowSchema>;

export const signalsSchema = z.object({
  counts: z
    .record(z.string(), z.number().int())
    .describe('Full length of every list (the lists are cut to `limit`)'),
  unallocated: z.object({
    total: money,
    withoutIsrc: money.describe(D.withoutIsrc),
    count: z.number().int(),
    pairs: z.array(
      z.object({
        isrc: z.string().describe(D.isrc),
        upc: z.string().describe(D.upc),
        net: money.describe(D.net),
        months: z.array(z.string()),
        reportTitle: z.string().describe(D.reportTitle),
      }),
    ),
  }),
  isrcsWithoutSplit: z.object({
    count: z.number().int(),
    items: z.array(z.object({ isrc: z.string().describe(D.isrc), net: money.describe(D.net) })),
  }),
  unfunded: z
    .array(
      z.object({
        isrc: z.string().describe(D.isrc),
        upc: z.string().describe(D.upc),
        month,
        salesMonth: month.describe('The sales month of the unit (a shortfall is per unit)'),
        ruleId: z.string().describe(D.ruleId),
        artistId: z.string().describe('The participation recipient (the rule id is a participation id)'),
        pseudonym: z.string().describe(D.pseudonym),
        fundedFrom: z.string().nullable().describe('The bucket the participation is funded from'),
        missing: money.describe(D.missing),
        why: z.enum(['bucket_short', 'no_source_row', 'top_above_100']).describe('Why the carve is short'),
      }),
    )
    .describe('Carves larger than their bucket: the missing part is not money (10 §3)'),
  labelUnmapped: z.array(z.object({ labelName: z.string().describe(D.labelName), net: money.describe(D.net) })),
  mcRowBearsCarve: z
    .array(
      z.object({
        isrc: z.string().describe(D.isrc),
        month,
        artistId: z.string().describe(D.artistId),
        pseudonym: z.string().describe(D.pseudonym),
        carveRecipients: z.array(z.string()).describe('The pseudonyms whose pool carve this row bears'),
      }),
    )
    .describe('D-216: a split row named like an MC, without the MC mark, bears the pool carve of another MC on the unit (information)'),
  twoRowsOneOwner: z
    .array(z.object({ isrc: z.string().describe(D.isrc), ownerId: z.string().describe(D.ownerId), month, pseudonyms: z.array(z.string()) }))
    .describe('Two split rows of one ISRC-month belong to pseudonyms of the same owner (information only)'),
  tracksWithNote: z.array(
    z.object({
      trackId: z.string().describe(D.trackId),
      isrc: z.string().nullable().describe(D.isrc),
      upc: z.string().nullable().describe(D.upc),
      title: z.string(),
      note: z.string(),
    }),
  ),
  participantsWithoutOwner: z.array(
    z.object({
      participationId: z.string().describe(D.participationId),
      isrc: z.string().describe(D.isrc),
      artistId: z.string().describe(D.artistId),
      pseudonym: z.string().describe(D.pseudonym),
      fundedFrom: z.string().describe(D.fundedFrom),
      amount: money,
    }),
  ),
  assumptions: z.array(
    z.object({
      documentId: z.string().nullable().describe(D.documentId),
      basis: z.enum(['document']).describe('Why it is an assumption: its document'),
      amount: money,
      isrcs: z.array(z.string()),
    }),
  ),
  operationsWithoutLabel: z
    .array(
      z.object({
        operationId: z.string().describe(D.operationId),
        ownerId: z.string().nullable().describe(D.ownerId),
        ownerName: z.string().nullable().describe(D.ownerName),
        artistId: z.string().nullable().describe(D.artistId),
        pseudonym: z.string().nullable().describe(D.pseudonym),
        meaning: z.enum(['payout', 'recoupable_payout', 'deduction', 'credit', 'return']).describe(D.meaning),
        date,
        amountCents: z.number().int().describe(D.amountCents),
      }),
    )
    .describe('Active operations without a label (D-168): the history before the split; the operator sets the label on P21'),
  labelOutsideAccount: z
    .array(
      z.object({
        account: z.string().describe(D.account),
        month,
        labelName: z.string().describe('The label string of the units'),
        ourLabelName: z.string().describe('The own label the string leads to'),
        accountLabelName: z.string().describe('The own label the file of the units was loaded under: their book (D-169)'),
        net: money.describe(D.net),
        units: z.number().int().describe(D.units),
      }),
    )
    .describe(
      'Units whose label string leads to another own label than the one their file was loaded under, the book (D-168, D-169); the money stays in the book of the file',
    ),
  filesWithoutLabel: z
    .array(
      z.object({
        fileId: z.string().describe(D.fileId),
        account: z.string().describe(D.account),
        reportingMonth: month.describe(D.reportingMonth),
        fileName: z.string(),
      }),
    )
    .describe("Loaded Believe files without a label (D-169): their units sit in the book '?'; empty under a label"),
  statementsWithoutLabel: z
    .array(
      z.object({
        statementId: z.string().describe(D.statementId),
        periods: z.array(z.string()),
        fileName: z.string(),
      }),
    )
    .describe("Loaded B17 statements without a label (D-169): their lines sit in the book '?'; empty under a label"),
  adOutsideBook: z
    .array(
      z.object({
        adId: z.string().describe(D.adId),
        isrc: z.string().describe(D.isrc),
        month,
        amount: money,
        payerLabelName: z.string().describe('The label of the record: the book it charges'),
        bookLabelName: z.string().describe('The book of the ISRC income at the month of the expense'),
      }),
    )
    .describe('Advertising records whose payer is not the book of the ISRC income at their month (D-169, information); under a label those it pays or whose income book it is'),
  catalogOutsideAccount: z
    .array(
      z.object({
        isrc: z.string().describe(D.isrc),
        account: z.string().describe(D.account),
        bookLabelId: z.string().describe('The label the file of the units was loaded under: their book'),
        catalogLabelId: z.string().nullable().describe('The label of the history at the month of the units; null = no interval holds it'),
        firstMonth: month.describe(D.firstMonth),
        lastMonth: month.describe(D.lastMonth),
        units: z.number().int().describe(D.units),
        net: money.describe(D.net),
      }),
    )
    .describe('Units of an ISRC with a label history whose book is not the catalog label of their month (D-172, information: a tail on the old account); the money stays in the book'),
  tracksWithoutLabel: z
    .array(z.object({ isrc: z.string().describe(D.isrc), lastMonth: month.describe(D.lastMonth), bookLabelId: z.string().nullable().describe(D.bookLabelId), net: money.describe(D.net) }))
    .describe('ISRCs of the units without a label-history interval at their last reporting month (D-172); the operator sets it on P6'),
  releasesIncomplete: z
    .array(
      z.object({
        upc: z.string().describe(D.upc),
        labelId: z.string().describe(D.labelId),
        title: z.string().describe('The release title of the registry'),
        trackCount: z.number().int().describe(D.trackCount),
        isrcsInUnits: z.number().int().describe(D.isrcsInUnits),
      }),
    )
    .describe('Releases of the registry of a label whose UPC is in its reports with a number of distinct ISRCs other than the track count (D-196, information; all loaded files; a release absent from the reports is not listed)'),
  releasesUnknown: z
    .array(
      z.object({
        upc: z.string().describe(D.upc),
        bookLabelId: z.string().describe(D.bookLabelId),
        releaseTitle: z.string().describe(D.releaseTitle),
        artistName: z.string().describe('The artist string of the report'),
        isrcs: z.array(z.string()).describe('The ISRCs of the UPC in the reports of the label'),
        lastMonth: month.describe('The last reporting month of the UPC in the reports of the label'),
      }),
    )
    .describe('UPCs of the reports of a label whose release registry does not list them (D-196, information, no money: import a fresh export); the latest first'),
  releasesWithoutDate: z
    .array(z.object({ upc: z.string().describe(D.upc), labelId: z.string().describe(D.labelId), releaseTitle: z.string().describe(D.releaseTitle) }))
    .describe('Releases of the registry without a release date (D-196, information)'),
  cutsUnsettled: z
    .array(
      z.object({
        cutId: z.string().describe('The cut'),
        labelId: z.string().describe(D.labelId),
        name: z.string().describe('The name of the cut'),
        cutDate: date.describe('The moment of the cut'),
        unsettled: z.number().int().describe('Positions of the book with |balance| ≥ 0.01 at the cut'),
      }),
    )
    .describe('Cuts of a label (D-198) with a position not at zero (D-200): bring it to zero by operations attributed to the cut or a transfer'),
  operationsDefaultLabel: z
    .array(
      z.object({
        operationId: z.string().describe(D.operationId),
        kind: z.enum(OPERATION_KINDS).describe('The stored kind of the operation'),
        labelId: z.string().nullable().describe(D.labelId),
        ownerId: z.string().nullable().describe(D.ownerId),
        ownerName: z.string().nullable().describe(D.ownerName),
        artistId: z.string().nullable().describe(D.artistId),
        pseudonym: z.string().nullable().describe(D.pseudonym),
        date,
        amountCents: z.number().int().describe(D.amountCents),
      }),
    )
    .describe('Active operations whose label is the default of the history (D-168: a mixed owner or no units → 0to8; label source `default`, D-173): the product owner revisits them, the operator relabels with a reason'),
  forgivenessReduced: z
    .array(
      z.object({
        operationId: z.string().describe('The advance'),
        ownerId: z.string().describe(D.ownerId),
        ownerName: z.string().nullable().describe(D.ownerName),
        artistId: z.string().describe(D.artistId),
        pseudonym: z.string().nullable().describe(D.pseudonym),
        labelId: z.string().nullable().describe(D.labelId),
        recorded: money.describe('Σ counted forgivenesses of the advance'),
        effective: money.describe('What the recoup could forgive: income before the date came after the forgiveness'),
      }),
    )
    .describe('Advances whose recorded forgiveness is above the effective one (D-173 К2): the income before the date recouped it first'),
  operationsRelabelled: z
    .number()
    .int()
    .describe('The number of operations the operator relabelled (PATCH /settlements/operations/:id in the audit, D-173); under a label those now in it or moved out of it'),
});
export type Signals = z.infer<typeof signalsSchema>;

// ---- the C queue and the overview (D-141) ----

export const queueGroupSchema = z.object({
  key: z.object({
    kind: z.enum([
      'owner',
      'split',
      'participation',
      'labelRule',
      'artist',
      'labelString',
      'pair',
      'writer',
      'ownerTerms',
    ]),
    id: z.string(),
    label: z.string().describe(D.label),
  }),
  ownerId: z.string().nullable().describe(D.ownerId),
  ownerName: z.string().nullable().describe(D.ownerName),
  artistId: z.string().nullable().describe(D.artistId),
  pseudonym: z.string().nullable().describe(D.pseudonym),
  documentId: z.string().nullable().describe(D.documentId),
  documentStatus: z.enum(['approved', 'not_approved', 'not_attached', 'missing']).nullable().describe(D.documentStatus),
  ruleId: z.string().nullable().describe(D.ruleId),
  amount: money.describe('The money of the group that waits'),
  isrcCount: z.number().int().describe('ISRCs of the group'),
  months: z.object({ from: month, to: month }).describe('The report months it spans'),
  isrcs: z.array(z.object({ isrc: z.string().describe(D.isrc), amount: money })).describe('Top 20 by |amount|'),
  assumptionBasis: z.enum(['document']).nullable().describe(D.assumptionBasis),
});
export type QueueGroup = z.infer<typeof queueGroupSchema>;

export const queuePageSchema = z.object({
  calculatedAt: timestamp,
  total: z.number().int().describe('Number of groups of the reason'),
  amount: money.describe('Σ of all groups of the reason (not only the page)'),
  items: z.array(queueGroupSchema),
});

/** The six sums of one KPI card set of P1 (D-160): the reconciliation fields over a set of rows. */
export const kpiSumsSchema = z.object({
  received: money.describe('Σ A_received'),
  notOurs: money.describe('Σ B_notOurs'),
  waiting: money.describe('Σ C_waiting'),
  ourShare: money.describe('Σ ourShare'),
  ourShareNoSplit: money.describe('Σ ourShareNoSplit'),
  discrepancy: money.describe('Σ discrepancy: 0 when A = B + C + ours holds on every row'),
});
export type KpiSums = z.infer<typeof kpiSumsSchema>;

export const overviewSchema = z.object({
  calculatedAt: timestamp,
  reconciliation: z.array(reconciliationRowSchema.extend({ negativeRemainders: z.number().int().describe('Units whose label share came out negative (a check; Believe rows only)') })),
  totals: z
    .object({
      all: kpiSumsSchema,
      bySource: z.object({ believe: kpiSumsSchema, b17: kpiSumsSchema }),
      byAccount: z.array(kpiSumsSchema.extend({ source: z.enum(['believe', 'b17']).describe(D.source), account: z.string().describe(D.account) })),
      byLabel: z.record(z.string(), kpiSumsSchema).describe("The same sums per book (by name, '?' = without a label): the label a file or statement was loaded under, D-168, D-169"),
      byMonth: z
        .array(kpiSumsSchema.extend({ month: z.string().describe('YYYY-MM: the month of the reconciliation rows') }))
        .describe('D-214: the same sums per month of the rows (every source and account together), ascending; Σ months = all'),
    })
    .describe('The KPI cards of P1 over the reconciliation rows of the period: all, per source, per source × account, per label (D-160, D-168)'),
  queue: z.array(
    z.object({ reason: cReasonSchema.describe('The C reason'), amount: money.describe('The money that waits for it'), groups: z.number().int().describe('Things to fix (see the queue)'), isrcs: z.number().int().describe('ISRCs touched') }),
  ).describe('Category C by reason, largest work first'),
  signals: z.array(z.object({ name: z.string().describe('The signal, a key of GET /signals'), count: z.number().int() })).describe('The problems found, by name'),
  files: z.object({ believe: z.number().int(), b17: z.number().int() }).describe('Loaded files'),
});
export type Overview = z.infer<typeof overviewSchema>;

/** Whether the payout button works for the owner now, and why not (17 N19); the client shows it, never recomputes it. */
export const payoutGateSchema = z.object({
  allowed: z.boolean().describe('The payout button can pay now'),
  reason: z
    .enum(['owner_not_confirmed', 'no_contract_for_label', 'nothing_to_pay', 'below_threshold', 'hold', 'payout_blocked', 'no_payee', 'needs_answer'])
    .nullable()
    .describe(
      'In the order of the checks (D-176, the owner\'s module 17): owner_not_confirmed: no approved contract at all; no_contract_for_label: none whose document has the label of the view or no label (D-169); nothing_to_pay; below_threshold (the contract\'s threshold, else the default); hold: an active hold that blocks; payout_blocked: a payout without a proof; no_payee: no active payee (once the organization entered its first payee); needs_answer: the first payout of the owner without an answer «pay» for this amount',
    ),
  amountCents: z
    .number()
    .int()
    .describe('Payable floored to whole cents, 0 when negative: what the button pays'),
});
export type PayoutGate = z.infer<typeof payoutGateSchema>;

/**
 * The money of one area of a book (D-173 К10): earned and recouped by the stream of the income, advertising master, the
 * operations by their `area` (the history master, a write-off publishing); Σ of the two areas = the book.
 */
export const areaBookSchema = z.object({
  earned: money.describe(D.earned),
  recouped: money.describe(D.recouped),
  adsCharged: money.describe(D.adsCharged),
  paid: money.describe(D.paid),
  returns: money.describe(D.returns),
  credits: money.describe(D.credits),
  buyouts: money.describe(D.buyouts),
  writtenOff: money.describe(D.writtenOff),
  adjustments: money.describe(D.adjustments),
  payable: money.describe(D.payable),
  payableShown: money.optional().describe('What the area pays (D-181): Σ of the positive positions of the pseudonyms in it and of the owner\'s own; absent in older snapshots'),
  ownerPosition: money.optional().describe('The position of the owner without a pseudonym in the area (D-181)'),
});
/** The position fields of D-181: optional, so that a payout snapshot recorded before it still passes. */
const positionBookFields = {
  ownerPosition: money.optional().describe('The position of the owner without a pseudonym (D-181): its publishing and its operations without a pseudonym, less what was shared to the pseudonyms'),
};
/** The book fields of D-173: optional, so that a payout snapshot recorded before it still passes (FIX-6). */
const kindBookFields = {
  buyouts: money.optional().describe('Counted buyouts (D-173): neither paid nor in payable'),
  forgiven: money.optional().describe('The effective forgiveness of the advances (D-173): reduces what is unrecouped, not payable'),
  writtenOff: money.optional().describe('Counted publishing write-offs (D-173): taken off payable'),
  adjustments: money.optional().describe('−Σ counted adjustments (D-173): added to payable with their sign'),
  byArea: z
    .object({ master: areaBookSchema, publishing: areaBookSchema })
    .optional()
    .describe('The two areas (D-173): Σ = the book, field by field'),
};

/** The book of one label of an owner (D-168): every money field of `total`, partitioned by label. */
export const labelBookSchema = z.object({
  labelId: z.string().nullable().describe('null = without a label (an unmapped label string, publishing, an operation or a charge without a label)'),
  bookId: z.string().nullable().optional().describe('The book of the record (D-425): the money is kept per book; null = without a label'),
  bookName: z.string().nullable().optional().describe('The name of the book (D-425)'),
  earned: money.describe(D.earned),
  waiting: money.describe(D.waiting),
  recouped: money.describe('By the label of the income consumed: a position under a label is recouped from that label only'),
  adsCharged: money.describe(D.adsCharged),
  paid: money.describe(D.paid),
  returns: money.describe(D.returns),
  credits: money.describe(D.credits),
  ...kindBookFields,
  ...positionBookFields,
  payable: money.describe(D.payable),
  payableShown: money.describe(D.payableShown),
  payableNegative: z.boolean().describe(D.payableNegative),
});
export type LabelBook = z.infer<typeof labelBookSchema>;

const labelRef = z.object({ id: z.string(), name: z.string() });

// ---- the admission (D-176): the payee, the holds, the answers ----

export const PAYEE_CHANNELS = ['tipalti', 'easystaff', 'other'] as const;
export const HOLD_KINDS = ['decision', 'artist_request', 'question', 'dispute'] as const;
export const ANSWER_DECISIONS = ['pay', 'pay_task'] as const;

export const payeeSchema = z.object({
  id: z.string(),
  ownerId: z.string().describe(D.ownerId),
  channel: z.enum(PAYEE_CHANNELS).describe(D.channel),
  payeeRef: z.string().nullable().describe('The reference in the cash register (a Tipalti payee id, an EasyStaff e-mail); null = by the payment history'),
  status: z.enum(['confirmed', 'proposed']),
  basis: z.string().describe('What the row is based on'),
  validFrom: date.describe(D.validFrom),
  source: z.string().nullable().describe(D.source),
  createdAt: timestamp,
  active: z.boolean(),
  deactivatedReason: z.string().nullable(),
});
export type Payee = z.infer<typeof payeeSchema>;

export const holdSchema = z.object({
  id: z.string(),
  ownerId: z.string().describe(D.ownerId),
  artistId: z.string().nullable().optional().describe('D-292, D-362: the pseudonym the hold is on (always named since D-362)'),
  pseudonym: z.string().nullable().optional().describe('The name of that pseudonym, where the answer names it'),
  labelId: z.string().nullable().describe('The book the hold acts in; null = every book'),
  bookId: z.string().nullable().optional().describe('The book of the record (D-425): the money is kept per book; null = without a label'),
  bookName: z.string().nullable().optional().describe('The name of the book (D-425)'),
  kind: z.enum(HOLD_KINDS).describe('decision, artist_request, question or dispute: what holds the payout'),
  blocks: z.boolean().describe('Closes the payout (a hold, a dispute that blocks the row) or informs only'),
  reason: z.string().describe(D.reason),
  releaseWhen: z.string().nullable().describe('The condition of the release'),
  amountCents: z.number().int().nullable().describe(D.amountCents),
  period: z.string().nullable().describe(D.period),
  reviewOn: date.nullable(),
  since: date,
  source: z.string().nullable().describe(D.source),
  status: z.enum(['active', 'released']),
  releasedAt: timestamp.nullable(),
  releasedReason: z.string().nullable().describe(D.releasedReason),
  createdAt: timestamp,
});
export type Hold = z.infer<typeof holdSchema>;

export const payoutAnswerSchema = z.object({
  id: z.string(),
  ownerId: z.string().describe(D.ownerId),
  artistId: z.string().nullable().optional().describe('D-362: the pseudonym whose payout the answer lets through'),
  pseudonym: z.string().nullable().optional().describe('The name of that pseudonym, where the answer names it'),
  labelId: z.string().nullable().describe(D.labelId),
  dueCents: z.number().int().describe('The answer holds for exactly this payable amount'),
  decision: z.enum(ANSWER_DECISIONS).describe(D.decision),
  why: z.string().describe('Why the answer was given'),
  about: z.string().describe('The question answered (an irregular history, the first payout, the contract)'),
  answeredBy: z.string().describe(D.answeredBy),
  source: z.string().nullable().describe(D.source),
  createdAt: timestamp,
  active: z.boolean(),
  deactivatedReason: z.string().nullable(),
});
export type PayoutAnswer = z.infer<typeof payoutAnswerSchema>;

const ownerName = { ownerName: z.string().nullable().describe(D.ownerName) };

/** `GET /settlements/admission`: the rows of a book, of one owner, or of every owner. */
export const admissionListSchema = z.object({
  active: z.boolean().describe('The organization uses the admission: at least one payee row exists (D-176)'),
  payees: z.array(payeeSchema.extend(ownerName)),
  holds: z.array(holdSchema.extend(ownerName)),
  answers: z.array(payoutAnswerSchema.extend(ownerName)),
});
export type AdmissionList = z.infer<typeof admissionListSchema>;

/** The admission of the owner in a balance (D-176): what the gate read. */
export const admissionOfOwnerSchema = z.object({
  active: z.boolean(),
  thresholdCents: z.number().int().nullable().describe('The threshold of the contract under the label; null = the default'),
  hadPayout: z.boolean().describe('The owner had a payout in the book: the first payout needs an answer'),
  heldArtistIds: z.array(z.string()).optional().describe('D-292: the pseudonyms with an active hold that blocks, in the book: the owner\'s payout leaves them out'),
  payee: payeeSchema.nullable(),
  holds: z.array(holdSchema),
  answers: z.array(payoutAnswerSchema),
});

export const contractThresholdSchema = z.object({ id: z.string(), ownerId: z.string().describe(D.ownerId), payoutThresholdCents: z.number().int().nullable() });

/** The recoup scope of an advance or a deduction (D-049, D-227): the kind, the ISRCs of kind `isrcs`, the excluded ISRCs. */
export const recoupScopeSchema = z.object({
  kind: z.string().describe(D.scopeKind),
  isrcs: z.array(z.string()).optional().describe('kind isrcs: only these ISRCs'),
  excludeIsrcs: z.array(z.string()).optional().describe('Income of these ISRCs does not recoup it'),
});

export const balanceSchema = z.object({
  owner: ownerSchema,
  confirmed: z.boolean().describe('The owner has an approved contract (or label decision)'),
  payout: payoutGateSchema.describe('Can the payout button pay now, how much, and why not'),
  admission: admissionOfOwnerSchema.optional().describe('The admission of the owner (D-176); absent in older snapshots'),
  label: labelRef.nullable().describe('The label the balance is restricted to (D-168); null = the whole owner'),
  period: z
    .object({
      from: z.string().nullable().describe(D.periodFrom),
      to: z.string().nullable().describe(D.periodTo),
      basis: z.enum(['report', 'sales']).describe(D.basis),
      received: money.describe('A of the period: the whole net of every unit where the owner has an allocation, the parts of others included, and the payable of its publishing lines'),
      notOurs: money.describe('B of the period: the confirmed income of this owner, earnedMaster + earnedPublishing'),
      waiting: money.describe('C of the period: the money of this owner that waits'),
      waitingBreakdown: cBreakdown,
      otherParticipants: money.describe('What other owners were allocated on the same units'),
      ourShare: money.describe('The share of the label on the same units and publishing lines'),
      earnedMaster: money.describe('Confirmed income of the period from master (Believe)'),
      earnedMasterByLayer: z
        .object({
          split: money.describe('From the rows of the main split'),
          top: money.describe('From participations off the top'),
          carve: money.describe('From participations carved out of a share (artist pool, artist share, label share)'),
        })
        .describe('D-212: earnedMaster by the layer that allocated it; the sum is earnedMaster'),
      byMonth: z
        .array(
          z.object({
            month: z.string().describe('YYYY-MM: the report or sales month of the basis; publishing by the report month of its statement'),
            earnedMaster: money.describe('Confirmed master income of the month'),
            earnedMasterByLayer: z
              .object({
                split: money.describe('From the rows of the main split'),
                top: money.describe('From participations off the top'),
                carve: money.describe('From participations carved out of a share'),
              })
              .describe('earnedMaster of the month by layer'),
            earnedPublishing: money.describe('Confirmed publishing income of the month'),
            waiting: money.describe('C of the month'),
          }),
        )
        .describe('D-213: the income of the period month by month, ascending; Σ months = the period fields'),
      earnedPublishing: money.describe('Confirmed income of the period from publishing (B17)'),
      paid: money.describe('Counted payouts dated in the period'),
      advancesPaid: money.describe('Counted advances dated in the period'),
      recouped: money.describe('The part of the income of the period kept to repay advances and deductions'),
    })
    .describe('The money of the requested period; it does not decide what can be paid (see total)'),
  total: z.object({
    earned: money.describe('Confirmed income of all time (category B)'),
    waiting: money.describe('All the money of the owner that waits (category C): it is not in payable'),
    recouped: money.describe('All income kept to repay advances and deductions'),
    adsCharged: money.describe('Advertising charged to the owner, taken off payable at once (D-157)'),
    paid: money.describe(D.paid),
    returns: money.describe(D.returns),
    credits: money.describe(D.credits),
    ...kindBookFields,
    ...positionBookFields,
    payable: money.describe('earned − recouped − paid − adsCharged + returns + credits + adjustments − writtenOff (D-173): the net of every position, kept as is when negative'),
    payableShown: money.describe(D.payableShown),
    payableNegative: z.boolean().describe(D.payableNegative),
  }).describe('All-time sums of the owner: the period does not limit them, `asOf` cuts them'),
  byLabel: z
    .record(z.string(), labelBookSchema)
    .describe(
      "The book of every label (by name, '?' = without a label): master money goes by the label its file was loaded under (D-169); Σ over the books = total, field by field (D-168); under a label view the one book",
    ),
  artists: z.array(
    z.object({
      artistId: z.string().describe(D.artistId),
      pseudonym: z.string().describe(D.pseudonym),
      earned: money.describe('Confirmed income of the pseudonym in the period'),
      waiting: money.describe('Money of the pseudonym that waits in the period'),
      recouped: money.describe(D.recouped),
      unrecouped: money.describe(D.unrecouped),
      position: money.optional().describe('The position of the pseudonym over its books (D-181): what the label owes it, negative when it owes the label; the owner is paid Σ of the positive ones, a negative one never offsets a positive one; absent in older snapshots'),
      positionNegative: z.boolean().optional().describe('position < 0 (computed by the backend)'),
      tracks: z.array(z.object({ isrc: z.string().describe(D.isrc), net: money.describe(D.net), amount: money, waiting: money.describe(D.waiting) })),
      byLabel: z.record(
        z.string(),
        z.object({
          labelId: z.string().nullable().describe(D.labelId),
          bookId: z.string().nullable().optional().describe('The book (D-425)'),
          earned: money.describe(D.earned),
          waiting: money.describe(D.waiting),
          recouped: money.describe(D.recouped),
          unrecouped: money.describe(D.unrecouped),
          recoupedFromMaster: money.describe(D.recoupedFromMaster),
          forgiven: money.optional().describe('The effective forgiveness of the positions this pseudonym holds (D-173)'),
          position: money.optional().describe('The position of the pseudonym in the book (D-181)'),
          positionByArea: z
            .object({ master: money.describe('The position of the pseudonym in the master area of the book (D-181)'), publishing: money.describe('The position of the pseudonym in the publishing area of the book (D-181)') })
            .optional()
            .describe('The position by area (D-181): Σ = position'),
        }),
      ),
    }),
  ).describe('The pseudonyms of the owner'),
  publishing: z.array(
    z.object({
      period: z.string().describe('The quarter of the statement'),
      workTitle: z.string().describe('The work in the B17 statement'),
      payable: money.describe('Total Payable of the line'),
      percent: money.describe('The author percent of the owner'),
      amount: money.describe('The author part of the owner: payable × percent'),
      category: z.string().describe('B = confirmed, C = waits'),
      reason: z.string().nullable().describe('The C reason; null in B'),
    }),
  ).describe('The publishing lines of the owner in the period'),
  positions: z.array(
    z.object({
      operationId: z.string().describe(D.operationId),
      artistId: z.string().describe(D.artistId),
      amount: money.describe('The advance or deduction to recoup'),
      recouped: money.describe('Already recouped from income'),
      forgiven: money.optional().describe('The effective forgiveness (D-173): amount = recouped + forgiven + remaining'),
      forgivenRecorded: money
        .optional()
        .describe('The counted forgivenesses as recorded (D-173): above `forgiven` when income before the date came later (signal forgivenessReduced)'),
      remaining: money.describe('What income still has to recoup'),
      scope: recoupScopeSchema.describe('Which income may recoup it'),
      date,
      labelId: z.string().nullable().describe('The label of the operation (D-168); null = recouped from any income'),
      bookId: z.string().nullable().optional().describe('The book (D-425): the position is recouped from the income of this book only'),
    }),
  ).describe('Advances and deductions of the owner: what is recouped from income'),
  ads: z
    .array(
      z.object({
        adId: z.string().describe(D.adId),
        isrc: z.string().nullable().describe(D.isrc),
        month,
        artistId: z.string().describe(D.artistId),
        role: z.enum(['artist']).describe('artist: the recovered part of a pseudonym (the sublabel bearer left with D-232)').describe(D.role),
        amount: money.describe('The charge'),
        labelId: z.string().nullable().describe("The label of record of the expense (D-168); null = none"),
        bookId: z.string().nullable().optional().describe('The book (D-425): the position is recouped from the income of this book only'),
      }),
    )
    .describe('Advertising charged to the owner (D-157): taken off payable at once, newest month first'),
  pendingOperations: z
    .array(z.object({ operationId: z.string().describe(D.operationId), why: z.string().describe('Why it does not count: no payment proof yet, basis document not approved, no approved document') }))
    .describe('Active operations that do not count yet: not in the money above'),
  blockingPayouts: z.array(z.string()).describe('Ids of payouts without an approved proof or deferred: they block a new payout'),
});
export type Balance = z.infer<typeof balanceSchema>;

/** `GET /artists/:id/balance` (P12, D-165): the money of one pseudonym, the artist row of its owner's balance with its parts. */
/** D-290: the parts of the position of a pseudonym in one area, or in both together. */
const positionPartsSchema = z.object({
  earned: money.describe('Confirmed income that landed on the pseudonym (B): its master allocations or its publishing lines'),
  recouped: money.describe('Of that income, the part taken by the recoupment of advances and deductions'),
  adsCharged: money.describe('Advertising charged to the pseudonym'),
  paid: money.describe('Payouts counted on the pseudonym: its own, and its part of an owner payout by the stored allocation'),
  returns: money.describe('Returned payouts, back on the position'),
  credits: money.describe('Credits to the pseudonym (for example ASCAP statements entered as operations)'),
  adjustments: money.describe('Signed adjustments of the position'),
  writtenOff: money.describe('Write-offs (publishing only)'),
  shared: money.describe('The part of the owner\'s operations without a pseudonym shared to this position (a payout without an allocation), signed'),
  position: money.describe('earned − recouped − adsCharged − paid + returns + credits + adjustments − writtenOff + shared: what the label owes the pseudonym; negative = the pseudonym owes'),
});

export const artistBalanceSchema = z.object({
  artist: artistSchema,
  owner: ownerSchema.nullable(),
  artistId: z.string().describe(D.artistId),
  pseudonym: z.string().describe(D.pseudonym),
  ownerId: z.string().nullable().describe(D.ownerId),
  label: labelRef.nullable().describe('The label the money is restricted to (D-168); null = every book'),
  period: z.object({
    from: z.string().nullable(),
    to: z.string().nullable(),
    basis: z.enum(['report', 'sales']).describe(D.basis),
    received: money.describe('Σ net of the units where the pseudonym has an allocation'),
    earned: money.describe(D.earned),
    waiting: money.describe(D.waiting),
    waitingBreakdown: cBreakdown,
    publishingEarned: money.describe('D-289: the publishing of the period that lands on this pseudonym, confirmed; not part of earned (master)'),
    publishingWaiting: money.describe('D-289: the publishing of the period that lands on this pseudonym and waits; not part of waiting (master)'),
  }),
  total: z.object({
    earned: money.describe(D.earned),
    waiting: money.describe(D.waiting),
    publishingEarned: money.describe('D-289: the publishing that lands on this pseudonym (the split of a song, D-287, or its confirmed ISRCs, D-280), confirmed, all time; not part of earned (master)'),
    publishingWaiting: money.describe('D-289: the same publishing that waits (the terms of the owner are not confirmed); not part of waiting (master)'),
    recouped: money.describe(D.recouped),
    unrecouped: money.describe(D.unrecouped),
    recoupedFromMaster: money.describe('Part of this pseudonym\'s master income consumed by recoupment'),
    adsCharged: money.describe('Advertising charged to this pseudonym, taken off the owner\'s payable at once (D-157)'),
    paid: money.describe('Payouts tied to this pseudonym (the button pays the owner: those carry no pseudonym)'),
    position: money.optional().describe('The position of the pseudonym (D-181): what the label owes it over its books'),
  }),
  byLabel: z
    .record(
      z.string(),
      z.object({
        labelId: z.string().nullable().describe(D.labelId),
        bookId: z.string().nullable().optional().describe('The book (D-425)'),
        earned: money.describe(D.earned),
        waiting: money.describe(D.waiting),
        recouped: money.describe(D.recouped),
        unrecouped: money.describe(D.unrecouped),
        recoupedFromMaster: money.describe(D.recoupedFromMaster),
        adsCharged: money.describe(D.adsCharged),
        paid: money.describe(D.paid),
        position: money.optional().describe('The position of the pseudonym in the book (D-181)'),
      }),
    )
    .describe("The book of every label of the pseudonym (by name, '?' = without a label): Σ books = total (D-168)"),
  tracks: z.array(z.object({ isrc: z.string().describe(D.isrc), net: money.describe(D.net), amount: money, waiting: money.describe(D.waiting) })),
  publishing: balanceSchema.shape.publishing.describe('D-289: the publishing lines of the period that land on this pseudonym'),
  settlement: z
    .object({ master: positionPartsSchema, publishing: positionPartsSchema, total: positionPartsSchema })
    .describe('D-290: the settlement with the pseudonym, all time: the parts of its position by area and together; total.position = total.position of the answer'),
  paidByYear: z
    .array(
      z.object({
        year: z.string().describe('The calendar year of the payout dates'),
        count: z.number().int().describe('Counted payouts tied to the pseudonym in the year'),
        amount: money.describe('Their sum, USD'),
      }),
    )
    .describe('D-290: the counted payouts tied to this pseudonym by year, newest first'),
  payout: payoutGateSchema.describe('D-291: can the pseudonym be paid now, how much (its position floored to cents) and why not: the checks of its owner (contract, hold, payout without a proof, payee, answer) and the threshold on this amount'),
  blockingPayouts: z.array(z.string()).describe('D-291: the payouts of the owner without a payment proof: they block every pseudonym of the owner'),
  holds: z.array(holdSchema).describe('D-292: the active holds the pseudonym is under: its own and those on every pseudonym of its owner (artistId null), of the book of the view'),
  admission: z
    .object({
      active: z.boolean().describe('The organization uses the admission (a payee row exists, D-176)'),
      thresholdCents: z.number().int().nullable().describe('The threshold of the owner\'s contract under the label; null = the default'),
      hadPayout: z.boolean().describe('The owner had a payout in the book: without one the first payout needs an answer'),
    })
    .nullable()
    .optional()
    .describe('D-365: what the gate of the pseudonym read from its owner (the legal side); null without an owner'),
  positions: balanceSchema.shape.positions,
  ads: balanceSchema.shape.ads,
  pendingOperations: balanceSchema.shape.pendingOperations,
});
export type ArtistBalance = z.infer<typeof artistBalanceSchema>;

/** `GET /zero/participants/:id/balance` (D-304): the balance of the pseudonym a participant of zero-erp maps to (D-302), for the artist card of zero-erp. */
export const zeroParticipantBalanceSchema = z.object({
  zeroParticipantId: z.string().describe('The id of the participant in zero-erp'),
  artistId: z.string().describe(D.artistId),
  pseudonym: z.string().describe(D.pseudonym),
  label: labelRef.nullable().describe('The label the money is restricted to (D-168); null = every book'),
  position: money.describe('The position of the pseudonym (D-181): what the label owes it over its books, negative when it owes'),
  payout: payoutGateSchema.describe('Can it be paid now, how much (amountCents) and why not: the gate of `GET /artists/:id/balance` (D-291)'),
  detail: z
    .object({
      settlement: artistBalanceSchema.shape.settlement,
      waiting: money.describe('Income that waits (C), all time: not in the position'),
      waitingBreakdown: artistBalanceSchema.shape.period.shape.waitingBreakdown,
      tracks: z
        .array(
          z.object({
            isrc: z.string().describe(D.isrc),
            title: z.string().nullable().describe('The title of the track in the ERP registry'),
            net: money.describe('Σ net of the units of the track where the pseudonym has an allocation'),
            earned: money.describe('The master income of the pseudonym on the track, confirmed (B)'),
            waiting: money.describe('The master income of the pseudonym on the track that waits (C)'),
          }),
        )
        .describe('The master income by track, all time, largest first'),
      publishing: artistBalanceSchema.shape.publishing,
      operations: z
        .array(
          z.object({
            id: z.string().describe(D.operationId),
            date,
            kind: z.string().describe('payout, advance, deduction, credit, return, buyout, forgiveness, writeoff, adjustment (D-173)'),
            area: z.enum(['master', 'publishing']).describe('The area of the book (D-173); the history is master'),
            labelId: z.string().nullable().describe(D.labelId),
            amount: money.describe('USD, as stored (an adjustment is signed)'),
            counted: z.boolean().describe('false: active but not counted yet (no proof, document not approved)'),
            comment: z.string(),
          }),
        )
        .describe('The active operations recorded on the pseudonym, newest first (the owner\'s operations without a pseudonym are in `settlement.*.shared`)'),
      advances: artistBalanceSchema.shape.positions,
      ads: artistBalanceSchema.shape.ads,
    })
    .optional()
    .describe('D-307: with detail=1, the breakdown of the position'),
});
export type ZeroParticipantBalance = z.infer<typeof zeroParticipantBalanceSchema>;

/** `GET /artists/balances` (P11, D-167): the totals of `GET /artists/:id/balance` for a list of pseudonyms, from one calculation. */
export const artistBalanceItemSchema = z.object({
  artistId: z.string().describe(D.artistId),
  pseudonym: z.string().describe(D.pseudonym),
  ownerId: z.string().nullable().describe(D.ownerId),
  earned: money.describe(D.earned),
  waiting: money.describe(D.waiting),
  recouped: money.describe(D.recouped),
  unrecouped: money.describe(D.unrecouped),
  adsCharged: money.describe(D.adsCharged),
  paid: money.describe(D.paid),
  remaining: money.describe('earned − recouped − adsCharged − paid: what this pseudonym left for its owner\'s payable (the payout is the owner\'s)'),
});
export const artistBalancesSchema = z.object({ calculatedAt: timestamp, items: z.array(artistBalanceItemSchema), ...pageFields });
export type ArtistBalanceItem = z.infer<typeof artistBalanceItemSchema>;

// ---- track explanation (the state after every master layer, D-127) ----

export const allocationSchema = z.object({
  artistId: z.string().describe(D.artistId),
  ownerId: z.string().nullable().describe(D.ownerId),
  layer: z.enum(['split', 'top', 'carve']).describe('The layer that made the allocation').describe(D.layer),
  kind: z.enum(['row', 'top', 'artist_pool', 'artist_share', 'label_share']).describe('row: a split row; top: off the top of net; artist_pool, artist_share, label_share: carved from that bucket'),
  ruleId: z.string().describe('split id (row), participation id (top, carve), label rule id (sublabel)'),
  documentId: z.string().nullable().describe(D.documentId),
  percent: money.describe('The percent applied'),
  amount: money.describe('The money allocated'),
  category: z.enum(['B', 'C']).describe('B = confirmed, C = waits'),
  reason: cReasonSchema.nullable().describe('The C reason; null in B'),
  assumption: z.enum(['document']).nullable().describe('Why it waits as an assumption: document, or the council rules q11, r1; null = not an assumption'),
});

const shortfallSchema = z.object({
  isrc: z.string().describe(D.isrc),
  upc: z.string().describe(D.upc),
  month,
  ruleId: z.string().describe(D.ruleId),
  missing: money.describe('The part the bucket could not fund: it is not money'),
  why: z.string().describe('bucket_short, no_source_row or top_above_100'),
});
const unitStatus = z
  .enum(['allocated', 'no_split', 'unknown_pair', 'no_isrc'])
  .describe('allocated: a split is in force; no_split: none at the report date; unknown_pair: the ISRC/UPC pair is not in the catalogue; no_isrc: a line without ISRC');
const labelShareCategory = z
  .enum(['ours', 'label_unmapped', 'no_isrc', 'unknown_pair', 'no_split'])
  .describe('ours: the label share belongs to the label; otherwise the C reason it waits for');

export const layerStateSchema = z.object({
  layer: z.string().describe(D.layer),
  status: unitStatus,
  ourLabelId: z.string().nullable().describe(D.ourLabelId),
  ourLabelName: z.string().nullable().describe(D.ourLabelName),
  scaledNet: money.describe('Net minus the off-the-top allocations'),
  labelShare: money.describe(D.labelShare),
  labelShareCategory,
  allocations: z.array(allocationSchema),
  shortfalls: z.array(shortfallSchema),
});

export const explainSchema = z.object({
  isrc: z.string().describe(D.isrc),
  splits: z.array(splitSchema),
  participations: z.array(z.looseObject({ id: z.string(), artistId: z.string().describe(D.artistId), fundedFrom: z.string().describe(D.fundedFrom) })),
  units: z.array(
    z.object({
      account: z.string().describe(D.account),
      isrc: z.string().describe(D.isrc),
      upc: z.string().describe(D.upc),
      reportingMonth: month.describe(D.reportingMonth),
      salesMonth: month.describe(D.salesMonth),
      labelName: z.string().describe(D.labelName),
      net: money.describe(D.net),
      status: unitStatus,
      ourLabelId: z.string().nullable().describe(D.ourLabelId),
      ourLabelName: z.string().nullable().describe(D.ourLabelName),
      labelShare: money.describe(D.labelShare),
      labelShareCategory,
      ours: money.describe(D.ours),
      allocations: z.array(allocationSchema),
      shortfalls: z.array(shortfallSchema),
      layers: z.array(layerStateSchema).describe('The state after every layer that ran, in order'),
    }),
  ),
  breakdown: z.unknown(),
});
export type TrackExplanation = z.infer<typeof explainSchema>;

// ---- settlements ----

export const operationSchema = z.object({
  id: z.string(),
  direction: z.enum(['in', 'out']).describe('out: money left us; in: a deduction or an addition to the balance. Branch on kind, not on this'),
  amountCents: z.number().int().describe('Integer cents, USD'),
  ownerId: z.string().nullable().describe(D.ownerId),
  artistId: z.string().nullable().describe(D.artistId),
  date,
  period: z.string().nullable().describe('The period the operation is for'),
  scope: recoupScopeSchema
    .nullable()
    .describe('Which income recoups an advance or a deduction; null on other kinds'),
  documentId: z.string().nullable().describe(D.documentId),
  paymentProofId: z.string().nullable().describe('The payment proof: a payout counts only with it'),
  operationRef: z.string().nullable().describe('The operation this one refers to (a return, a forgiveness)'),
  deferred: z.boolean().describe('A deferred payout: it blocks new payouts of the owner'),
  migration: z.boolean().describe('Carried over from the old system: counts without documents, never blocks'),
  comment: z.string(),
  externalRef: z.string().nullable().describe('The id in the outer system; a repeat import is skipped by it'),
  createdAt: timestamp,
  active: z.boolean(),
  deactivatedReason: z.string().nullable(),
  meaning: z
    .enum(['payout', 'recoupable_payout', 'deduction', 'credit', 'return'])
    .describe('The alias of `kind` before D-173 (`recoupable_payout` = `advance`)'),
  labelId: z.string().nullable().describe('The own label of the operation (D-168); null = without a label'),
  bookId: z.string().nullable().optional().describe('The book of the record (D-425): the money is kept per book; null = without a label'),
  bookName: z.string().nullable().optional().describe('The name of the book (D-425)'),
  kind: z.enum(OPERATION_KINDS).describe('The stored kind of the operation (D-173)'),
  labelSource: z
    .enum(LABEL_SOURCES)
    .nullable()
    .describe('Who set the label (D-173): one, default, operator, payout; null = not marked yet'),
  channel: z.string().nullable().describe('The payment channel, free text (D-173)'),
  area: z.enum(['master', 'publishing']).describe('The area of the book (D-173); the history is master').describe(D.area),
  allocation: z.record(z.string(), z.number().int()).nullable().optional().describe('A payout of the button (D-181): what it took from which position, cents by pseudonym id (\'\' = the owner\'s own); null for the history and every other kind'),
  cutId: z.string().nullable().optional().describe('The cut the operation is attributed to (D-198); null = by its date'),
  fromLabelId: z
    .string()
    .nullable()
    .optional()
    .describe('Present on PATCH /settlements/operations/:id: the label before the change (D-173)'),
  labelName: z.string().nullable().optional().describe('Present on GET /settlements/operations; null without a label'),
  ownerName: z
    .string()
    .nullable()
    .optional()
    .describe('Present on GET /settlements/operations (N14); null when the operation has no owner'),
  pseudonym: z
    .string()
    .nullable()
    .optional()
    .describe('Present on GET /settlements/operations (N14); null when the operation has no artist'),
});

// ---- the buyout registry of the master (D-321, D-322) ----

const buyoutDealBase = {
  id: z.string(),
  ownerId: z.string().describe('The owner who sells: the party of the contract'),
  ownerName: z.string().nullable().describe(D.ownerName),
  buyerLabelId: z.string().nullable().describe('The buying own label'),
  documentId: z.string().nullable().describe('A document of kind buyout; null = «ждёт договора» (the items act, marked)'),
  documentTitle: z.string().nullable().describe('The title of the document of the deal; null = no document'),
  documentStatus: z.enum(['not_attached', 'not_approved', 'approved', 'missing']).nullable().describe('null = no document'),
  note: z.string().nullable(),
  state: z.enum(BUYOUT_DEAL_STATES).describe('Computed: waiting_document and active act, inactive_document does not, cancelled'),
  createdAt: timestamp,
  createdBy: z.string().describe('The operator who created the deal'),
  cancelledAt: timestamp.nullable(),
  cancelledBy: z.string().nullable().describe('The operator who cancelled the deal; null = live'),
  cancelReason: z.string().nullable().describe('Why the deal was cancelled; null = live'),
  priceCents: z.number().int().describe('Σ of the active operations of kind buyout citing the document of the deal (0 without a document)'),
};

export const buyoutDealListItemSchema = z.object({
  ...buyoutDealBase,
  itemCount: z.number().int().describe('Every item (cancelled too)'),
  activeItemCount: z.number().int().describe('The items not cancelled'),
  isrcs: z.array(z.string()).describe('The ISRCs of the live items'),
  pseudonyms: z.array(z.string()).describe('The pseudonyms of the sellers of the live items'),
});
export type BuyoutDealListItem = z.infer<typeof buyoutDealListItemSchema>;
export const buyoutDealListSchema = z.object({ items: z.array(buyoutDealListItemSchema) });

export const buyoutItemSchema = z.object({
  id: z.string(),
  dealId: z.string().describe('The deal of the item'),
  isrc: z.string().describe(D.isrc),
  title: z.string().nullable().describe('The title of the track (meta or catalog), null = unknown'),
  artistId: z.string().describe('The pseudonym of the seller'),
  pseudonym: z.string().describe(D.pseudonym),
  boughtPoints: z.string().nullable().describe('Points bought; null = the whole share'),
  splitPercent: z.string().nullable().describe('The share of the seller by the signed split at the start of the item (the version in force then, else the first one after); null = no row'),
  buyoutDate: date,
  startDate: date.describe('From when it acts (whole month); 1970-01-01 = from the start'),
  source: z.enum(['manual', 'migration']).describe('manual = added on the screen or the API; migration = carried over from the split versions of the old buyouts'),
  state: z.enum(BUYOUT_ITEM_STATES).describe('Computed for the screen'),
  createdAt: timestamp,
  createdBy: z.string().describe('The operator who added the item'),
  cancelledAt: timestamp.nullable(),
  cancelledBy: z.string().nullable().describe('The operator who cancelled the item (or its deal); null = live'),
  cancelReason: z.string().nullable().describe('Why the item (or its deal) was cancelled; null = live'),
});
export type BuyoutItem = z.infer<typeof buyoutItemSchema>;

export const buyoutWarningSchema = z.object({
  code: z.enum(['no_split', 'seller_not_in_split']).describe('no_split: the ISRC has no split (the item acts once one appears); seller_not_in_split: no row of the seller from the start'),
  isrc: z.string().describe(D.isrc),
  artistId: z.string().describe(D.artistId),
});

export const buyoutDealSchema = z.object({
  ...buyoutDealBase,
  items: z.array(buyoutItemSchema),
  priceOperations: z.array(operationSchema).describe('The operations of kind buyout citing the document of the deal (the price, D-173)'),
});
export type BuyoutDeal = z.infer<typeof buyoutDealSchema>;

/** `POST /buyouts` and `POST /buyouts/:id/items`: the deal after the write and the warnings of the items added. */
export const buyoutWriteSchema = buyoutDealSchema.extend({ warnings: z.array(buyoutWarningSchema) });

/** `GET` / `POST /buyouts/:id/closing` (D-335): per seller and book the recommended and the active closing. */
export const buyoutClosingSchema = z.object({
  dealId: z.string().describe('The buyout deal'),
  documentId: z.string().nullable().describe('The contract the closing cites; null = the deal waits for it (no closing yet)'),
  sellers: z.array(
    z.object({
      artistId: z.string().describe('The seller (the live pseudonym id)'),
      pseudonym: z.string().describe('The pseudonym of the seller'),
      buyoutDate: date.nullable().describe('The earliest buyout date of the seller in the deal (the date of the closing); null = no live item left'),
      boundMonth: z.string().nullable().describe('YYYY-MM: the recommendation counts the report months before it'),
      isrcCount: z.number().int().describe('The ISRCs the seller sells live in the deal'),
      books: z.array(
        z.object({
          labelId: z.string().nullable().describe('The book (own label) of the closing; null = files without a label'),
          labelName: z.string().nullable().describe('The name of the book'),
          bookId: z.string().nullable().optional().describe('The book of the closing (D-425)'),
          bookName: z.string().nullable().optional().describe('The name of the book (D-425)'),
          recommended: money.describe("The seller's confirmed row money on the bought ISRCs before the bound month (USD, cents)"),
          closing: z
            .object({ operationId: z.string().describe('The adjustment operation of the closing'), amount: money.describe("What the seller's position gains (USD)"), date, comment: z.string(), createdAt: z.string() })
            .nullable(),
        }),
      ),
    }),
  ),
});
export type BuyoutClosing = z.infer<typeof buyoutClosingSchema>;
export type Operation = z.infer<typeof operationSchema>;

// ---- audit (D-140) ----

export const auditActionSchema = z.object({
  id: z.string(),
  at: timestamp,
  operator: z.string().describe(D.operator),
  method: z.string(),
  route: z.string().describe('Route template, e.g. /documents/:id/approve'),
  entityIds: z.array(z.string()),
  summary: z
    .record(z.string(), z.unknown())
    .describe('Ids, amounts and dates of the write; never names or free text'),
  labelId: z
    .string()
    .nullable()
    .describe('The own label of the write (D-169): ?label=, the body, the items or the response of a listed route; null = none'),
});
export const auditListSchema = z.object({ items: z.array(auditActionSchema) });
export type AuditAction = z.infer<typeof auditActionSchema>;
export type AuditList = z.infer<typeof auditListSchema>;

// ---- money aggregates for the screens (D-142, 17 N4..N15) ----

/** One owner of the payables list: the very fields of `GET /owners/:id/balance`, from one calculation (N4). */
export const payableItemSchema = z.object({
  ownerId: z.string().describe(D.ownerId),
  name: z.string(),
  kind: z.enum(['label', 'person']),
  status: z.enum(['confirmed', 'waiting_documents']),
  confirmed: z.boolean().describe(D.confirmed),
  earned: money.describe(D.earned),
  waiting: money.describe(D.waiting),
  waitingBreakdown: cBreakdown.describe('Category C of the requested period by reason'),
  recouped: money.describe(D.recouped),
  paid: money.describe(D.paid),
  returns: money.describe(D.returns),
  credits: money.describe(D.credits),
  buyouts: kindBookFields.buyouts,
  forgiven: kindBookFields.forgiven,
  writtenOff: kindBookFields.writtenOff,
  adjustments: kindBookFields.adjustments,
  payable: money.describe(D.payable),
  payableShown: money.describe(D.payableShown),
  payableNegative: z.boolean().describe('payable < 0 (computed by the backend)'),
  payout: payoutGateSchema,
  blockingPayouts: z.number().int().describe('Payouts without an approved proof or deferred: they block a new payout'),
  pendingOperations: z.number().int().describe('Active operations that do not count yet'),
  lastPayoutDate: date.nullable().describe('Date of the newest active payout (any kind of proof)'),
  unnamedPosition: money.describe('D-365: the owner\'s own position (publishing and records without a pseudonym) in the view: no payout takes it until the operator names its pseudonym (D-362)'),
  artists: z
    .array(
      z.object({
        artistId: z.string().describe(D.artistId),
        pseudonym: z.string().describe(D.pseudonym),
        earned: money.describe(D.earned),
        waiting: money.describe(D.waiting),
        recouped: money.describe(D.recouped),
        unrecouped: money.describe(D.unrecouped),
        position: money.describe('The position of the pseudonym (D-181): what the label owes it over the books of the view'),
        positionNegative: z.boolean().describe('position < 0 (computed by the backend)'),
        payout: payoutGateSchema.describe('The gate of the payout of this pseudonym (D-291): the owner\'s checks on its own position, its hold and its answers'),
        lastPayoutDate: date.nullable().describe('Date of the newest active payout of this pseudonym'),
      }),
    )
    .describe('D-365: the pseudonyms of the owner with money in the view; a payout is always the payout of one of them, the owner is the legal side'),
});
export const payablesSchema = z.object({ calculatedAt: timestamp, items: z.array(payableItemSchema), ...pageFields });
export type PayableItem = z.infer<typeof payableItemSchema>;

/** Money of a set of units: net received, B (owners), C (waiting) with reasons, ours. */
const moneySums = {
  net: money.describe('A: net received'),
  B: money.describe('Confirmed money of owners'),
  C: money.describe('Money that waits'),
  ours: money.describe('The share of the label'),
  cByReason: cBreakdown,
};

export const trackSummaryItemSchema = z.object({
  isrc: z.string().describe(D.isrc),
  upcs: z.array(z.string()),
  title: z.string(),
  artistName: z.string().describe('The artist string of the report pair (text, may name no pseudonym)'),
  artists: artistRefs,
  ...moneySums,
  months: z.object({ from: month.nullable(), to: month.nullable(), count: z.number().int() }).describe('The report months with income'),
  hasSplit: z.boolean().describe('The ISRC has a split'),
  hasParticipations: z.boolean().describe('The ISRC has participations'),
  meta: trackMetaRef,
});
export const trackSummarySchema = z.object({
  calculatedAt: timestamp,
  items: z.array(trackSummaryItemSchema),
  ...pageFields,
});

/** B, C (by reason), ours and net of a set of units (D-248): the sums of a row of the master money, and of the whole answer. */
export const moneySumsSchema = z.object(moneySums);
export type MoneySums = z.infer<typeof moneySumsSchema>;

/** A row of the master money (D-248): the sums of the units of one key of the grain. */
export const masterRowSchema = z.object({
  isrc: z.string().optional().describe(`${D.isrc}; only at the grains isrc, isrc,month and artist,isrc`),
  upc: z.string().optional().describe(`D-272: ${D.upc}; only at the grain upc`),
  artistId: z.string().optional().describe(`D-336: ${D.artistId}; only at the grains artist and artist,isrc`),
  month: month.optional().describe('The report month of the row, YYYY-MM; absent at the grain isrc'),
  sums: moneySumsSchema.describe('The money of the units of the row: net = B + C + ours'),
  months: z
    .object({
      from: month.describe('The first report month of the row, YYYY-MM'),
      to: month.describe('The last report month of the row, YYYY-MM'),
      count: z.number().int().describe('How many report months the row has'),
    })
    .optional()
    .describe('The report months of the units of the row (not money); only at the grains isrc, artist and artist,isrc (the units where the pseudonym has an allocation)'),
});
export type MasterRow = z.infer<typeof masterRowSchema>;

/** `POST /money/master/query` (D-248): the rows by their keys, ascending, and the sums of every unit asked. */
export const masterRowsSchema = z.object({
  rows: z.array(masterRowSchema).describe('One row per key of the grain that has units, sorted by its key (ISRC, then month; or UPC; or month)'),
  totals: moneySumsSchema.describe('The money of every unit of the answer: the sum of the rows (at the grain artist the sum of the rows of the pseudonyms, not the units)'),
  calculatedAt: timestamp,
});
export type MasterRows = z.infer<typeof masterRowsSchema>;

/** The tracks without money (D-162): the ISRC set of `trackSummary()`, no calculation. */
export const trackCatalogItemSchema = z.object({
  isrc: z.string().describe(D.isrc),
  upcs: z.array(z.string()),
  title: z.string(),
  artistName: z.string().describe('The artist string of the report pair (text, may name no pseudonym)'),
  artists: artistRefs,
  hasSplit: z.boolean().describe(D.hasSplit),
  hasParticipations: z.boolean().describe(D.hasParticipations),
  registered: z.boolean().describe('Registered in module 1 (a track row); false for an ISRC known from the reports only'),
  catalogLabelId: z.string().nullable().describe('The label of the open label-history interval (D-172); not the book'),
  catalogLabelName: z.string().nullable().describe(D.catalogLabelName),
  catalogFrom: date.nullable().describe('Start of the open interval'),
  meta: trackMetaRef,
});
export const trackCatalogSchema = z.object({ items: z.array(trackCatalogItemSchema), ...pageFields });
/**
 * `GET /tracks/catalog` since D-262: one page of the ISRCs of the catalog (found, filtered and sorted by the server),
 * nothing else; the screen names them by `POST /tracks/query` and asks their money by `POST /money/master/query`.
 */
export const trackCatalogPageSchema = z.object({
  isrcs: z.array(z.string()).describe('The ISRCs of the page, in the order asked'),
  total: z.number().int().describe('ISRCs of the whole list after the search and the filters, before limit and offset'),
  limit: z.number().int().describe('The size of this page (default 50, at most 500)'),
  offset: z.number().int().describe('The ISRCs skipped before this page'),
});
export type TrackCatalogPage = z.infer<typeof trackCatalogPageSchema>;

/** `GET /artists/catalog` (D-336): one page of pseudonyms, rows without money. */
export const artistCatalogPageSchema = z.object({
  items: z.array(artistListItemSchema).describe('D-336: the pseudonyms of the page, in the order asked, as the items of GET /artists'),
  total: z.number().int().describe('D-336: pseudonyms of the whole list after the search and the filters, before limit and offset'),
  limit: z.number().int().describe('D-336: the size of this page (default 50, at most 500)'),
  offset: z.number().int().describe('D-336: the pseudonyms skipped before this page'),
});
export type ArtistCatalogPage = z.infer<typeof artistCatalogPageSchema>;

/** `GET /releases/catalog` (D-271): one page of UPCs. */
export const releaseCatalogPageSchema = z.object({
  upcs: z.array(z.string()).describe('D-271: the UPCs of the page, in the order asked'),
  total: z.number().int().describe('D-271: UPCs of the whole list after the search, before limit and offset'),
  limit: z.number().int().describe('D-271: the size of this page (default 50, at most 500)'),
  offset: z.number().int().describe('D-271: the UPCs skipped before this page'),
});
export type TrackCatalogItem = z.infer<typeof trackCatalogItemSchema>;
export type TrackSummaryItem = z.infer<typeof trackSummaryItemSchema>;

const documentStatusOfAllocation = z.enum(['approved', 'not_approved', 'not_attached', 'missing']).describe(D.documentStatus);

export const trackMoneyMonthSchema = z.object({
  account: z.string().describe(D.account),
  upc: z.string().describe(D.upc),
  reportingMonth: month.describe(D.reportingMonth),
  salesMonth: month.describe(D.salesMonth),
  labelName: z.string().describe(D.labelName),
  ourLabelName: z.string().nullable().describe('The own label the label string leads to: decides «ours»'),
  bookLabelId: z.string().nullable().describe("The book of the unit: the label its file was loaded under (D-169); null = '?'"),
  bookLabelName: z.string().nullable().describe(D.bookLabelName),
  net: money.describe(D.net),
  labelShare: money.describe(D.labelShare),
  labelShareCategory,
  ours: money.describe(D.ours),
  status: unitStatus,
  allocations: z.array(
    allocationSchema.extend({
      pseudonym: z.string().describe(D.pseudonym),
      ownerName: z.string().nullable().describe(D.ownerName),
      documentStatus: documentStatusOfAllocation,
    }),
  ),
  shortfalls: z.array(shortfallSchema),
  layers: z.array(layerStateSchema).describe('The state after every layer that ran, in order'),
});
export const trackMoneySchema = z.object({
  isrc: z.string().describe(D.isrc),
  tracks: z.array(trackSchema),
  title: z.string(),
  artistName: z.string().describe('The artist string of the report pair (text, may name no pseudonym)'),
  artists: artistRefs,
  splits: z.array(splitListItemSchema),
  participations: participationListSchema.shape.items,
  totals: z.object(moneySums),
  byArtist: z
    .object({
      months: z.array(month).describe('The report months of the track, ascending'),
      rows: z.array(
        z.object({
          artistId: z.string().describe(D.artistId),
          pseudonym: z.string().describe(D.pseudonym),
          ownerId: z.string().nullable().describe(D.ownerId),
          months: z
            .array(z.object({ month, amount: money.describe('Every allocation of the pseudonym that month'), waiting: money.describe('Of it, what waits (C)') }))
            .describe('Per report month, the months without an allocation omitted'),
          amount: money.describe('Over every month'),
          waiting: money.describe('Of it, what waits (C)'),
        }),
      ),
      ours: z.object({ months: z.array(z.object({ month, amount: money })), amount: money }).describe('The label share that is ours, per month'),
      net: z.object({ months: z.array(z.object({ month, amount: money })), amount: money }).describe('Received, per month'),
    })
    .describe('D-237: what each pseudonym got per report month, summed whatever the status (the waiting part beside it), with ours and the net'),
  months: z.array(trackMoneyMonthSchema),
});
export type TrackMoney = z.infer<typeof trackMoneySchema>;

export const breakdownRowSchema = z.object({
  reportingMonth: month.describe(D.reportingMonth),
  salesMonth: month.describe(D.salesMonth),
  platform: z.string().describe(D.platform),
  country: z.string().describe(D.country),
  subscriptionType: z.string().describe(D.subscriptionType),
  salesType: z.string().describe(D.salesType),
  upc: z.string().describe(D.upc),
  net: money.describe(D.net),
  quantity: z.number().int().describe(D.quantity),
});
export const trackBreakdownSchema = z.object({
  isrc: z.string().describe(D.isrc),
  month,
  rows: z.array(breakdownRowSchema),
});

/** One row of the release registry of a label (D-172): the Believe release export, no money. */
const releaseRegistryRowSchema = z.object({
  labelId: z.string().describe(D.labelId),
  labelName: z.string().describe(D.labelName),
  upc: z.string().describe(D.upc),
  releaseTitle: z.string().describe('The release title of the export'),
  version: z.string().nullable().describe('The version of the release in the export (Slowed, Remix, …)'),
  artistString: z.string().nullable().describe('The artist text of the export (not matched against the pseudonyms)'),
  labelString: z.string().nullable().describe('The label text of the export'),
  releasedAt: z.string().nullable().describe('The release time of the export, YYYY-MM-DDTHH:MM:SS, no zone (D-195)'),
  releaseDate: date.nullable().describe('The day of releasedAt'),
  trackCount: z.number().int().nullable().describe(D.trackCount),
  catalogNumber: z.string().nullable().describe(D.catalogNumber),
  territories: z.number().int().nullable().describe(D.territories),
  stores: z.number().int().nullable().describe(D.stores),
  createdAt: timestamp.describe('When the UPC first entered the registry'),
  updatedAt: timestamp.describe('The last change of the row'),
});

export const releaseSchema = z.object({
  upc: z.string().describe(D.upc),
  title: z.string(),
  artistName: z.string().describe('The artist string of the first report pair of the UPC (text)'),
  artists: z.array(artistRefSchema).describe('The pseudonyms of the registry over the tracks of the release, by pseudonym'),
  tracks: z.array(
    z.object({
      isrc: z.string().describe(D.isrc),
      title: z.string(),
      artists: artistRefs,
    }),
  ).describe('The tracks of the release by ISRC: the pairs (ISRC, UPC) of the loaded files (under a label of its files) and the visible tracks of the UPC. No money (D-257): it is POST /money/master/query, scope release'),
  coverUrl: z.string().nullable().describe('D-240: the cover of the release, from the track meta; null = none'),
  registry: z
    .array(releaseRegistryRowSchema)
    .describe('The release registry rows of the UPC (D-172): under a label its row only, under «Все» the row of every label; [] = not registered'),
});

export const documentUsesSchema = z.object({
  document: documentSchema,
  splits: z.array(splitListItemSchema),
  rowsOnly: z
    .array(z.object({ splitId: z.string().describe(D.splitId), isrc: z.string().describe(D.isrc), artistId: z.string().describe(D.artistId) }))
    .describe('Split rows confirmed by this document alone (the split itself has another or none)'),
  participations: participationListSchema.shape.items,
  contracts: z.array(contractSchema),
  operations: z.array(operationSchema),
  waiting: z
    .object({ amount: money, cByReason: cBreakdown })
    .describe(
      'Category C that waits for this document: allocations that cite it, plus owner_unconfirmed money of the owners its contracts confirm',
    ),
});

// ---- the payout snapshot (N15): what createPayout stores, with the Decimal fields as text ----

export const payoutSnapshotSchema = z.object({
  computedAt: timestamp,
  ownerId: z.string().describe(D.ownerId),
  labelId: z.string().optional().describe('The label the payout was made under (D-168); absent in snapshots before it'),
  bookId: z.string().nullable().optional().describe('The book of the record (D-425): the money is kept per book; null = without a label'),
  bookName: z.string().nullable().optional().describe('The name of the book (D-425)'),
  labelName: z.string().optional().describe(D.labelName),
  amountCents: z.number().int().describe(D.amountCents),
  area: z.enum(['master', 'publishing', 'all']).optional().describe('The area paid (D-173); absent in snapshots before it').describe(D.area),
  payableExact: money.describe(D.payableExact),
  total: balanceSchema.shape.total.extend({ adsCharged: money.optional().describe(D.adsCharged) }),
  payoutByArtist: z.array(z.object({ key: z.string(), label: z.string().describe(D.label), net: money.describe(D.net), shareOfPayout: money.describe(D.shareOfPayout) })),
  allocation: z.record(z.string(), z.number().int()).optional().describe('What the payout took from which position (D-181): cents by pseudonym id, \'\' = the owner\'s own; absent in older snapshots'),
  perArtist: z.array(
    z.object({
      artistId: z.string().describe(D.artistId),
      pseudonym: z.string().describe(D.pseudonym),
      earned: money.describe(D.earned),
      recouped: money.describe(D.recouped),
      unrecouped: money.describe(D.unrecouped),
      waiting: money.describe(D.waiting),
      tracks: z.array(z.object({ isrc: z.string().describe(D.isrc), net: money.describe(D.net), amount: money, waiting: money.describe(D.waiting) })),
    }),
  ),
  publishing: balanceSchema.shape.publishing,
  positions: balanceSchema.shape.positions,
  ads: balanceSchema.shape.ads.optional().describe('Advertising charged at the payout (absent in snapshots before D-156)'),
  files: z.object({
    believe: z.array(
      z.object({ id: z.string(), sha256: z.string(), reportingMonth: month.describe(D.reportingMonth), fileName: z.string() }),
    ),
    b17: z.array(
      z.object({
        id: z.string(),
        sha256: z.string(),
        periods: z.array(z.string()),
        fileName: z.string(),
      }),
    ),
  }),
});
export type PayoutSnapshot = z.infer<typeof payoutSnapshotSchema>;

// ---- search and duplicate pseudonyms (D-143, 17 N10, N11) ----

export const SEARCH_KINDS = ['owners', 'artists', 'tracks', 'documents', 'labels'] as const;

export const searchResultSchema = z.object({
  owners: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      status: ownerSchema.shape.status,
      kind: ownerSchema.shape.kind,
    }),
  ),
  artists: z.array(
    z.object({
      id: z.string(),
      pseudonym: z.string().describe(D.pseudonym),
      ownerId: z.string().nullable().describe(D.ownerId),
      status: artistSchema.shape.status,
    }),
  ),
  tracks: z.array(z.object({ isrc: z.string().nullable().describe(D.isrc), upc: z.string().nullable().describe(D.upc), title: z.string() })),
  documents: z.array(
    z.object({ id: z.string(), title: z.string(), kind: z.string(), status: documentSchema.shape.status }),
  ),
  labels: z.array(z.object({ id: z.string(), name: z.string() })),
});
export type SearchResult = z.infer<typeof searchResultSchema>;

export const duplicatesSchema = z.object({
  groups: z.array(
    z.object({
      normalized: z
        .string()
        .describe('The pseudonym as compared: NFKC, lower case, punctuation and spaces collapsed'),
      artists: z.array(
        z.object({
          id: z.string(),
          pseudonym: z.string().describe(D.pseudonym),
          ownerId: z.string().nullable().describe(D.ownerId),
          ownerName: z.string().nullable().describe(D.ownerName),
          status: artistSchema.shape.status,
          splitRows: z.number().int().describe('Split shares that name this artist'),
          participations: z.number().int().describe(D.participations),
        }),
      ),
      candidateIsrcs: z
        .array(
          z.object({
            isrc: z.string().describe(D.isrc),
            upc: z.string().describe(D.upc),
            trackTitle: z.string().describe(D.trackTitle),
            net: money.describe(D.net),
          }),
        )
        .describe('ISRCs without any split whose Believe artist name equals the pseudonym'),
    }),
  ),
});
export type DuplicateGroups = z.infer<typeof duplicatesSchema>;

// ---- advertising expenses (D-155, D-156) ----

const adPartSchema = z.object({
  artistId: z.string().describe(D.artistId),
  pseudonym: z.string().describe(D.pseudonym),
  ownerId: z.string().nullable().describe(D.ownerId),
  weight: money.describe('The signed split percent of the artist'),
  amount: money.describe("The artist's part of the expense by the split"),
  recovered: money.describe('pct(part − bought, percent): the debt on the artist'),
  termId: z.string().nullable().describe('The no-recoup rule in force at the month (D-340); null = the default 100 %'),
  percent: money.describe('The recovery percent applied: the rule\'s, else 100'),
  bought: money.describe('The part of the part bought by the label (never charged, D-330)'),
  unrecovered: money.describe('part − recovered'),
  noOwner: z.boolean().describe('The pseudonym has no owner: the charge waits for one (it counts on the pseudonym)'),
});

export const adExpenseSchema = z.object({
  id: z.string(),
  isrc: z.string().describe(D.isrc),
  month,
  amount: money.describe('USD, up to 12 decimals'),
  labelId: z.string().describe('The payer (D-169): the own label whose book the expense charges'),
  bookId: z.string().nullable().optional().describe('The book of the record (D-425): the money is kept per book; null = without a label'),
  bookName: z.string().nullable().optional().describe('The name of the book (D-425)'),
  comment: z.string(),
  createdAt: timestamp,
  active: z.boolean(),
  deactivatedReason: z.string().nullable(),
});
export type AdExpense = z.infer<typeof adExpenseSchema>;

export const adViewSchema = adExpenseSchema.extend({
  allocation: z
    .object({
      isrc: z.string().describe(D.isrc),
      month,
      amount: money,
      status: z.enum(['allocated', 'no_split', 'no_artist']),
      ourLabelId: z.string().describe("The payer (D-169): the record's label, the book the expense charges"),
      ourLabelName: z.string().nullable().describe(D.ourLabelName),
      incomeBookLabelId: z.string().nullable().describe('The book of the ISRC income at the month of the expense (information, D-169)'),
      incomeBookLabelName: z.string().nullable().describe(D.incomeBookLabelName),
      parts: z.array(adPartSchema),
      outside: z
        .array(
          z.object({
            artistId: z.string().describe(D.artistId),
            pseudonym: z.string().describe(D.pseudonym),
            ownerId: z.string().nullable().describe(D.ownerId),
            share: money.describe('The signed share of the row'),
            source: z.enum(['mc', 'label_row', 'zero_share']).describe('Why the row bears nothing'),
          }),
        )
        .describe('The rows of the split in force that bear no advertising'),
      unrecovered: money.describe(D.unrecovered),
      borneBy: z.object({ kind: z.literal('ours'), amount: money }).describe('The unrecovered part is the label\'s in the money (D-232)'),
      pieces: z
        .array(
          z.object({
            amount: money.describe('The piece of the unrecovered part'),
            bearer: z
              .object({
                kind: z.enum(['label', 'sublabel']),
                id: z.string(),
                name: z.string().nullable().describe('The name of the label or sublabel'),
              })
              .describe('Who bears the piece in the reports (D-341): `bought` the payer; `term` the rule\'s sublabel, else the sublabel of the ISRC, else the payer'),
            cause: z.enum(['term', 'bought', 'no_split', 'no_artist']).describe('Why the piece is not recovered'),
            artistId: z.string().nullable().describe('The pseudonym of the part (null for an expense without parts)'),
            termId: z.string().nullable().describe('The no-recoup rule of the part'),
          }),
        )
        .describe('The unrecovered part by bearer (D-341, reports only; Σ = unrecovered)'),
    })
    .nullable()
    .describe('What the calculation decides for the record (null when it is deactivated)'),
});
export type AdView = z.infer<typeof adViewSchema>;

export const adListSchema = z.object({ count: z.number().int(), items: z.array(adViewSchema) });
/** `POST /ads/apply` (D-342): the records written. */
export const adsAppliedSchema = z.object({ created: z.array(adExpenseSchema).describe('The records written, in the order of the items') });
export type AdsApplied = z.infer<typeof adsAppliedSchema>;

const adBearerRef = z
  .object({
    kind: z.enum(['label', 'sublabel']).describe('label: an own label (the payer); sublabel: a sublabel of the register'),
    id: z.string().describe('The id of the label or sublabel'),
    name: z.string().nullable().describe('The name of the label or sublabel'),
  })
  .describe('Who bears the piece in the reports (D-341)');
const adPieceCause = z.enum(['term', 'bought', 'no_split', 'no_artist']).describe('Why the piece is not recovered: a no-recoup rule, a buyout, no split, no bearing row');

/** `POST /ads/preview` (D-342): what the apply would write and what it would charge; nothing is written. */
export const adsPreviewSchema = z.object({
  rows: z.array(
    z.object({
      index: z.number().int().describe('The position of the item in the request (from 0)'),
      class: z.enum(['new', 'error']).describe('new: the apply writes it; error: the apply refuses the batch (422 ads_invalid)'),
      isrc: z.string().describe('The ISRC as it will be stored (upper case), or as sent for an error row'),
      month: z.string().describe('The month of the expense, YYYY-MM'),
      amount: z.string().describe('The amount as it will be stored, or as sent for an error row'),
      labelId: z.string().nullable().describe('The payer'),
      comment: z.string().describe('The comment as it will be stored'),
      error: z.object({ code: z.string().describe('The error code'), message: z.string().describe('The error in words') }).nullable().describe('Why the row is refused'),
      warnings: z
        .array(
          z.object({
            code: z.enum(['no_split', 'outside_book', 'same_as']).describe('no_split: the ISRC has no split at the month (all unrecovered); outside_book: the payer is not the book of the ISRC income at the month; same_as: an active record of the same ISRC, month and amount exists (a repeat?)'),
            adId: z.string().nullable().describe('same_as: the active record of the same ISRC, month and amount'),
            bookLabelName: z.string().nullable().describe('outside_book: the book of the ISRC income at the month'),
          }),
        )
        .describe('Hints, never refusals'),
      status: z.enum(['allocated', 'no_split', 'no_artist']).nullable().describe('How the expense would be allocated (null for an error row)'),
      charged: money.describe('What the expense would charge to the artists (Σ recovered of its parts)'),
      unrecovered: money.describe('What would stay unrecovered (the label\'s)'),
    }),
  ),
  totals: z.object({
    rows: z.number().int().describe('Items of the request'),
    new: z.number().int().describe('Rows the apply writes'),
    errors: z.number().int().describe('Rows refused'),
    warnings: z.number().int().describe('Rows with a hint'),
    spend: money.describe('Σ amounts of the new rows'),
    charged: money.describe('Σ charged of the new rows'),
    unrecovered: money.describe('Σ unrecovered of the new rows'),
  }),
  calculatedAt: timestamp,
});
export type AdsPreview = z.infer<typeof adsPreviewSchema>;

/** `GET /ads/catalog` (D-342): one page of the ISRCs with active expenses; no calculation. */
export const adsCatalogPageSchema = z.object({
  items: z.array(
    z.object({
      isrc: z.string().describe(D.isrc),
      spend: money.describe('Σ amounts of the active expenses of the ISRC under the filters (a sum of facts, no calculation)'),
      expenses: z.number().int().describe('Active expense records of the ISRC under the filters'),
      terms: z.number().int().describe('No-recoup rules of the ISRC (in force or closed, not cancelled)'),
      firstMonth: z.string().describe('The first month of its expenses, YYYY-MM'),
      lastMonth: z.string().describe('The last month of its expenses, YYYY-MM'),
    }),
  ),
  total: z.number().int().describe('ISRCs of the whole list after the search and the filters, before limit and offset'),
  limit: z.number().int().describe('The size of this page (default 50, at most 500)'),
  offset: z.number().int().describe('The ISRCs skipped before this page'),
});
export type AdsCatalogPage = z.infer<typeof adsCatalogPageSchema>;

const adsMoneyCols = {
  spend: money.describe('The expense: at the grains with artist the part of the pseudonym, else the amounts of the records (of the parts of artistIds when given)'),
  charged: money.describe('What is charged to the artists (recovered: a debt position on the pseudonym, D-157)'),
  unrecovered: money.describe('What is not recovered: the label\'s in the money (D-232)'),
};

/** `POST /money/ads/query` (D-342): the advertising allocation as rows; the same allocation the balance reads. */
export const adsMoneyRowsSchema = z.object({
  rows: z.array(
    z.object({
      isrc: z.string().optional().describe('The ISRC (grains with isrc)'),
      month: z.string().optional().describe('The month of the expenses, YYYY-MM (grains with month)'),
      artistId: z.string().nullable().optional().describe('The pseudonym (grains with artist); null = the expenses without a bearing row (no_split / no_artist), all unrecovered'),
      pseudonym: z.string().nullable().optional().describe('The pseudonym by name (grains with artist)'),
      ...adsMoneyCols,
      spend: adsMoneyCols.spend.optional(),
      charged: adsMoneyCols.charged.optional(),
      part: money.optional().describe('The part of the expense by the split (grains with artist)'),
      bought: money.optional().describe('Of the part, what a buyout bought: never charged (grains with artist)'),
      noOwner: z.boolean().optional().describe('The pseudonym has no owner: the charge counts on the pseudonym and reaches a book once it has one (grains with artist)'),
      share: money.nullable().optional().describe('The signed share of the pseudonym in the split of the month (grain artist,isrc,month)'),
      percent: money.nullable().optional().describe('The recovery percent applied: the rule\'s, else 100 (grain artist,isrc,month)'),
      source: z
        .enum(['default', 'term', 'bought', 'mc', 'label_row', 'zero_share', 'no_split', 'no_artist'])
        .optional()
        .describe('Why it is charged so (grain artist,isrc,month): default 100 %, a no-recoup rule, a buyout, an MC row, a label row, share 0 (these three bear nothing), or no bearing row'),
      termId: z.string().nullable().optional().describe('The no-recoup rule in force (grain artist,isrc,month)'),
      termComment: z.string().nullable().optional().describe('The basis of that rule'),
      pieces: z
        .array(z.object({ amount: money.describe('The piece of the unrecovered part'), cause: adPieceCause, bearer: adBearerRef }))
        .optional()
        .describe('The unrecovered part by bearer (grain artist,isrc,month; reports only, D-341)'),
      bearer: adBearerRef.optional().describe('The bearer (grain bearer)'),
      byCause: z
        .object({
          term: money.describe('Of a no-recoup rule'),
          bought: money.describe('Of a buyout'),
          no_split: money.describe('Of an expense without a split'),
          no_artist: money.describe('Of an expense without a bearing row'),
        })
        .optional()
        .describe('The unrecovered part of the bearer by cause (grain bearer)'),
    }),
  ).describe('One row per key of the grain, sorted by its key'),
  totals: z
    .object({
      ...adsMoneyCols,
      noOwnerCharged: money.describe('Of charged, what is charged to pseudonyms without an owner (no book shows it yet)'),
    })
    .describe('The sums of every row'),
  calculatedAt: timestamp,
});
export type AdsMoneyRows = z.infer<typeof adsMoneyRowsSchema>;

/** A no-recoup rule (D-340). */
export const recoupTermSchema = z.object({
  id: z.string(),
  artistId: z.string().describe(D.artistId),
  isrc: z.string().describe(D.isrc),
  recoveryPercent: money.describe('What the pseudonym recovers of its part, 0..100'),
  from: z.string().describe('The first month, YYYY-MM'),
  to: z.string().nullable().describe('The last month in force, inclusive, YYYY-MM; null = open'),
  validFrom: z.string().describe('The stored first day'),
  validTo: z.string().nullable().describe('The stored exclusive bound (the first day after the last month); null = open'),
  bearerSublabelId: z.string().nullable().describe('The sublabel that bears the unrecovered part in the reports; null = the default (the sublabel of the ISRC, else the payer)'),
  comment: z.string(),
  createdAt: timestamp,
  createdBy: z.string().describe('The operator who created it'),
  closedAt: timestamp.nullable(),
  closedBy: z.string().nullable().describe('The operator who closed it'),
  cancelledAt: timestamp.nullable(),
  cancelledBy: z.string().nullable().describe('The operator who cancelled it'),
  cancelReason: z.string().nullable().describe('Why it was cancelled'),
});
export type RecoupTermView = z.infer<typeof recoupTermSchema>;
export const recoupTermListSchema = z.object({
  items: z.array(recoupTermSchema),
  total: z.number().int().describe('Rules after the filters, before limit and offset'),
  limit: z.number().int().describe('The size of this page'),
  offset: z.number().int().describe('The rules skipped before this page'),
});

const recoupClass = z.enum(['new', 'replaces', 'unchanged', 'overlap', 'closes', 'cancels', 'error']);
/** `POST /ads/recoup-terms/preview` (D-342): the classes of the actions and what they change; nothing is written. */
export const recoupTermsPreviewSchema = z.object({
  rows: z.array(
    z.object({
      index: z.number().int().describe('The position of the action in the request (from 0)'),
      action: z.enum(['set', 'close', 'cancel']).describe('The action'),
      class: recoupClass.describe('new; replaces (closes the open rule termId at its first month); unchanged (the same rule is in force: nothing written); overlap (the apply refuses: 409 recoup_term_overlap); closes; cancels; error'),
      termId: z.string().nullable().describe('replaces / overlap / unchanged: the rule it meets; close / cancel: the rule'),
      artistId: z.string().nullable().describe(D.artistId),
      pseudonym: z.string().nullable().describe(D.pseudonym),
      isrc: z.string().nullable().describe(D.isrc),
      recoveryPercent: money.nullable().describe('The recovery percent of the rule'),
      validFrom: z.string().nullable().describe('The first day'),
      validTo: z.string().nullable().describe('The exclusive bound; null = open'),
      bearerSublabelId: z.string().nullable().describe('The bearer sublabel'),
      comment: z.string(),
      newValidTo: z.string().nullable().describe('replaces / closes: the new exclusive bound of the rule closed'),
      reason: z.string().nullable().describe('cancels: the reason'),
      error: z.object({ code: z.string().describe('The error code'), message: z.string().describe('The error in words') }).nullable().describe('Why the action is refused'),
      warnings: z
        .array(
          z.object({
            code: z.enum(['not_in_split', 'mc_row', 'label_row', 'zero_share', 'bought_whole']).describe('In these months the rule changes nothing: the pseudonym is not a split row (or only a participant), an MC row, a label row, a row of share 0, or the seller of its whole share'),
            firstMonth: z.string().describe('The first such month, YYYY-MM'),
            lastMonth: z.string().describe('The last such month, YYYY-MM'),
            months: z.number().int().describe('How many such months'),
          }),
        )
        .describe('Hints of a set action (never refusals)'),
    }),
  ),
  changes: z
    .array(
      z.object({
        artistId: z.string().describe(D.artistId),
        pseudonym: z.string().describe(D.pseudonym),
        isrc: z.string().describe(D.isrc),
        month: z.string().describe('The month of the expenses, YYYY-MM'),
        before: money.describe('Charged to the pseudonym now'),
        after: money.describe('Charged after the apply'),
        positionChange: money.describe('before − after: what the position of the pseudonym gains (negative = loses)'),
      }),
    )
    .describe('Per pseudonym, ISRC and month of an expense where the charge changes'),
  totals: z.object({
    new: z.number().int().describe('Actions of class new'),
    replaces: z.number().int().describe('Actions of class replaces'),
    unchanged: z.number().int().describe('Actions of class unchanged'),
    overlap: z.number().int().describe('Actions of class overlap'),
    closes: z.number().int().describe('Actions of class closes'),
    cancels: z.number().int().describe('Actions of class cancels'),
    error: z.number().int().describe('Actions refused'),
    before: money.describe('Σ before of the changes'),
    after: money.describe('Σ after of the changes'),
    positionChange: money.describe('Σ positionChange'),
  }),
  calculatedAt: timestamp,
});
export type RecoupTermsPreview = z.infer<typeof recoupTermsPreviewSchema>;
export const recoupTermsAppliedSchema = z.object({
  created: z.array(z.string()).describe('The ids of the rules created'),
  closed: z.array(z.string()).describe('The ids of the rules closed (replaced or closed)'),
  cancelled: z.array(z.string()).describe('The ids of the rules cancelled'),
});

// ---- the login and the organizations (stage 2, D-170) ----

const memberRole = z.enum(['org_admin', 'label_manager']);

/**
 * `GET /auth/me`, `POST /auth/login`: the session; with `AUTH_MODE=off` no user, the default organization and the role
 * `local`. D-171: the role in the session's organization (`system` for a system administrator), the labels the user
 * may choose (an `org_admin` and `local`: every own label, `allLabels`), the user's active memberships; `support` the
 * live grant a system administrator works under (role `support`, the organization of `X-Org` or of the enter).
 */
export const meSchema = z.object({
  authMode: z.enum(['on', 'off']),
  user: z.object({ id: z.string(), login: z.string(), isSystemAdmin: z.boolean() }).nullable(),
  org: z.object({ id: z.string(), name: z.string() }).nullable(),
  role: z.enum(['org_admin', 'label_manager', 'support', 'system', 'local']).nullable().describe(D.role),
  labels: z.array(z.object({ id: z.string(), name: z.string() })),
  allLabels: z.boolean(),
  memberships: z.array(z.object({ orgId: z.string(), orgName: z.string(), role: memberRole })),
  support: z.object({ orgId: z.string(), expiresAt: timestamp, write: z.boolean() }).nullable(),
  abilities: z
    .array(z.string())
    .describe('The keys `METHOD /path` of the operations the session may call, without the data (D-171): the UI closes the others'),
});
export type Me = z.infer<typeof meSchema>;
export const orgSchema = z.object({ id: z.string(), name: z.string(), createdAt: timestamp, createdBy: z.string() });
export type Org = z.infer<typeof orgSchema>;
export const orgSummarySchema = orgSchema.extend({
  counts: z.object({
    labels: z.number().int(),
    files: z.number().int().describe('Loaded Believe files'),
    statements: z.number().int(),
    owners: z.number().int(),
    users: z.number().int(),
  }),
  support: z
    .object({ expiresAt: timestamp, write: z.boolean() })
    .nullable()
    .describe("The live support grant of this organization to the asking system administrator (D-171); null without one"),
});
export type OrgSummary = z.infer<typeof orgSummarySchema>;
/** A member of an organization (D-171): never a password hash; `active` = the membership, `disabled` = the user. */
export const memberSchema = z.object({
  id: z.string(),
  login: z.string(),
  role: memberRole,
  labelIds: z.array(z.string()),
  active: z.boolean(),
  disabled: z.boolean(),
  createdAt: timestamp,
  createdBy: z.string(),
});
export type Member = z.infer<typeof memberSchema>;
export const okSchema = z.object({ ok: z.literal(true) });
/** A user as the system administrator sees it (D-171): never a password hash; the memberships with their state. */
export const systemUserSchema = z.object({
  id: z.string(),
  login: z.string(),
  isSystemAdmin: z.boolean(),
  disabled: z.boolean(),
  memberships: z.array(z.object({ orgId: z.string(), orgName: z.string(), role: memberRole, active: z.boolean() })),
});
export type SystemUser = z.infer<typeof systemUserSchema>;
/** A support grant of an organization (D-171): `active` = not revoked and not expired. */
export const supportGrantSchema = z.object({
  id: z.string(),
  orgId: z.string(),
  login: z.string(),
  write: z.boolean(),
  grantedBy: z.string(),
  grantedAt: timestamp,
  expiresAt: timestamp,
  revokedAt: timestamp.nullable(),
  revokedBy: z.string().nullable(),
  active: z.boolean(),
});
export type SupportGrant = z.infer<typeof supportGrantSchema>;

// ---- the label history of an ISRC (D-172) ----

/** `GET /tracks/:isrc/labels`, `POST /tracks/:isrc/label`: the intervals by `validFrom` (no author: it is in the audit). */
export const trackLabelSchema = z.object({
  id: z.string(),
  labelId: z.string().describe(D.labelId),
  labelName: z.string().describe(D.labelName),
  validFrom: date.describe(D.validFrom),
  validTo: date.nullable().describe('Exclusive; null = open'),
  source: z.enum(['files', 'operator', 'import']).describe('files = derived from the loaded files; operator = a correction').describe(D.source),
  note: z.string().nullable(),
  createdAt: timestamp,
});
export const trackLabelsSchema = z.array(trackLabelSchema);

// ---- the metadata of a recording (D-238): navigation, not money ----

export const trackMetaSchema = z.object({
  isrc: z.string().describe(D.isrc),
  title: z.string().nullable().describe('The title as on the platforms, with the version'),
  version: z.string().nullable().describe('The version, like «Slowed»'),
  artists: z.string().nullable().describe('The artists as on the platforms'),
  durationMs: z.number().int().nullable().describe('The duration, milliseconds'),
  explicit: z.boolean().nullable().describe('Marked explicit'),
  releaseDate: date.nullable().describe('The release date on the platforms'),
  coverUrl: z.string().nullable().describe('The cover, a link'),
  primaryPlatform: z.string().nullable().describe('The platform the shown values come from'),
  updatedAt: timestamp,
  updatedBy: z.string().describe('Who set it last'),
});

export const trackPlatformSchema = z.object({
  id: z.string(),
  isrc: z.string().describe(D.isrc),
  platform: z.string().describe('spotify, apple_music, youtube, …'),
  platformId: z.string().nullable().describe('The id of the track on the platform'),
  url: z.string().nullable().describe('The link to the track'),
  albumId: z.string().nullable().describe('The id of the release on the platform'),
  albumUrl: z.string().nullable().describe('The link to the release'),
  upc: z.string().nullable().describe(D.upc),
  title: z.string().nullable().describe('The title on the platform'),
  artists: z.string().nullable().describe('The artists on the platform'),
  durationMs: z.number().int().nullable().describe('The duration, milliseconds'),
  explicit: z.boolean().nullable().describe('Marked explicit'),
  releaseDate: date.nullable().describe('The release date on the platform'),
  coverUrl: z.string().nullable().describe('The cover of the release, a link'),
  status: z.enum(['found', 'not_found', 'error']).describe('found, not_found (looked for), error (the lookup failed)'),
  source: z.string().describe('Who brought it: manual, isrc-lookup, …'),
  raw: z.unknown().nullable().describe('The original answer of the lookup'),
  fetchedAt: timestamp.nullable().describe('When it was looked up'),
  updatedAt: timestamp,
  updatedBy: z.string().describe('Who set it last'),
});

// ---- the metadata of a release (D-265, D-266): navigation, not money ----

export const releaseMetaSchema = z.object({
  upc: z.string().describe(D.upc),
  title: z.string().nullable().describe('The title of the release as on the platforms (kept as given, no version cut off)'),
  artists: z.string().nullable().describe('The artists of the release as on the platforms'),
  releaseType: z.string().nullable().describe('single, album or compilation'),
  trackCount: z.number().int().nullable().describe('The number of tracks of the release'),
  releaseDate: date.nullable().describe('The release date on the platforms'),
  coverUrl: z.string().nullable().describe('The cover, a link'),
  primaryPlatform: z.string().nullable().describe('The platform the shown values come from'),
  updatedAt: timestamp,
  updatedBy: z.string().describe('Who set it last'),
});

export const releasePlatformSchema = z.object({
  id: z.string(),
  upc: z.string().describe(D.upc),
  platform: z.string().describe('spotify, apple_music, youtube, …'),
  platformId: z.string().nullable().describe('The id of the release on the platform'),
  url: z.string().nullable().describe('The link to the release on the platform'),
  title: z.string().nullable().describe('The title on the platform'),
  artists: z.string().nullable().describe('The artists on the platform'),
  releaseType: z.string().nullable().describe('single, album or compilation'),
  trackCount: z.number().int().nullable().describe('The number of tracks on the platform'),
  releaseDate: date.nullable().describe('The release date on the platform'),
  coverUrl: z.string().nullable().describe('The cover on the platform, a link'),
  status: z.enum(['found', 'not_found', 'error']).describe('found, not_found (looked for), error (the lookup failed)'),
  source: z.string().describe('Who brought it: manual, isrc-lookup, …'),
  updatedAt: timestamp,
  updatedBy: z.string().describe('Who set it last'),
});

/** `GET /releases/:upc/meta` (D-266). */
export const releaseMetaViewSchema = z.object({
  upc: z.string().describe(D.upc),
  meta: releaseMetaSchema.nullable().describe('null before the first edit'),
  platforms: z.array(releasePlatformSchema),
});

/** `GET /tracks/:isrc/meta` (D-238). */
export const trackMetaViewSchema = z.object({
  isrc: z.string().describe(D.isrc),
  meta: trackMetaSchema.nullable().describe('null before the first edit'),
  platforms: z.array(trackPlatformSchema),
});
export type TrackLabel = z.infer<typeof trackLabelSchema>;

// ---- the track directory (D-244): three maps for showing a track, no money ----

/** The track meta of D-238 as the directory gives it (D-244): no `updatedAt` / `updatedBy`, plus `baseTitle` from the server. */
export const trackViewMetaSchema = z.object({
  title: z.string().nullable().describe('D-244: the title as on the platforms, with the version (D-238)'),
  baseTitle: z.string().nullable().describe('D-244: the title without the « - <version>» tail, computed by the server (`baseTitleOf`); null = no title'),
  version: z.string().nullable().describe('D-244: the version, like «Slowed» (D-238)'),
  artists: z.string().nullable().describe('D-244: the artists as on the platforms, a text (D-238)'),
  durationMs: z.number().int().nullable().describe('D-244: the duration, milliseconds'),
  explicit: z.boolean().nullable().describe('D-244: marked explicit'),
  releaseDate: date.nullable().describe('D-244: the release date on the platforms, YYYY-MM-DD'),
  coverUrl: z.string().nullable().describe('D-244: the cover, a link'),
  primaryPlatform: z.string().nullable().describe('D-244: the platform the shown values come from'),
});
export type TrackViewMeta = z.infer<typeof trackViewMetaSchema>;

/** A track as it is shown (D-244): the titles as they are, the meta, the catalog label and the keys of its releases and pseudonyms. */
export const trackViewSchema = z.object({
  isrc: z.string().describe(`D-244: ${D.isrc}`),
  catalogTitle: z.string().nullable().describe('D-244: our title of the track (the first non-empty one of our catalog); null = none'),
  reportTitle: z.string().nullable().describe('D-244: the title in the Believe reports; null = none or not visible to this user'),
  reportArtist: z
    .string()
    .nullable()
    .describe('D-262: the artist string of the first report pair of the ISRC (key order), as the reports give it: text, not a pseudonym; null = none or not visible to this user'),
  meta: trackViewMetaSchema.nullable().describe('D-244: the track meta (D-238); null = none yet'),
  catalogLabel: z
    .object({
      id: z.string().describe(`D-244: ${D.labelId}`),
      name: z.string().describe('D-244: the name of the own label'),
    })
    .nullable()
    .describe('D-244: the catalog label of the ISRC now (the open interval of its label history, D-172); not the book of its money; null = none'),
  upcs: z.array(z.string().describe(`D-244: ${D.upc}`)).nullable().describe('D-244: the UPCs of the releases of the track, keys of `releases`; null = not visible to this user'),
  artists: z
    .array(z.string().describe(`D-244: ${D.artistId}`))
    .nullable()
    .describe('D-262: the ids of the pseudonyms of its split rows (any version), keys of `artists`; null = not visible to this user'),
  participants: z
    .array(z.string().describe(`D-262: ${D.artistId}`))
    .nullable()
    .describe('D-262: the ids of the pseudonyms of its participations (any period) that are no split row of it, keys of `artists`; null = not visible to this user'),
});
export type TrackView = z.infer<typeof trackViewSchema>;

/** A release as it is shown (D-244): the row of the registry of the label; without one, only the title of the reports. */
/** The metadata of a release as the directory gives it (D-267, the release meta of D-265): no `updatedAt` / `updatedBy`. */
export const releaseViewMetaSchema = z.object({
  title: z.string().nullable().describe('D-267: the title of the release as on the platforms, kept as given'),
  artists: z.string().nullable().describe('D-267: the artists of the release as on the platforms, a text'),
  releaseType: z.string().nullable().describe('D-267: single, album or compilation'),
  trackCount: z.number().int().nullable().describe(`D-267: ${D.trackCount} (on the platforms)`),
  releaseDate: date.nullable().describe('D-267: the release date on the platforms, YYYY-MM-DD'),
  coverUrl: z.string().nullable().describe('D-267: the cover of the release, a link'),
  primaryPlatform: z.string().nullable().describe('D-267: the platform the shown values come from'),
});
export type ReleaseMetaView = z.infer<typeof releaseViewMetaSchema>;

/** A release as it is shown (D-244, D-267): the titles as they are and the release meta; the front picks the title. */
export const releaseViewSchema = z.object({
  upc: z.string().describe(`D-244: ${D.upc}`),
  registryTitle: z.string().nullable().describe('D-267: the release title of the registry row of a label this user has; null = none'),
  reportTitle: z
    .string()
    .nullable()
    .describe('D-267: the release title of the reports, from the pairs of the files this user has; null = none or not visible'),
  meta: releaseViewMetaSchema.nullable().describe('D-267: the release meta (D-265), open to every user; null = none yet'),
});
export type ReleaseView = z.infer<typeof releaseViewSchema>;

/** A pseudonym as it is shown (D-244). */
export const artistViewSchema = z.object({
  id: z.string().describe(`D-244: ${D.artistId}`),
  pseudonym: z.string().describe('D-244: the pseudonym (the artist name)'),
  ownerId: z.string().nullable().describe(`D-244: ${D.ownerId}; null = not shown to this user, as in GET /splits`),
});
export type ArtistView = z.infer<typeof artistViewSchema>;

/** A registry row of a release as the release directory gives it (D-270): one per label the user sees. */
export const releaseEntryRegistrySchema = z.object({
  labelId: z.string().describe(`D-270: ${D.labelId}`),
  labelName: z.string().describe('D-270: the name of the own label of the registry row'),
  releaseTitle: z.string().describe('D-270: the release title of the registry row'),
  trackCount: z.number().int().nullable().describe(`D-270: ${D.trackCount} (the registry)`),
  releasedAt: z.string().nullable().describe('D-270: released at, YYYY-MM-DDTHH:MM:SS, no zone (the registry)'),
});

/**
 * A release as the release directory gives it (D-270): the `ReleaseView` of D-267 plus its tracks, pseudonyms, the
 * report artist and every registry row of a label the user sees. `POST /tracks/query` keeps the plain `ReleaseView`.
 */
export const releaseEntrySchema = releaseViewSchema.extend({
  isrcs: z
    .array(z.string())
    .nullable()
    .describe('D-270: the ISRCs of the release (the report pairs of the files of the user, the catalog rows of the ISRC rule); null = not visible'),
  artists: z.array(z.string()).nullable().describe('D-270: the pseudonym ids of the split rows of its tracks (keys of `artists`); null = not visible'),
  participants: z
    .array(z.string())
    .nullable()
    .describe('D-270: the pseudonym ids of the participations of its tracks that are no row in any version; null = not visible'),
  reportArtist: z.string().nullable().describe('D-270: the artist string of the first report pair of the user (album lines first); null = none or not visible'),
  registry: z.array(releaseEntryRegistrySchema).describe('D-270: the registry rows of the labels the user sees, the last updated first; [] = none'),
});
export type ReleaseEntry = z.infer<typeof releaseEntrySchema>;

/** `POST /releases/query` (D-270): the release directory, two maps. */
export const releasesQueryResponseSchema = z.object({
  releases: z.record(z.string(), releaseEntrySchema).describe('D-270: by UPC; a UPC the user may not see is absent unless it has a release meta (then only `meta`)'),
  artists: z.record(z.string(), artistViewSchema).describe('D-270: the pseudonyms the releases name, by id'),
});

/** The track directory (D-244): each track, release and pseudonym once, by its key. */
export const tracksQueryResponseSchema = z.object({
  tracks: z.record(z.string(), trackViewSchema).describe('D-244: the tracks by ISRC'),
  releases: z.record(z.string(), releaseViewSchema).describe('D-244: the visible releases of those tracks by UPC'),
  artists: z.record(z.string(), artistViewSchema).describe('D-244: the visible pseudonyms of those tracks by id'),
});

// ---- the assumption (D-172) ----

/** `POST /splits/assume`: the created `assumption` document, the splits it was set on and the splits left as they were. */
export const assumeResultSchema = z.object({
  documentId: z.string().describe(D.documentId),
  assigned: z.array(z.string()).describe('The split ids that got the assumption document'),
  skipped: z.array(
    z.object({
      splitId: z.string().describe(D.splitId),
      code: z.enum(['has_document', 'empty_period']).describe('has_document: the split, or every row, already has a document (approved or not)'),
    }),
  ),
});
export type AssumeResult = z.infer<typeof assumeResultSchema>;

// ---- the release registry (D-172) ----

const releaseFieldsSchema = z.object({
  releaseTitle: z.string().describe('The release title'),
  version: z.string().nullable().describe('The version of the release'),
  artistString: z.string().nullable().describe('The artist text'),
  labelString: z.string().nullable().describe('The label text'),
  releasedAt: z.string().nullable().describe('YYYY-MM-DDTHH:MM:SS, no zone'),
  trackCount: z.number().int().nullable().describe(D.trackCount),
  catalogNumber: z.string().nullable().describe(D.catalogNumber),
  territories: z.number().int().nullable().describe(D.territories),
  stores: z.number().int().nullable().describe(D.stores),
});
export const RELEASE_ROW_CODES = ['upc_invalid', 'track_count_invalid', 'date_invalid', 'duplicate_upc'] as const;

/** `POST /releases/preview` (D-195): the export against the registry of the label; nothing is written. */
export const releasePreviewSchema = z.object({
  labelId: z.string().describe(D.labelId),
  source: z.enum(['believe']).describe('The reader of the file'),
  fileName: z.string().describe('The name of the uploaded file'),
  totals: z.object({
    rows: z.number().int().describe('Lines of the file (without the header)'),
    create: z.number().int().describe('New UPCs'),
    update: z.number().int().describe('UPCs whose fields differ'),
    unchanged: z.number().int().describe('UPCs equal to the registry (not listed)'),
    error: z.number().int().describe('Lines that cannot be applied'),
    duplicate: z.number().int().describe('Repeated lines equal to the first (ignored)'),
    missing: z.number().int().describe('UPCs of the registry not in the file (they stay)'),
  }),
  items: z.array(
    z.object({
      line: z.number().int().describe('The line of the file (the header is 1)'),
      upc: z.string().nullable().describe('The UPC, null when unreadable'),
      action: z.enum(['create', 'update', 'error', 'duplicate']).describe('What the apply would do'),
      release: releaseFieldsSchema.nullable().describe('The fields of the file'),
      before: releaseFieldsSchema.nullable().describe('The registry row (update only): send it back with the apply'),
      changes: z
        .array(
          z.object({
            field: z.string().describe('The field that differs'),
            before: z.string().nullable().describe('The registry value'),
            after: z.string().nullable().describe('The file value'),
          }),
        )
        .describe('The fields that differ (update)'),
      codes: z.array(z.enum(RELEASE_ROW_CODES)).describe('Why the line is an error'),
    }),
  ),
  missing: z
    .array(z.object({ upc: z.string().describe(D.upc), releaseTitle: z.string().describe('The release title in the registry') }))
    .describe('The registry rows the file does not list: they stay'),
});
export type ReleasePreview = z.infer<typeof releasePreviewSchema>;

/** `POST /releases/preview/apply` (D-195): what was written. */
export const releaseApplySchema = z.object({
  labelId: z.string().describe(D.labelId),
  created: z.number().int().describe('Rows created'),
  updated: z.number().int().describe('Rows rewritten'),
  upcs: z.array(z.string()).describe('The UPCs written'),
});
export type ReleaseApply = z.infer<typeof releaseApplySchema>;

/** `GET /releases/registry`: the registry rows with the distinct ISRCs of the UPC in the loaded files of the row's label. */
export const releaseRegistrySchema = z.object({
  items: z.array(
    releaseRegistryRowSchema.extend({
      isrcsInUnits: z.number().int().describe('Distinct ISRCs of the UPC in the units of the loaded files of the label'),
    }),
  ),
});
export type ReleaseRegistry = z.infer<typeof releaseRegistrySchema>;

// ---- the onboarding checklists (D-172) ----

export const ONBOARDING_KEYS = ['label', 'accounts', 'files', 'unmapped', 'catalog', 'splits', 'owners', 'documents', 'publishing'] as const;
export const ORG_ONBOARDING_KEYS = ['org', 'labels', 'users', 'accounts'] as const;
export const onboardingStateSchema = z
  .enum(['done', 'todo', 'info'])
  .describe('Decided by the backend: done, todo (something is left or nothing is loaded yet), info (shown, never blocking: publishing)');

const onboardingStepBase = {
  state: onboardingStateSchema,
  count: z.number().int().describe('The headline number: what is left to do, or for label/accounts/files/publishing what is there'),
  counts: z.record(z.string(), z.number().int()).describe('Every counter of the step by name'),
  link: z.string().describe('The client page that fixes or shows the step (a frontend route with its query)'),
};

/** `GET /onboarding?label=`: the checklist of one own label (no calculation). */
export const onboardingSchema = z.object({
  label: z.object({ id: z.string(), name: z.string() }),
  steps: z.array(
    z.object({
      key: z.enum(ONBOARDING_KEYS),
      ...onboardingStepBase,
      months: z
        .array(
          z.object({
            account: z.string().describe(D.account),
            first: month.nullable(),
            last: month.nullable(),
            gaps: z.array(month).describe('Months between first and last without a loaded file'),
          }),
        )
        .optional()
        .describe('files: per account of the label'),
      values: z.array(z.string()).optional().describe('unmapped: the label strings without an alias (at most 100)'),
    }),
  ),
});
export type Onboarding = z.infer<typeof onboardingSchema>;

/** `GET /onboarding/organization`: the checklist of the organization (its administrator's). */
export const orgOnboardingSchema = z.object({
  org: z.object({ id: z.string() }),
  steps: z.array(z.object({ key: z.enum(ORG_ONBOARDING_KEYS), ...onboardingStepBase })),
});
export type OrgOnboarding = z.infer<typeof orgOnboardingSchema>;

/** The replacement of a B17 statement (D-173): the old statement now `superseded`, the new one `loaded`, the writers. */
export const b17ReplaceSchema = z.object({
  superseded: statementSchema,
  statement: statementSchema,
  writers: resolveWritersSchema,
});

// ---- the operation import (D-173 §1.5, P29) ----

const operationImportIssue = z.object({
  code: z.enum(OPERATION_IMPORT_ISSUE_CODES as [OperationImportIssueCode, ...OperationImportIssueCode[]]),
  severity: z.enum(['error', 'warning', 'info']),
  details: z.record(z.string(), z.unknown()).optional(),
});
/** One data row of the operation file as read, resolved and classified. */
export const operationImportRowSchema = z.object({
  line: z.number().int().describe('Line of the file (the header is line 1)'),
  kind: z.string().describe('The kind as written in the file'),
  owner: z.string().nullable().describe('The owner cell as written'),
  pseudonym: z.string().nullable().describe('The pseudonym cell as written'),
  ownerId: z.string().nullable().describe('The resolved owner (by id or the one exact name, or the owner of the pseudonym)'),
  artistId: z.string().nullable().describe('The resolved pseudonym (the surviving id)'),
  amount: z.string().describe('The amount as written, or the parsed decimal'),
  date: z.string(),
  externalId: z.string().nullable(),
  documentId: z.string().nullable().describe('The resolved basis document (the cell or the documentId of the request)'),
  action: z.enum(OPERATION_IMPORT_ACTIONS),
  issues: z.array(operationImportIssue),
});
export const operationImportSchema = z.object({
  labelId: z.string().describe(D.labelId),
  fileName: z.string(),
  sha256: z.string(),
  dryRun: z.boolean(),
  applied: z.boolean(),
  totals: z.object({
    rows: z.number().int().describe(D.rows),
    create: z.number().int(),
    unchanged: z.number().int(),
    errors: z.number().int().describe('Error issues (a row may carry several)'),
    warnings: z.number().int(),
    byKind: z.record(z.string(), money).describe('The sum of the rows to create, per kind'),
  }),
  rows: z.array(operationImportRowSchema),
  result: z
    .object({ operationIds: z.array(z.string()), proofIds: z.array(z.string()) })
    .nullable()
    .describe('The created operations and payment proofs of an apply; null in a preview'),
});
export type OperationImport = z.infer<typeof operationImportSchema>;

// ---- the payroll export (D-173 §1.4) ----

const payrollMoney = {
  earned: money.describe(D.earned),
  recouped: money.describe('pseudonym row: recoupedFromMaster (taken from its master income by any position); owner row: publishingRecouped; total: the area'),
  unrecouped: money.describe('What the positions held by the pseudonym still wait for'),
  adsCharged: money.describe(D.adsCharged),
  paid: money.describe(D.paid),
  returns: money.describe(D.returns),
  credits: money.describe(D.credits),
  buyouts: money.describe(D.buyouts),
  forgiven: money.describe(D.forgiven),
  writtenOff: money.describe(D.writtenOff),
  adjustments: money.describe(D.adjustments),
};
export const payrollRowSchema = z.object({
  rowKind: z.enum(['pseudonym', 'owner', 'total']).describe(D.rowKind),
  labelName: z.string().describe(D.labelName),
  ownerId: z.string().describe(D.ownerId),
  ownerName: z.string().describe(D.ownerName),
  artistId: z.string().nullable().describe(D.artistId),
  pseudonym: z.string().nullable().describe(D.pseudonym),
  contract: z
    .object({
      number: z.string().nullable().describe('The number of the contract record (often none)'),
      documentId: z.string().describe(D.documentId),
      title: z.string(),
      documentKind: z.string().describe('contract or label_decision (a decision of the label, without a contract)'),
      labelId: z.string().nullable().describe('The label of the document; null = any label'),
      approvedAt: z.string().nullable().describe(D.approvedAt),
      approvedBy: z.string().nullable().describe(D.approvedBy),
    })
    .nullable()
    .describe('The approved contract of the owner under the label (its label first, then «any label»; the newest approval)'),
  byDecision: z.boolean().describe('Confirmed only by a label decision, without a contract (D-172)'),
  ...payrollMoney,
  payable: money.nullable().describe('total row only'),
  payableShown: money.nullable().describe(D.payableShown),
  gate: z
    .object({
      allowed: z.boolean().describe(D.allowed),
      reason: payoutGateSchema.shape.reason,
      amountCents: z.number().int().nullable().describe('null when blocked by a payout of another label (its amount is not shown)'),
      blockedByOtherLabel: z.boolean().describe(D.blockedByOtherLabel),
    })
    .nullable()
    .describe('The payout gate of the area: on a pseudonym row the gate of the payout of that pseudonym (what is paid, D-365); on the total row the owner as a whole (the legal side, for reading); null on the owner row'),
  belowThreshold: z.boolean().describe(D.belowThreshold),
});
export type PayrollRow = z.infer<typeof payrollRowSchema>;

export const payrollSchema = z.object({
  calculatedAt: timestamp,
  label: z.object({ id: z.string(), name: z.string() }),
  asOf: month.nullable(),
  area: z.enum(['master', 'publishing', 'all']).describe(D.area),
  rows: z.array(payrollRowSchema),
  waiting: z.array(
    z.object({ ownerId: z.string().describe(D.ownerId), ownerName: z.string().describe(D.ownerName), reason: cReasonSchema.describe('The C reason'), amount: money, paidAlready: money.describe(D.paidAlready) }),
  ),
  buyouts: z.array(
    z.object({
      operationId: z.string().describe(D.operationId),
      ownerId: z.string().describe(D.ownerId),
      ownerName: z.string().describe(D.ownerName),
      date,
      amount: money,
      documentId: z.string().nullable().describe(D.documentId),
      counted: z.boolean().describe(D.counted),
    }),
  ),
  control: z.array(
    z.object({ source: z.enum(['believe', 'b17']).describe(D.source), account: z.string().describe(D.account), month, A: money.describe(D.A), B: money.describe(D.B), C: money.describe(D.C), ours: money.describe(D.ours), discrepancy: money.describe(D.discrepancy) }),
  ),
  totals: z.object({
    payable: money.describe(D.payable),
    payableShown: money.describe(D.payableShown),
    bookB: money.describe('Σ earned of the total rows'),
    reconciliationB: money.describe('Σ B of the control rows of the area (believe: master, b17: publishing)'),
    bookBMatches: z.boolean().describe(D.bookBMatches),
    relabelledOperations: z.number().int().describe(D.relabelledOperations),
    defaultLabelOperations: z.number().int().describe(D.defaultLabelOperations),
  }),
  ...pageFields,
});
export type Payroll = z.infer<typeof payrollSchema>;

// ---- the cuts (D-198) ----

export const cutSchema = z.object({
  id: z.string(),
  labelId: z.string().describe('The book of the cut (an own label)'),
  bookId: z.string().nullable().optional().describe('The book of the record (D-425): the money is kept per book; null = without a label'),
  bookName: z.string().nullable().optional().describe('The name of the book (D-425)'),
  name: z.string(),
  cutDate: date.describe('The moment: operations dated up to this day are inside, plus those attributed to this or an earlier cut'),
  masterTo: date.describe('Believe: report months before this first day are inside'),
  publishingTo: date.describe('Publishing: report months (a quarter by its last month) before this first day are inside'),
  adsTo: date.describe('Advertising: months before this first day are inside'),
  comment: z.string(),
  createdAt: timestamp,
  createdBy: z.string().describe('The operator who created the cut'),
});
export type Cut = z.infer<typeof cutSchema>;

export const cutListSchema = z.object({ items: z.array(cutSchema) });

export const cutStateSchema = z.object({
  cut: cutSchema,
  calculatedAt: timestamp,
  total: money.describe('Σ of the positions of the book at the cut'),
  unsettled: z.number().int().describe('Positions with |balance| ≥ 0.01'),
  items: z.array(
    z.object({
      ownerId: z.string().describe('The owner of the position'),
      ownerName: z.string().describe('The name of the owner'),
      artistId: z.string().nullable().describe("The pseudonym; null = the owner's own position"),
      pseudonym: z.string().nullable().describe("The pseudonym's name; null = the owner's own position"),
      balance: money.describe('The position at the cut (D-181): > 0 the label owes, < 0 the owner owes'),
      settled: z.boolean().describe('|balance| < 0.01: nothing to bring to zero'),
    }),
  ),
});
export type CutState = z.infer<typeof cutStateSchema>;

export const cutTransferSchema = z.object({
  atCut: operationSchema.describe('The adjustment attributed to the cut: brings the position at the cut to zero'),
  after: operationSchema.describe('The opposite adjustment after the cut: the balance lives on'),
});

const cutMovementSchema = z
  .object({
    earned: money.describe('Earned in the book between the two states'),
    paid: money.describe('Paid between the two states'),
    adsCharged: money.describe('Advertising charged between the two states'),
    other: money.describe('The rest of the payable change: recoup, adjustments, credits, returns…'),
    payable: money.describe('The change of payable of the book'),
  })
  .describe('The movement of the book since the previous cut (the first: since the beginning)');
const cutOwnerPositionSchema = z.object({
  artistId: z.string().nullable().describe("The pseudonym; null = the owner's own position"),
  pseudonym: z.string().nullable().describe("The pseudonym's name; null = the owner's own position"),
  balance: money.describe('The position (D-181): > 0 the label owes, < 0 the owner owes'),
  settled: z.boolean().describe('|balance| < 0.01'),
});

/** `GET /owners/:id/cuts` (D-200). */
export const ownerCutsSchema = z.object({
  ownerId: z.string().describe(D.ownerId),
  calculatedAt: timestamp,
  labels: z.array(
    z.object({
      labelId: z.string().describe(D.labelId),
      bookId: z.string().optional().describe('The book of the section (D-425)'),
      bookName: z.string().optional().describe('The name of the book (D-425)'),
      cuts: z.array(
        z.object({
          cut: cutSchema,
          positions: z.array(cutOwnerPositionSchema).describe("The owner's positions at the cut"),
          unsettled: z.number().int().describe('Positions with |balance| ≥ 0.01'),
          operations: z.array(operationSchema).describe('The operations of the owner attributed to this cut'),
          movement: cutMovementSchema,
        }),
      ),
      after: z
        .object({ positions: z.array(cutOwnerPositionSchema).describe("The owner's positions now"), movement: cutMovementSchema })
        .describe('After the last cut: now less the last cut'),
    }),
  ),
});
export type OwnerCuts = z.infer<typeof ownerCutsSchema>;

// ---- The sublabels (D-217, D-218) ----

export const sublabelSchema = z.object({
  id: z.string(),
  name: z.string().describe('The name of the sublabel'),
  createdAt: timestamp,
});

export const sublabelListItemSchema = sublabelSchema.extend({
  tracksNow: z.number().int().describe('Tracks with a term in force this month'),
  withoutDocument: z.number().int().describe('Live terms without a document: their money waits'),
});

/** The term of a sublabel on a track: the percent of the label share after the artists and the participations. */
export const sublabelTermSchema = z.object({
  id: z.string(),
  sublabelId: z.string().describe('Id of the sublabel'),
  isrc: z.string().describe('The ISRC of the recording'),
  percent: z.string().describe('Percent of the label share after the artists and the participations'),
  validFrom: date,
  validTo: date.nullable().describe('Exclusive; null = open'),
  documentId: z.string().nullable().describe('null = no document: the money of the term waits'),
  note: z.string().nullable(),
  decidedBy: z.string().describe('The operator who set the term'),
  decidedAt: timestamp,
  documentBy: z.string().nullable().describe('Who attached the document later'),
  documentAt: timestamp.nullable(),
  cancelledAt: timestamp.nullable(),
  cancelledBy: z.string().nullable().describe('The operator who cancelled the term'),
  cancelReason: z.string().nullable().describe('Why the term was cancelled'),
});

export const sublabelTermListItemSchema = sublabelTermSchema.extend({
  sublabelName: z.string().describe('The name of the sublabel'),
  title: z.string().nullable().describe('The title of the track in the catalog; null = not in the catalog'),
  documentStatus: z.enum(['approved', 'not_approved', 'not_attached', 'missing']).nullable().describe('null = no document'),
  state: z.enum(['open', 'future', 'closed', 'cancelled']).describe('Today: in force, starting later, ended, cancelled'),
});

export const sublabelTermCancelSchema = z.object({ id: z.string(), reopened: z.string().nullable().describe('The term open again') });

/** One row of a batch of terms: its class (D-218). */
export const sublabelTermPreviewRowSchema = z.object({
  line: z.number().int(),
  isrc: z.string(),
  title: z.string().nullable(),
  percent: z.string().nullable(),
  validFrom: date.nullable(),
  validTo: date.nullable(),
  kind: z.enum(['new', 'closes', 'unchanged', 'error']).describe('new: no term before; closes: closes the open term at its start; unchanged: the same term is open, skipped'),
  error: z
    .enum(['isrc_invalid', 'percent_invalid', 'date_invalid', 'empty_period', 'duplicate_in_request', 'term_overlap'])
    .nullable(),
  notInCatalog: z.boolean().describe('The track is not in the catalog yet: the term is kept for later'),
  closes: z
    .object({ termId: z.string(), sublabelId: z.string(), sublabelName: z.string(), percent: z.string(), validFrom: date })
    .nullable(),
});

export const sublabelTermsResultSchema = z.object({
  applied: z.boolean().describe('false = the preview, nothing written'),
  rows: z.array(sublabelTermPreviewRowSchema),
  totals: z.object({
    rows: z.number().int(),
    new: z.number().int(),
    closes: z.number().int(),
    unchanged: z.number().int(),
    errors: z.number().int(),
    notInCatalog: z.number().int(),
  }),
  termIds: z.array(z.string()).describe('The created terms (empty in the preview)'),
});

const sublabelReportSumFields = {
  labelShare: money.describe('The label share after the artists and the participations, before the part of the sublabel'),
  amount: money.describe('The part of the sublabel by its terms'),
  confirmed: money.describe('The part confirmed by an approved document'),
  waiting: money.describe('The part that waits (no document, not approved, an assumption, no split)'),
};

/** The report of a sublabel by its terms (D-219): track × report month, its own part only. */
export const sublabelReportSchema = z.object({
  sublabel: sublabelSchema,
  period: z.object({ from: month.nullable(), to: month.nullable() }),
  rows: z.array(
    z.object({
      isrc: z.string().describe('The ISRC of the recording'),
      title: z.string().nullable().describe('The title in the catalog'),
      artists: z.array(artistRefSchema).describe('The pseudonyms of the registry on the ISRC (split rows, participations, registry links)'),
      month: month.describe('The report month'),
      termId: z.string().describe('The term in force that month'),
      percent: z.string().describe('Percent of the label share'),
      documentId: z.string().nullable().describe('The document of the term; null = none'),
      labelShare: money.describe('The label share after the artists and the participations'),
      amount: money.describe('The part of the sublabel'),
      status: z.enum(['confirmed', 'waiting']).describe('confirmed: the document of the term is approved'),
      reason: z
        .enum(['no_document', 'document_not_approved', 'assumption', 'no_split', 'not_allocated'])
        .nullable()
        .describe('Why the part waits; null = confirmed'),
    }),
  ),
  months: z.array(z.object({ month, ...sublabelReportSumFields })),
  tracks: z
    .array(
      z.object({
        isrc: z.string().describe('The ISRC of the recording'),
        title: z.string().nullable().describe('The title in the catalog'),
        artists: z.array(artistRefSchema).describe('The pseudonyms of the registry on the ISRC'),
        months: z.number().int().describe('Report months of the track in the period'),
        ...sublabelReportSumFields,
      }),
    )
    .describe('The period per track, the largest part first'),
  artists: z
    .array(
      z.object({
        key: z.string().describe('The ids of the pseudonyms of the group joined by |; empty = no pseudonym in the registry'),
        artists: z.array(artistRefSchema).describe('The pseudonyms of the group: the tracks with exactly this set'),
        tracks: z.number().int().describe('Tracks of the group'),
        isrcs: z.array(z.string()).describe('The ISRCs of the group'),
        ...sublabelReportSumFields,
      }),
    )
    .describe('The period per set of pseudonyms of a track: the groups add up to the total, nothing counted twice'),
  total: z.object(sublabelReportSumFields),
  ads: z
    .array(
      z.object({
        adId: z.string().describe('The advertising record'),
        isrc: z.string().describe('The ISRC of the expense'),
        month: month.describe('The month of the expense'),
        amount: money.describe('The expense'),
        unrecovered: money.describe('The pieces of the unrecovered part this sublabel bears (D-341: its rule pieces and the rest on its ISRC)'),
      }),
    )
    .describe('The expenses of which this sublabel bears a piece of the unrecovered part (D-341, `ad-bearer.ts`)'),
  adsTotal: money.describe('Σ unrecovered of the advertising the sublabel bears'),
  amountAfterAds: money.describe('The part of the sublabel (total.amount) minus the advertising it bears'),
});

/** The hints of a month (D-219): per sublabel, the tracks under its label string without a term in force. */
export const sublabelSuggestionsSchema = z.object({
  month: month.nullable().describe('The one report month asked; null = every loaded month'),
  groups: z.array(
    z.object({
      sublabelId: z.string().describe('Id of the sublabel'),
      sublabelName: z.string().describe('The name of the sublabel'),
      net: money.describe('Net of the uncovered months of the tracks of the group'),
      items: z.array(
        z.object({
          isrc: z.string().describe('The ISRC of the recording'),
          title: z.string().nullable().describe('The title in the catalog'),
          labelStrings: z
            .array(z.object({ labelString: z.string().describe('The label string of the report'), from: month.describe('Its first uncovered month'), to: month.describe('Its last uncovered month') }))
            .describe('The label strings of the report (a hint, never money) with the first and last uncovered month of each'),
          from: month.describe('The first report month under the sublabel string without a term'),
          to: month.describe('The last such month'),
          months: z.number().int().describe('How many such months'),
          net: money.describe('Net of the track in those months'),
        }),
      ),
    }),
  ),
});
