/**
 * Stage 4.3 of the zero-erp integration: the input of the core as plain rows (`результат/engine_contract.md` §2.1,
 * §2.2, §2.5: `CalculationInput` and `BalanceInput` in one object). Only data, no function.
 *
 * Two readers fill it: `adapter.ts` from `zero_sandbox` (SQL by the zero-erp schema) and `erp-input.ts` from the
 * repositories of the ERP (the control run and the cause analysis of `compare.ts`). `core.ts` runs the core over it.
 * The Believe units are not rows of the input: they are read through the sources service from `files` (a port).
 */
import type { DocumentKind } from '@erp/shared/document-kinds';
import type { AdExpense } from '../../src/modules/ads';
import type { LinksService } from '../../src/modules/links';
import type { PubV2Service } from '../../src/modules/pubv2';
import type { HoldView, OperationView, PayeeView, PayoutAnswerView } from '../../src/modules/settlements';
import type { FundedFrom, ParticipationBase } from '../../src/modules/splits';

/** A loaded Believe file: the registry row the sources service starts every read from. */
export interface FileRow {
  id: string;
  account: string;
  labelId: string | null;
  sha256: string;
  /** YYYY-MM */
  reportingMonth: string;
  fileName: string;
}
export interface LabelRow {
  id: string;
  name: string;
}
export interface LabelAliasRow {
  aliasNorm: string;
  labelId: string;
}
export interface ArtistRow {
  id: string;
  pseudonym: string;
  ownerId: string | null;
  mergedInto: string | null;
}
export interface OwnerRow {
  id: string;
  kind: 'label' | 'person';
  mergedInto: string | null;
}
export interface DocumentRow {
  id: string;
  kind: DocumentKind;
  fileRef: string | null;
  requiresApproval: boolean;
  approvedAt: string | null;
  labelId: string | null;
}
export interface ContractRow {
  id: string;
  ownerId: string;
  documentId: string;
  payoutThresholdCents: number | null;
}
export interface SplitRow {
  id: string;
  isrc: string;
  validFrom: string;
  validTo: string | null;
  documentId: string | null;
}
export interface SplitShareRow {
  splitId: string;
  artistId: string;
  percent: string;
  documentId: string | null;
  isMc: boolean;
}
export interface ParticipationRow {
  id: string;
  isrc: string;
  artistId: string;
  percent: string;
  base: ParticipationBase;
  fundedFrom: FundedFrom;
  fromArtistId: string | null;
  validFrom: string;
  validTo: string | null;
  documentId: string | null;
}

/** The rows the publishing layout reads (`publishing-source.ts:91–156`), in the shapes of the two services. */
export interface PublishingRows {
  songwriters: { id: string; name: string }[];
  songwriterOwners: Awaited<ReturnType<LinksService['songwriterOwners']>>;
  songOwners: Awaited<ReturnType<LinksService['songOwners']>>;
  songIsrcs: Awaited<ReturnType<LinksService['songIsrcs']>>;
  ownerTerms: Awaited<ReturnType<LinksService['ownerTerms']>>;
  isrcTerms: Awaited<ReturnType<LinksService['isrcTerms']>>;
  songSplits: Awaited<ReturnType<LinksService['songSplits']>>;
  accruals: Awaited<ReturnType<PubV2Service['linesForCalculation']>>;
}

export const EMPTY_PUBLISHING: PublishingRows = {
  songwriters: [],
  songwriterOwners: [],
  songOwners: [],
  songIsrcs: [],
  ownerTerms: [],
  isrcTerms: [],
  songSplits: [],
  accruals: [],
};

export interface CoreInput {
  // ---- CalculationInput ----
  files: FileRow[];
  labels: LabelRow[];
  labelAliases: LabelAliasRow[];
  artists: ArtistRow[];
  owners: OwnerRow[];
  documents: DocumentRow[];
  contracts: ContractRow[];
  knownPairs: { isrc: string; upc: string }[];
  splits: SplitRow[];
  splitShares: SplitShareRow[];
  participations: ParticipationRow[];
  publishing: PublishingRows;
  ads: AdExpense[];
  // ---- BalanceInput ----
  operations: OperationView[];
  payees: PayeeView[];
  holds: HoldView[];
  answers: PayoutAnswerView[];
}

/** One data rule checked on read (`результат/data_rules.md`): how many rows break it and what the adapter does. */
export interface RuleCheck {
  /** The number of the rule in data_rules.md §1, or its D-number for the rules of §2 and §4. */
  rule: string;
  what: string;
  outcome: 'refuse' | 'count';
  violations: number;
}
