/**
 * Option «Г», stage 7: the WORKING copy of the zero-erp production database, built from scratch as `g_freeze.md` says.
 *
 * The working copy `parity_work_*` is dropped, created empty and restored from the production dump: the schema of all
 * 242 tables, the data of every table but 48 bulky ones the calculation never reads (`EXCLUDED_TABLE_DATA_*` of
 * `work-copy.ts`). Afterwards every table that was loaded is counted on both sides: the working copy must hold the
 * rows of the pristine copy `parity_2026_11_25`, and the excluded tables must be empty.
 *
 * Targets (`buildTargets`; the refusal is covered by `tests/zero-real-guard.test.ts` — never run this script with
 * another address to see it refuse): the server of 127.0.0.1:5432 only, a database named `parity_work_*` only. The
 * pristine copy is opened in a READ ONLY transaction for the counts and is never written; the dump file is only read.
 * `pg_restore` runs inside the local container of that server (the host has no client tools); before anything is
 * dropped the script proves that the container's server IS the server of 127.0.0.1:5432 (the same system identifier).
 *
 * If the dump is not at its path, or is another file than the frozen one (sha256), the script stops before it
 * changes anything.
 *
 *   npx tsx packages/backend/scripts/zero-sandbox/real/build-work.ts [--work parity_work_2026_11_25] [--dump <file>]
 *     [--out <dir>] [--log <commands.log>] [--view]
 *
 * `--view` (royalty screens, stage 4): `--work` must then name a viewing copy `parity_view_*`; see `build-view.ts`.
 *
 * `--dump` defaults to `ZERO_PROD_DUMP`, else `~/Downloads/zero_erp_2026-11-25.dump`. stdout holds counters only.
 */
import { createHash } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { createPostgres, postgresConfigFromEnv } from '../../../src/shared/postgres';
import { DEFAULT_PARITY_DATABASE, withParity } from './adapter-main';
import { logCommand } from './command-log';
import { POSTGRES_CONTAINER as CONTAINER, inContainer, sameServer } from './container';
import { DEFAULT_WORK_DATABASE, type CopyKind, DUMP_SHA256, DUMP_TABLES, EXCLUDED_TABLE_DATA_COUNT, buildTargets, isExcludedTableData, restoreList } from './work-copy';

const REPO_ROOT = resolve(import.meta.dirname, '..', '..', '..', '..', '..');
const JOB_DIR = join(REPO_ROOT, 'data', 'mvp-load', 'integration-zero', '2026-11-25-g');

function takeFlag(argv: string[], name: string): boolean {
  const i = argv.indexOf(name);
  if (i < 0) return false;
  argv.splice(i, 1);
  return true;
}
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
const dump = resolve(takeValue(argv, '--dump') ?? process.env.ZERO_PROD_DUMP ?? join(homedir(), 'Downloads', 'zero_erp_2026-11-25.dump'));
const outDir = resolve(takeValue(argv, '--out') ?? join(JOB_DIR, 'accept', 'build'));
const logArg = takeValue(argv, '--log');
const logPath = logArg === undefined ? undefined : resolve(logArg);
/** `--view`: the copy built is the viewing copy `parity_view_*` of the royalty screens job (`build-view.ts`). */
const kind: CopyKind = takeFlag(argv, '--view') ? 'view' : 'work';
const TAG = kind === 'view' ? 'stage 4 build-view' : 'stage 7 build-work';
if (argv.length > 0) throw new Error(`Unknown arguments: ${argv.join(' ')}`);

const started = performance.now();
const elapsed = () => `${Math.round((performance.now() - started) / 1000)} s`;
const targets = buildTargets(postgresConfigFromEnv(), work, kind);
const user = targets.work.user;
const at = `${targets.work.host}:${targets.work.port}`;

// ───────── the dump: at its path, and the frozen file ─────────
if (!existsSync(dump)) {
  console.error(`build-work: the production dump is not at its path (--dump, ZERO_PROD_DUMP or ~/Downloads/zero_erp_2026-11-25.dump). Nothing was changed.`);
  process.exit(1);
}
const sha = await new Promise<string>((done, fail) => {
  const hash = createHash('sha256');
  createReadStream(dump)
    .on('data', (c) => hash.update(c))
    .on('error', fail)
    .on('end', () => done(hash.digest('hex')));
});
if (sha !== DUMP_SHA256) {
  console.error(`build-work: the dump is not the frozen one (sha256 ${sha}, g_freeze.md names ${DUMP_SHA256}). Nothing was changed.`);
  process.exit(1);
}
console.log(`dump: sha256 equals g_freeze.md (${elapsed()})`);

// ───────── the container's server is the server of 127.0.0.1:5432 ─────────
const maintenance = createPostgres({ ...targets.maintenance, max: 1 });
let collation: { encoding: string; collate: string; ctype: string } | undefined;
try {
  logCommand(logPath, TAG, `pg ${user}@${at}/postgres (server identity; then DROP and CREATE DATABASE ${work} only) and docker exec -i ${CONTAINER} psql -U ${user} -d postgres -XAtc "<server identity>"`, `${at}/postgres (maintenance) → ${at}/${work}`);
  const version = await sameServer(maintenance.pool, user);
  console.log(`server: the container ${CONTAINER} is the server of ${at} (PostgreSQL ${version})`);
  const like = await maintenance.pool.query<{ encoding: string; collate: string; ctype: string }>(
    'SELECT pg_encoding_to_char(encoding) AS encoding, datcollate AS collate, datctype AS ctype FROM pg_database WHERE datname = $1',
    [DEFAULT_PARITY_DATABASE],
  );
  collation = like.rows[0];

  // ───────── the table of contents and the list of what is restored ─────────
  logCommand(logPath, TAG, `docker exec -i ${CONTAINER} pg_restore -l < <dump>  [reads the dump file, no database]`, 'no database');
  const toc = await inContainer(['pg_restore', '-l'], { file: dump });
  if (toc.code !== 0) throw new Error(`build-work: pg_restore -l failed: ${toc.stderr.trim().split('\n')[0] ?? ''}`);
  const plan = restoreList(toc.stdout);
  console.log(`dump: ${plan.tables.length} tables; the data of ${plan.excluded.length} tables are not loaded`);
  if (plan.tables.length !== DUMP_TABLES || plan.excluded.length !== EXCLUDED_TABLE_DATA_COUNT) throw new Error(`build-work: the dump holds ${plan.tables.length} tables and ${plan.excluded.length} excluded ones; g_freeze.md says ${DUMP_TABLES} and ${EXCLUDED_TABLE_DATA_COUNT}. Nothing was changed.`);

  // ───────── drop, create, restore ─────────
  const listFile = `/tmp/build-work-${work}.list`;
  await maintenance.pool.query(`DROP DATABASE IF EXISTS "${work}" WITH (FORCE)`);
  await maintenance.pool.query(
    `CREATE DATABASE "${work}" TEMPLATE template0` + (collation ? ` ENCODING '${collation.encoding}' LC_COLLATE '${collation.collate.replaceAll("'", "''")}' LC_CTYPE '${collation.ctype.replaceAll("'", "''")}'` : ''),
  );
  console.log(`${work}: dropped and created empty (${elapsed()})`);
  try {
    const put = await inContainer(['sh', '-c', `cat > ${listFile}`], { text: plan.list });
    if (put.code !== 0) throw new Error('build-work: the list file could not be written inside the container');
    logCommand(logPath, TAG, `docker exec -i ${CONTAINER} pg_restore -U ${user} -d ${work} --no-owner --no-acl --exit-on-error -L ${listFile} < <dump>  [WRITE]`, `${at}/${work}`);
    const restored = await inContainer(['pg_restore', '-U', user, '-d', work, '--no-owner', '--no-acl', '--exit-on-error', '-L', listFile], { file: dump });
    await mkdir(outDir, { recursive: true });
    await writeFile(join(outDir, 'pg_restore.stderr.txt'), restored.stderr);
    if (restored.code !== 0) throw new Error(`build-work: pg_restore failed with code ${restored.code}: ${restored.stderr.trim().split('\n')[0] ?? ''}`);
    if (restored.stderr.trim() !== '') throw new Error('build-work: pg_restore printed warnings (pg_restore.stderr.txt in --out)');
  } finally {
    await inContainer(['rm', '-f', listFile]);
  }
  console.log(`${work}: restored without errors or warnings (${elapsed()})`);
} finally {
  await maintenance.close();
}

// ───────── the check: the rows of every loaded table equal the pristine copy ─────────
const READ_ONLY = { options: '-c default_transaction_read_only=on', max: 1 };
const copy = createPostgres({ ...targets.work, ...READ_ONLY });
let workCounts: Map<string, string>;
try {
  logCommand(logPath, TAG, `pg ${user}@${at}/${work}: count(*) of every table  [read only]`, `${at}/${work}`);
  const names = (await copy.pool.query<{ name: string }>("SELECT c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind = 'r' ORDER BY 1")).rows.map((r) => r.name);
  workCounts = new Map();
  for (const name of names) workCounts.set(name, (await copy.pool.query<{ n: string }>(`SELECT count(*)::text AS n FROM "${name.replaceAll('"', '""')}"`)).rows[0]?.n ?? '');
} finally {
  await copy.close();
}
const excludedNow = [...workCounts.keys()].filter(isExcludedTableData);
const loaded = [...workCounts.keys()].filter((t) => !excludedNow.includes(t));
logCommand(logPath, TAG, `pg ${user}@${at}/${DEFAULT_PARITY_DATABASE}: count(*) of the loaded tables  [read only transaction]`, `${at}/${DEFAULT_PARITY_DATABASE}`);
const pristineCounts = await withParity(async (q) => {
  const out = new Map<string, string>();
  for (const name of loaded) out.set(name, (await q<{ n: string }>(`SELECT count(*)::text AS n FROM "${name.replaceAll('"', '""')}"`))[0]?.n ?? '');
  return out;
});
const differing = loaded.filter((t) => workCounts.get(t) !== pristineCounts.get(t));
const notEmpty = excludedNow.filter((t) => workCounts.get(t) !== '0');
const rows = loaded.reduce((s, t) => s + BigInt(workCounts.get(t) ?? '0'), 0n);
const ok = workCounts.size === DUMP_TABLES && excludedNow.length === EXCLUDED_TABLE_DATA_COUNT && differing.length === 0 && notEmpty.length === 0;
console.log(`${work}: ${workCounts.size} tables; ${loaded.length} loaded with ${rows} rows, tables whose row count differs from ${DEFAULT_PARITY_DATABASE}: ${differing.length}; ${excludedNow.length} without data, of them not empty: ${notEmpty.length}`);
await mkdir(outDir, { recursive: true });
await writeFile(
  join(outDir, 'build_summary.json'),
  JSON.stringify({ work, dumpSha256: sha, tables: workCounts.size, loadedTables: loaded.length, loadedRows: rows.toString(), excludedTables: excludedNow.length, differingTables: differing, excludedNotEmpty: notEmpty, ok, seconds: Math.round((performance.now() - started) / 1000) }, null, 2) + '\n',
);
console.log(`build-work: ${ok ? 'OK' : 'FAILED'} (${elapsed()})`);
if (!ok) process.exitCode = 1;
