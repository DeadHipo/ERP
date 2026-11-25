/**
 * Phase 2 of the zero-erp integration (§14.3.5, I-180, I-181): the rows the MODULE `earnings` of zero-erp reads and the
 * SQL adapter of the sandbox did not need. `transfer.ts --module` runs both steps after the transfer.
 *
 *  1. `participant_labels` in `zero_sandbox` (PostgreSQL): one row per pseudonym and label that a transferred row
 *     joins — a split row, a contract, an operation, an advertising expense, a participation, a payment method, a
 *     row of a song split. The module shows a pseudonym under a label only with such a row (`zero_module.md` §3.2).
 *     Written by one INSERT … SELECT over the sandbox itself: nothing of the ERP is read.
 *
 *  2. The Believe report lines in the format of zero-erp, in the ClickHouse database `zero_sandbox`: the tables
 *     `believe_backstage` and `believe_backstage_published`, created with the DDL text of the zero-erp repository
 *     (read from its two migration scripts, never run) and filled inside ClickHouse with INSERT … SELECT from the
 *     lines of the ERP (`<CLICKHOUSE_DATABASE>.rows`, read only). A line belongs to the `ImportJob` with the id of its
 *     ERP file and to the label of that job; the jobs and their labels are read from `zero_sandbox`. The publish index
 *     gets one row per published job. This database is the only ClickHouse write of the sandbox.
 *
 * Every amount is cast to the narrower Decimal of zero-erp with `CAST`, which fails on a value that does not fit:
 * nothing is rounded. After the copy the number of lines and the exact sum of every money column are compared per file.
 */
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { clickHouseConfigFromEnv, createClickHouse } from '../../src/shared/clickhouse';
import { createPostgres } from '../../src/shared/postgres';
import { clickHouseDatabaseNames } from '../../src/connect-sources';
import { assertSandbox, sandboxConfig, SANDBOX_DATABASE } from './build';

const REPO_ROOT = resolve(import.meta.dirname, '..', '..', '..', '..');
const ZERO_SCRIPTS = join(REPO_ROOT, '..', 'zero-erp', 'apps', 'backend', 'scripts');
/** The ClickHouse database of the sandbox: the same name as the PostgreSQL one. */
export const SANDBOX_CLICKHOUSE = SANDBOX_DATABASE;
const FACTS = 'believe_backstage';
const PUBLISHED = 'believe_backstage_published';

// ───────────────────────────── 1. participant_labels ─────────────────────────────

/** Where a transferred row joins a pseudonym and a label. One SELECT of (participant_id, label_id) per line. */
export const PARTICIPANT_LABEL_SOURCES: readonly { what: string; sql: string }[] = [
  { what: 'a split row of a track of the label', sql: `SELECT sp.participant_id, t.label_id FROM split_participants sp JOIN splits s ON s.id = sp.split_id JOIN tracks t ON t.id = s.track_id WHERE sp.participant_id IS NOT NULL` },
  { what: 'the payee of a split row', sql: `SELECT sp.payee_participant_id, t.label_id FROM split_participants sp JOIN splits s ON s.id = sp.split_id JOIN tracks t ON t.id = s.track_id WHERE sp.payee_participant_id IS NOT NULL` },
  { what: 'a contract of the pseudonym with the label', sql: `SELECT participant_id, label_id FROM participant_contracts` },
  { what: 'a payment method of the pseudonym at the label', sql: `SELECT participant_id, label_id FROM participant_payment_methods` },
  { what: 'an operation on the pseudonym in the book of the label', sql: `SELECT participant_id, label_id FROM earnings_operations WHERE participant_id IS NOT NULL AND label_id IS NOT NULL` },
  { what: 'an advertising expense on the pseudonym', sql: `SELECT participant_id, label_id FROM earnings_ad_expenses WHERE participant_id IS NOT NULL AND label_id IS NOT NULL` },
  { what: 'a participation on an ISRC of a track of the label', sql: `SELECT p.participant_id, t.label_id FROM earnings_participations p JOIN tracks t ON t.isrc = p.isrc` },
  { what: 'the funding pseudonym of a participation', sql: `SELECT p.from_participant_id, t.label_id FROM earnings_participations p JOIN tracks t ON t.isrc = p.isrc WHERE p.from_participant_id IS NOT NULL` },
  {
    what: 'a row of a song split of a song in a statement of the label',
    sql: `SELECT r.participant_id, f.label_id FROM publishing_song_split_rows r JOIN publishing_song_splits v ON v.id = r.split_id
            JOIN publishing_accruals a ON a.song_id = v.song_id JOIN publishing_statement_files f ON f.id = a.file_id`,
  },
];

export interface ParticipantLabelsResult {
  rows: number;
  /** Pairs each source names (a pair may come from several). */
  bySource: { what: string; pairs: number }[];
}

/** Writes `participant_labels` of `zero_sandbox` from the rows already transferred. Idempotent: the table is emptied first. */
export async function writeParticipantLabels(): Promise<ParticipantLabelsResult> {
  const config = sandboxConfig();
  assertSandbox(config);
  const sandbox = createPostgres(config);
  try {
    const client = await sandbox.pool.connect();
    try {
      const where = await client.query<{ db: string }>('SELECT current_database() AS db');
      if (where.rows[0]?.db !== SANDBOX_DATABASE) throw new Error(`zero-sandbox: refused, connected to ${where.rows[0]?.db}`);
      await client.query('BEGIN');
      await client.query('DELETE FROM participant_labels');
      const bySource: ParticipantLabelsResult['bySource'] = [];
      for (const s of PARTICIPANT_LABEL_SOURCES) {
        const n = await client.query<{ n: string }>(`SELECT count(*)::text AS n FROM (SELECT DISTINCT * FROM (${s.sql}) x) y`);
        bySource.push({ what: s.what, pairs: Number(n.rows[0]?.n ?? 0) });
      }
      const union = PARTICIPANT_LABEL_SOURCES.map((s) => `(${s.sql})`).join(' UNION ');
      // the id is derived from the pair, so a rebuilt sandbox has the same rows
      const done = await client.query(
        `INSERT INTO participant_labels (id, participant_id, label_id, bought_off_rights, "createdAt")
         SELECT md5('participant_label:' || participant_id || ':' || label_id)::uuid::text, participant_id, label_id, false, TIMESTAMP '2026-11-24 00:00:00'
           FROM (${union}) pairs (participant_id, label_id) ORDER BY 2, 3`,
      );
      await client.query('COMMIT');
      return { rows: done.rowCount ?? 0, bySource };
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

// ───────────────────────────── 2. the Believe lines in the format of zero-erp ─────────────────────────────

/** The `CREATE TABLE` of the fact table, as zero-erp wrote it (`migrate-clickhouse-believe-v2.ts`), for the sandbox database. */
export async function zeroFactsDdl(database: string = SANDBOX_CLICKHOUSE): Promise<string> {
  const text = await readFile(join(ZERO_SCRIPTS, 'migrate-clickhouse-believe-v2.ts'), 'utf8');
  const m = /CREATE TABLE default_db\.\$\{TARGET_TABLE\}\n(\([\s\S]*?\nSETTINGS index_granularity = \d+)\n`;/.exec(text);
  if (!m?.[1]) throw new Error('module-rows: the DDL of believe_backstage was not found in migrate-clickhouse-believe-v2.ts of zero-erp');
  return `CREATE TABLE ${database}.${FACTS}\n${m[1]}`;
}
/** The `CREATE TABLE` of the publish index, as zero-erp wrote it (`migrate-clickhouse-believe-published.ts`). */
export async function zeroPublishedDdl(database: string = SANDBOX_CLICKHOUSE): Promise<string> {
  const text = await readFile(join(ZERO_SCRIPTS, 'migrate-clickhouse-believe-published.ts'), 'utf8');
  const m = /CREATE TABLE IF NOT EXISTS \$\{TABLE\}\n(\s*\([\s\S]*?\n\s*ORDER BY \([^)]*\))\n/.exec(text);
  if (!m?.[1]) throw new Error('module-rows: the DDL of believe_backstage_published was not found in migrate-clickhouse-believe-published.ts of zero-erp');
  return `CREATE TABLE ${database}.${PUBLISHED}\n${m[1]}`;
}

/** Column of zero-erp ← expression over a line of the ERP. Money is cast, never rounded: `CAST` fails on overflow. */
export const COLUMNS: readonly (readonly [zero: string, erp: string])[] = [
  ['reporting_month', 'reporting_month'],
  ['label_id', 'toUUID({labelId:String})'],
  ['import_job_id', 'file_id'],
  ['sales_month', 'sales_month'],
  ['platform', 'platform'],
  ['country_region', 'country_region'],
  ['label_name', 'label_name'],
  ['artist_name', 'artist_name'],
  ['release_title', 'release_title'],
  ['track_title', 'track_title'],
  ['upc', 'upc'],
  ['isrc', 'isrc'],
  ['release_catalog_nb', 'release_catalog_number'],
  ['streaming_subscription_type', 'streaming_subscription_type'],
  ['release_type', 'release_type'],
  ['sales_type', 'sales_type'],
  ['quantity', `accurateCast(quantity, 'Int32')`],
  ['client_payment_currency', 'client_payment_currency'],
  ['unit_price', `accurateCast(unit_price, 'Decimal(18, 12)')`],
  ['mechanical_fee', `accurateCast(mechanical_fee, 'Decimal(18, 12)')`],
  ['gross_revenue', `accurateCast(gross_revenue, 'Decimal(18, 12)')`],
  ['client_share_rate', `accurateCast(client_share_rate, 'Decimal(9, 8)')`],
  ['net_revenue', `accurateCast(net_revenue, 'Decimal(18, 12)')`],
];

export interface BelieveLinesResult {
  jobs: number;
  lines: number;
  /** Σ net of every copied line, exact text. */
  net: string;
  seconds: number;
}

/**
 * Rebuilds the two tables of the ClickHouse database `zero_sandbox` and copies the lines of every loaded, verified job
 * of `zero_sandbox` (PostgreSQL) from the ERP lines of the file with the same id. Refuses a ClickHouse that is not local.
 */
export async function fillBelieveLines(log: (line: string) => void = console.log): Promise<BelieveLinesResult> {
  const started = performance.now();
  const chConfig = clickHouseConfigFromEnv();
  const host = new URL(chConfig.url).hostname;
  if (host !== 'localhost' && host !== '127.0.0.1') throw new Error(`module-rows: refused, ClickHouse host ${host} is not local`);
  const source = clickHouseDatabaseNames().database;
  if (source === SANDBOX_CLICKHOUSE) throw new Error('module-rows: the source database is the sandbox itself');

  const config = sandboxConfig();
  assertSandbox(config);
  const sandbox = createPostgres(config);
  let jobs: { id: string; label_id: string; month: string }[];
  try {
    const where = await sandbox.pool.query<{ db: string }>('SELECT current_database() AS db');
    if (where.rows[0]?.db !== SANDBOX_DATABASE) throw new Error(`zero-sandbox: refused, connected to ${where.rows[0]?.db}`);
    jobs = (
      await sandbox.pool.query<{ id: string; label_id: string; month: string }>(
        `SELECT id, label_id, to_char(reporting_month, 'YYYY-MM-DD') AS month FROM import_jobs
          WHERE platform = 'believe' AND status = 'loaded' AND verified_at IS NOT NULL AND reporting_month IS NOT NULL ORDER BY reporting_month, id`,
      )
    ).rows;
  } finally {
    await sandbox.close();
  }

  const ch = createClickHouse(chConfig);
  try {
    await ch.command({ query: `CREATE DATABASE IF NOT EXISTS ${SANDBOX_CLICKHOUSE}` });
    await ch.command({ query: `DROP TABLE IF EXISTS ${SANDBOX_CLICKHOUSE}.${FACTS} SYNC` });
    await ch.command({ query: `DROP TABLE IF EXISTS ${SANDBOX_CLICKHOUSE}.${PUBLISHED} SYNC` });
    await ch.command({ query: await zeroFactsDdl() });
    await ch.command({ query: await zeroPublishedDdl() });

    const names = COLUMNS.map(([zero]) => zero).join(', ');
    const values = COLUMNS.map(([, erp]) => erp).join(', ');
    for (const j of jobs)
      await ch.command({
        query: `INSERT INTO ${SANDBOX_CLICKHOUSE}.${FACTS} (${names}) SELECT ${values} FROM ${source}.rows WHERE file_id = toUUID({jobId:String})`,
        query_params: { jobId: j.id, labelId: j.label_id },
        // one file is one partition of the source; the target partitions by the report month of the line
        clickhouse_settings: { max_partitions_per_insert_block: '0' },
      });
    if (jobs.length > 0)
      await ch.insert({
        table: `${SANDBOX_CLICKHOUSE}.${PUBLISHED}`,
        values: jobs.map((j) => ({ label_id: j.label_id, platform: 'believe', reporting_month: j.month, import_job_id: j.id })),
        columns: ['label_id', 'platform', 'reporting_month', 'import_job_id'],
        format: 'JSONEachRow',
      });

    // the check: per file the same number of lines and the same exact sums on both sides
    const sums = (table: string, key: string, catalog: string) => `
      SELECT toString(${key}) AS job, toString(count()) AS n, toString(sum(quantity)) AS q, toString(sum(net_revenue)) AS net, toString(sum(gross_revenue)) AS gross,
             toString(sum(unit_price)) AS price, toString(sum(mechanical_fee)) AS fee, toString(sum(client_share_rate)) AS rate,
             toString(uniqExact(isrc, upc, reporting_month, sales_month, label_name)) AS units, toString(uniqExact(${catalog})) AS catalog
        FROM ${table} WHERE ${key} IN ({ids:Array(UUID)}) GROUP BY ${key} ORDER BY job`;
    type Sum = Record<'job' | 'n' | 'q' | 'net' | 'gross' | 'price' | 'fee' | 'rate' | 'units' | 'catalog', string>;
    const ids = jobs.map((j) => j.id);
    const read = async (query: string) => (await ch.query({ query, query_params: { ids }, format: 'JSONEachRow' })).json<Sum>();
    const before = await read(sums(`${source}.rows`, 'file_id', 'release_catalog_number'));
    const after = await read(sums(`${SANDBOX_CLICKHOUSE}.${FACTS}`, 'import_job_id', 'release_catalog_nb'));
    if (JSON.stringify(before) !== JSON.stringify(after)) throw new Error('module-rows: the copied lines differ from the lines of the ERP (count or an exact sum of a file)');
    const published = await (await ch.query({ query: `SELECT toString(count()) AS n FROM ${SANDBOX_CLICKHOUSE}.${PUBLISHED} FINAL`, format: 'JSONEachRow' })).json<{ n: string }>();
    if (Number(published[0]?.n ?? -1) !== jobs.length) throw new Error(`module-rows: the publish index holds ${published[0]?.n} rows for ${jobs.length} jobs (two jobs of one label and month?)`);
    const total = await (await ch.query({ query: `SELECT toString(count()) AS n, toString(sum(net_revenue)) AS net FROM ${SANDBOX_CLICKHOUSE}.${FACTS}`, format: 'JSONEachRow' })).json<{ n: string; net: string }>();
    const result = { jobs: jobs.length, lines: Number(total[0]?.n ?? 0), net: total[0]?.net ?? '0', seconds: Math.round((performance.now() - started) / 1000) };
    log(`ClickHouse ${SANDBOX_CLICKHOUSE}: ${result.lines} lines of ${result.jobs} published jobs copied from ${source}.rows; per file the count and the exact sums are equal (${result.seconds} s)`);
    return result;
  } finally {
    await ch.close();
  }
}
