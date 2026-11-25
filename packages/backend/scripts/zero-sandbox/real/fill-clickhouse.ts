/**
 * Option «Г», stage 3: the Believe report lines for the reader of the zero-erp branch, on this machine.
 *
 * The ClickHouse of zero-erp is not part of the production dump. Its two tables (`believe_backstage`,
 * `believe_backstage_published`) are created in the LOCAL ClickHouse database named like the working copy
 * (`parity_work_*`) with the DDL text of the zero-erp repository, and filled inside ClickHouse by INSERT … SELECT from
 * the lines of the ERP (`<CLICKHOUSE_DATABASE>.rows`, read only). They are the same report files (`real_money.md`).
 *
 * A file of the ERP is an import job of the working copy when the label (by name, normalised), the reporting month
 * and the number of lines agree; exactly one job per file, or the script refuses. A line gets the id of that job and
 * the id of its label in zero-erp. The publish index gets one row per loaded and verified Believe job of the working
 * copy, with or without lines here: a job whose lines the ERP never loaded stays published and empty.
 *
 * Money is cast with `accurateCast`, which fails on a value that does not fit: nothing is rounded. After the copy the
 * number of lines and the exact sums of every file are compared on both sides.
 *
 * Writes: ONLY the ClickHouse database `parity_work_*` of the local server (guards of `work-copy.ts`), and one JSON
 * file in `--out` (outside the repository): which job each file became. Reads: the ERP database and the working copy,
 * both in read-only sessions on 127.0.0.1:5432; the ERP lines in ClickHouse.
 *
 *   npx tsx packages/backend/scripts/zero-sandbox/real/fill-clickhouse.ts [--work parity_work_2026_11_25] [--out <dir>] [--org <id>]
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { clickHouseConfigFromEnv, createClickHouse } from '../../../src/shared/clickhouse';
import { createPostgres, postgresConfigFromEnv } from '../../../src/shared/postgres';
import { clickHouseDatabaseNames } from '../../../src/connect-sources';
import { normalizeLabelString } from '../../../src/modules/labels';
import { COLUMNS, zeroFactsDdl, zeroPublishedDdl } from '../module-rows';
import { assertWorkClickHouse, assertWorkCopy, DEFAULT_WORK_DATABASE } from './work-copy';

const REPO_ROOT = resolve(import.meta.dirname, '..', '..', '..', '..', '..');
const FACTS = 'believe_backstage';
const PUBLISHED = 'believe_backstage_published';

function takeValue(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(name);
  if (i < 0) return undefined;
  const v = argv.splice(i, 2)[1];
  if (!v) throw new Error(`${name} needs a value`);
  return v;
}

try {
  process.loadEnvFile(join(REPO_ROOT, '.env')); // does not override variables already set
} catch {
  // no .env: the variables may come from the environment
}
const argv = process.argv.slice(2);
const work = takeValue(argv, '--work') ?? DEFAULT_WORK_DATABASE;
const outDir = resolve(takeValue(argv, '--out') ?? join(REPO_ROOT, 'data', 'mvp-load', 'integration-zero', '2026-11-25-g', 'stage3'));
const org = takeValue(argv, '--org') ?? process.env.ERP_ORG ?? process.env.ERP_DEFAULT_ORG;
if (argv.length > 0) throw new Error(`Unknown arguments: ${argv.join(' ')}`);
if (!org) throw new Error('fill-clickhouse: no organization (--org, ERP_ORG or ERP_DEFAULT_ORG)');

const started = performance.now();
const READ_ONLY = { options: '-c default_transaction_read_only=on', max: 2 };
const erpConfig = { ...postgresConfigFromEnv(), ...READ_ONLY };
const workConfig = { ...postgresConfigFromEnv(), database: work, ...READ_ONLY };
assertWorkCopy(workConfig);
if (!['127.0.0.1', 'localhost'].includes(erpConfig.host) || erpConfig.port !== 5432) throw new Error('fill-clickhouse: refused, the ERP database is not on 127.0.0.1:5432');
const chConfig = clickHouseConfigFromEnv();
assertWorkClickHouse({ url: chConfig.url, database: work });
const source = clickHouseDatabaseNames().database;
if (source === work) throw new Error('fill-clickhouse: the source database is the target itself');

interface ErpFile { id: string; labelId: string; label: string; month: string; rows: string }
interface Job { id: string; labelId: string; label: string; month: string; rows: string; verified: boolean }

// ───────── the files of the ERP and the jobs of the working copy ─────────
const erp = createPostgres(erpConfig);
let files: ErpFile[];
try {
  files = (
    await erp.pool.query<{ id: string; label_id: string; name: string; month: string; rows: string }>(
      `SELECT f.id, f.label_id, l.name, f.reporting_month AS month, f.line_count::text AS rows
         FROM public.source_files f JOIN labels.labels l ON l.id = f.label_id AND l.org_id = $1
        WHERE f.org_id = $1 AND f.source = 'believe' AND f.status = 'loaded' ORDER BY f.reporting_month, f.id`,
      [org],
    )
  ).rows.map((r) => ({ id: r.id, labelId: r.label_id, label: normalizeLabelString(r.name), month: r.month.slice(0, 7), rows: r.rows }));
} finally {
  await erp.close();
}
const copy = createPostgres(workConfig);
let jobs: Job[];
try {
  const where = await copy.pool.query<{ db: string; ro: string }>("SELECT current_database() AS db, current_setting('default_transaction_read_only') AS ro");
  if (where.rows[0]?.db !== work || where.rows[0]?.ro !== 'on') throw new Error('fill-clickhouse: refused, the session of the working copy is not the read-only one asked for');
  jobs = (
    await copy.pool.query<{ id: string; label_id: string; name: string; month: string; rows: string; verified: boolean }>(
      `SELECT j.id, j.label_id, l.name, to_char(j.reporting_month, 'YYYY-MM') AS month, j.rows_loaded::text AS rows, j.verified_at IS NOT NULL AS verified
         FROM import_jobs j JOIN labels l ON l.id = j.label_id
        WHERE j.platform = 'believe' AND j.status = 'loaded' AND j.reporting_month IS NOT NULL ORDER BY j.reporting_month, j.id`,
    )
  ).rows.map((r) => ({ id: r.id, labelId: r.label_id, label: normalizeLabelString(r.name), month: r.month, rows: r.rows, verified: r.verified }));
} finally {
  await copy.close();
}

const published = jobs.filter((j) => j.verified);
const jobsByKey = new Map<string, Job[]>();
for (const j of published) jobsByKey.set(`${j.label}|${j.month}|${j.rows}`, [...(jobsByKey.get(`${j.label}|${j.month}|${j.rows}`) ?? []), j]);
const matches: { file: ErpFile; job: Job }[] = [];
const unmatched: ErpFile[] = [];
for (const f of files) {
  const found = jobsByKey.get(`${f.label}|${f.month}|${f.rows}`) ?? [];
  if (found.length === 1) matches.push({ file: f, job: found[0] as Job });
  else unmatched.push(f);
}
const taken = new Set(matches.map((m) => m.job.id));
console.log(`files loaded in the ERP: ${files.length}; loaded Believe jobs of ${work}: ${jobs.length}, verified ${published.length}`);
console.log(`matched by label + reporting month + number of lines: ${matches.length}; files of the ERP without exactly one job: ${unmatched.length}; published jobs without a file of the ERP: ${published.filter((j) => !taken.has(j.id)).length}`);
if (unmatched.length > 0 || taken.size !== matches.length) throw new Error('fill-clickhouse: a file of the ERP is not exactly one import job of the working copy: the line sets differ');

// ───────── the copy inside ClickHouse ─────────
const ch = createClickHouse(chConfig);
try {
  await ch.command({ query: `CREATE DATABASE IF NOT EXISTS ${work}` });
  await ch.command({ query: `DROP TABLE IF EXISTS ${work}.${FACTS} SYNC` });
  await ch.command({ query: `DROP TABLE IF EXISTS ${work}.${PUBLISHED} SYNC` });
  await ch.command({ query: await zeroFactsDdl(work) });
  await ch.command({ query: await zeroPublishedDdl(work) });

  const columns = COLUMNS.map(([zero, erpColumn]) => [zero, zero === 'import_job_id' ? 'toUUID({jobId:String})' : erpColumn] as const);
  const names = columns.map(([zero]) => zero).join(', ');
  const values = columns.map(([, expression]) => expression).join(', ');
  for (const m of matches)
    await ch.command({
      query: `INSERT INTO ${work}.${FACTS} (${names}) SELECT ${values} FROM ${source}.rows WHERE file_id = toUUID({fileId:String})`,
      query_params: { fileId: m.file.id, jobId: m.job.id, labelId: m.job.labelId },
      // one file is one partition of the source; the target partitions by the report month of the line
      clickhouse_settings: { max_partitions_per_insert_block: '0' },
    });
  await ch.insert({
    table: `${work}.${PUBLISHED}`,
    values: published.map((j) => ({ label_id: j.labelId, platform: 'believe', reporting_month: `${j.month}-01`, import_job_id: j.id })),
    columns: ['label_id', 'platform', 'reporting_month', 'import_job_id'],
    format: 'JSONEachRow',
  });

  // the check: per file the same number of lines and the same exact sums on both sides
  type Sum = Record<'id' | 'n' | 'q' | 'net' | 'gross' | 'price' | 'fee' | 'rate' | 'units' | 'labels', string>;
  const sums = (table: string, key: string, labelCount: string) => `
    SELECT toString(${key}) AS id, toString(count()) AS n, toString(sum(quantity)) AS q, toString(sum(net_revenue)) AS net, toString(sum(gross_revenue)) AS gross,
           toString(sum(unit_price)) AS price, toString(sum(mechanical_fee)) AS fee, toString(sum(client_share_rate)) AS rate,
           toString(uniqExact(isrc, upc, reporting_month, sales_month, label_name)) AS units, ${labelCount} AS labels
      FROM ${table} WHERE ${key} IN ({ids:Array(UUID)}) GROUP BY ${key}`;
  const read = async (query: string, ids: string[]) => (await ch.query({ query, query_params: { ids }, format: 'JSONEachRow' })).json<Sum>();
  const before = new Map((await read(sums(`${source}.rows`, 'file_id', `'1'`), matches.map((m) => m.file.id))).map((r) => [r.id, r]));
  const after = new Map((await read(sums(`${work}.${FACTS}`, 'import_job_id', 'toString(uniqExact(label_id))'), matches.map((m) => m.job.id))).map((r) => [r.id, r]));
  let differing = 0;
  for (const m of matches) {
    const a = before.get(m.file.id);
    const b = after.get(m.job.id);
    if (!a || !b || JSON.stringify({ ...a, id: '' }) !== JSON.stringify({ ...b, id: '' }) || a.n !== m.job.rows) differing++;
  }
  if (differing > 0) throw new Error(`fill-clickhouse: ${differing} files differ after the copy (number of lines, an exact sum, or two labels under one job)`);
  const index = await (await ch.query({ query: `SELECT toString(count()) AS n FROM ${work}.${PUBLISHED} FINAL`, format: 'JSONEachRow' })).json<{ n: string }>();
  if (Number(index[0]?.n ?? -1) !== published.length) throw new Error(`fill-clickhouse: the publish index holds ${index[0]?.n} rows for ${published.length} jobs (two jobs of one label and month?)`);
  const total = await (await ch.query({ query: `SELECT toString(count()) AS n, toString(sum(net_revenue)) AS net FROM ${work}.${FACTS}`, format: 'JSONEachRow' })).json<{ n: string; net: string }>();

  await mkdir(outDir, { recursive: true });
  await writeFile(
    join(outDir, 'clickhouse_fill.json'),
    JSON.stringify(
      {
        work,
        source: `${source}.rows`,
        lines: total[0]?.n ?? '0',
        net: total[0]?.net ?? '0',
        publishedJobs: published.length,
        jobsWithoutLines: published.filter((j) => !taken.has(j.id)).map((j) => ({ jobId: j.id, labelId: j.labelId, month: j.month, rows: j.rows })),
        labels: [...new Map(matches.map((m) => [m.job.labelId, { zeroLabelId: m.job.labelId, erpLabelId: m.file.labelId }])).values()],
        files: matches.map((m) => ({ erpFileId: m.file.id, jobId: m.job.id, erpLabelId: m.file.labelId, zeroLabelId: m.job.labelId, month: m.file.month, rows: m.file.rows, net: before.get(m.file.id)?.net ?? '' })),
      },
      null,
      2,
    ) + '\n',
  );
  console.log(`ClickHouse ${work}: ${total[0]?.n} lines of ${matches.length} jobs copied from ${source}.rows, Σ net ${total[0]?.net}; per file the count and the exact sums are equal`);
  console.log(`publish index: ${published.length} jobs (${published.length - matches.length} without lines here); ${Math.round((performance.now() - started) / 1000)} s; the map of files to jobs is in ${join(outDir, 'clickhouse_fill.json')}`);
} finally {
  await ch.close();
}
