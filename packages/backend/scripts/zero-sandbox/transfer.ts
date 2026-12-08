/**
 * Stage 4.2 of the zero-erp integration (docs/идеи/интеграция_в_zero): the transfer ERP → zero_sandbox.
 *
 * Rebuilds `zero_sandbox` (build.ts), reads one organization of the ERP in one read-only snapshot and writes into the
 * sandbox everything that fits the zero-erp model AS IS (`результат/adapter_map.csv`). What does not fit, or fits with
 * a loss, is one line of `losses.csv` (outside the repository): сущность;id;поле;было;стало;причина.
 *
 *   npx tsx packages/backend/scripts/zero-sandbox/transfer.ts [--org <id>] [--ddl <ddl.sql>] [--out <dir>]
 *                                                              [--delta | --zero-migration] [--delta-sql <file>]… [--module]
 *
 * Reads: ERP PostgreSQL (SELECT only, REPEATABLE READ READ ONLY) and ERP ClickHouse (which ISRC is in which file).
 * Writes: `zero_sandbox` only. Legal names are never read: a Performer is the stub `owner:<id>`. Free text (the note
 * of a split, the comment, the outer reference and the switch-off reason of an operation or an expense) is never read
 * either: only whether it is set; the sandbox holds NULL there and the loss file a line (I-133).
 * The ids of the ERP stay the ids of the zero-erp rows wherever one ERP row becomes one zero-erp row (I-007).
 *
 * The same script is the draft of the data transfer of the plan's «far» branch: one function per entity below,
 * the mapping table first. `--delta` (step 4.4) builds the sandbox with the schema delta (`результат/schema_delta.sql`)
 * and also runs `DELTA_STEPS`, the transfer into the fields and tables of the delta (`DELTA_MAPPING`). The as-is part
 * is written the same in both modes; with the delta the loss lines it closes are left out and the file is
 * `losses_delta.csv`. `--zero-migration` (phase 2, I-160) is `--delta` with the schema built from the migration file of
 * the zero-erp repository instead of `schema_delta.sql`: the transfer and the loss file are the same.
 */
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import pg from 'pg';
import { clickHouseConfigFromEnv, createClickHouse } from '../../src/shared/clickhouse';
import { createPostgres } from '../../src/shared/postgres';
import { clickHouseDatabaseNames, connectOrg, takeOrgArgument } from '../../src/connect-sources';
import { assertSandbox, buildSandbox, DEFAULT_DELTA_SQL_PATH, sandboxConfig, SANDBOX_DATABASE, zeroMigrationPath } from './build';
import { fillBelieveLines, writeParticipantLabels } from './module-rows';

// ───────────────────────────── the mapping table ─────────────────────────────

/** ERP → zero-erp as is. `ref` names the journal entries of `результат/journal/` the rule comes from. */
const MAPPING = [
  { step: 'company', erp: 'orgs.organizations', zero: ['companies', 'users'], rule: 'organization → Company; one technical User for the NOT NULL authors', ref: 'D-170' },
  { step: 'labels', erp: 'labels.labels', zero: ['labels'], rule: 'id and name as is', ref: 'карта: labels[]' },
  { step: 'performers', erp: 'owners.owners', zero: ['performers'], rule: 'a living owner → Performer with the stub name owner:<id>; merged owners collapse', ref: 'I-026, I-027' },
  { step: 'participants', erp: 'owners.artists', zero: ['participants', 'participant_aliases', 'participant_performers'], rule: 'pseudonym → Participant + primary alias; the owner → the primary Performer link; merged → mergedIntoId', ref: 'I-026, I-027' },
  { step: 'tracks', erp: 'owners.tracks, splits.splits.isrc', zero: ['tracks'], rule: 'one Track per ISRC and per label whose files hold the ISRC', ref: 'I-028, I-073' },
  { step: 'releases', erp: 'owners.releases, owners.tracks', zero: ['releases', 'release_tracks'], rule: 'the registry row → Release; a known pair → ReleaseTrack (a stub Release when the registry has none)', ref: 'I-028' },
  { step: 'contracts', erp: 'owners.contracts, owners.contract_artists, owners.documents', zero: ['participant_contracts'], rule: 'a contract → one ParticipantContract per pseudonym and label', ref: 'I-025, I-032, I-074' },
  { step: 'splits', erp: 'splits.splits, splits.split_shares', zero: ['splits', 'split_participants'], rule: 'a version → Split per label copy; rows + the label row = 100; percent to two decimals', ref: 'I-020, I-021, I-023, I-027, I-028, I-029' },
  { step: 'operations', erp: 'settlements.operations', zero: ['financial_entries'], rule: 'kind → direction, category, sourceType; |cents| / 100', ref: 'I-041, I-075' },
  { step: 'ads', erp: 'ads.expenses', zero: ['financial_entries'], rule: 'an ad expense → an expense entry of sourceType ad_expense', ref: 'I-044, I-075' },
  { step: 'payees', erp: 'settlements.payees', zero: ['participant_payment_methods'], rule: 'a confirmed payee → a payment method per pseudonym and label; no requisites', ref: 'I-046, I-076' },
  { step: 'files', erp: 'public.source_files, labels.label_accounts', zero: ['import_jobs'], rule: 'a loaded Believe file → a loaded ImportJob with the same id', ref: 'I-030' },
  { step: 'no_home', erp: 'the tables of NO_HOME', zero: [], rule: 'no table in the schema: every row is a loss line', ref: 'карта: «нет — таблица модуля»' },
] as const;
type StepName = (typeof MAPPING)[number]['step'];

/** Inputs of the core that have no table in the zero-erp schema: one loss line per row. `key` is the row id. */
const NO_HOME = [
  { table: 'labels.label_aliases', key: `label_id || ':' || alias_norm`, ref: 'I-031' },
  { table: 'splits.participations', key: 'id', ref: 'I-024' },
  { table: 'settlements.holds', key: 'id', ref: 'I-045' },
  { table: 'settlements.payout_answers', key: 'id', ref: 'I-045' },
  { table: 'settlements.cuts', key: 'id', ref: 'карта: cuts[]' },
  { table: 'settlements.payout_snapshots', key: 'operation_id', ref: 'карта: payoutSnapshot' },
  { table: 'pubv2.files', key: 'id', ref: 'I-048' },
  { table: 'pubv2.songwriters', key: 'id', ref: 'I-048' },
  { table: 'pubv2.songs', key: 'id', ref: 'I-048' },
  { table: 'pubv2.accruals', key: 'id', ref: 'I-048' },
  { table: 'links.songwriter_owner', key: 'songwriter_id', ref: 'I-048' },
  { table: 'links.song_owner', key: 'song_id', ref: 'I-049' },
  { table: 'links.song_isrc', key: `song_id || ':' || isrc`, ref: 'I-049' },
  { table: 'links.song_splits', key: 'id', ref: 'I-049' },
  { table: 'links.song_split_rows', key: `split_id || ':' || artist_id`, ref: 'I-049' },
  { table: 'links.publishing_terms', key: 'id', ref: 'I-048' },
  // D-321: the registry of master buyouts (laid over the splits when read)
  { table: 'buyouts.deals', key: 'id', ref: 'D-321' },
  { table: 'buyouts.items', key: 'id', ref: 'D-321' },
  // D-340: the no-recoup rules of advertising
  { table: 'ads.recoup_terms', key: 'id', ref: 'D-340' },
] as const;

/** Tables outside the core (the map marks them «не нужно»): one summary loss line per table, with the row count. */
const OUTSIDE_CORE = [
  'owners.owner_aliases',
  'owners.merges',
  'owners.track_labels',
  'owners.track_meta',
  'owners.track_platforms',
  'owners.release_meta',
  'owners.release_platforms',
  'labels.sublabels',
  'links.sublabel_terms',
  'pubv2.songwriter_aliases',
  'pubv2.song_aliases',
  'audit.actions',
] as const;

/** The reasons of a loss line. The text goes to losses.csv; the counters are printed per code. */
const REASONS = {
  precision: 'не хватает точности поля zero-erp',
  no_table: 'нет таблицы в схеме zero-erp',
  no_column: 'нет поля в модели zero-erp',
  other_semantics: 'другая семантика: значение не восстановить из строки zero-erp',
  needs_participant: 'строка zero-erp требует ник (и лейбл), у записи ERP его нет',
  merged: 'слияние схлопнуто: ссылка переписана на выжившего',
  duplicated: 'одна запись ERP стала несколькими строками zero-erp',
  reference: 'справочное поле без места, расчёт его не читает',
  personal: 'персональные данные или свободный текст, где они могут быть: в песочницу идёт заглушка или пусто',
  outside_core: 'таблица вне ядра, не переносится',
} as const;
type Reason = keyof typeof REASONS;

/**
 * ERP → the schema delta (step 4.4, `результат/schema_delta.prisma`). The ids of the ERP stay the ids of the rows.
 * The two split fields and the widening are written by the `splits` step itself when the delta is on.
 */
const DELTA_MAPPING = [
  { step: 'label_aliases', erp: 'labels.label_aliases', zero: ['label_aliases'], rule: 'the normalized alias → its own label', ref: 'I-031' },
  { step: 'documents', erp: 'owners.documents, owners.contracts', zero: ['earnings_documents'], rule: 'every document with the three facts of its status; a contract names its owner', ref: 'I-025, I-032, I-051' },
  { step: 'participations', erp: 'splits.participations', zero: ['earnings_participations'], rule: 'row for row; the pseudonyms as scalars', ref: 'I-024, I-118' },
  { step: 'earnings_operations', erp: 'settlements.operations', zero: ['earnings_operations'], rule: 'the kind, the signed cents, the area, the scope, the documents, the migration mark', ref: 'I-040, I-041, I-051' },
  { step: 'ad_expenses', erp: 'ads.expenses', zero: ['earnings_ad_expenses'], rule: 'the active records with ISRC, month, percent and bearer', ref: 'I-044' },
  { step: 'earnings_payees', erp: 'settlements.payees', zero: ['earnings_payees'], rule: 'one row per active payee of an owner, proposed or confirmed; no requisites', ref: 'I-046' },
  { step: 'holds', erp: 'settlements.holds', zero: ['earnings_holds'], rule: 'the active holds: owner, book, blocks', ref: 'I-045' },
  { step: 'publishing', erp: 'pubv2.*, links.songwriter_owner, links.publishing_terms', zero: ['publishing_statement_files', 'publishing_songwriters', 'publishing_songs', 'publishing_accruals', 'publishing_songwriter_links', 'publishing_terms'], rule: 'the reports in pico-USD, the operator\'s links and the live terms; a songwriter name is the stub songwriter:<id>', ref: 'I-048, I-049' },
  { step: 'song_splits', erp: 'links.song_splits, links.song_split_rows', zero: ['publishing_song_splits', 'publishing_song_split_rows'], rule: 'version for version, row for row', ref: 'I-049' },
] as const;
type DeltaStepName = (typeof DELTA_MAPPING)[number]['step'];

/**
 * The loss lines of the as-is transfer the delta closes, per entity: the fields by name (`*` is the field of a line
 * about a whole row), or `**` for every line of the entity. With `--delta` they are left out of the loss file; what
 * stays is what the delta does not carry either.
 */
const CLOSED_BY_DELTA: Record<string, readonly string[]> = {
  split_share: ['percent', 'document_id'],
  split: ['document_id'],
  document: ['**'],
  contract: ['*', 'id', 'label_id', 'owner_id', 'artist_id'],
  operation: ['*', 'kind', 'area', 'scope', 'document_id', 'payment_proof_id', 'migration', 'deactivated_at', 'owner_id', 'amount_cents', 'artist_id'],
  ad: ['isrc', 'bearer_sublabel_id', 'recovery_percent', 'artist_id'],
  payee: ['*', 'id'],
  'labels.label_aliases': ['**'],
  'splits.participations': ['**'],
  'settlements.holds': ['**'],
  'pubv2.files': ['**'],
  'pubv2.songwriters': ['**'],
  'pubv2.songs': ['**'],
  'pubv2.accruals': ['**'],
  'links.songwriter_owner': ['**'],
  'links.song_splits': ['**'],
  'links.song_split_rows': ['**'],
  'links.publishing_terms': ['**'],
};

// ───────────────────────────── small tools ─────────────────────────────

type Row = Record<string, unknown>;
const FREE_TEXT = '<текст>';
const HIDDEN = '<скрыто>';

/** A stable uuid-shaped id for a row the ERP has no id for (a copy under a second label, a link): reruns give the same database. */
function derivedId(...parts: string[]): string {
  const h = createHash('sha256').update(`zero-sandbox|${parts.join('|')}`).digest('hex');
  const variant = ((parseInt(h.charAt(16), 16) & 3) | 8).toString(16);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-${variant}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
/** 'YYYY-MM-DD' → the UTC midnight zero-erp stores in a TIMESTAMP(3) (I-029). */
const dayToTimestamp = (d: string) => `${d}T00:00:00.000Z`;
/** Decimal text without trailing zeros: '12.500000' and '12.50' are both '12.5'. */
const trimDecimal = (text: string) => (text.includes('.') ? text.replace(/0+$/, '').replace(/\.$/, '') : text);
/** Non-negative decimal text with at most six decimals → millionths. */
function millionths(text: string): bigint {
  const [whole = '0', frac = ''] = text.split('.');
  if (frac.length > 6 && /[1-9]/.test(frac.slice(6))) throw new Error(`"${text}" has more than six decimals`);
  return BigInt(whole) * 1_000_000n + BigInt(frac.padEnd(6, '0').slice(0, 6));
}
const fromMillionths = (n: bigint) => `${n / 1_000_000n}.${(n % 1_000_000n).toString().padStart(6, '0')}`;
const fromHundredths = (n: bigint) => `${n / 100n}.${(n % 100n).toString().padStart(2, '0')}`;
const abs = (n: bigint) => (n < 0n ? -n : n);

class Losses {
  readonly lines: string[][] = [];
  private readonly reasons: Reason[] = [];
  readonly byReason = new Map<Reason, number>();
  readonly byField = new Map<string, number>();
  private count(reason: Reason, line: string[], by: number): void {
    this.byReason.set(reason, (this.byReason.get(reason) ?? 0) + by);
    const key = `${reason}\t${line[0] ?? ''}.${line[2] ?? ''}`;
    this.byField.set(key, (this.byField.get(key) ?? 0) + by);
  }
  add(entity: string, id: string, field: string, was: unknown, now: unknown, reason: Reason, ref = ''): void {
    const text = (v: unknown) => (v === null || v === undefined ? '' : typeof v === 'string' ? v : JSON.stringify(v));
    const line = [entity, id, field, text(was), text(now), ref ? `${REASONS[reason]} (${ref})` : REASONS[reason]];
    this.lines.push(line);
    this.reasons.push(reason);
    this.count(reason, line, 1);
  }
  /** Drops the lines `closed` names (entity, field) and their counters; returns how many left. */
  drop(closed: (entity: string, field: string) => boolean): number {
    const lines = this.lines.splice(0, this.lines.length);
    const reasons = this.reasons.splice(0, this.reasons.length);
    lines.forEach((line, i) => {
      const reason = reasons[i] as Reason;
      if (closed(line[0] ?? '', line[2] ?? '')) return this.count(reason, line, -1);
      this.lines.push(line);
      this.reasons.push(reason);
    });
    for (const m of [this.byReason, this.byField] as Map<string, number>[]) for (const [k, n] of m) if (n === 0) m.delete(k);
    return lines.length - this.lines.length;
  }
  csv(): string {
    const cell = (v: string) => (/[;"\n\r]/.test(v) ? `"${v.replaceAll('"', '""')}"` : v);
    const head = ['сущность', 'id', 'поле', 'было', 'стало', 'причина'];
    return [head, ...this.lines].map((l) => l.map(cell).join(';')).join('\n') + '\n';
  }
}

// ───────────────────────────── the ERP snapshot (read only) ─────────────────────────────

interface Erp {
  org: { id: string; name: string; created_at: string };
  labels: { id: string; name: string; created_at: string }[];
  owners: { id: string; kind: string; merged_into: string | null; has_ipi: boolean; created_at: string }[];
  artists: { id: string; pseudonym: string; pseudonym_norm: string; owner_id: string | null; merged_into: string | null; created_at: string }[];
  tracks: { id: string; isrc: string | null; upc: string | null; title: string; has_note: boolean; created_at: string }[];
  releases: {
    label_id: string; upc: string; release_title: string; released_at: string | null; version: string | null; artist_string: string | null;
    label_string: string | null; track_count: number | null; catalog_number: string | null; territories: number | null; stores: number | null;
    created_at: string; updated_at: string;
  }[];
  documents: { id: string; kind: string; owner_id: string | null; label_id: string | null; has_file: boolean; requires_approval: boolean; approved_at: string | null; created_at: string }[];
  contracts: { id: string; owner_id: string; document_id: string; number: string | null; payout_threshold_cents: string | null; created_at: string }[];
  contractArtists: { contract_id: string; artist_id: string }[];
  splits: { id: string; isrc: string; valid_from: string; valid_to: string | null; document_id: string | null; origin: string; has_note: boolean; created_at: string }[];
  shares: { split_id: string; artist_id: string; percent: string; percent2: string; document_id: string | null; is_mc: boolean }[];
  operations: {
    id: string; kind: string; direction: string; amount_cents: string; owner_id: string | null; artist_id: string | null; label_id: string | null;
    date: string; period: string | null; scope: string | null; document_id: string | null; payment_proof_id: string | null; operation_ref: string | null;
    deferred: boolean; migration: boolean; has_comment: boolean; has_external_ref: boolean; created_at: string; deactivated_at: string | null;
    has_deactivated_reason: boolean; label_source: string | null; channel: string | null; area: string; allocation: string | null; cut_id: string | null;
  }[];
  ads: {
    id: string; isrc: string | null; month: string; amount_cents: string; recovery_percent: string; scope: string; artist_id: string | null;
    has_external_ref: boolean; source: string | null; migration: boolean; has_comment: boolean; created_at: string; deactivated_at: string | null;
    has_deactivated_reason: boolean; label_id: string | null; bearer_sublabel_id: string | null;
  }[];
  payees: { id: string; owner_id: string; channel: string; status: string; has_basis: boolean; valid_from: string; has_source: boolean; created_at: string; deactivated_at: string | null }[];
  files: {
    id: string; account: string; reporting_month: string; file_name: string; sha256: string; status: string; line_count: string | null;
    has_totals: boolean; created_at: string; updated_at: string; label_id: string | null;
  }[];
  labelAccounts: { account: string; label_id: string }[];
  // ---- read for the schema delta (step 4.4) ----
  labelAliases: { label_id: string; alias_norm: string }[];
  participations: {
    id: string; isrc: string; artist_id: string; percent: string; base: string; funded_from: string; from_artist_id: string | null; valid_from: string;
    valid_to: string | null; document_id: string | null; created_at: string;
  }[];
  holds: { id: string; owner_id: string; artist_id: string | null; label_id: string | null; kind: string; blocks: boolean; status: string; created_at: string }[];
  pubFiles: { id: string; label_id: string; status: string; uploaded_at: string }[];
  songwriters: { id: string; created_at: string }[];
  songs: { id: string; songwriter_id: string; title: string }[];
  accruals: { id: string; file_id: string; song_id: string; period: string; payable_pico: string }[];
  songwriterOwners: { songwriter_id: string; owner_id: string; decided_at: string }[];
  terms: { id: string; owner_id: string; percent: string; valid_from: string; valid_to: string | null; document_id: string | null; isrc: string | null; created_at: string; cancelled_at: string | null }[];
  songSplits: { id: string; song_id: string; valid_from: string; valid_to: string | null; created_at: string }[];
  songSplitRows: { split_id: string; artist_id: string; share: string }[];
  noHome: Map<string, string[]>;
  outsideCore: Map<string, number>;
}

/** Every read names the organization (`org_id = $1`); the organization row itself is read by its id. */
async function readErp(pool: pg.Pool, orgId: string): Promise<Erp> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const rows = async <R extends pg.QueryResultRow>(sql: string) => (await client.query<R>(sql, [orgId])).rows;
    const org = (await rows<Erp['org']>(`SELECT id, name, created_at FROM orgs.organizations WHERE id = $1`))[0];
    if (!org) throw new Error(`Unknown organization ${orgId}`);
    const erp: Erp = {
      org,
      labels: await rows(`SELECT id, name, created_at FROM labels.labels WHERE org_id = $1 ORDER BY id`),
      // the legal name of an owner is never selected
      owners: await rows(`SELECT id, kind, merged_into, ipi IS NOT NULL AS has_ipi, created_at FROM owners.owners WHERE org_id = $1 ORDER BY id`),
      artists: await rows(`SELECT id, pseudonym, pseudonym_norm, owner_id, merged_into, created_at FROM owners.artists WHERE org_id = $1 ORDER BY id`),
      tracks: await rows(`SELECT id, isrc, upc, title, note IS NOT NULL AS has_note, created_at FROM owners.tracks WHERE org_id = $1 ORDER BY id`),
      releases: await rows(
        `SELECT label_id, upc, release_title, released_at::text AS released_at, version, artist_string, label_string, track_count, catalog_number,
                territories, stores, created_at, updated_at
           FROM owners.releases WHERE org_id = $1 ORDER BY label_id, upc`,
      ),
      // the title and the file reference of a document may hold a legal name: only the facts the status needs are read
      documents: await rows(
        `SELECT id, kind, owner_id, label_id, file_ref IS NOT NULL AND file_ref <> '' AS has_file, requires_approval, approved_at, created_at
           FROM owners.documents WHERE org_id = $1 ORDER BY id`,
      ),
      contracts: await rows(
        `SELECT id, owner_id, document_id, number, payout_threshold_cents::text AS payout_threshold_cents, created_at
           FROM owners.contracts WHERE org_id = $1 ORDER BY id`,
      ),
      contractArtists: await rows(`SELECT contract_id, artist_id FROM owners.contract_artists WHERE org_id = $1 ORDER BY contract_id, artist_id`),
      splits: await rows(`SELECT id, isrc, valid_from, valid_to, document_id, origin, (note IS NOT NULL AND note <> '') AS has_note, created_at FROM splits.splits WHERE org_id = $1 ORDER BY isrc, valid_from, id`),
      shares: await rows(
        `SELECT split_id, artist_id, percent::text AS percent, round(percent, 2)::text AS percent2, document_id, is_mc
           FROM splits.split_shares WHERE org_id = $1 ORDER BY split_id, artist_id`,
      ),
      operations: await rows(
        `SELECT id, kind, direction, amount_cents::text AS amount_cents, owner_id, artist_id, label_id, date, period, scope, document_id,
                payment_proof_id, operation_ref, deferred, migration, (comment IS NOT NULL AND comment <> '') AS has_comment,
                external_ref IS NOT NULL AS has_external_ref, created_at, deactivated_at, deactivated_reason IS NOT NULL AS has_deactivated_reason,
                label_source, channel, area, allocation, cut_id
           FROM settlements.operations WHERE org_id = $1 ORDER BY id`,
      ),
      ads: await rows(
        // D-340: a record is only a fact (amount in pico, the cents of the delta rounded half up); the percent is a rule of
        // ads.recoup_terms (NO_HOME), every record is charged in full by default
        `SELECT id, isrc, month, round(amount_pico / 10000000000.0)::bigint::text AS amount_cents, '100' AS recovery_percent, 'any' AS scope, NULL::text AS artist_id,
                false AS has_external_ref, NULL::text AS source, false AS migration, (comment IS NOT NULL AND comment <> '') AS has_comment, created_at, deactivated_at,
                deactivated_reason IS NOT NULL AS has_deactivated_reason, label_id, NULL::text AS bearer_sublabel_id
           FROM ads.expenses WHERE org_id = $1 ORDER BY id`,
      ),
      // the requisite of a payee (payee_ref) is never selected
      payees: await rows(
        `SELECT id, owner_id, channel, status, basis <> '' AS has_basis, valid_from, source IS NOT NULL AS has_source, created_at, deactivated_at
           FROM settlements.payees WHERE org_id = $1 ORDER BY id`,
      ),
      files: await rows(
        `SELECT id::text AS id, account, reporting_month, file_name, sha256, status, line_count::text AS line_count,
                net_total IS NOT NULL OR gross_total IS NOT NULL AS has_totals, created_at, updated_at, label_id
           FROM public.source_files WHERE org_id = $1 AND source = 'believe' ORDER BY id`,
      ),
      labelAccounts: await rows(`SELECT account, label_id FROM labels.label_accounts WHERE org_id = $1 ORDER BY account`),
      labelAliases: await rows(`SELECT label_id, alias_norm FROM labels.label_aliases WHERE org_id = $1 ORDER BY alias_norm`),
      participations: await rows(
        `SELECT id, isrc, artist_id, percent::text AS percent, base, funded_from, from_artist_id, valid_from, valid_to, document_id, created_at
           FROM splits.participations WHERE org_id = $1 ORDER BY id`,
      ),
      // the reason and the release condition of a hold are free text: not read
      holds: await rows(`SELECT id, owner_id, artist_id, label_id, kind, blocks, status, created_at FROM settlements.holds WHERE org_id = $1 ORDER BY id`),
      pubFiles: await rows(`SELECT id, label_id, status, uploaded_at FROM pubv2.files WHERE org_id = $1 ORDER BY id`),
      // the name of a songwriter may be a legal name: never selected
      songwriters: await rows(`SELECT id, created_at FROM pubv2.songwriters WHERE org_id = $1 ORDER BY id`),
      songs: await rows(`SELECT id, songwriter_id, title FROM pubv2.songs WHERE org_id = $1 ORDER BY id`),
      accruals: await rows(`SELECT id, file_id, song_id, period, payable_pico::text AS payable_pico FROM pubv2.accruals WHERE org_id = $1 ORDER BY id`),
      songwriterOwners: await rows(`SELECT songwriter_id, owner_id, decided_at FROM links.songwriter_owner WHERE org_id = $1 ORDER BY songwriter_id`),
      terms: await rows(
        `SELECT id, owner_id, percent::text AS percent, valid_from, valid_to, document_id, isrc, created_at, cancelled_at
           FROM links.publishing_terms WHERE org_id = $1 ORDER BY id`,
      ),
      songSplits: await rows(`SELECT id, song_id, valid_from, valid_to, created_at FROM links.song_splits WHERE org_id = $1 ORDER BY id`),
      songSplitRows: await rows(`SELECT split_id, artist_id, share::text AS share FROM links.song_split_rows WHERE org_id = $1 ORDER BY split_id, artist_id`),
      noHome: new Map(),
      outsideCore: new Map(),
    };
    for (const t of NO_HOME) {
      const ids = await rows<{ key: string }>(`SELECT (${t.key})::text AS key FROM ${t.table} WHERE org_id = $1 ORDER BY 1`);
      erp.noHome.set(t.table, ids.map((r) => r.key));
    }
    for (const t of OUTSIDE_CORE) {
      const n = await rows<{ n: string }>(`SELECT count(*)::text AS n FROM ${t} WHERE org_id = $1`);
      erp.outsideCore.set(t, Number(n[0]?.n ?? 0));
    }
    await client.query('COMMIT');
    return erp;
  } catch (e) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw e;
  } finally {
    client.release();
  }
}

/** ISRC → the ids of the loaded Believe files whose lines hold it (ERP ClickHouse, read only). */
async function readIsrcFiles(fileIds: string[]): Promise<Map<string, Set<string>>> {
  const out = new Map<string, Set<string>>();
  if (fileIds.length === 0) return out;
  const { database } = clickHouseDatabaseNames();
  const ch = createClickHouse(clickHouseConfigFromEnv());
  try {
    const result = await ch.query({
      query: `SELECT isrc AS track_isrc, toString(file_id) AS fid FROM ${database}.rows WHERE file_id IN ({ids:Array(UUID)}) AND isrc != '' GROUP BY isrc, file_id`,
      query_params: { ids: fileIds },
      format: 'JSONEachRow',
    });
    for (const r of await result.json<{ track_isrc: string; fid: string }>()) {
      const set = out.get(r.track_isrc) ?? new Set<string>();
      set.add(r.fid);
      out.set(r.track_isrc, set);
    }
    return out;
  } finally {
    await ch.close();
  }
}

// ───────────────────────────── the plan: one function per entity ─────────────────────────────

interface Context {
  /** Step 4.4: the sandbox has the schema delta, the delta fields and tables are filled. */
  delta: boolean;
  erp: Erp;
  isrcFiles: Map<string, Set<string>>;
  losses: Losses;
  /** Rows per zero-erp table, in the order of insertion. */
  out: Map<string, Row[]>;
  notes: Map<string, number>;
  companyId: string;
  userId: string;
  /** Label ids in ascending order: «the first label» of a copy rule is the first of this list (I-028 audit). */
  labelIds: string[];
  ownerWinner: Map<string, string>;
  artistWinner: Map<string, string>;
  /** The owner of a living pseudonym, merges of owners resolved. */
  artistOwner: Map<string, string>;
  ownerArtists: Map<string, string[]>;
  /** ISRC → its labels, ascending. */
  isrcLabels: Map<string, string[]>;
  trackId: Map<string, string>;
  /** Document id → label id → the id of the contract copy a split can point at. */
  contractOfDocument: Map<string, Map<string, string>>;
}

const put = (ctx: Context, table: string, row: Row) => {
  const list = ctx.out.get(table) ?? [];
  list.push(row);
  ctx.out.set(table, list);
};
const note = (ctx: Context, name: string, n = 1) => ctx.notes.set(name, (ctx.notes.get(name) ?? 0) + n);

/** Follows `merged_into` to the surviving row; a cycle is an error of the data (D-020). */
function winners(rows: { id: string; merged_into: string | null }[]): Map<string, string> {
  const into = new Map(rows.map((r) => [r.id, r.merged_into]));
  const out = new Map<string, string>();
  for (const r of rows) {
    let id = r.id;
    for (let hops = 0; into.get(id); hops++) {
      if (hops > rows.length) throw new Error(`merge cycle at ${r.id}`);
      id = into.get(id) as string;
    }
    out.set(r.id, id);
  }
  return out;
}

function company(ctx: Context): void {
  const { org } = ctx.erp;
  put(ctx, 'companies', { id: org.id, name: org.name, createdAt: org.created_at });
  // zero-erp requires an author (FK to users) on splits, entries and jobs; the ERP operator is a login text
  put(ctx, 'users', {
    id: ctx.userId, name: 'sandbox transfer', email: 'transfer@zero-sandbox.invalid', passwordHash: '!', companyId: org.id,
    isSuperAdmin: false, isActive: false, createdAt: org.created_at, updatedAt: org.created_at,
  });
}

function labels(ctx: Context): void {
  for (const l of ctx.erp.labels)
    put(ctx, 'labels', { id: l.id, name: l.name, companyId: ctx.companyId, createdAt: l.created_at, updatedAt: l.created_at });
}

function performers(ctx: Context): void {
  for (const o of ctx.erp.owners) {
    const winner = ctx.ownerWinner.get(o.id) as string;
    if (winner !== o.id) {
      ctx.losses.add('owner', o.id, 'id', o.id, winner, 'merged', 'I-027');
      continue;
    }
    put(ctx, 'performers', { id: o.id, first_name: `owner:${o.id}`, last_name: '', company_id: ctx.companyId, createdAt: o.created_at, updatedAt: o.created_at });
    ctx.losses.add('owner', o.id, 'name', HIDDEN, `owner:${o.id}`, 'personal', 'D-090');
    if (o.has_ipi) ctx.losses.add('owner', o.id, 'ipi', HIDDEN, '', 'personal', 'D-090');
    // the kind is read back as «has pseudonyms and all of them are of type label» (I-026 with the audit's correction)
    const readBack = (ctx.ownerArtists.get(o.id) ?? []).length > 0 && o.kind === 'label' ? 'label' : 'person';
    if (readBack !== o.kind) ctx.losses.add('owner', o.id, 'kind', o.kind, readBack, 'other_semantics', 'I-026');
  }
}

function participants(ctx: Context): void {
  const { erp } = ctx;
  const ownerKind = new Map(erp.owners.map((o) => [o.id, o.kind]));
  const living = (a: { id: string }) => ctx.artistWinner.get(a.id) === a.id;
  // a self-reference: the surviving rows go first
  for (const a of [...erp.artists].sort((x, y) => Number(living(y)) - Number(living(x)) || byText(x.id, y.id))) {
    const winner = ctx.artistWinner.get(a.id) as string;
    const owner = ctx.artistOwner.get(winner);
    put(ctx, 'participants', {
      id: a.id, type: owner && ownerKind.get(owner) === 'label' ? 'label' : 'artist', company_id: ctx.companyId,
      merged_into_id: winner === a.id ? null : winner, createdAt: a.created_at, updatedAt: a.created_at,
    });
  }
  // aliases: the pseudonym of a living row is its primary alias; the pseudonym of a merged row moves to the survivor
  // (zero-erp rewrites participant_aliases on a merge). Equal normalized names are told apart by homonym_key.
  const taken = new Map<string, string>(); // normalized name → the participant that holds it with homonym_key ''
  const held = new Set<string>(); // participant | normalized name
  for (const a of [...erp.artists].sort((x, y) => Number(living(y)) - Number(living(x)) || byText(x.id, y.id))) {
    const winner = ctx.artistWinner.get(a.id) as string;
    if (held.has(`${winner}|${a.pseudonym_norm}`)) continue; // the survivor already carries this name
    held.add(`${winner}|${a.pseudonym_norm}`);
    const first = !taken.has(a.pseudonym_norm);
    if (first) taken.set(a.pseudonym_norm, winner);
    else note(ctx, 'participant_aliases with a homonym_key');
    put(ctx, 'participant_aliases', {
      id: derivedId('alias', a.id), participant_id: winner, company_id: ctx.companyId, name: a.pseudonym, normalized_name: a.pseudonym_norm,
      homonym_key: first ? '' : a.id, is_primary: winner === a.id, createdAt: a.created_at, updatedAt: a.created_at,
    });
  }
  for (const a of erp.artists) {
    const winner = ctx.artistWinner.get(a.id) as string;
    if (winner === a.id) {
      const owner = ctx.artistOwner.get(a.id);
      if (owner) put(ctx, 'participant_performers', { id: derivedId('participant_performer', a.id), participant_id: a.id, performer_id: owner, is_primary: true, createdAt: a.created_at });
      continue;
    }
    ctx.losses.add('artist', a.id, 'id', a.id, winner, 'merged', 'I-027');
    const own = a.owner_id ? ctx.ownerWinner.get(a.owner_id) : undefined;
    if (own && own !== ctx.artistOwner.get(winner)) ctx.losses.add('artist', a.id, 'owner_id', own, ctx.artistOwner.get(winner) ?? '', 'merged', 'I-027');
  }
}

function tracks(ctx: Context): void {
  const { erp } = ctx;
  const first = new Map<string, Erp['tracks'][number]>(); // the pair with the smallest id gives the title
  const titles = new Map<string, Set<string>>();
  for (const t of erp.tracks) {
    if (!t.isrc) {
      ctx.losses.add('track', t.id, '*', 'пара без ISRC', '', 'other_semantics', 'I-028');
      continue;
    }
    if (!first.has(t.isrc)) first.set(t.isrc, t);
    titles.set(t.isrc, (titles.get(t.isrc) ?? new Set()).add(t.title));
    if (t.has_note) ctx.losses.add('track', t.id, 'note', FREE_TEXT, '', 'reference');
  }
  const isrcs = new Set<string>([...first.keys(), ...erp.splits.map((s) => s.isrc)]);
  const fileLabel = new Map(erp.files.filter((f) => f.status === 'loaded' && f.label_id).map((f) => [f.id, f.label_id as string]));
  const fallback = ctx.labelIds[0];
  if (!fallback) throw new Error('The organization has no label');
  for (const isrc of [...isrcs].sort(byText)) {
    const fromFiles = new Set<string>();
    for (const f of ctx.isrcFiles.get(isrc) ?? []) {
      const label = fileLabel.get(f);
      if (label) fromFiles.add(label);
    }
    const labelsOfIsrc = fromFiles.size > 0 ? [...fromFiles].sort(byText) : [fallback];
    if (fromFiles.size === 0) note(ctx, 'ISRC in no loaded file (track under the first label)');
    if (labelsOfIsrc.length > 1) {
      note(ctx, 'ISRC under several labels');
      ctx.losses.add('track', isrc, 'label', 'ISRC организации', `${labelsOfIsrc.length} Track`, 'duplicated', 'I-028');
    }
    ctx.isrcLabels.set(isrc, labelsOfIsrc);
    const pair = first.get(isrc);
    if (!pair) note(ctx, 'ISRC with a split and no pair (title = ISRC)');
    if ((titles.get(isrc)?.size ?? 0) > 1) ctx.losses.add('track', isrc, 'title', `${titles.get(isrc)?.size} названий`, 'название первой пары', 'reference');
    const created = pair?.created_at ?? erp.org.created_at;
    for (const label of labelsOfIsrc) {
      const id = derivedId('track', label, isrc);
      ctx.trackId.set(`${label}|${isrc}`, id);
      put(ctx, 'tracks', { id, title: pair?.title ?? isrc, isrc, label_id: label, createdAt: created, updatedAt: created });
    }
  }
}

function releases(ctx: Context): void {
  const { erp } = ctx;
  const releaseId = new Map<string, string>();
  const REFERENCE = ['version', 'artist_string', 'label_string', 'track_count', 'catalog_number', 'territories', 'stores'] as const;
  for (const r of erp.releases) {
    const id = derivedId('release', r.label_id, r.upc);
    releaseId.set(`${r.label_id}|${r.upc}`, id);
    put(ctx, 'releases', {
      id, title: r.release_title, upc: r.upc, product_type: 'unknown', label_id: r.label_id,
      release_date: r.released_at ? r.released_at.replace(' ', 'T') : null, createdAt: r.created_at, updatedAt: r.updated_at,
    });
    for (const f of REFERENCE) {
      const v = r[f];
      if (v !== null) ctx.losses.add('release', `${r.label_id}:${r.upc}`, f, typeof v === 'string' ? FREE_TEXT : v, '', 'reference');
    }
  }
  // a known pair (ISRC + UPC) is a ReleaseTrack: the track of the label is in the release of the same label (I-028)
  const numbers = new Map<string, number>();
  for (const t of [...erp.tracks].sort((a, b) => byText(a.isrc ?? '', b.isrc ?? '') || byText(a.id, b.id))) {
    if (!t.isrc) continue;
    if (!t.upc) {
      ctx.losses.add('track', t.id, 'upc', 'пара без UPC', '', 'other_semantics', 'I-028');
      continue;
    }
    const labelsOfIsrc = ctx.isrcLabels.get(t.isrc) ?? [];
    for (const [i, label] of labelsOfIsrc.entries()) {
      const key = `${label}|${t.upc}`;
      let release = releaseId.get(key);
      if (!release) {
        release = derivedId('release', label, t.upc);
        releaseId.set(key, release);
        note(ctx, 'stub releases (pair without a registry row)');
        put(ctx, 'releases', { id: release, title: `upc:${t.upc}`, upc: t.upc, product_type: 'unknown', label_id: label, createdAt: t.created_at, updatedAt: t.created_at });
      }
      const n = (numbers.get(release) ?? 0) + 1;
      numbers.set(release, n);
      put(ctx, 'release_tracks', {
        id: i === 0 ? t.id : derivedId('release_track', t.id, label), release_id: release,
        track_id: ctx.trackId.get(`${label}|${t.isrc}`), track_number: n, createdAt: t.created_at,
      });
    }
  }
}

/** The status of a document by the rule of the ERP (owners/service.ts documentStatus). */
const documentStatus = (d: { has_file: boolean; requires_approval: boolean; approved_at: string | null }) =>
  !d.has_file ? 'not_attached' : d.requires_approval && !d.approved_at ? 'not_approved' : 'approved';

function contracts(ctx: Context): void {
  const { erp } = ctx;
  const documents = new Map(erp.documents.map((d) => [d.id, d]));
  const artistsOf = new Map<string, Set<string>>();
  for (const ca of erp.contractArtists) {
    const winner = ctx.artistWinner.get(ca.artist_id) ?? ca.artist_id;
    if (winner !== ca.artist_id) ctx.losses.add('contract', ca.contract_id, 'artist_id', ca.artist_id, winner, 'merged', 'I-027');
    artistsOf.set(ca.contract_id, (artistsOf.get(ca.contract_id) ?? new Set()).add(winner));
  }
  const withContract = new Set<string>();
  for (const c of erp.contracts) {
    const d = documents.get(c.document_id);
    if (!d) throw new Error(`contract ${c.id}: document ${c.document_id} is missing`);
    withContract.add(d.id);
    const owner = ctx.ownerWinner.get(c.owner_id) ?? c.owner_id;
    const status = documentStatus(d);
    const nicks = [...(artistsOf.get(c.id) ?? [])].sort(byText);
    if (nicks.length === 0) {
      ctx.losses.add('contract', c.id, '*', `kind=${d.kind} status=${status} без ников`, '', 'needs_participant', 'I-032');
      continue;
    }
    const labelsOfContract = d.label_id ? [d.label_id] : ctx.labelIds;
    const copies = nicks.length * labelsOfContract.length;
    if (copies > 1) ctx.losses.add('contract', c.id, 'id', '1 договор владельца', `${copies} ParticipantContract`, 'duplicated', 'I-032');
    if (!d.label_id) ctx.losses.add('contract', c.id, 'label_id', 'любой лейбл', `${labelsOfContract.length} лейбл(ов)`, 'other_semantics', 'I-032');
    if (c.payout_threshold_cents !== null) ctx.losses.add('contract', c.id, 'payout_threshold_cents', c.payout_threshold_cents, '', 'no_column', 'I-047');
    if (nicks.some((n) => ctx.artistOwner.get(n) !== owner)) ctx.losses.add('contract', c.id, 'owner_id', owner, 'владелец ника', 'other_semantics', 'I-026');
    for (const [ni, nick] of nicks.entries())
      for (const [li, label] of labelsOfContract.entries()) {
        const id = ni === 0 && li === 0 ? c.id : derivedId('contract', c.id, nick, label);
        if (ni === 0) {
          const perLabel = ctx.contractOfDocument.get(d.id) ?? new Map<string, string>();
          if (!perLabel.has(label)) perLabel.set(label, id);
          ctx.contractOfDocument.set(d.id, perLabel);
        }
        put(ctx, 'participant_contracts', {
          id, participant_id: nick, label_id: label, pandadoc_status: status === 'approved' ? 'completed' : 'draft',
          contract_status: status === 'approved' ? 'completed' : status === 'not_approved' ? 'signature_pending' : 'draft',
          signed_at: d.approved_at, kind: d.kind, agreement_number: c.number, createdAt: c.created_at, updatedAt: c.created_at,
        });
      }
  }
  // every other document (appendix, assumption, buyout, bases and proofs of operations…) is not a contract of a participant
  for (const d of erp.documents)
    if (!withContract.has(d.id)) ctx.losses.add('document', d.id, '*', `kind=${d.kind} status=${documentStatus(d)}`, '', 'no_table', 'I-025');
}

function splits(ctx: Context): void {
  const { erp } = ctx;
  const sharesOf = new Map<string, Erp['shares']>();
  for (const s of erp.shares) sharesOf.set(s.split_id, [...(sharesOf.get(s.split_id) ?? []), s]);
  const versions = new Map<string, Erp['splits']>(); // by ISRC, in the order of valid_from (the read order)
  for (const s of erp.splits) versions.set(s.isrc, [...(versions.get(s.isrc) ?? []), s]);

  for (const [isrc, list] of versions) {
    const labelsOfIsrc = ctx.isrcLabels.get(isrc) ?? [];
    if (labelsOfIsrc.length > 1) ctx.losses.add('split_history', isrc, 'label', 'ISRC организации', `${labelsOfIsrc.length} копии истории`, 'duplicated', 'I-028');
    for (const [n, s] of list.entries()) {
      const rows = sharesOf.get(s.id) ?? [];
      // row level facts are written once per version, not per label copy
      let sum = 0n;
      const seen = new Set<string>();
      const zeroRows = rows.map((r) => {
        const participant = ctx.artistWinner.get(r.artist_id) ?? r.artist_id;
        const rowId = `${s.id}:${r.artist_id}`;
        if (participant !== r.artist_id) ctx.losses.add('split_share', rowId, 'artist_id', r.artist_id, participant, 'merged', 'I-027');
        if (seen.has(participant)) ctx.losses.add('split_share', rowId, 'artist_id', 'один ник — одна строка', 'ник дважды в версии', 'merged', 'I-027');
        seen.add(participant);
        if (trimDecimal(r.percent2) !== trimDecimal(r.percent)) ctx.losses.add('split_share', rowId, 'percent', r.percent, r.percent2, 'precision', 'I-020');
        if (r.document_id) ctx.losses.add('split_share', rowId, 'document_id', r.document_id, '', 'no_column', 'I-025');
        // the delta widens the percent to six decimals (I-020): the stored value is the ERP's own
        const percent = ctx.delta ? r.percent : r.percent2;
        sum += millionths(percent);
        return { artistId: r.artist_id, participant, role: r.is_mc ? 'mc' : 'artist', percent, documentId: r.document_id };
      });
      const rest = 100_000_000n - sum;
      if (rest < 0n) ctx.losses.add('split', s.id, 'ourShare', 'Σ строк ≤ 100', `Σ = ${fromMillionths(sum)}`, 'precision', 'I-021');
      ctx.losses.add('split', s.id, 'origin', s.origin, 'user', 'reference');
      // free text is not copied into the sandbox (I-133): the calculation and the adapter do not read it
      if (s.has_note) ctx.losses.add('split', s.id, 'note', FREE_TEXT, '', 'personal', 'I-133');
      for (const [li, label] of labelsOfIsrc.entries()) {
        const id = li === 0 ? s.id : derivedId('split', s.id, label);
        const contract = s.document_id ? ctx.contractOfDocument.get(s.document_id)?.get(label) : undefined;
        if (s.document_id && !contract && li === 0) ctx.losses.add('split', s.id, 'document_id', s.document_id, '', 'no_column', 'I-025');
        if (contract && li === 0) note(ctx, 'splits with source_contract_id');
        put(ctx, 'splits', {
          id, track_id: ctx.trackId.get(`${label}|${isrc}`), version: n + 1, status: n === list.length - 1 ? 'current' : 'superseded',
          authority: 'manual', origin: 'user', effective_from: dayToTimestamp(s.valid_from), effective_to: s.valid_to ? dayToTimestamp(s.valid_to) : null,
          created_by_id: ctx.userId, note: null, source_contract_id: contract ?? null, createdAt: s.created_at, updated_at: s.created_at,
          // the delta field Split.documentId (I-025): the document of the version, whatever its kind
          ...(ctx.delta ? { document_id: s.document_id } : {}),
        });
        for (const r of zeroRows)
          put(ctx, 'split_participants', {
            id: derivedId('split_row', id, r.artistId), split_id: id, participant_id: r.participant, role: r.role,
            share_percent: r.percent, is_label_share: false, createdAt: s.created_at,
            // the delta field SplitParticipant.documentId (I-025): the row's own document
            ...(ctx.delta ? { document_id: r.documentId } : {}),
          });
        // the label row makes the sum 100 (I-021); a version without rows is «100 % label» (I-022)
        if (rest > 0n)
          put(ctx, 'split_participants', {
            id: derivedId('split_label_row', id), split_id: id, participant_id: null, role: 'label',
            share_percent: fromMillionths(rest), is_label_share: true, createdAt: s.created_at,
            ...(ctx.delta ? { document_id: null } : {}),
          });
      }
    }
  }
}

/** kind → the side of the participant, the category and the source of a FinancialEntry (I-041, I-075). */
const ENTRY_OF_KIND: Record<string, { direction: 'income' | 'expense' | 'signed'; category: 'royalties' | 'advance' | 'other'; source: string; recoupable: boolean } | null> = {
  payout: { direction: 'expense', category: 'royalties', source: 'payout', recoupable: false },
  advance: { direction: 'expense', category: 'advance', source: 'advance', recoupable: true },
  deduction: { direction: 'expense', category: 'other', source: 'other', recoupable: true },
  buyout: { direction: 'expense', category: 'other', source: 'other', recoupable: false },
  writeoff: { direction: 'expense', category: 'other', source: 'other', recoupable: false },
  credit: { direction: 'income', category: 'other', source: 'other', recoupable: false },
  return: { direction: 'income', category: 'other', source: 'other', recoupable: false },
  adjustment: { direction: 'signed', category: 'other', source: 'adjustment', recoupable: false },
  forgiveness: null, // moves no money: an entry would be a debt of the participant
};
/** The kinds another kind maps to the same (direction, category, source): the kind cannot be read back. */
const AMBIGUOUS_KINDS = new Set(['deduction', 'buyout', 'writeoff', 'credit', 'return']);
const KIND_SIGN: Record<string, '+' | '-' | '±'> = { payout: '+', advance: '+', buyout: '+', deduction: '+', forgiveness: '+', writeoff: '+', credit: '-', return: '-', adjustment: '±' };

function operations(ctx: Context): void {
  for (const o of ctx.erp.operations) {
    const map = ENTRY_OF_KIND[o.kind];
    const lose = (field: string, was: unknown, now: unknown, reason: Reason, ref: string) => ctx.losses.add('operation', o.id, field, was, now, reason, ref);
    if (map === undefined) throw new Error(`operation ${o.id}: unknown kind ${o.kind}`);
    if (map === null) {
      lose('*', `kind=${o.kind}`, '', 'other_semantics', 'I-041');
      continue;
    }
    if (!o.artist_id || !o.label_id) {
      lose('*', `kind=${o.kind} без ${o.artist_id ? 'лейбла' : 'ника'}`, '', 'needs_participant', 'I-040');
      continue;
    }
    const participant = ctx.artistWinner.get(o.artist_id) ?? o.artist_id;
    const cents = BigInt(o.amount_cents);
    const sign = KIND_SIGN[o.kind];
    if ((sign === '+' && cents <= 0n) || (sign === '-' && cents >= 0n)) lose('amount_cents', o.amount_cents, fromHundredths(abs(cents)), 'other_semantics', 'I-041');
    const payoutOfPublishing = o.kind === 'payout' && o.area === 'publishing';
    put(ctx, 'financial_entries', {
      id: o.id, label_id: o.label_id, participant_id: participant,
      direction: map.direction === 'signed' ? (cents < 0n ? 'income' : 'expense') : map.direction,
      category: payoutOfPublishing ? 'publishing' : map.category, amount: fromHundredths(abs(cents)),
      period_month: o.period ? `${o.period}-01` : null, occurred_on: o.date, recoupable: map.recoupable, counted: o.deactivated_at === null,
      source_type: map.source, source_id: null, comment: null, created_by_id: ctx.userId, created_at: o.created_at, updated_at: o.created_at,
    });
    // free text is not copied into the sandbox (I-133): the calculation does not read the comment or the outer reference
    if (o.has_comment) lose('comment', FREE_TEXT, '', 'personal', 'I-133');
    if (o.has_external_ref) lose('external_ref', FREE_TEXT, '', 'personal', 'I-133');
    if (participant !== o.artist_id) lose('artist_id', o.artist_id, participant, 'merged', 'I-027');
    if (AMBIGUOUS_KINDS.has(o.kind)) lose('kind', o.kind, `${map.direction}/${map.category}/${map.source}`, 'other_semantics', 'I-040');
    if (o.kind !== 'payout' && o.area !== 'master') lose('area', o.area, '', 'no_column', 'карта: operations[].area');
    const owner = o.owner_id ? (ctx.ownerWinner.get(o.owner_id) ?? o.owner_id) : null;
    if (owner !== (ctx.artistOwner.get(participant) ?? null)) lose('owner_id', owner, ctx.artistOwner.get(participant) ?? '', 'no_column', 'I-026');
    if (o.scope !== null) lose('scope', o.scope, '', 'no_column', 'I-043');
    if (o.document_id) lose('document_id', o.document_id, '', 'no_column', 'I-051');
    if (o.payment_proof_id) lose('payment_proof_id', o.payment_proof_id, '', 'no_column', 'I-051');
    if (o.operation_ref) lose('operation_ref', o.operation_ref, '', 'no_column', 'карта: operations[].operationRef');
    if (o.deferred) lose('deferred', true, '', 'no_column', 'карта: operations[].deferred');
    if (o.migration) lose('migration', true, '', 'no_column', 'I-042');
    if (o.allocation !== null) lose('allocation', o.allocation, '', 'no_column', 'I-040');
    if (o.cut_id) lose('cut_id', o.cut_id, '', 'no_column', 'карта: operations[].cutId');
    if (o.deactivated_at) lose('deactivated_at', o.deactivated_at, 'counted=false', 'other_semantics', 'карта: operations[].active');
    if (o.has_deactivated_reason) lose('deactivated_reason', FREE_TEXT, '', 'no_column', 'карта: operations[].active');
    if (o.label_source) lose('label_source', o.label_source, '', 'reference', '');
    if (o.channel) lose('channel', o.channel, '', 'reference', '');
  }
}

function ads(ctx: Context): void {
  for (const a of ctx.erp.ads) {
    const lose = (field: string, was: unknown, now: unknown, reason: Reason, ref: string) => ctx.losses.add('ad', a.id, field, was, now, reason, ref);
    if (!a.artist_id || !a.label_id) {
      lose('*', `без ${a.artist_id ? 'лейбла' : 'ника'}`, '', 'needs_participant', 'I-044');
      continue;
    }
    const participant = ctx.artistWinner.get(a.artist_id) ?? a.artist_id;
    const cents = BigInt(a.amount_cents);
    // `recoupable` is a boolean: it carries 100 and 0 only
    const whole = trimDecimal(a.recovery_percent) === '100';
    const none = trimDecimal(a.recovery_percent) === '0';
    put(ctx, 'financial_entries', {
      id: a.id, label_id: a.label_id, participant_id: participant, direction: cents < 0n ? 'income' : 'expense', category: 'advertising',
      amount: fromHundredths(abs(cents)), period_month: a.month, occurred_on: a.month, recoupable: !none, counted: a.deactivated_at === null,
      source_type: 'ad_expense', source_id: null, comment: null, created_by_id: ctx.userId, created_at: a.created_at, updated_at: a.created_at,
    });
    if (a.has_comment) lose('comment', FREE_TEXT, '', 'personal', 'I-133');
    if (a.has_external_ref) lose('external_ref', FREE_TEXT, '', 'personal', 'I-133');
    if (participant !== a.artist_id) lose('artist_id', a.artist_id, participant, 'merged', 'I-027');
    if (!whole && !none) lose('recovery_percent', a.recovery_percent, 'recoupable=true', 'precision', 'I-044');
    if (a.isrc) lose('isrc', a.isrc, '', 'no_column', 'I-044');
    if (a.scope !== 'any') lose('scope', a.scope, '', 'no_column', 'I-044');
    if (a.bearer_sublabel_id) lose('bearer_sublabel_id', a.bearer_sublabel_id, '', 'no_column', 'I-044');
    if (a.migration) lose('migration', true, '', 'reference', '');
    if (a.source) lose('source', a.source, '', 'reference', '');
    if (a.has_deactivated_reason) lose('deactivated_reason', FREE_TEXT, '', 'no_column', 'I-044');
  }
}

const METHOD_OF_CHANNEL: Record<string, string | undefined> = { tipalti: 'tipalti', easystaff: 'easystuff' };

function payees(ctx: Context): void {
  for (const p of ctx.erp.payees) {
    const lose = (field: string, was: unknown, now: unknown, reason: Reason) => ctx.losses.add('payee', p.id, field, was, now, reason, 'I-046');
    const owner = ctx.ownerWinner.get(p.owner_id) ?? p.owner_id;
    const method = METHOD_OF_CHANNEL[p.channel];
    // a proposed payee is not a payment method: zero-erp has no such status, an active row would read as confirmed
    if (p.status !== 'confirmed') {
      lose('*', `status=${p.status} channel=${p.channel} ${p.deactivated_at ? 'неактивен' : 'активен'}`, '', 'other_semantics');
      continue;
    }
    if (!method) {
      lose('*', `channel=${p.channel}`, '', 'other_semantics');
      continue;
    }
    const nicks = ctx.ownerArtists.get(owner) ?? [];
    if (nicks.length === 0) {
      lose('*', 'владелец без ников', '', 'needs_participant');
      continue;
    }
    const copies = nicks.length * ctx.labelIds.length;
    if (copies > 1) lose('id', '1 получатель владельца', `${copies} ParticipantPaymentMethod`, 'duplicated');
    if (p.has_basis) lose('basis', FREE_TEXT, '', 'reference');
    if (p.has_source) lose('source', FREE_TEXT, '', 'reference');
    for (const [ni, nick] of nicks.entries())
      for (const [li, label] of ctx.labelIds.entries())
        put(ctx, 'participant_payment_methods', {
          id: ni === 0 && li === 0 ? p.id : derivedId('payment_method', p.id, nick, label), participant_id: nick, label_id: label, method_type: method,
          is_active: p.deactivated_at === null, is_primary: true, activated_at: dayToTimestamp(p.valid_from), deactivated_at: p.deactivated_at,
          createdAt: p.created_at, updatedAt: p.created_at,
        });
  }
}

function files(ctx: Context): void {
  for (const f of ctx.erp.files) {
    const lose = (field: string, was: unknown, now: unknown, reason: Reason) => ctx.losses.add('source_file', f.id, field, was, now, reason, 'I-030');
    if (f.status !== 'loaded' || !f.label_id) {
      lose('*', `status=${f.status}${f.label_id ? '' : ' без лейбла'}`, '', 'other_semantics');
      continue;
    }
    put(ctx, 'import_jobs', {
      id: f.id, label_id: f.label_id, platform: 'believe', destination_table: 'believe_backstage', file_key: `erp/${f.id}`, file_name: f.file_name,
      file_size: 0, file_hash: f.sha256, part_count: 1, status: 'loaded', rows_loaded: f.line_count ?? '0', source_rows: f.line_count ?? '0',
      parsed_rows: f.line_count ?? '0', reporting_month: f.reporting_month, verified_at: f.updated_at, uploaded_by_id: ctx.userId, loaded_at: f.updated_at,
      createdAt: f.created_at, updatedAt: f.updated_at,
    });
    // the account is read back from the file name <reportId>_<account>_<from>_<to>.csv (I-030)
    if (f.file_name.split('_')[1] !== f.account) lose('account', f.account, 'имя файла не по шаблону', 'other_semantics');
    if (f.has_totals) lose('net_total, gross_total', 'итоги файла', '', 'reference');
  }
  // BelieveAccount of zero-erp is a Backstage login with a password, not the client number of a file
  for (const a of ctx.erp.labelAccounts) ctx.losses.add('label_account', a.account, '*', `label=${a.label_id}`, 'из имени файла ImportJob', 'no_table', 'I-030');
}

function noHome(ctx: Context): void {
  for (const t of NO_HOME) for (const id of ctx.erp.noHome.get(t.table) ?? []) ctx.losses.add(t.table, id, '*', 'строка', '', 'no_table', t.ref);
  for (const t of OUTSIDE_CORE) {
    const n = ctx.erp.outsideCore.get(t) ?? 0;
    if (n > 0) ctx.losses.add(t, '*', '*', `${n} строк`, '', 'outside_core', 'карта: «не нужно»');
  }
}

// ───────────────────────────── the schema delta (step 4.4): one function per group of tables ─────────────────────────────

/** A timestamp of the ERP for a NOT NULL `created_at` / `updated_at` of a delta row that has none of its own. */
const stamp = (ctx: Context, at: string | null | undefined) => at ?? ctx.erp.org.created_at;

function deltaLabelAliases(ctx: Context): void {
  for (const a of ctx.erp.labelAliases)
    put(ctx, 'label_aliases', {
      id: derivedId('label_alias', a.label_id, a.alias_norm), company_id: ctx.companyId, label_id: a.label_id, alias_norm: a.alias_norm,
      created_at: ctx.erp.org.created_at, updated_at: ctx.erp.org.created_at,
    });
}

function deltaDocuments(ctx: Context): void {
  const { erp } = ctx;
  // a contract of the ERP belongs to an owner: its document names that owner (I-032 with the audit's correction)
  const ownerOf = new Map<string, string>();
  for (const c of erp.contracts) {
    const owner = ctx.ownerWinner.get(c.owner_id) ?? c.owner_id;
    if (ownerOf.has(c.document_id) && ownerOf.get(c.document_id) !== owner) throw new Error(`document ${c.document_id} is the contract of two owners`);
    ownerOf.set(c.document_id, owner);
    if (c.payout_threshold_cents !== null) ctx.losses.add('contract', c.id, 'payout_threshold_cents', c.payout_threshold_cents, '', 'no_column', 'I-047');
  }
  for (const d of erp.documents) {
    // the delta of level 2 has no label on a document (I-090): every contract of the live data is valid under any label
    if (d.label_id) ctx.losses.add('earnings_document', d.id, 'label_id', d.label_id, 'любой лейбл', 'no_column', 'I-090, D-169');
    put(ctx, 'earnings_documents', {
      id: d.id, company_id: ctx.companyId, kind: d.kind, has_file: d.has_file, requires_approval: d.requires_approval,
      approved_at: d.approved_at, performer_id: ownerOf.get(d.id) ?? null, created_at: d.created_at, updated_at: d.created_at,
    });
  }
}

function deltaParticipations(ctx: Context): void {
  for (const p of ctx.erp.participations)
    put(ctx, 'earnings_participations', {
      id: p.id, company_id: ctx.companyId, isrc: p.isrc, participant_id: p.artist_id, percent: p.percent, base: p.base, funded_from: p.funded_from,
      from_participant_id: p.from_artist_id, valid_from: p.valid_from, valid_to: p.valid_to, document_id: p.document_id, created_at: p.created_at, updated_at: p.created_at,
    });
}

function deltaOperations(ctx: Context): void {
  for (const o of ctx.erp.operations) {
    const lose = (field: string, was: unknown, reason: Reason, ref: string) => ctx.losses.add('earnings_operation', o.id, field, was, '', reason, ref);
    // the delta table names a book and a pseudonym (the owner is read through the pseudonym, I-026)
    if (!o.artist_id || !o.label_id) {
      lose('*', `kind=${o.kind} без ${o.artist_id ? 'лейбла' : 'ника'}`, 'needs_participant', 'I-040');
      continue;
    }
    put(ctx, 'earnings_operations', {
      id: o.id, label_id: o.label_id, participant_id: o.artist_id, kind: o.kind, amount_cents: o.amount_cents, occurred_on: o.date, area: o.area,
      scope: o.scope === null ? null : (JSON.parse(o.scope) as unknown), migration: o.migration, document_id: o.document_id, payment_proof_id: o.payment_proof_id,
      deactivated_at: o.deactivated_at, created_at: o.created_at, updated_at: o.created_at,
    });
    // fields the money reads and the level 2 delta has no column for: every one is empty in the live data, a line here is a finding
    if (o.operation_ref) lose('operation_ref', o.operation_ref, 'no_column', 'карта: operations[].operationRef');
    if (o.deferred) lose('deferred', true, 'no_column', 'карта: operations[].deferred');
    if (o.allocation !== null) lose('allocation', o.allocation, 'no_column', 'I-040');
    if (o.cut_id) lose('cut_id', o.cut_id, 'no_column', 'карта: operations[].cutId');
    const owner = o.owner_id ? (ctx.ownerWinner.get(o.owner_id) ?? o.owner_id) : null;
    const read = ctx.artistOwner.get(ctx.artistWinner.get(o.artist_id) ?? o.artist_id) ?? null;
    if (owner !== read) lose('owner_id', owner, 'other_semantics', 'I-026');
    // reference fields the money does not read
    if (o.period) lose('period', o.period, 'reference', '');
    if (o.has_external_ref) lose('external_ref', FREE_TEXT, 'reference', '');
    if (o.has_comment) lose('comment', FREE_TEXT, 'reference', '');
    if (o.has_deactivated_reason) lose('deactivated_reason', FREE_TEXT, 'reference', '');
    if (o.label_source) lose('label_source', o.label_source, 'reference', '');
    if (o.channel) lose('channel', o.channel, 'reference', '');
  }
}

function deltaAdExpenses(ctx: Context): void {
  for (const a of ctx.erp.ads) {
    const lose = (field: string, was: unknown, reason: Reason) => ctx.losses.add('earnings_ad_expense', a.id, field, was, '', reason, 'I-044');
    if (!a.label_id) {
      lose('*', 'без лейбла', 'needs_participant');
      continue;
    }
    // the calculation reads the active records only (calculation.ts:183); the delta table has no switch
    if (a.deactivated_at) {
      lose('*', 'отключённая запись', 'no_column');
      continue;
    }
    if (a.scope !== 'any') lose('scope', a.scope, 'no_column');
    // reference fields the money does not read
    if (a.has_external_ref) lose('external_ref', FREE_TEXT, 'reference');
    if (a.has_comment) lose('comment', FREE_TEXT, 'reference');
    if (a.migration) lose('migration', true, 'reference');
    if (a.source) lose('source', a.source, 'reference');
    put(ctx, 'earnings_ad_expenses', {
      id: a.id, label_id: a.label_id, participant_id: a.artist_id, isrc: a.isrc, month: a.month, amount_cents: a.amount_cents, recovery_percent: a.recovery_percent,
      bearer_sublabel_ref: a.bearer_sublabel_id, created_at: a.created_at, updated_at: a.created_at,
    });
  }
}

function deltaPayees(ctx: Context): void {
  for (const p of ctx.erp.payees) {
    // reference fields the gate does not read; the requisite is never read
    ctx.losses.add('earnings_payee', p.id, 'status', p.status, '', 'reference', 'I-046');
    ctx.losses.add('earnings_payee', p.id, 'channel', p.channel, '', 'reference', 'I-046');
    // a row of the delta table is an active payee (I-090): a switched-off one never counts (admission.ts:85) and is not carried
    if (p.deactivated_at) {
      ctx.losses.add('earnings_payee', p.id, '*', 'отключённый получатель', '', 'no_column', 'I-090');
      continue;
    }
    put(ctx, 'earnings_payees', { id: p.id, performer_id: ctx.ownerWinner.get(p.owner_id) ?? p.owner_id, created_at: p.created_at, updated_at: p.created_at });
  }
}

function deltaHolds(ctx: Context): void {
  for (const h of ctx.erp.holds) {
    const lose = (was: string, reason: Reason) => ctx.losses.add('earnings_hold', h.id, '*', was, '', reason, 'I-045');
    // the gate reads the active holds only (admission.ts:83); the delta table keeps no released hold
    if (h.status !== 'active') {
      lose(`status=${h.status}`, 'no_column');
      continue;
    }
    if (!h.label_id) {
      lose('холд без лейбла', 'needs_participant');
      continue;
    }
    // a reference field the gate does not read (admission.ts:60–67)
    ctx.losses.add('earnings_hold', h.id, 'kind', h.kind, '', 'reference', 'I-045');
    // the pseudonym of a hold (D-292) has no column in the delta of level 2 (I-090): the hold reads as the owner's
    if (h.artist_id) ctx.losses.add('earnings_hold', h.id, 'artist_id', h.artist_id, 'весь владелец', 'no_column', 'I-090, D-292');
    put(ctx, 'earnings_holds', {
      id: h.id, label_id: h.label_id, performer_id: ctx.ownerWinner.get(h.owner_id) ?? h.owner_id, blocks: h.blocks, created_at: h.created_at, updated_at: h.created_at,
    });
  }
}

function deltaPublishing(ctx: Context): void {
  const { erp } = ctx;
  const owner = (id: string) => ctx.ownerWinner.get(id) ?? id;
  for (const f of erp.pubFiles) put(ctx, 'publishing_statement_files', { id: f.id, label_id: f.label_id, status: f.status, created_at: f.uploaded_at, updated_at: f.uploaded_at });
  const writerAt = new Map(erp.songwriters.map((w) => [w.id, w.created_at]));
  // the name of a rights-holder may be a legal name: the sandbox holds a stub (D-090)
  for (const w of erp.songwriters) put(ctx, 'publishing_songwriters', { id: w.id, company_id: ctx.companyId, name: `songwriter:${w.id}`, created_at: w.created_at, updated_at: w.created_at });
  for (const s of erp.songs) {
    const at = stamp(ctx, writerAt.get(s.songwriter_id));
    put(ctx, 'publishing_songs', { id: s.id, songwriter_id: s.songwriter_id, title: s.title, created_at: at, updated_at: at });
  }
  const fileAt = new Map(erp.pubFiles.map((f) => [f.id, f.uploaded_at]));
  for (const a of erp.accruals) {
    const at = stamp(ctx, fileAt.get(a.file_id));
    put(ctx, 'publishing_accruals', { id: a.id, file_id: a.file_id, song_id: a.song_id, period: a.period, payable_pico: a.payable_pico, created_at: at, updated_at: at });
  }
  for (const l of erp.songwriterOwners)
    put(ctx, 'publishing_songwriter_links', { id: derivedId('songwriter_link', l.songwriter_id), songwriter_id: l.songwriter_id, performer_id: owner(l.owner_id), created_at: l.decided_at, updated_at: l.decided_at });
  // the owner of a song (D-279) and the ISRCs of a song (D-184) have no table in the delta of level 2 (I-090):
  // their rows stay loss lines of `links.song_owner` and `links.song_isrc`
  for (const t of erp.terms) {
    // a term of one track (D-192) has no column in the level 2 delta: none in the live data
    if (t.isrc !== null) {
      ctx.losses.add('publishing_term', t.id, 'isrc', t.isrc, '', 'no_column', 'I-049, D-192');
      continue;
    }
    // a row of the delta table is a term that counts: a cancelled one never does (D-188) and is not carried (I-090)
    if (t.cancelled_at) {
      ctx.losses.add('publishing_term', t.id, '*', 'отменённое условие', '', 'no_column', 'I-090, D-188');
      continue;
    }
    put(ctx, 'publishing_terms', {
      id: t.id, performer_id: owner(t.owner_id), percent: t.percent, valid_from: t.valid_from, valid_to: t.valid_to, document_id: t.document_id,
      created_at: t.created_at, updated_at: t.created_at,
    });
  }
}

function deltaSongSplits(ctx: Context): void {
  const at = new Map(ctx.erp.songSplits.map((v) => [v.id, v.created_at]));
  for (const v of ctx.erp.songSplits)
    put(ctx, 'publishing_song_splits', { id: v.id, song_id: v.song_id, valid_from: v.valid_from, valid_to: v.valid_to, created_at: v.created_at, updated_at: v.created_at });
  for (const r of ctx.erp.songSplitRows) {
    const created = stamp(ctx, at.get(r.split_id));
    put(ctx, 'publishing_song_split_rows', { id: derivedId('song_split_row', r.split_id, r.artist_id), split_id: r.split_id, participant_id: r.artist_id, share: r.share, created_at: created, updated_at: created });
  }
}

const DELTA_STEPS: Record<DeltaStepName, (ctx: Context) => void> = {
  label_aliases: deltaLabelAliases, documents: deltaDocuments, participations: deltaParticipations, earnings_operations: deltaOperations, ad_expenses: deltaAdExpenses,
  earnings_payees: deltaPayees, holds: deltaHolds, publishing: deltaPublishing, song_splits: deltaSongSplits,
};

const STEPS: Record<StepName, (ctx: Context) => void> = { company, labels, performers, participants, tracks, releases, contracts, splits, operations, ads, payees, files, no_home: noHome };

/** The tables in an order the foreign keys accept. */
const INSERT_ORDER = [
  'companies', 'performers', 'labels', 'users', 'participants', 'participant_aliases', 'participant_performers', 'tracks', 'releases', 'release_tracks',
  'participant_contracts',
  // the delta registry of documents goes before the rows that point at it (Split.documentId, SplitParticipant.documentId)
  'label_aliases', 'earnings_documents',
  'splits', 'split_participants', 'financial_entries', 'participant_payment_methods', 'import_jobs',
  'earnings_participations', 'earnings_operations', 'earnings_ad_expenses', 'earnings_payees', 'earnings_holds',
  'publishing_statement_files', 'publishing_songwriters', 'publishing_songs', 'publishing_accruals', 'publishing_songwriter_links', 'publishing_terms',
  'publishing_song_splits', 'publishing_song_split_rows',
];

function plan(erp: Erp, isrcFiles: Map<string, Set<string>>, delta: boolean): Context {
  const ownerWinner = winners(erp.owners);
  const artistWinner = winners(erp.artists);
  const artistOwner = new Map<string, string>();
  const ownerArtists = new Map<string, string[]>();
  for (const a of erp.artists) {
    if (artistWinner.get(a.id) !== a.id || !a.owner_id) continue;
    const owner = ownerWinner.get(a.owner_id) ?? a.owner_id;
    artistOwner.set(a.id, owner);
    ownerArtists.set(owner, [...(ownerArtists.get(owner) ?? []), a.id]);
  }
  const ctx: Context = {
    delta, erp, isrcFiles, losses: new Losses(), out: new Map(), notes: new Map(), companyId: erp.org.id, userId: derivedId('user', 'transfer', erp.org.id),
    labelIds: erp.labels.map((l) => l.id).sort(byText), ownerWinner, artistWinner, artistOwner, ownerArtists, isrcLabels: new Map(), trackId: new Map(),
    contractOfDocument: new Map(),
  };
  // with the delta the operations and the advertising live in their own tables: nothing is projected into
  // FinancialEntry (I-116), an entry beside the delta table would be a second source (D-156, I-042)
  for (const m of MAPPING) if (!(delta && (m.step === 'operations' || m.step === 'ads'))) STEPS[m.step](ctx);
  if (delta) {
    // the lines the delta closes leave the loss file; the delta steps run after, so what they add stays
    note(ctx, 'loss lines closed by the delta', ctx.losses.drop((entity, field) => CLOSED_BY_DELTA[entity]?.some((f) => f === '**' || f === field) ?? false));
    for (const m of DELTA_MAPPING) DELTA_STEPS[m.step](ctx);
  }
  for (const table of ctx.out.keys()) if (!INSERT_ORDER.includes(table)) throw new Error(`table ${table} has no place in INSERT_ORDER`);
  return ctx;
}

// ───────────────────────────── writing the sandbox ─────────────────────────────

async function insert(client: pg.PoolClient, table: string, rows: Row[]): Promise<void> {
  const first = rows[0];
  if (!first) return;
  const columns = Object.keys(first).map((c) => `"${c}"`).join(', ');
  const CHUNK = 5000;
  for (let i = 0; i < rows.length; i += CHUNK)
    await client.query(`INSERT INTO "${table}" (${columns}) SELECT ${columns} FROM json_populate_recordset(NULL::"${table}", $1::json)`, [
      JSON.stringify(rows.slice(i, i + CHUNK)),
    ]);
}

async function write(ctx: Context): Promise<Map<string, number>> {
  const config = sandboxConfig();
  assertSandbox(config);
  const sandbox = createPostgres(config);
  try {
    const client = await sandbox.pool.connect();
    try {
      const where = await client.query<{ db: string }>('SELECT current_database() AS db');
      if (where.rows[0]?.db !== SANDBOX_DATABASE) throw new Error(`zero-sandbox: refused, connected to ${where.rows[0]?.db}`);
      await client.query('BEGIN');
      for (const table of INSERT_ORDER) await insert(client, table, ctx.out.get(table) ?? []);
      await client.query('COMMIT');
      // the counters come from the database, not from the plan
      const counts = new Map<string, number>();
      const tables = await client.query<{ t: string }>(`SELECT table_name AS t FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY 1`);
      for (const { t } of tables.rows) {
        const n = await client.query<{ n: string }>(`SELECT count(*)::text AS n FROM "${t}"`);
        const count = Number(n.rows[0]?.n ?? 0);
        if (count > 0) counts.set(t, count);
      }
      return counts;
    } catch (e) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw e;
    } finally {
      client.release();
    }
  } finally {
    await sandbox.close();
  }
}

// ───────────────────────────── the command line ─────────────────────────────

function takeFlag(argv: string[], name: string): boolean {
  const i = argv.indexOf(name);
  if (i < 0) return false;
  argv.splice(i, 1);
  return true;
}
function takeValues(argv: string[], name: string): string[] {
  const out: string[] = [];
  for (let i = argv.indexOf(name); i >= 0; i = argv.indexOf(name)) {
    const v = argv.splice(i, 2)[1];
    if (!v) throw new Error(`${name} needs a value`);
    out.push(v);
  }
  return out;
}

const REPO_ROOT = resolve(import.meta.dirname, '..', '..', '..', '..');
const org = takeOrgArgument();
const argv = process.argv.slice(2);
const zeroMigration = takeFlag(argv, '--zero-migration');
const delta = takeFlag(argv, '--delta') || zeroMigration;
const withModule = takeFlag(argv, '--module');
if (withModule && !delta) throw new Error('--module needs the schema delta: add --delta or --zero-migration');
const deltaPaths = takeValues(argv, '--delta-sql');
const ddlPath = takeValues(argv, '--ddl')[0];
const outDir = resolve(takeValues(argv, '--out')[0] ?? join(REPO_ROOT, 'data', 'mvp-load', 'integration-zero', '2026-11-24'));
if (argv.length > 0) throw new Error(`Unknown arguments: ${argv.join(' ')}`);

const started = performance.now();
// --delta: the schema delta of the result folder first (--zero-migration: the migration file of zero-erp in its
// place), then any extra file of --delta-sql
const deltaSql = zeroMigration ? await zeroMigrationPath() : DEFAULT_DELTA_SQL_PATH;
const built = await buildSandbox({ ...(ddlPath ? { ddlPath } : {}), deltaPaths: [...(delta ? [deltaSql] : []), ...deltaPaths] });
console.log(`${SANDBOX_DATABASE} rebuilt: ${built.tables} tables, ddl sha256 ${built.ddlSha256}`);
for (const f of built.deltaFiles) console.log(`  on top of the DDL: ${f}`);

const stack = await connectOrg({ dataDir: join(REPO_ROOT, 'data'), ...(org ? { org } : {}) });
let ctx: Context;
try {
  const erp = await readErp(stack.pool, stack.orgId);
  const isrcFiles = await readIsrcFiles(erp.files.filter((f) => f.status === 'loaded').map((f) => f.id));
  ctx = plan(erp, isrcFiles, delta);
} finally {
  await stack.close();
}
const counts = await write(ctx);
// phase 2: the rows of the module of zero-erp, written from the sandbox itself and from the ERP lines inside ClickHouse
const moduleRows = withModule ? { links: await writeParticipantLabels(), lines: await fillBelieveLines(() => undefined) } : undefined;
if (moduleRows) counts.set('participant_labels', moduleRows.links.rows);

await mkdir(outDir, { recursive: true });
const lossesPath = join(outDir, delta ? 'losses_delta.csv' : 'losses.csv');
await writeFile(lossesPath, ctx.losses.csv());

const pad = (s: string, n: number) => s.padEnd(n);
console.log('\nrows per table of zero_sandbox');
for (const [t, n] of counts) console.log(`  ${pad(t, 32)} ${n}`);
console.log('\nnotes of the transfer');
for (const [k, n] of [...ctx.notes].sort(([a], [b]) => byText(a, b))) console.log(`  ${pad(k, 58)} ${n}`);
if (moduleRows) {
  console.log('\nrows of the module earnings (--module)');
  console.log(`  ${pad('participant_labels', 58)} ${moduleRows.links.rows}`);
  for (const x of moduleRows.links.bySource) console.log(`    ${pad(x.what, 56)} ${x.pairs}`);
  console.log(`  ${pad('ClickHouse zero_sandbox.believe_backstage: lines', 58)} ${moduleRows.lines.lines}`);
  console.log(`  ${pad('ClickHouse zero_sandbox.believe_backstage_published', 58)} ${moduleRows.lines.jobs}`);
}
const total = ctx.losses.lines.length;
const share = (n: number) => (total === 0 ? '0.0' : ((n * 100) / total).toFixed(1));
console.log(`\nloss lines per reason (${total} in ${lossesPath})`);
for (const [r, n] of [...ctx.losses.byReason].sort(([, a], [, b]) => b - a)) console.log(`  ${pad(r, 20)} ${String(n).padStart(7)}  ${share(n).padStart(5)} %  ${REASONS[r]}`);
console.log('\nloss lines per reason and field');
for (const [k, n] of [...ctx.losses.byField].sort(([a], [b]) => byText(a, b))) {
  const [r = '', f = ''] = k.split('\t');
  console.log(`  ${pad(r, 20)} ${pad(f, 44)} ${n}`);
}
console.log(`\ndone in ${((performance.now() - started) / 1000).toFixed(1)} s`);
