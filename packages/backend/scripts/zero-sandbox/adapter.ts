/**
 * Stage 4.3 of the zero-erp integration (docs/идеи/интеграция_в_zero): the adapter zero_sandbox → the input of the core.
 *
 * Reads `zero_sandbox` ONLY, by SQL written against the zero-erp schema (the tables of `zero_ddl.sql`, as a Prisma
 * adapter of zero-erp would read them later), in one REPEATABLE READ READ ONLY transaction, and assembles the rows of
 * `input.ts` (`CalculationInput` + `BalanceInput` of `результат/engine_contract.md`). It never opens the ERP
 * PostgreSQL. The Believe report lines are not read here: `core.ts` reads them from the ERP ClickHouse through the
 * sources service, for the files this adapter lists (the same files, I-030).
 *
 * Level 1 = the schema as is: what the schema does not carry is absent from the input (no alias of a label, no
 * participation, no document but a participant's contract, no hold, no publishing report, …). Nothing is guessed and
 * nothing is hard-coded: every rule below names its journal entry or its D-number.
 *
 * Level 2 = the schema with the delta of step 4.4 (`результат/schema_delta.prisma`). The adapter asks the catalog of
 * the database which delta fields and tables exist and reads each group that does (`DELTA_GROUPS`); a group that is
 * absent reads the level 1 way. `without` switches groups off although they exist: that is the minimality run of
 * `compare.ts` (what comes back when a group of the delta is left out), never a mode of a real read.
 *
 * The data rules of `результат/data_rules.md` are checked on read; every check is a line of the report with its count.
 * A rule whose breach makes the input ambiguous is a refusal (I-072): `readSandbox` still returns, the caller refuses.
 *
 *   npx tsx packages/backend/scripts/zero-sandbox/adapter.ts [--company <id>] [--without <group>]…     prints the counters and the checks
 */
import { fileURLToPath } from 'node:url';
import type pg from 'pg';
import { CONTRACT_DOCUMENT_KINDS, isDocumentKind, SPLIT_DOCUMENT_KINDS, type DocumentKind } from '@erp/shared/document-kinds';
import { isOperationKind, KIND_DIRECTION, KIND_DOCUMENT_KINDS, type OperationKind } from '@erp/shared/operation-kinds';
import { Decimal } from '../../src/shared/money';
import { createPostgres } from '../../src/shared/postgres';
import type { AdExpense } from '../../src/modules/ads';
import { meaningOf, type HoldView, type OperationView, type PayeeView, type Scope } from '../../src/modules/settlements';
import type { FundedFrom, ParticipationBase } from '../../src/modules/splits';
import { assertSandbox, sandboxConfig, SANDBOX_DATABASE } from './build';
import {
  EMPTY_PUBLISHING, type ContractRow, type CoreInput, type DocumentRow, type FileRow, type LabelAliasRow, type OwnerRow, type ParticipationRow, type PublishingRows, type RuleCheck,
  type SplitRow, type SplitShareRow,
} from './input';

// ───────────────────────────── the schema delta (step 4.4) ─────────────────────────────

/**
 * The groups of the schema delta the adapter reads when the database has them: a table, or a field (a set of fields)
 * of a table. `on` names what must exist in the catalog: `table` or `table.column` (`scale>2` for the widening).
 * `of` names the table group a field group belongs to: without its table a field group is not read at all.
 */
export const DELTA_GROUPS = {
  share_precision: { on: 'split_participants.share_percent scale>2', what: 'SplitParticipant.sharePercent Decimal(9,6)' },
  split_document: { on: 'splits.document_id', what: 'Split.documentId' },
  row_document: { on: 'split_participants.document_id', what: 'SplitParticipant.documentId' },
  label_aliases: { on: 'label_aliases', what: 'LabelAlias' },
  documents: { on: 'earnings_documents', what: 'EarningsDocument' },
  document_kind: { on: 'earnings_documents.kind', of: 'documents', what: 'EarningsDocument.kind' },
  document_status: { on: 'earnings_documents.approved_at', of: 'documents', what: 'EarningsDocument.hasFile, requiresApproval, approvedAt' },
  document_contract: { on: 'earnings_documents.performer_id', of: 'documents', what: 'EarningsDocument.performerId' },
  participations: { on: 'earnings_participations', what: 'EarningsParticipation' },
  participation_valid_to: { on: 'earnings_participations.valid_to', of: 'participations', what: 'EarningsParticipation.validTo' },
  participation_from: { on: 'earnings_participations.from_participant_id', of: 'participations', what: 'EarningsParticipation.fromParticipantId' },
  participation_document: { on: 'earnings_participations.document_id', of: 'participations', what: 'EarningsParticipation.documentId' },
  operations: { on: 'earnings_operations', what: 'EarningsOperation' },
  operation_area: { on: 'earnings_operations.area', of: 'operations', what: 'EarningsOperation.area' },
  operation_scope: { on: 'earnings_operations.scope', of: 'operations', what: 'EarningsOperation.scope' },
  operation_migration: { on: 'earnings_operations.migration', of: 'operations', what: 'EarningsOperation.migration' },
  operation_documents: { on: 'earnings_operations.document_id', of: 'operations', what: 'EarningsOperation.documentId, paymentProofId' },
  operation_deactivated: { on: 'earnings_operations.deactivated_at', of: 'operations', what: 'EarningsOperation.deactivatedAt' },
  ads: { on: 'earnings_ad_expenses', what: 'EarningsAdExpense' },
  ad_isrc: { on: 'earnings_ad_expenses.isrc', of: 'ads', what: 'EarningsAdExpense.isrc' },
  ad_recovery: { on: 'earnings_ad_expenses.recovery_percent', of: 'ads', what: 'EarningsAdExpense.recoveryPercent' },
  ad_bearer: { on: 'earnings_ad_expenses.bearer_sublabel_ref', of: 'ads', what: 'EarningsAdExpense.bearerSublabelRef' },
  payees: { on: 'earnings_payees', what: 'EarningsPayee' },
  holds: { on: 'earnings_holds', what: 'EarningsHold' },
  hold_blocks: { on: 'earnings_holds.blocks', of: 'holds', what: 'EarningsHold.blocks' },
  publishing: { on: 'publishing_accruals', what: 'PublishingStatementFile, PublishingSongwriter, PublishingSong, PublishingAccrual' },
  publishing_file_status: { on: 'publishing_statement_files.status', of: 'publishing', what: 'PublishingStatementFile.status' },
  publishing_songwriter_links: { on: 'publishing_songwriter_links', of: 'publishing', what: 'PublishingSongwriterLink' },
  publishing_terms: { on: 'publishing_terms', of: 'publishing', what: 'PublishingTerm' },
  publishing_term_valid_to: { on: 'publishing_terms.valid_to', of: 'publishing_terms', what: 'PublishingTerm.validTo' },
  publishing_term_document: { on: 'publishing_terms.document_id', of: 'publishing_terms', what: 'PublishingTerm.documentId' },
  song_splits: { on: 'publishing_song_splits', of: 'publishing', what: 'PublishingSongSplit, PublishingSongSplitRow' },
  song_split_valid_to: { on: 'publishing_song_splits.valid_to', of: 'song_splits', what: 'PublishingSongSplit.validTo' },
} as const satisfies Record<string, { on: string; of?: string; what: string }>;
export type DeltaGroup = keyof typeof DELTA_GROUPS;
export const isDeltaGroup = (g: string): g is DeltaGroup => g in DELTA_GROUPS;
const GROUPS: Record<DeltaGroup, { on: string; of?: DeltaGroup; what: string }> = DELTA_GROUPS;

export interface ReadOptions {
  /** The minimality run: groups of the delta to leave unread although the database has them. */
  without?: ReadonlySet<DeltaGroup>;
}

// ───────────────────────────── the reading rules ─────────────────────────────

/**
 * FinancialEntry → the kind of an operation: the part of the carrier convention of I-041 / I-075 that reads back to
 * exactly one kind. `sourceType = other` carries five kinds (deduction, buyout, write-off, credit, return): the kind
 * cannot be read, the entry is absent for the core and counted (D-047: a kind is never guessed from a category).
 */
const KIND_OF_ENTRY: { source: string; direction: readonly string[]; categories: readonly string[]; kind: OperationKind }[] = [
  { source: 'payout', direction: ['expense'], categories: ['royalties', 'publishing'], kind: 'payout' },
  { source: 'advance', direction: ['expense'], categories: ['advance'], kind: 'advance' },
  { source: 'adjustment', direction: ['income', 'expense'], categories: ['other'], kind: 'adjustment' },
];
/** Entries of the stored ledger of zero-erp: accruals and sheet imports the core never reads (I-042, D-012). */
const LEDGER_SOURCES = new Set(['manual', 'transaction', 'import_job', 'finance_import']);
/** ParticipantContract.contractStatus → the three statuses of a document (data rule 1, D-016). */
const NOT_APPROVED_STATUSES = new Set(['prepared', 'signature_pending']);
/** PaymentMethodType → the channel of a payee (I-046); the gate reads only that an active row exists. */
const CHANNEL_OF_METHOD: Record<string, PayeeView['channel'] | undefined> = { tipalti: 'tipalti', easystuff: 'easystaff' };
/** `<reportId>_<account>_<from>_<to>.csv…`: the Believe account of a file is read from its name (I-030). */
const FILE_NAME = /^\d+_(\d+)_\d{4}-\d{2}-\d{2}_\d{4}-\d{2}-\d{2}\./;

/** A timestamp as the ERP reads it (ISO 8601 in UTC, milliseconds); zero-erp stores TIMESTAMP(3) in UTC. */
const ISO = `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`;

const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
/** Non-negative decimal text with at most six decimals → millionths (a percent of numeric(9,6) or numeric(5,2)). */
function millionths(text: string): bigint {
  const m = /^(\d+)(?:\.(\d{1,6}))?$/.exec(text);
  if (!m) throw new Error(`zero-sandbox adapter: "${text}" is not a percent of six decimals`);
  return BigInt(m[1] as string) * 1_000_000n + BigInt((m[2] ?? '').padEnd(6, '0'));
}
/** Whole cents of a BIGINT column read as text. */
function wholeCents(text: string): number {
  const value = BigInt(text);
  if (value > BigInt(Number.MAX_SAFE_INTEGER) || value < -BigInt(Number.MAX_SAFE_INTEGER)) throw new Error(`zero-sandbox adapter: ${text} cents do not fit a number`);
  return Number(value);
}
/** Decimal text of a numeric column as the ERP hands a percent: no trailing zeros. */
const canonical = (text: string) => new Decimal(text).toFixed();
/** Non-negative decimal text with at most two decimals → whole cents. */
function cents(text: string): number {
  const m = /^(\d+)(?:\.(\d{1,2}))?$/.exec(text);
  if (!m) throw new Error(`zero-sandbox adapter: "${text}" is not an amount of two decimals`);
  const value = BigInt(m[1] as string) * 100n + BigInt((m[2] ?? '').padEnd(2, '0'));
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error(`zero-sandbox adapter: the amount ${text} does not fit whole cents`);
  return Number(value);
}

class Checks {
  readonly list: RuleCheck[] = [];
  add(rule: string, what: string, outcome: RuleCheck['outcome'], violations: number): void {
    this.list.push({ rule, what, outcome, violations });
  }
}

export interface AdapterResult {
  input: CoreInput;
  /** The data rules checked on read, with the number of rows that break each. */
  checks: RuleCheck[];
  /** Rows read per table of zero-erp and rows of the input they became. */
  counts: Record<string, number>;
  /** The groups of the schema delta the database has, and those of them this read left out (`without`). */
  delta: { present: DeltaGroup[]; read: DeltaGroup[] };
}

/** The refusals among the checks: a calculation must not start while one of them counts a row (I-072). */
export const refusals = (checks: RuleCheck[]) => checks.filter((c) => c.outcome === 'refuse' && c.violations > 0);

// ───────────────────────────── the read ─────────────────────────────

/** Reads one Company of `zero_sandbox` and assembles the input of the core. `pool` must be the sandbox pool. */
export async function readSandbox(pool: pg.Pool, companyId: string, opts: ReadOptions = {}): Promise<AdapterResult> {
  const client = await pool.connect();
  const checks = new Checks();
  const counts: Record<string, number> = {};
  try {
    const where = await client.query<{ db: string }>('SELECT current_database() AS db');
    if (where.rows[0]?.db !== SANDBOX_DATABASE) throw new Error(`zero-sandbox adapter: refused, connected to ${where.rows[0]?.db}`);
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const rows = async <R extends pg.QueryResultRow>(sql: string) => (await client.query<R>(sql, [companyId])).rows;

    // ---- the schema delta: what the catalog of this database has (never assumed, never forced) ----
    const catalog = await client.query<{ t: string; c: string; scale: number | null }>(
      `SELECT table_name AS t, column_name AS c, numeric_scale AS scale FROM information_schema.columns WHERE table_schema = 'public'`,
    );
    const columns = new Map(catalog.rows.map((r) => [`${r.t}.${r.c}`, r.scale]));
    const tables = new Set(catalog.rows.map((r) => r.t));
    const exists = (g: DeltaGroup): boolean => {
      const def = GROUPS[g];
      const [name = '', condition] = def.on.split(' ');
      const here = name.includes('.') ? columns.has(name) && (condition !== 'scale>2' || (columns.get(name) ?? 0) > 2) : tables.has(name);
      return here && (def.of === undefined || exists(def.of));
    };
    const without = opts.without ?? new Set<DeltaGroup>();
    /** A group is read when the database has it, the read was not asked to leave it out, and its table group is read. */
    const on = (g: DeltaGroup): boolean => {
      const def = GROUPS[g];
      return exists(g) && !without.has(g) && (def.of === undefined || on(def.of));
    };
    const allGroups = Object.keys(DELTA_GROUPS) as DeltaGroup[];
    const delta = { present: allGroups.filter(exists), read: allGroups.filter(on) };

    // ---- the organization (D-170): exactly one Company is read ----
    const companies = await client.query<{ id: string }>('SELECT id FROM companies ORDER BY id');
    if (!companies.rows.some((c) => c.id === companyId)) throw new Error(`zero-sandbox adapter: unknown company ${companyId}`);
    checks.add('D-170', 'строки чужой Company в базе (адаптер читает одну)', 'count', companies.rows.length - 1);

    // ---- labels ----
    const labels = await rows<{ id: string; name: string }>(`SELECT id, name FROM labels WHERE "companyId" = $1 ORDER BY name, id`);
    counts['labels'] = labels.length;
    checks.add('labels[]', 'имя лейбла повторяется в Company', 'refuse', labels.length - new Set(labels.map((l) => l.name)).size);
    const labelAliases: LabelAliasRow[] = [];
    if (on('label_aliases')) {
      // the delta table LabelAlias (I-031): the normalized label string of a report line → the own label (D-125)
      const aliasRows = await rows<{ alias_norm: string; label_id: string; same_company: boolean }>(
        `SELECT a.alias_norm, a.label_id, a.company_id = l."companyId" AS same_company FROM label_aliases a JOIN labels l ON l.id = a.label_id
          WHERE a.company_id = $1 OR l."companyId" = $1 ORDER BY a.alias_norm, a.label_id`,
      );
      counts['label_aliases'] = aliasRows.length;
      for (const a of aliasRows) labelAliases.push({ aliasNorm: a.alias_norm, labelId: a.label_id });
      checks.add('D-125', 'алиас лейбла записан под чужой Company', 'refuse', aliasRows.filter((a) => !a.same_company).length);
      checks.add('D-125', 'один нормализованный алиас у двух лейблов организации', 'refuse', aliasRows.length - new Set(aliasRows.map((a) => a.alias_norm)).size);
    } else {
      // no table of label aliases in the schema (I-031): the input has none, every label string is unmapped
      checks.add('D-125', 'алиасы лейбла: таблицы нет, строки лейбла отчётов не сопоставлены', 'count', labels.length);
    }

    // ---- pseudonyms and owners (I-026, I-027) ----
    const participants = await rows<{ id: string; type: string; merged_into_id: string | null; payment_delegate_id: string | null }>(
      `SELECT id, type::text AS type, merged_into_id, payment_delegate_id FROM participants WHERE company_id = $1 ORDER BY id`,
    );
    const aliases = await rows<{ participant_id: string; name: string }>(
      `SELECT participant_id, name FROM participant_aliases WHERE company_id = $1 AND is_primary ORDER BY participant_id, id`,
    );
    const links = await rows<{ participant_id: string; performer_id: string; is_primary: boolean }>(
      `SELECT pp.participant_id, pp.performer_id, pp.is_primary FROM participant_performers pp
         JOIN participants p ON p.id = pp.participant_id WHERE p.company_id = $1 ORDER BY pp.participant_id, pp.performer_id`,
    );
    const performers = await rows<{ id: string }>(`SELECT id FROM performers WHERE company_id = $1 ORDER BY id`);
    counts['participants'] = participants.length;
    counts['performers'] = performers.length;

    const participantById = new Map(participants.map((p) => [p.id, p]));
    const nameOf = new Map<string, string>();
    let severalNames = 0;
    for (const a of aliases) {
      if (nameOf.has(a.participant_id)) severalNames++;
      else nameOf.set(a.participant_id, a.name);
    }
    const primaryOf = new Map<string, string[]>();
    for (const l of links) if (l.is_primary) primaryOf.set(l.participant_id, [...(primaryOf.get(l.participant_id) ?? []), l.performer_id]);
    /** The surviving participant of an id (`mergedIntoId`, data rule 4): a missing target or a cycle is a breach. */
    let brokenMerges = 0;
    const survivor = (id: string): string => {
      let current = id;
      for (let hops = 0; hops <= participants.length; hops++) {
        const into = participantById.get(current)?.merged_into_id;
        if (!into) return current;
        if (!participantById.has(into)) break;
        current = into;
      }
      brokenMerges++;
      return id;
    };
    const ownerOfParticipant = (id: string): string | null => primaryOf.get(survivor(id))?.[0] ?? null;

    const artists = participants.map((p) => ({ id: p.id, pseudonym: nameOf.get(p.id) ?? '', ownerId: primaryOf.get(p.id)?.[0] ?? null, mergedInto: p.merged_into_id }));
    const living = participants.filter((p) => !p.merged_into_id);
    checks.add('3', 'ник без владельца (нет primary-связи с Performer): C artist_without_owner', 'count', living.filter((p) => !primaryOf.has(p.id)).length);
    checks.add('3', 'ник с несколькими primary-связями', 'refuse', [...primaryOf.values()].filter((x) => x.length > 1).length);
    checks.add('3', 'не-primary связи ника с Performer (не читаются)', 'count', links.filter((l) => !l.is_primary).length);
    checks.add('4', 'слияние ведёт к отсутствующей записи или по кругу', 'refuse', (participants.forEach((p) => survivor(p.id)), brokenMerges));
    checks.add('artists[]', 'живой ник без основного алиаса (имя пустое)', 'count', living.filter((p) => !nameOf.has(p.id)).length);
    checks.add('artists[]', 'у ника несколько основных алиасов (берётся первый по id)', 'count', severalNames);
    checks.add('artists[]', 'paymentDelegate у ника (ядро не читает: получатель — ник строки)', 'count', participants.filter((p) => p.payment_delegate_id).length);

    // owner kind (I-026 with the audit's correction): a label owner has pseudonyms and all of them are of type label
    const typesOf = new Map<string, Set<string>>();
    for (const p of living) {
      const owner = primaryOf.get(p.id)?.[0];
      if (owner) typesOf.set(owner, (typesOf.get(owner) ?? new Set()).add(p.type === 'label' ? 'label' : 'person'));
    }
    const owners: OwnerRow[] = performers.map((o) => {
      const types = typesOf.get(o.id);
      return { id: o.id, kind: types && types.size === 1 && types.has('label') ? 'label' : 'person', mergedInto: null };
    });
    checks.add('I-026', 'у одного Performer ники типа label и не-label (владелец читается человеком)', 'count', [...typesOf.values()].filter((t) => t.size > 1).length);

    // ---- documents and contracts ----
    const documents: DocumentRow[] = [];
    const contracts: ContractRow[] = [];
    /** Level 1 (I-083): a ParticipantContract row is the contract of its pseudonym's owner and a document of its label. */
    const contractsAsIs = async () => {
      const contractRows = await rows<{ id: string; participant_id: string; label_id: string; contract_status: string | null; kind: string | null; signed_at: string | null }>(
        `SELECT c.id, c.participant_id, c.label_id, c.contract_status::text AS contract_status, c.kind, c.signed_at::text AS signed_at
           FROM participant_contracts c JOIN labels l ON l.id = c.label_id WHERE l."companyId" = $1 ORDER BY c.id`,
      );
      counts['participant_contracts'] = contractRows.length;
      const before = contracts.length;
      const tally = { otherStatus: 0, foreignKind: 0, noOwner: 0, notContractKind: 0, onMerged: 0 };
      for (const c of contractRows) {
        if (!c.kind || !isDocumentKind(c.kind)) {
          tally.foreignKind++;
          continue;
        }
        // data rule 1: `completed` is approved; a contract on its way is not approved; a draft has no file yet
        const status = c.contract_status === 'completed' ? 'approved' : c.contract_status && NOT_APPROVED_STATUSES.has(c.contract_status) ? 'not_approved' : c.contract_status === 'draft' || c.contract_status === null ? 'not_attached' : 'other';
        if (status === 'other') tally.otherStatus++;
        documents.push({
          id: c.id, kind: c.kind, labelId: c.label_id,
          fileRef: status === 'not_attached' ? null : `participant_contract:${c.id}`,
          requiresApproval: status !== 'approved', approvedAt: status === 'approved' ? c.signed_at : null,
        });
        if (participantById.get(c.participant_id)?.merged_into_id) tally.onMerged++;
        // data rule 2: a contract confirms the owner of its pseudonym; its kind must be a contract kind
        if (!(CONTRACT_DOCUMENT_KINDS as readonly string[]).includes(c.kind)) {
          tally.notContractKind++;
          continue;
        }
        const owner = ownerOfParticipant(c.participant_id);
        if (!owner) {
          tally.noOwner++;
          continue;
        }
        // no threshold column in the schema (I-047): the default of the module
        contracts.push({ id: c.id, ownerId: owner, documentId: c.id, payoutThresholdCents: null });
      }
      checks.add('1', 'договор в статусе вне трёх (cancelled, expired, superseded): не утверждён', 'count', tally.otherStatus);
      checks.add('17', 'вид договора не из видов документов ERP: документ не читается', 'count', tally.foreignKind);
      checks.add('2', 'договор не вида contract / label_decision: владельца не подтверждает', 'count', tally.notContractKind);
      checks.add('2', 'договор ника без владельца: никого не подтверждает', 'count', tally.noOwner);
      checks.add('4', 'договор стоит на слитом нике (читается владелец выжившего)', 'count', tally.onMerged);
      checks.add('I-047', 'порог выплаты договора: поля нет, действует порог модуля', 'count', contracts.length - before);
    };
    if (on('documents')) {
      // the delta table EarningsDocument (I-025, I-051): the registry of documents with the three facts of the status
      // (D-016); a document with `performerId` is the contract of that owner (I-032 with the audit's correction, D-017)
      const docRows = await rows<{ id: string; kind: string; has_file: boolean; requires_approval: boolean; approved_at: string | null; performer_id: string | null; foreign_performer: boolean }>(
        `SELECT d.id, d.kind::text AS kind, d.has_file, d.requires_approval, to_char(d.approved_at, ${ISO}) AS approved_at, d.performer_id,
                p.id IS NOT NULL AND p.company_id <> d.company_id AS foreign_performer
           FROM earnings_documents d LEFT JOIN performers p ON p.id = d.performer_id
          WHERE d.company_id = $1 ORDER BY d.id`,
      );
      counts['earnings_documents'] = docRows.length;
      let notContractKind = 0;
      let unknownKind = 0;
      for (const d of docRows) {
        if (!isDocumentKind(d.kind)) {
          unknownKind++;
          continue;
        }
        // minimality runs: without the kind every document is `other`; without the status facts no document has a file
        const kind: DocumentKind = on('document_kind') ? d.kind : 'other';
        const status = on('document_status') ? { fileRef: d.has_file ? 'file' : null, requiresApproval: d.requires_approval, approvedAt: d.approved_at } : { fileRef: null, requiresApproval: true, approvedAt: null };
        // no label on a document in the delta of level 2 (I-090): valid under any label of the company (D-169)
        documents.push({ id: d.id, kind, labelId: null, ...status });
        if (on('document_contract') && d.performer_id) {
          // data rule 2: only a contract or a label decision confirms an owner
          if (!(CONTRACT_DOCUMENT_KINDS as readonly string[]).includes(kind)) notContractKind++;
          else contracts.push({ id: d.id, ownerId: d.performer_id, documentId: d.id, payoutThresholdCents: null });
        }
      }
      checks.add('17', 'вид документа не из видов документов ERP: документ не читается', 'refuse', unknownKind);
      checks.add('D-170', 'владелец документа из чужой Company', 'refuse', docRows.filter((d) => d.foreign_performer).length);
      checks.add('2', 'документ с владельцем не вида contract / label_decision: владельца не подтверждает', 'count', notContractKind);
      checks.add('I-047', 'порог выплаты договора: поля нет, действует порог модуля', 'count', contracts.length);
      // without the owner of a contract document the owner is confirmed the level 1 way, by the contracts of its pseudonyms
      if (!on('document_contract')) await contractsAsIs();
    } else await contractsAsIs();

    // ---- known pairs: Track in Release through ReleaseTrack, over every label of the Company (data rule 5) ----
    const pairRows = await rows<{ isrc: string; upc: string; n: string; cross: string }>(
      `SELECT t.isrc, r.upc, count(*)::text AS n, count(*) FILTER (WHERE r.label_id <> t.label_id)::text AS cross
         FROM release_tracks rt JOIN tracks t ON t.id = rt.track_id JOIN releases r ON r.id = rt.release_id JOIN labels l ON l.id = t.label_id
        WHERE l."companyId" = $1 AND t.isrc IS NOT NULL AND r.upc IS NOT NULL
        GROUP BY t.isrc, r.upc, t.label_id ORDER BY t.isrc, r.upc`,
    );
    const pairSet = new Map<string, { isrc: string; upc: string }>();
    let notNormal = 0;
    for (const p of pairRows) {
      const isrc = p.isrc.replace(/[\s-]/g, '').toUpperCase();
      const upc = p.upc.trim();
      if (isrc !== p.isrc || upc !== p.upc) notNormal++;
      pairSet.set(`${isrc}|${upc}`, { isrc, upc });
    }
    counts['release_tracks (label × pair)'] = pairRows.length;
    checks.add('5', 'пара ISRC + UPC дважды под одним лейблом', 'refuse', pairRows.filter((p) => Number(p.n) > 1).length);
    checks.add('5', 'ISRC или UPC пары не нормализован (нормализуется при чтении)', 'count', notNormal);
    checks.add('5', 'трек и релиз пары под разными лейблами', 'count', pairRows.filter((p) => Number(p.cross) > 0).length);
    checks.add('I-028', 'пара повторена под несколькими лейблами (одна пара организации)', 'count', pairRows.length - pairSet.size);

    // ---- splits: the canonical history of a track (I-029), one history per ISRC (I-028, D-169) ----
    const CANON = `s.track_id IS NOT NULL AND s.release_id IS NULL AND s.status IN ('current', 'superseded')`;
    // the widening of the delta (I-020): six decimals when the column has them; otherwise (or in the minimality run)
    // the two decimals Decimal(5,2) keeps. The delta fields Split.documentId and SplitParticipant.documentId (I-025).
    const shareSql = on('share_precision') ? 'sp.share_percent::text' : 'round(sp.share_percent, 2)::text';
    const rowDocumentSql = on('row_document') ? 'sp.document_id' : 'NULL::text';
    const splitDocumentSql = on('split_document') ? 's.document_id' : 'NULL::text';
    const splitRows = await rows<{ id: string; isrc: string | null; label_id: string; version: number; day_from: string; time_from: string; day_to: string | null; time_to: string | null; source_contract_id: string | null; document_id: string | null }>(
      `SELECT s.id, t.isrc, t.label_id, s.version, to_char(s.effective_from, 'YYYY-MM-DD') AS day_from, to_char(s.effective_from, 'HH24:MI:SS.MS') AS time_from,
              to_char(s.effective_to, 'YYYY-MM-DD') AS day_to, to_char(s.effective_to, 'HH24:MI:SS.MS') AS time_to, s.source_contract_id, ${splitDocumentSql} AS document_id
         FROM splits s JOIN tracks t ON t.id = s.track_id JOIN labels l ON l.id = t.label_id
        WHERE l."companyId" = $1 AND ${CANON} ORDER BY t.isrc, t.label_id, s.effective_from, s.version, s.id`,
    );
    const shareRows = await rows<{ split_id: string; participant_id: string | null; role: string; share: string; is_label_share: boolean; payee_participant_id: string | null; document_id: string | null }>(
      `SELECT sp.split_id, sp.participant_id, sp.role::text AS role, ${shareSql} AS share, sp.is_label_share, sp.payee_participant_id, ${rowDocumentSql} AS document_id
         FROM split_participants sp JOIN splits s ON s.id = sp.split_id JOIN tracks t ON t.id = s.track_id JOIN labels l ON l.id = t.label_id
        WHERE l."companyId" = $1 AND ${CANON} ORDER BY sp.split_id, sp.participant_id, sp.id`,
    );
    const otherSplits = await rows<{ n: string; release_level: string }>(
      `SELECT count(*) FILTER (WHERE s.status NOT IN ('current', 'superseded'))::text AS n, count(*) FILTER (WHERE s.release_id IS NOT NULL)::text AS release_level
         FROM splits s LEFT JOIN tracks t ON t.id = s.track_id LEFT JOIN releases r ON r.id = s.release_id JOIN labels l ON l.id = COALESCE(t.label_id, r.label_id)
        WHERE l."companyId" = $1`,
    );
    counts['splits (canonical)'] = splitRows.length;
    counts['split_participants'] = shareRows.length;

    const documentKind = new Map(documents.map((d) => [d.id, d.kind]));
    /** Data rule 17: the document of a version or a row is of a split kind. */
    const splitKindOf = (documentId: string) => (SPLIT_DOCUMENT_KINDS as readonly string[]).includes(documentKind.get(documentId) ?? '');
    const rowsOf = new Map<string, typeof shareRows>();
    for (const r of shareRows) rowsOf.set(r.split_id, [...(rowsOf.get(r.split_id) ?? []), r]);
    const tallySplit = { noIsrc: 0, time: 0, notFirstDay: 0, empty: 0, overlap: 0, twice: 0, onMerged: 0, sum: 0, labelRows: 0, payee: 0, noParticipant: 0, mcRole: 0, rowDocument: 0, rowDocumentKind: 0 };
    /** label → ISRC → its versions in the order of the dates. */
    const histories = new Map<string, Map<string, typeof splitRows>>();
    for (const s of splitRows) {
      if (!s.isrc) {
        tallySplit.noIsrc++;
        continue;
      }
      if (s.time_from !== '00:00:00.000' || (s.time_to !== null && s.time_to !== '00:00:00.000')) tallySplit.time++;
      if (!s.day_from.endsWith('-01') || (s.day_to !== null && !s.day_to.endsWith('-01'))) tallySplit.notFirstDay++;
      if (s.day_to !== null && s.day_to <= s.day_from) tallySplit.empty++;
      const ofLabel = histories.get(s.label_id) ?? new Map<string, typeof splitRows>();
      histories.set(s.label_id, ofLabel);
      const list = ofLabel.get(s.isrc) ?? [];
      // half-open periods [from, to): an empty one covers no date and overlaps nothing
      const END = '9999-12-31';
      if (list.some((x) => x.day_from < (s.day_to ?? END) && s.day_from < (x.day_to ?? END))) tallySplit.overlap++;
      list.push(s);
      ofLabel.set(s.isrc, list);
    }
    /** The rows of a version the core reads: the participants' rows; the label row is the remainder (I-021). */
    const sharesOfVersion = (splitId: string): SplitShareRow[] => {
      const own = rowsOf.get(splitId) ?? [];
      let total = 0n;
      let labelRows = 0;
      const seen = new Set<string>();
      const out: SplitShareRow[] = [];
      for (const r of own) {
        total += millionths(r.share);
        if (r.payee_participant_id) tallySplit.payee++;
        if (r.is_label_share) {
          labelRows++;
          continue;
        }
        if (!r.participant_id) {
          tallySplit.noParticipant++;
          continue;
        }
        if (participantById.get(r.participant_id)?.merged_into_id) tallySplit.onMerged++;
        const who = survivor(r.participant_id);
        if (seen.has(who)) tallySplit.twice++;
        seen.add(who);
        if (r.role === 'mc') tallySplit.mcRole++;
        // the row's own document is the delta field (I-025); the MC mark is the role of the row (I-023)
        if (r.document_id) {
          tallySplit.rowDocument++;
          if (!splitKindOf(r.document_id)) tallySplit.rowDocumentKind++;
        }
        out.push({ splitId, artistId: r.participant_id, percent: canonical(r.share), documentId: r.document_id, isMc: r.role === 'mc' });
      }
      if (total !== 100_000_000n) tallySplit.sum++;
      if (labelRows > 1) tallySplit.labelRows++;
      return out;
    };
    const splits: SplitRow[] = [];
    const splitShares: SplitShareRow[] = [];
    let differentHistories = 0;
    let copies = 0;
    let unreadableDocument = 0;
    const labelIds = [...histories.keys()].sort(byText);
    const allIsrcs = new Set<string>();
    for (const m of histories.values()) for (const isrc of m.keys()) allIsrcs.add(isrc);
    /** One history as text: the periods and the rows, without ids. Two labels must hold the same (D-169, I-065). */
    const historyText = (list: typeof splitRows) =>
      JSON.stringify(list.map((s) => [s.day_from, s.day_to, s.document_id, (rowsOf.get(s.id) ?? []).map((r) => [r.participant_id, r.share, r.role, r.is_label_share, r.document_id]).sort((x, y) => byText(JSON.stringify(x), JSON.stringify(y)))]));
    for (const isrc of [...allIsrcs].sort(byText)) {
      const holders = labelIds.filter((l) => histories.get(l)?.has(isrc));
      // the copy under the first label by id carries the ids of the versions (I-028 with the audit's correction)
      const first = histories.get(holders[0] as string)?.get(isrc) ?? [];
      for (const other of holders.slice(1)) {
        copies++;
        if (historyText(histories.get(other)?.get(isrc) ?? []) !== historyText(first)) differentHistories++;
      }
      for (const s of first) {
        let documentId: string | null = null;
        if (on('split_document')) {
          // the delta field Split.documentId (I-025): the document as stored; a foreign kind is counted (data rule 17)
          documentId = s.document_id;
          if (documentId && !splitKindOf(documentId)) unreadableDocument++;
        } else if (s.source_contract_id) {
          // level 1 (I-083): the contract the version cites (`sourceContractId`), when it is a document of a split kind
          if (splitKindOf(s.source_contract_id)) documentId = s.source_contract_id;
          else unreadableDocument++;
        }
        splits.push({ id: s.id, isrc, validFrom: s.day_from, validTo: s.day_to, documentId });
        splitShares.push(...sharesOfVersion(s.id));
      }
    }
    checks.add('6', 'окна версий одного трека пересекаются', 'refuse', tallySplit.overlap);
    // an empty period is never in force, so nothing is ambiguous (I-081): the version is passed on as it is and counted
    checks.add('16', 'пустой период версии (конец не позже начала): ни на одну дату не действует', 'count', tallySplit.empty);
    checks.add('16', 'дата версии не первое число месяца (M52; не округляется, I-029)', 'count', tallySplit.notFirstDay);
    checks.add('I-029', 'время начала или конца версии не 00:00 UTC', 'count', tallySplit.time);
    checks.add('15', 'ник дважды в одной версии после слияний', 'refuse', tallySplit.twice);
    checks.add('4', 'строка сплита стоит на слитом нике', 'refuse', tallySplit.onMerged);
    checks.add('D-169', 'ISRC под двумя лейблами с разной историей сплитов', 'refuse', differentHistories);
    checks.add('I-028', 'копии истории сплитов под вторым лейблом (читается копия первого по id лейбла)', 'count', copies);
    checks.add('I-021', 'сумма строк версии не 100 (доля лейбла читается остатком)', 'count', tallySplit.sum);
    checks.add('I-021', 'в версии больше одной строки лейбла', 'count', tallySplit.labelRows);
    checks.add('D-028', 'строка участника без ника', 'refuse', tallySplit.noParticipant);
    checks.add('D-181', 'payeeParticipant на строке сплита (ядро не читает)', 'count', tallySplit.payee);
    checks.add('D-216', 'строки с ролью mc (читаются как отметка MC строки, I-023)', 'count', tallySplit.mcRole);
    checks.add('17', on('split_document') ? 'документ версии не из видов документов сплита или не найден (статус решит ядро)' : 'документ версии — договор не из видов документов сплита: версия без документа', 'count', unreadableDocument);
    checks.add('17', 'документ строки не из видов документов сплита или не найден (статус решит ядро)', 'count', tallySplit.rowDocumentKind);
    checks.add('D-026', 'строки со своим документом', 'count', tallySplit.rowDocument);
    checks.add('D-026', 'версии без документа: деньги строк ждут в C split_unconfirmed', 'count', splits.filter((s) => !s.documentId).length);
    checks.add('I-029', 'сплиты не в каноническом статусе (proposed, dismissed, draft): не читаются', 'count', Number(otherSplits[0]?.n ?? 0));
    checks.add('I-029', 'сплиты уровня релиза: не читаются', 'count', Number(otherSplits[0]?.release_level ?? 0));
    checks.add('D-025', 'версия канонической истории без ISRC у трека', 'refuse', tallySplit.noIsrc);
    const expectation = await rows<{ n: string }>(
      `SELECT count(*)::text AS n FROM tracks t JOIN labels l ON l.id = t.label_id
        WHERE l."companyId" = $1 AND t.split_expectation <> 'required' AND NOT EXISTS (SELECT 1 FROM splits s WHERE s.track_id = t.id AND ${CANON})`,
    );
    checks.add('7', 'трек с флагом bought_out / house и без версии (флаг не читается, I-022: no_split)', 'count', Number(expectation[0]?.n ?? 0));
    const participations: ParticipationRow[] = [];
    if (on('participations')) {
      // the delta table EarningsParticipation (I-024, D-126): row for row; a pseudonym is a scalar (I-118)
      const partRows = await rows<{ id: string; isrc: string; participant_id: string; percent: string; base: string; funded_from: string; from_participant_id: string | null; valid_from: string; valid_to: string | null; document_id: string | null }>(
        `SELECT id, isrc, participant_id, percent::text AS percent, base::text AS base, funded_from::text AS funded_from, from_participant_id,
                to_char(valid_from, 'YYYY-MM-DD') AS valid_from, to_char(valid_to, 'YYYY-MM-DD') AS valid_to, document_id
           FROM earnings_participations WHERE company_id = $1 ORDER BY isrc, valid_from, id`,
      );
      counts['earnings_participations'] = partRows.length;
      const tallyPart = { unknown: 0, notFirstDay: 0, empty: 0, both: 0, documentKind: 0 };
      /** ISRC → the periods in which a surviving pseudonym has a split row (data rule 16, D-126). */
      const rowPeriods = new Map<string, { from: string; to: string | null }[]>();
      const versionOf = new Map(splits.map((v) => [v.id, v]));
      for (const sh of splitShares) {
        const v = versionOf.get(sh.splitId);
        if (!v) continue;
        const key = `${v.isrc}|${survivor(sh.artistId)}`;
        rowPeriods.set(key, [...(rowPeriods.get(key) ?? []), { from: v.validFrom, to: v.validTo }]);
      }
      const END = '9999-12-31';
      for (const p of partRows) {
        if (!participantById.has(p.participant_id) || (p.from_participant_id !== null && !participantById.has(p.from_participant_id))) tallyPart.unknown++;
        if (!p.valid_from.endsWith('-01') || (p.valid_to !== null && !p.valid_to.endsWith('-01'))) tallyPart.notFirstDay++;
        // minimality runs: without the end every participation is open; without the source pseudonym or the document none has one
        const validTo = on('participation_valid_to') ? p.valid_to : null;
        const documentId = on('participation_document') ? p.document_id : null;
        if (validTo !== null && validTo <= p.valid_from) tallyPart.empty++;
        if ((rowPeriods.get(`${p.isrc}|${survivor(p.participant_id)}`) ?? []).some((x) => x.from < (validTo ?? END) && p.valid_from < (x.to ?? END))) tallyPart.both++;
        if (documentId && !splitKindOf(documentId)) tallyPart.documentKind++;
        participations.push({
          id: p.id, isrc: p.isrc, artistId: p.participant_id, percent: canonical(p.percent), base: p.base as ParticipationBase, fundedFrom: p.funded_from as FundedFrom,
          fromArtistId: on('participation_from') ? p.from_participant_id : null, validFrom: p.valid_from, validTo, documentId,
        });
      }
      checks.add('I-118', 'участие ссылается на неизвестный ник', 'refuse', tallyPart.unknown);
      checks.add('16', 'дата участия не первое число месяца (M52)', 'count', tallyPart.notFirstDay);
      checks.add('16', 'пустой период участия: ни на одну дату не действует', 'count', tallyPart.empty);
      // with the end of a participation left out (a minimality run) the breach is the run's own: counted, not refused
      checks.add('16', 'ник на ISRC и дате — и строка сплита, и участие (D-126)', on('participation_valid_to') ? 'refuse' : 'count', tallyPart.both);
      checks.add('17', 'документ участия не из видов документов сплита или не найден (статус решит ядро)', 'count', tallyPart.documentKind);
    } else {
      // no table of participations in the schema (I-024)
      checks.add('16', 'участия: таблицы нет, во входе их нет', 'count', 0);
    }

    // ---- files: a published ImportJob of Believe (I-030), one per label, account and month (data rule 8) ----
    const jobRows = await rows<{ id: string; label_id: string; file_hash: string; month: string | null; file_name: string; verified: boolean }>(
      `SELECT j.id, j.label_id, j.file_hash, to_char(j.reporting_month, 'YYYY-MM') AS month, j.file_name, j.verified_at IS NOT NULL AS verified
         FROM import_jobs j JOIN labels l ON l.id = j.label_id
        WHERE l."companyId" = $1 AND j.platform = 'believe' AND j.status = 'loaded' ORDER BY j.reporting_month, j.file_name, j.id`,
    );
    counts['import_jobs (loaded)'] = jobRows.length;
    const files: FileRow[] = [];
    let noAccount = 0;
    let noMonth = 0;
    const scopes = new Map<string, number>();
    for (const j of jobRows.filter((x) => x.verified)) {
      const account = FILE_NAME.exec(j.file_name)?.[1];
      if (!account) noAccount++;
      if (!j.month) noMonth++;
      if (!account || !j.month) continue;
      const key = `${j.label_id}|${account}|${j.month}`;
      scopes.set(key, (scopes.get(key) ?? 0) + 1);
      files.push({ id: j.id, account, labelId: j.label_id, sha256: j.file_hash, reportingMonth: j.month, fileName: j.file_name });
    }
    checks.add('8', 'две опубликованные загрузки на лейбл, аккаунт и месяц', 'refuse', [...scopes.values()].filter((n) => n > 1).length);
    checks.add('I-030', 'загрузка без подтверждения (verifiedAt пуст): не читается', 'count', jobRows.filter((j) => !j.verified).length);
    checks.add('I-030', 'аккаунт не читается из имени файла', 'refuse', noAccount);
    checks.add('I-030', 'у опубликованной загрузки нет отчётного месяца', 'refuse', noMonth);

    // ---- operations and advertising: FinancialEntry is the carrier of level 1 (I-040, I-041, I-044, I-075) ----
    const entries = await rows<{
      id: string; label_id: string; participant_id: string; direction: string; category: string; amount: string; currency: string; period: string | null; day: string;
      recoupable: boolean; counted: boolean; source_type: string; source_id: string | null; created: string;
    }>(
      `SELECT e.id, e.label_id, e.participant_id, e.direction::text AS direction, e.category::text AS category, e.amount::text AS amount, e.currency,
              to_char(e.period_month, 'YYYY-MM') AS period, to_char(e.occurred_on, 'YYYY-MM-DD') AS day, e.recoupable, e.counted, e.source_type::text AS source_type,
              e.source_id, to_char(e.created_at, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created
         FROM financial_entries e JOIN labels l ON l.id = e.label_id
        WHERE l."companyId" = $1 ORDER BY e.occurred_on DESC, e.created_at DESC, e.id`,
    );
    counts['financial_entries'] = entries.length;
    const operations: OperationView[] = [];
    const ads: AdExpense[] = [];
    const tallyEntry = { currency: 0, ledger: 0, unreadable: 0, inactive: 0, noOwner: 0, onMerged: 0, adNoMonth: 0, adWrongCategory: 0, besideOperations: 0, besideAds: 0 };
    for (const e of entries) {
      // with the delta the operations and the advertising have tables of their own (I-040, I-044, I-116): an entry is
      // never read beside them (D-012, I-042); an `ad_expense` entry beside the delta table is two sources (D-156)
      if (e.source_type === 'ad_expense' ? exists('ads') : exists('operations')) {
        if (e.source_type === 'ad_expense') tallyEntry.besideAds++;
        else tallyEntry.besideOperations++;
        continue;
      }
      if (e.currency !== 'USD') {
        tallyEntry.currency++;
        continue;
      }
      if (LEDGER_SOURCES.has(e.source_type)) {
        tallyEntry.ledger++;
        continue;
      }
      if (participantById.get(e.participant_id)?.merged_into_id) tallyEntry.onMerged++;
      const amountCents = cents(e.amount);
      if (!e.counted) tallyEntry.inactive++;
      if (e.source_type === 'ad_expense') {
        if (e.category !== 'advertising') tallyEntry.adWrongCategory++;
        if (!e.period) {
          tallyEntry.adNoMonth++;
          continue;
        }
        // no ISRC, no percent and no scope on an entry (I-044): the pseudonym of the entry bears it, `recoupable` is 100 or 0
        ads.push({
          id: e.id, isrc: null, month: e.period, amountCents: e.direction === 'income' ? -amountCents : amountCents, recoveryPercent: e.recoupable ? '100' : '0', scope: 'any',
          artistId: e.participant_id, externalRef: e.source_id, source: '', migration: false, comment: '', createdAt: e.created, active: e.counted, deactivatedReason: null,
          labelId: e.label_id, bearerSublabelId: null,
        });
        continue;
      }
      const rule = KIND_OF_ENTRY.find((k) => k.source === e.source_type && k.direction.includes(e.direction) && k.categories.includes(e.category));
      if (!rule) {
        tallyEntry.unreadable++;
        continue;
      }
      const owner = ownerOfParticipant(e.participant_id);
      if (!owner) tallyEntry.noOwner++;
      const signed = rule.kind === 'adjustment' && e.direction === 'income' ? -amountCents : amountCents;
      const direction = KIND_DIRECTION[rule.kind];
      operations.push({
        id: e.id, kind: rule.kind, direction, amountCents: signed, ownerId: owner, artistId: e.participant_id, date: e.day, period: e.period,
        // no scope, document, proof, reference, deferral, migration mark, allocation or cut on an entry (I-040, I-043, I-051)
        scope: null, documentId: null, paymentProofId: null, operationRef: null, deferred: false, migration: false, comment: '', externalRef: e.source_id, createdAt: e.created,
        active: e.counted, deactivatedReason: null,
        meaning: rule.kind === 'payout' ? 'payout' : rule.kind === 'advance' ? 'recoupable_payout' : meaningOf({ direction, amountCents: signed, scope: null, operationRef: null }),
        labelId: e.label_id, labelSource: null, channel: null,
        // the area of a payout is its category (I-041); nothing else carries an area
        area: rule.kind === 'payout' && e.category === 'publishing' ? 'publishing' : 'master',
        allocation: null, cutId: null,
      });
    }
    checks.add('D-010', 'проводка не в USD', 'refuse', tallyEntry.currency);
    checks.add('D-012', 'строки старой книги (manual, transaction, import_job, finance_import): во вход не идут', 'count', tallyEntry.ledger);
    if (exists('operations')) checks.add('D-012', 'проводки рядом с таблицей операций добавки: во вход не идут (I-042, I-116)', 'count', tallyEntry.besideOperations);
    else {
      checks.add('D-047', 'вид проводки не читается (sourceType other или сочетание вне таблицы I-075): проводки во входе нет', 'count', tallyEntry.unreadable);
      checks.add('13', 'проводка с counted = false: читается неактивной', 'count', tallyEntry.inactive);
      checks.add('12', 'проводка ника без владельца', 'count', tallyEntry.noOwner);
      checks.add('4', 'проводка стоит на слитом нике', 'refuse', tallyEntry.onMerged);
      checks.add('D-048', 'операции без документа, подтверждения и признака migration (полей нет): ядро их не учитывает', 'count', operations.filter((o) => o.active).length);
      checks.add('D-227', 'авансы без охвата гашения (поля нет: читается any)', 'count', operations.filter((o) => o.kind === 'advance').length);
    }
    if (exists('ads')) checks.add('D-156', 'проводка ad_expense рядом с таблицей рекламы добавки: два источника', 'refuse', tallyEntry.besideAds);
    else {
      checks.add('D-155', 'реклама без месяца', 'refuse', tallyEntry.adNoMonth);
      checks.add('D-155', 'реклама без ISRC (поля нет; расход несёт ник проводки)', 'count', ads.length);
      checks.add('D-155', 'проводка ad_expense не категории advertising', 'count', tallyEntry.adWrongCategory);
    }

    if (on('operations')) {
      // the delta table EarningsOperation (I-040, I-041, I-051): the stored kind of nine (D-173), whole signed cents,
      // the area, the recoup scope, the documents and the migration mark. The ERP reads newest first.
      const opRows = await rows<{
        id: string; label_id: string; participant_id: string; kind: string; amount_cents: string; day: string; area: string; scope: Scope | null; migration: boolean;
        document_id: string | null; payment_proof_id: string | null; deactivated: boolean; created: string;
      }>(
        `SELECT o.id, o.label_id, o.participant_id, o.kind::text AS kind, o.amount_cents::text AS amount_cents, to_char(o.occurred_on, 'YYYY-MM-DD') AS day, o.area::text AS area, o.scope,
                o.migration, o.document_id, o.payment_proof_id, o.deactivated_at IS NOT NULL AS deactivated, to_char(o.created_at, ${ISO}) AS created
           FROM earnings_operations o JOIN labels l ON l.id = o.label_id
          WHERE l."companyId" = $1 ORDER BY o.occurred_on DESC, o.created_at DESC, o.id`,
      );
      counts['earnings_operations'] = opRows.length;
      const tallyOp = { unknownKind: 0, unknownParticipant: 0, noOwner: 0, onMerged: 0, inactive: 0, documentKind: 0, scopeOnOther: 0, noScope: 0, uncounted: 0 };
      for (const o of opRows) {
        if (!isOperationKind(o.kind)) {
          tallyOp.unknownKind++;
          continue;
        }
        const who = participantById.get(o.participant_id);
        if (!who) {
          tallyOp.unknownParticipant++;
          continue;
        }
        if (who.merged_into_id) tallyOp.onMerged++;
        // the owner of an operation is the owner of its pseudonym (data rule 12, I-026), merges followed (I-118)
        const owner = ownerOfParticipant(o.participant_id);
        if (!owner) tallyOp.noOwner++;
        const kind = o.kind;
        const direction = KIND_DIRECTION[kind];
        const amountCents = wholeCents(o.amount_cents);
        // minimality runs: a field group left out reads as the default of the ERP row
        const scope = on('operation_scope') ? o.scope : null;
        const documentId = on('operation_documents') ? o.document_id : null;
        const paymentProofId = on('operation_documents') ? o.payment_proof_id : null;
        const migration = on('operation_migration') ? o.migration : false;
        const active = on('operation_deactivated') ? !o.deactivated : true;
        if (!active) tallyOp.inactive++;
        if (documentId && !(KIND_DOCUMENT_KINDS[kind] as readonly string[]).includes(documentKind.get(documentId) ?? '')) tallyOp.documentKind++;
        if ((kind === 'advance' || kind === 'deduction') && !scope) tallyOp.noScope++;
        if (kind !== 'advance' && kind !== 'deduction' && scope) tallyOp.scopeOnOther++;
        if (active && !migration && !documentId && !paymentProofId) tallyOp.uncounted++;
        operations.push({
          id: o.id, kind, direction, amountCents, ownerId: owner, artistId: o.participant_id, date: o.day,
          // no column in the delta of level 2: empty in the live data, the money of today does not read them (I-090)
          period: null, operationRef: null, deferred: false, comment: '', externalRef: null, deactivatedReason: null, labelSource: null, channel: null, allocation: null, cutId: null,
          scope, documentId, paymentProofId, migration, createdAt: o.created, active,
          // the alias of the kind before D-173 (settlements/service.ts:185–189)
          meaning: kind === 'advance' ? 'recoupable_payout' : kind === 'payout' || kind === 'deduction' || kind === 'credit' || kind === 'return' ? kind : meaningOf({ direction, amountCents, scope: scope ? JSON.stringify(scope) : null, operationRef: null }),
          labelId: o.label_id, area: on('operation_area') && o.area === 'publishing' ? 'publishing' : 'master',
        });
      }
      checks.add('D-047', 'вид операции не из девяти видов ERP', 'refuse', tallyOp.unknownKind);
      checks.add('I-118', 'операция ссылается на неизвестный ник', 'refuse', tallyOp.unknownParticipant);
      checks.add('12', 'операция ника без владельца', 'count', tallyOp.noOwner);
      checks.add('4', 'операция стоит на слитом нике (читается владелец выжившего)', 'count', tallyOp.onMerged);
      checks.add('13', 'операция отключена (deactivatedAt): читается неактивной', 'count', tallyOp.inactive);
      checks.add('14', 'вид документа-основания не подходит виду операции (ядро решит по статусу)', 'count', tallyOp.documentKind);
      checks.add('D-227', 'аванс или вычет без охвата гашения', 'count', tallyOp.noScope);
      checks.add('D-227', 'охват гашения у операции другого вида', 'count', tallyOp.scopeOnOther);
      checks.add('D-048', 'активные операции без документа, подтверждения и признака migration: ядро их не учитывает', 'count', tallyOp.uncounted);
    }
    if (on('ads')) {
      // the delta table EarningsAdExpense (I-044, D-155, D-156): an expense of an ISRC and a month
      const adRows = await rows<{ id: string; label_id: string; participant_id: string | null; isrc: string | null; month: string; amount_cents: string; recovery: string; bearer: string | null; created: string }>(
        `SELECT a.id, a.label_id, a.participant_id, a.isrc, to_char(a.month, 'YYYY-MM') AS month, a.amount_cents::text AS amount_cents, a.recovery_percent::text AS recovery,
                a.bearer_sublabel_ref AS bearer, to_char(a.created_at, ${ISO}) AS created
           FROM earnings_ad_expenses a JOIN labels l ON l.id = a.label_id WHERE l."companyId" = $1 ORDER BY a.month, a.id`,
      );
      counts['earnings_ad_expenses'] = adRows.length;
      const tallyAd = { unknownParticipant: 0, noBearer: 0, percent: 0 };
      for (const a of adRows) {
        if (a.participant_id !== null && !participantById.has(a.participant_id)) {
          tallyAd.unknownParticipant++;
          continue;
        }
        const isrc = on('ad_isrc') ? a.isrc : null;
        if (!isrc && !a.participant_id) tallyAd.noBearer++;
        const percent = new Decimal(a.recovery);
        if (percent.lt(0) || percent.gt(100)) tallyAd.percent++;
        ads.push({
          id: a.id, isrc, month: a.month, amountCents: wholeCents(a.amount_cents),
          // minimality run: without the percent a record is recovered in full, the default of the ERP (ads/service.ts)
          recoveryPercent: on('ad_recovery') ? percent.toFixed() : '100',
          // the scope of a record decides nothing about money since D-157 and has no column: every live record is `any`
          scope: 'any', artistId: a.participant_id, externalRef: null, source: '', migration: false, comment: '', createdAt: a.created, active: true, deactivatedReason: null,
          labelId: a.label_id, bearerSublabelId: on('ad_bearer') ? a.bearer : null,
        });
      }
      checks.add('I-118', 'реклама ссылается на неизвестный ник', 'refuse', tallyAd.unknownParticipant);
      checks.add('D-155', 'реклама без ISRC и без ника: расход некому нести', 'refuse', tallyAd.noBearer);
      checks.add('D-155', 'процент возмещения вне 0..100', 'refuse', tallyAd.percent);
      checks.add('D-155', 'реклама без ISRC (расход несёт ник записи)', 'count', ads.filter((a) => !a.isrc).length);
    }
    counts['operations read'] = operations.length;
    counts['ad expenses read'] = ads.length;

    // ---- the admission ----
    const payees: PayeeView[] = [];
    if (on('payees')) {
      // the delta table EarningsPayee (I-046, D-176): one row per payee of an owner, proposed or confirmed
      const payeeRows = await rows<{ id: string; performer_id: string; created: string }>(
        `SELECT y.id, y.performer_id, to_char(y.created_at, ${ISO}) AS created
           FROM earnings_payees y JOIN performers p ON p.id = y.performer_id WHERE p.company_id = $1 ORDER BY y.created_at, y.id`,
      );
      counts['earnings_payees'] = payeeRows.length;
      const activeOf = new Map<string, number>();
      for (const y of payeeRows) {
        activeOf.set(y.performer_id, (activeOf.get(y.performer_id) ?? 0) + 1);
        payees.push({
          // a row of the delta table is an active payee
          id: y.id, ownerId: y.performer_id, active: true,
          // the gate reads that an active row exists (admission.ts:85–88); the delta has no column for the rest (I-090)
          channel: 'other', payeeRef: null, status: 'confirmed', basis: '', validFrom: '', source: null, createdAt: y.created, deactivatedReason: null,
        });
      }
      checks.add('D-176', 'у владельца два действующих получателя', 'refuse', [...activeOf.values()].filter((n) => n > 1).length);
    } else {
      // level 1: an active payment method is a payee (I-046, I-076)
      const methods = await rows<{ id: string; participant_id: string; method_type: string; is_active: boolean; activated: string }>(
        `SELECT m.id, m.participant_id, m.method_type::text AS method_type, m.is_active, to_char(m.activated_at, 'YYYY-MM-DD') AS activated
           FROM participant_payment_methods m JOIN labels l ON l.id = m.label_id WHERE l."companyId" = $1 ORDER BY m.id`,
      );
      counts['participant_payment_methods'] = methods.length;
      let methodNoOwner = 0;
      const activeOf = new Map<string, number>();
      for (const m of methods) {
        const owner = ownerOfParticipant(m.participant_id);
        if (!owner) {
          methodNoOwner++;
          continue;
        }
        if (m.is_active) activeOf.set(owner, (activeOf.get(owner) ?? 0) + 1);
        payees.push({
          id: m.id, ownerId: owner, channel: CHANNEL_OF_METHOD[m.method_type] ?? 'other', payeeRef: null, status: 'confirmed', basis: '', validFrom: m.activated, source: null,
          createdAt: '', active: m.is_active, deactivatedReason: null,
        });
      }
      checks.add('D-176', 'способ оплаты ника без владельца', 'count', methodNoOwner);
      checks.add('D-176', 'у владельца несколько активных способов оплаты (строка на ник и лейбл; гейту нужен хотя бы один)', 'count', [...activeOf.values()].filter((n) => n > 1).length);
    }
    const holds: HoldView[] = [];
    if (on('holds')) {
      // the delta table EarningsHold (I-045, D-176): every row is an active hold of an owner
      const holdRows = await rows<{ id: string; label_id: string; performer_id: string; foreign_owner: boolean; blocks: boolean; created: string }>(
        `SELECT h.id, h.label_id, h.performer_id, NOT EXISTS (SELECT 1 FROM performers p WHERE p.id = h.performer_id AND p.company_id = $1) AS foreign_owner, h.blocks,
                to_char(h.created_at, ${ISO}) AS created
           FROM earnings_holds h JOIN labels l ON l.id = h.label_id WHERE l."companyId" = $1 ORDER BY h.created_at, h.id`,
      );
      counts['earnings_holds'] = holdRows.length;
      for (const h of holdRows)
        holds.push({
          id: h.id, ownerId: h.performer_id, labelId: h.label_id, status: 'active', createdAt: h.created,
          // no pseudonym on a hold in the delta of level 2 (I-090): the hold is the owner's, the shape before D-292;
          // minimality run: without `blocks` every hold blocks
          artistId: null, blocks: on('hold_blocks') ? h.blocks : true,
          // the gate reads `blocks`, the status and the pseudonym (admission.ts:60–67); the rest has no column (I-090)
          kind: 'decision', reason: '', releaseWhen: null, amountCents: null, period: null, reviewOn: null, since: '', source: null, releasedAt: null, releasedReason: null,
        });
      checks.add('D-170', 'владелец холда из чужой Company', 'refuse', holdRows.filter((h) => h.foreign_owner).length);
      checks.add('D-292', 'холды без ника (поля нет): холд закрывает выплату всего владельца', 'count', holdRows.length);
      checks.add('D-176', 'ответы «платить»: таблицы нет, во входе их нет', 'count', 0);
    } else checks.add('D-176', 'холды и ответы «платить»: таблиц нет, во входе их нет', 'count', 0);

    // ---- publishing ----
    let publishing: PublishingRows = EMPTY_PUBLISHING;
    if (on('publishing')) {
      // the delta tables of the reports (I-048, D-182): files, rights-holders, songs, accruals in whole pico-USD.
      // Only loaded files are read; the lines are grouped and ordered as the ERP reads them (pubv2/repository.ts:107–119).
      const loadedOnly = on('publishing_file_status') ? `AND f.status = 'loaded'` : '';
      const lineRows = await rows<{ label_id: string; period: string; songwriter_id: string; name: string; song_id: string; title: string; payable: string }>(
        `SELECT f.label_id, a.period, s.songwriter_id, w.name, s.id AS song_id, s.title, SUM(a.payable_pico)::text AS payable
           FROM publishing_accruals a JOIN publishing_statement_files f ON f.id = a.file_id JOIN publishing_songs s ON s.id = a.song_id
           JOIN publishing_songwriters w ON w.id = s.songwriter_id JOIN labels l ON l.id = f.label_id
          WHERE l."companyId" = $1 AND w.company_id = $1 ${loadedOnly}
          GROUP BY f.label_id, a.period, s.songwriter_id, w.name, s.id, s.title ORDER BY a.period, s.songwriter_id, s.title, s.id`,
      );
      const writers = await rows<{ id: string; name: string }>(`SELECT id, name FROM publishing_songwriters WHERE company_id = $1 ORDER BY id`);
      const fileFacts = await rows<{ superseded: string; twice: string; foreign_songs: string; bad_period: string }>(
        `SELECT (SELECT count(*) FROM publishing_statement_files f JOIN labels l ON l.id = f.label_id WHERE l."companyId" = $1 AND f.status <> 'loaded')::text AS superseded,
                (SELECT count(*) FROM (SELECT f.label_id, a.period FROM publishing_accruals a JOIN publishing_statement_files f ON f.id = a.file_id JOIN labels l ON l.id = f.label_id
                                        WHERE l."companyId" = $1 AND f.status = 'loaded' GROUP BY f.label_id, a.period HAVING count(DISTINCT f.id) > 1) x)::text AS twice,
                (SELECT count(*) FROM publishing_accruals a JOIN publishing_statement_files f ON f.id = a.file_id JOIN labels l ON l.id = f.label_id
                   JOIN publishing_songs s ON s.id = a.song_id JOIN publishing_songwriters w ON w.id = s.songwriter_id WHERE l."companyId" = $1 AND w.company_id <> $1)::text AS foreign_songs,
                (SELECT count(*) FROM publishing_accruals a JOIN publishing_statement_files f ON f.id = a.file_id JOIN labels l ON l.id = f.label_id
                  WHERE l."companyId" = $1 AND a.period !~ '^[0-9]{4}-Q[1-4]$')::text AS bad_period`,
      );
      counts['publishing lines (label, quarter, song)'] = lineRows.length;
      counts['publishing_songwriters'] = writers.length;
      checks.add('D-182', 'файлы отчётов не в статусе «загружен»: начисления не читаются', 'count', Number(fileFacts[0]?.superseded ?? 0));
      checks.add('9', 'два действующих файла на лейбл и квартал', on('publishing_file_status') ? 'refuse' : 'count', Number(fileFacts[0]?.twice ?? 0));
      checks.add('D-170', 'песня начисления принадлежит чужой Company', 'refuse', Number(fileFacts[0]?.foreign_songs ?? 0));
      checks.add('D-044', 'квартал начисления не вида YYYY-Qn', 'refuse', Number(fileFacts[0]?.bad_period ?? 0));

      // the operator's decision (I-049): rights-holder → owner (D-186)
      const writerLinks = on('publishing_songwriter_links')
        ? await rows<{ songwriter_id: string; performer_id: string; decided: string }>(
            `SELECT k.songwriter_id, k.performer_id, to_char(k.created_at, ${ISO}) AS decided FROM publishing_songwriter_links k
               JOIN publishing_songwriters w ON w.id = k.songwriter_id WHERE w.company_id = $1 ORDER BY k.songwriter_id`,
          )
        : [];
      const performerIds = new Set(performers.map((x) => x.id));
      checks.add('D-183', 'связь правообладателя ведёт к владельцу чужой Company', 'refuse', writerLinks.filter((k) => !performerIds.has(k.performer_id)).length);
      checks.add('18', 'правообладатель без связи с владельцем: деньги ждут writer_unmapped', 'count', writers.length - writerLinks.length);
      // no table of the owner of a song (D-279) and of the ISRCs of a song (D-184) in the delta of level 2 (I-090)
      checks.add('D-279', 'владелец песни и связи песни с ISRC: таблиц нет, во входе их нет', 'count', 0);

      // the author percent of an owner for a period (D-185); a cancelled term never counts (D-188)
      const termRows = on('publishing_terms')
        ? await rows<{ id: string; performer_id: string; percent: string; valid_from: string; valid_to: string | null; document_id: string | null; created: string }>(
            `SELECT t.id, t.performer_id, t.percent::text AS percent, to_char(t.valid_from, 'YYYY-MM-DD') AS valid_from, ${on('publishing_term_valid_to') ? `to_char(t.valid_to, 'YYYY-MM-DD')` : 'NULL::text'} AS valid_to,
                    t.document_id, to_char(t.created_at, ${ISO}) AS created
               FROM publishing_terms t JOIN performers p ON p.id = t.performer_id WHERE p.company_id = $1 ORDER BY t.valid_from, t.created_at, t.id`,
          )
        : [];
      // a row of the delta table is a term that counts: a cancelled term is not carried (D-188, I-090)
      const liveTerms = termRows;
      const END = '9999-12-31';
      const termsOf = new Map<string, typeof liveTerms>();
      let termOverlap = 0;
      for (const t of liveTerms) {
        const list = termsOf.get(t.performer_id) ?? [];
        if (list.some((x) => x.valid_from < (t.valid_to ?? END) && t.valid_from < (x.valid_to ?? END))) termOverlap++;
        termsOf.set(t.performer_id, [...list, t]);
      }
      // with the end of a term left out (a minimality run) the breach is the run's own: counted, not refused
      checks.add('20', 'периоды условий одного владельца пересекаются', on('publishing_term_valid_to') ? 'refuse' : 'count', termOverlap);
      checks.add('D-192', 'условия на ISRC: поля нет, во входе их нет', 'count', 0);

      // the split of a song (I-049, D-287): versions with their rows; a pseudonym is a scalar (I-118)
      const versionRows = on('song_splits')
        ? await rows<{ id: string; song_id: string; songwriter_id: string; valid_from: string; valid_to: string | null; created: string }>(
            `SELECT v.id, v.song_id, s.songwriter_id, to_char(v.valid_from, 'YYYY-MM-DD') AS valid_from, ${on('song_split_valid_to') ? `to_char(v.valid_to, 'YYYY-MM-DD')` : 'NULL::text'} AS valid_to, to_char(v.created_at, ${ISO}) AS created
               FROM publishing_song_splits v JOIN publishing_songs s ON s.id = v.song_id JOIN publishing_songwriters w ON w.id = s.songwriter_id
              WHERE w.company_id = $1 ORDER BY v.song_id, v.valid_from, v.id`,
          )
        : [];
      const versionShares = on('song_splits')
        ? await rows<{ split_id: string; participant_id: string; share: string }>(
            `SELECT r.split_id, r.participant_id, r.share::text AS share FROM publishing_song_split_rows r JOIN publishing_song_splits v ON v.id = r.split_id
               JOIN publishing_songs s ON s.id = v.song_id JOIN publishing_songwriters w ON w.id = s.songwriter_id WHERE w.company_id = $1 ORDER BY r.split_id, r.participant_id`,
          )
        : [];
      const sharesOfSong = new Map<string, { artistId: string; share: string }[]>();
      const tallySong = { unknown: 0, over: 0, overlap: 0, notFirstDay: 0 };
      const totalOf = new Map<string, bigint>();
      for (const r of versionShares) {
        if (!participantById.has(r.participant_id)) tallySong.unknown++;
        sharesOfSong.set(r.split_id, [...(sharesOfSong.get(r.split_id) ?? []), { artistId: r.participant_id, share: canonical(r.share) }]);
        totalOf.set(r.split_id, (totalOf.get(r.split_id) ?? 0n) + millionths(r.share));
      }
      tallySong.over = [...totalOf.values()].filter((n) => n > 100_000_000n).length;
      const versionsOfSong = new Map<string, typeof versionRows>();
      for (const v of versionRows) {
        if (!v.valid_from.endsWith('-01') || (v.valid_to !== null && !v.valid_to.endsWith('-01'))) tallySong.notFirstDay++;
        const list = versionsOfSong.get(v.song_id) ?? [];
        if (list.some((x) => x.valid_from < (v.valid_to ?? END) && v.valid_from < (x.valid_to ?? END))) tallySong.overlap++;
        versionsOfSong.set(v.song_id, [...list, v]);
      }
      checks.add('I-118', 'строка сплита песни ссылается на неизвестный ник', 'refuse', tallySong.unknown);
      checks.add('D-287', 'сумма долей версии сплита песни больше 100', 'refuse', tallySong.over);
      checks.add('D-287', 'версии сплита одной песни пересекаются', on('song_split_valid_to') ? 'refuse' : 'count', tallySong.overlap);
      checks.add('D-287', 'дата версии сплита песни не первое число месяца', 'count', tallySong.notFirstDay);
      counts['publishing_terms read'] = liveTerms.length;
      counts['publishing_song_splits'] = versionRows.length;

      // the fields the layout does not read (who decided, the source, a note) have no column: neutral values
      publishing = {
        songwriters: writers,
        songwriterOwners: writerLinks.map((k) => ({ songwriterId: k.songwriter_id, ownerId: k.performer_id, source: 'manual', decidedBy: '', decidedAt: k.decided, registrar: false, artistId: null })),
        songOwners: [],
        songIsrcs: [],
        ownerTerms: liveTerms.map((t) => ({
          id: t.id, ownerId: t.performer_id, percent: canonical(t.percent), validFrom: t.valid_from, validTo: t.valid_to, documentId: on('publishing_term_document') ? t.document_id : null,
          isrc: null, basis: null, decidedBy: '', createdAt: t.created, cancelledAt: null, cancelledBy: null, cancelReason: null,
        })),
        isrcTerms: [],
        songSplits: versionRows.map((v) => ({
          id: v.id, songId: v.song_id, songwriterId: v.songwriter_id, validFrom: v.valid_from, validTo: v.valid_to, source: 'manual', note: null, decidedBy: '', createdAt: v.created,
          rows: sharesOfSong.get(v.id) ?? [],
        })),
        accruals: lineRows.map((l) => ({ labelId: l.label_id, period: l.period, songwriterId: l.songwriter_id, songwriter: l.name, songId: l.song_id, title: l.title, payablePico: BigInt(l.payable) })),
      };
    } else {
      // no table of publishing reports, links, terms or song splits in the schema (I-048, I-049)
      checks.add('D-182', 'паблишинг: таблиц отчётов, связей, условий и сплитов песен нет, во входе его нет', 'count', 0);
    }

    await client.query('COMMIT');
    counts['artists'] = artists.length;
    counts['owners'] = owners.length;
    counts['documents'] = documents.length;
    counts['contracts'] = contracts.length;
    counts['known pairs'] = pairSet.size;
    counts['splits'] = splits.length;
    counts['split shares'] = splitShares.length;
    counts['files'] = files.length;
    counts['payees'] = payees.length;
    counts['holds'] = holds.length;
    const input: CoreInput = {
      files, labels, labelAliases, artists, owners, documents, contracts, knownPairs: [...pairSet.values()], splits, splitShares, participations,
      publishing, ads, operations, payees, holds, answers: [],
    };
    return { input, checks: checks.list, counts, delta };
  } catch (e) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw e;
  } finally {
    client.release();
  }
}

/** Opens the sandbox pool (local host and `zero_sandbox` only, `build.ts`), reads, closes. */
export async function readSandboxInput(companyId: string, opts: ReadOptions = {}): Promise<AdapterResult> {
  const config = sandboxConfig();
  assertSandbox(config);
  const sandbox = createPostgres(config);
  try {
    return await readSandbox(sandbox.pool, companyId, opts);
  } finally {
    await sandbox.close();
  }
}

/** The report of a read: the counters, then every check with its count. */
export function printAdapterReport(r: AdapterResult): void {
  const left = r.delta.present.filter((g) => !r.delta.read.includes(g));
  console.log(`adapter: schema delta: ${r.delta.present.length} of ${Object.keys(DELTA_GROUPS).length} groups in the database, ${r.delta.read.length} read${left.length > 0 ? `; left out: ${left.join(', ')}` : ''}`);
  console.log('adapter: rows read from zero_sandbox');
  for (const [k, n] of Object.entries(r.counts)) console.log(`  ${k.padEnd(36)} ${n}`);
  console.log('adapter: data rules checked on read (rule, outcome, rows that break it)');
  for (const c of r.checks) console.log(`  ${c.rule.padEnd(10)} ${c.outcome.padEnd(7)} ${String(c.violations).padStart(7)}  ${c.what}`);
  const refused = refusals(r.checks);
  console.log(refused.length === 0 ? 'adapter: no refusal' : `adapter: ${refused.length} refusal(s): the calculation must not start`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const argv = process.argv.slice(2);
  const i = argv.indexOf('--company');
  const company = i >= 0 ? argv[i + 1] : undefined;
  const without = new Set<DeltaGroup>();
  argv.forEach((a, k) => {
    if (a !== '--without') return;
    const g = argv[k + 1] ?? '';
    if (!isDeltaGroup(g)) throw new Error(`zero-sandbox adapter: unknown delta group "${g}"`);
    without.add(g);
  });
  const config = sandboxConfig();
  const sandbox = createPostgres(config);
  try {
    const id = company ?? (await sandbox.pool.query<{ id: string }>('SELECT id FROM companies ORDER BY id LIMIT 2')).rows.map((c) => c.id);
    if (Array.isArray(id) && id.length !== 1) throw new Error('zero-sandbox adapter: name the company with --company <id>');
    printAdapterReport(await readSandbox(sandbox.pool, Array.isArray(id) ? (id[0] as string) : id, { without }));
  } finally {
    await sandbox.close();
  }
}
