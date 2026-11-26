/**
 * Option «Г», stage 7: THE ACCEPTANCE on the local copy of the zero-erp production database, from scratch.
 *
 *  1. the working copy `parity_work_*` is rebuilt from the production dump (`build-work.ts`, as `g_freeze.md` says);
 *  2. the migration files the zero-erp branch adds to `main` are applied to it through `psql`;
 *  3. the participations of the ERP are loaded into `royalty_participations` (`load-participations.ts --apply`), then
 *     its operations of the master area, holds, payees, answers and ad records into the five tables of the positions
 *     job (`load-settlements.ts --apply`): the accruals must not move with those tables filled;
 *  4. the Believe lines of the local ClickHouse database `parity_work_*` are checked by counts and exact sums against
 *     the import jobs of the working copy and the lines of the ERP; only when they are not in place they are filled
 *     (`fill-clickhouse.ts`);
 *  5. the driver of the zero-erp branch runs — the REAL code of the branch: its Prisma readers, the service of the
 *     module `royalty`, the engine package — on the working copy: with the default options (participations from the
 *     table) and with `participations = none`; each also in the id space of the reference (`--id-map`, a check);
 *  6. the reference is produced by the proven reference run, in the same process family: `three-way.ts
 *     --variant-reference` (side O with `participations = erp_sidecar`, and the default side O without), and compared:
 *     per label and month A, B, C by reason and ours; per pseudonym, label and month earned and waiting — to the cent;
 *     in the id space of the reference — at every decimal;
 *  7. the control: the engine package on the ERP's own rows equals `calculate()` of the ERP (`compare.ts --engine`);
 *  8. the reconciliation: A = B + C + ours and A = the sum of the report lines, for every label-month;
 *  9. the routes at service level: the handlers of the module's controller against the calculation
 *     (`route-check.ts` of the zero-erp branch; the flag `ROYALTY_ENGINE_ENABLED` is set for that process only).
 *
 * `--sensitivity` then proves that the acceptance can fail: one percent of one split row is changed in the working
 * copy, steps 5–6 must report differences; the copy is rebuilt (steps 1–3) and they must pass again, byte for byte.
 *
 * Exit code 1 on any failure. Writes `summary.json` and `logs/` into `--out` (outside the repository: the files of the
 * runs hold ids and amounts per pseudonym) and one line per command with a database into `commands.log`.
 * stdout holds counters and totals only.
 *
 * Safety (spec_вариант_Г §9): PostgreSQL 127.0.0.1:5432 only; writes go to `parity_work_*` only (guards of
 * `work-copy.ts`; a refusal is tested by `tests/zero-real-guard.test.ts`, never by a run with another address); the
 * ERP database, the pristine copy and the ClickHouse database of the ERP are read only. No network, no `.env*` of
 * zero-erp: the driver gets its targets on its command line, the passwords come from the ERP `.env` at run time.
 *
 *   NODE_OPTIONS=--max-old-space-size=12288 npx tsx packages/backend/scripts/zero-sandbox/real/accept-g.ts
 *     [--work parity_work_2026_11_25] [--out <dir>] [--log <commands.log>] [--zero <zero-erp repo>] [--dump <file>]
 *     [--keep-work] [--sensitivity] [--module-check] [--allow-dirty] [--tag <tag of the lines in commands.log>] [--build-only]
 *
 * `--keep-work` skips the rebuild (steps 1–3 only verify what is there); `--module-check` also runs the long check of
 * every pseudonym, queue and a sample of tracks (`module-check.ts`, about five minutes); `--allow-dirty` accepts
 * uncommitted changes in the zero-erp working tree (the summary says so). `--build-only` runs steps 1–3 and stops:
 * the working copy rebuilt and loaded, nothing compared (the acceptance of the positions, `accept-p.ts`, rebuilds the
 * copy with it after a step that wrote into it).
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { parsePico, picoToString } from '../../../src/shared/money';
import { clickHouseConfigFromEnv, createClickHouse } from '../../../src/shared/clickhouse';
import { createPostgres, postgresConfigFromEnv } from '../../../src/shared/postgres';
import { compareSides, tableOf, type Comparison, type Ids, type SideFiles, type Stats } from './accept-compare';
import { runner } from './accept-run';
import { logCommand } from './command-log';
import { POSTGRES_CONTAINER, inContainer, sameServer } from './container';
import { pairMap } from './pairs';
import { DEFAULT_WORK_DATABASE, LOCAL_CLICKHOUSE_PORT, assertWorkClickHouse, assertWorkCopy } from './work-copy';

const REPO_ROOT = resolve(import.meta.dirname, '..', '..', '..', '..', '..');
const ZERO_DIR = join(REPO_ROOT, 'data', 'mvp-load', 'integration-zero');
const REAL_DIR = join(ZERO_DIR, '2026-11-25-real');
const JOB_DIR = join(ZERO_DIR, '2026-11-25-g');
const SCRIPTS = 'packages/backend/scripts/zero-sandbox';
/** `main` of zero-erp the branch was cut from (`g_freeze.md`): the migrations of the branch are what it adds to it. */
const FROZEN_MAIN = 'fc70a980f8f4c1391f4788b59103520747ec9b81';
const BRANCH = 'feature/royalty-engine-main';
const LABEL_MONTHS = 48;
const FACTS = 'believe_backstage';
const PUBLISHED = 'believe_backstage_published';

function takeValue(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(name);
  if (i < 0) return undefined;
  const v = argv.splice(i, 2)[1];
  if (!v) throw new Error(`${name} needs a value`);
  return v;
}
function takeFlag(argv: string[], name: string): boolean {
  const i = argv.indexOf(name);
  if (i < 0) return false;
  argv.splice(i, 1);
  return true;
}
const csv = (rows: (string | number)[][]) => rows.map((r) => r.map((c) => (/[;"\n]/.test(String(c)) ? `"${String(c).replaceAll('"', '""')}"` : String(c))).join(';')).join('\n') + '\n';

try {
  process.loadEnvFile(join(REPO_ROOT, '.env')); // does not override variables already set
} catch {
  // no .env: the variables may come from the environment
}
const argv = process.argv.slice(2);
const work = takeValue(argv, '--work') ?? DEFAULT_WORK_DATABASE;
const outDir = resolve(takeValue(argv, '--out') ?? join(JOB_DIR, 'accept'));
const logPath = resolve(takeValue(argv, '--log') ?? join(JOB_DIR, 'commands.log'));
const zeroRoot = resolve(takeValue(argv, '--zero') ?? join(REPO_ROOT, '..', 'zero-erp'));
const dumpArg = takeValue(argv, '--dump');
const keepWork = takeFlag(argv, '--keep-work');
const withSensitivity = takeFlag(argv, '--sensitivity');
const withModuleCheck = takeFlag(argv, '--module-check');
const allowDirty = takeFlag(argv, '--allow-dirty');
const buildOnly = takeFlag(argv, '--build-only');
/** `--promo` (spec_реклама_по_isrc): after the ERP records, the promo rows of the marketing export (`load-promo-ads.ts`). */
const withPromo = takeFlag(argv, '--promo');
const TAG = takeValue(argv, '--tag') ?? 'stage 7 accept';
const erpExport = resolve(takeValue(argv, '--erp-export') ?? join(REAL_DIR, 'erp_export.csv'));
const zeroExport = resolve(takeValue(argv, '--zero-export') ?? join(REAL_DIR, 'zero_export.csv'));
const org = takeValue(argv, '--org') ?? process.env.ERP_ORG ?? process.env.ERP_DEFAULT_ORG;
if (argv.length > 0) throw new Error(`Unknown arguments: ${argv.join(' ')}`);
if (!org) throw new Error('accept-g: no organization (--org, ERP_ORG or ERP_DEFAULT_ORG)');
if (!relative(REPO_ROOT, outDir).startsWith('data/') && !relative(REPO_ROOT, outDir).startsWith('..')) throw new Error('accept-g: --out must be outside the tracked tree (under data/ or outside the repository)');

// ───────────────────────────── targets ─────────────────────────────
const HOST = '127.0.0.1';
const PORT = 5432;
const erpEnv = postgresConfigFromEnv();
const erpTarget = { ...erpEnv, host: HOST, port: PORT, database: 'erp' };
const workTarget = { ...erpEnv, host: HOST, port: PORT, database: work };
assertWorkCopy(workTarget);
const chEnv = clickHouseConfigFromEnv();
const clickhouseUrl = `http://${HOST}:${LOCAL_CLICKHOUSE_PORT}`;
assertWorkClickHouse({ url: clickhouseUrl, database: work });
const READ_ONLY = { options: '-c default_transaction_read_only=on', max: 2 };
const at = `${HOST}:${PORT}`;
/** The environment every ERP script of the run gets on its command line: the ERP database and its ClickHouse, both read by name. */
const ERP_ENV = { DB_HOST: HOST, DB_PORT: String(PORT), DB_DATABASE: 'erp', CLICKHOUSE_HOST: HOST, CLICKHOUSE_HTTP_PORT: LOCAL_CLICKHOUSE_PORT, CLICKHOUSE_DATABASE: 'believe', NODE_OPTIONS: '--max-old-space-size=12288' };
/** The environment of a driver of the zero-erp branch: nothing but its two targets. */
const ZERO_ENV = {
  DATABASE_URL: `postgresql://${encodeURIComponent(erpEnv.user)}:${encodeURIComponent(erpEnv.password)}@${HOST}:${PORT}/${work}`,
  CLICKHOUSE_URL: clickhouseUrl,
  CLICKHOUSE_USER: chEnv.username,
  CLICKHOUSE_PASSWORD: chEnv.password,
  CLICKHOUSE_DATABASE: work,
  DO_NOT_TRACK: '1',
  CHECKPOINT_DISABLE: '1',
  PRISMA_HIDE_UPDATE_MESSAGE: '1',
  NO_COLOR: '1',
  NODE_OPTIONS: '--max-old-space-size=12288',
};

const started = performance.now();
const elapsed = () => `${Math.round((performance.now() - started) / 1000)} s`;
const logsDir = join(outDir, 'logs');
await mkdir(logsDir, { recursive: true });

// ───────────────────────────── running a command ─────────────────────────────
const { run, erpScript, zeroScript } = runner({ logPath, tag: TAG, logsDir, erpRoot: REPO_ROOT, scripts: SCRIPTS, erpEnv: ERP_ENV, zeroRoot, zeroEnv: ZERO_ENV, zeroTargets: `${at}/${work} + clickhouse ${HOST}:${LOCAL_CLICKHOUSE_PORT}/${work}` });
const git = (...args: string[]) => execFileSync('git', ['-C', zeroRoot, ...args], { encoding: 'utf8' }).trim();
const sha256 = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');

// ───────────────────────────── the summary ─────────────────────────────
type Json = string | number | boolean | null | Json[] | { [key: string]: Json };
const steps: Record<string, { ok: boolean } & Record<string, Json>> = {};
const failures: string[] = [];
function step(name: string, ok: boolean, facts: Record<string, Json>, line: string): boolean {
  steps[name] = { ok, ...facts };
  if (!ok) failures.push(name);
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${line} (${elapsed()})`);
  return ok;
}
const usd = (pico: bigint) => picoToString(pico);
const statsJson = (s: Stats): Json => ({ values: s.values, differing: s.differing, oneSideOnly: s.oneSideOnly, aCentOrMore: s.aCentOrMore, printedCentsDiffer: s.printedCentsDiffer, largest: usd(s.largest) });

// ───────────────────────────── the branch ─────────────────────────────
const branch = git('branch', '--show-current');
if (branch !== BRANCH) throw new Error(`accept-g: zero-erp is on the branch "${branch}", not ${BRANCH}: stop`);
git('merge-base', '--is-ancestor', FROZEN_MAIN, 'HEAD');
const head = git('rev-parse', 'HEAD');
const dirty = git('status', '--porcelain');
const migrations = git('diff', '--name-only', '--diff-filter=A', FROZEN_MAIN, 'HEAD', '--', 'apps/backend/prisma/migrations').split('\n').filter((f) => f.endsWith('/migration.sql')).sort();
step('branch', dirty === '' || allowDirty, { branch, head, base: FROZEN_MAIN, uncommittedFiles: dirty === '' ? 0 : dirty.split('\n').length, migrationsOfTheBranch: migrations.length }, `${branch} at ${head.slice(0, 8)}, ${dirty === '' ? 'clean' : `${dirty.split('\n').length} uncommitted file(s)`}; migration files added to main: ${migrations.length}`);

const pairs = pairMap(erpExport, zeroExport);
const ids = (space: 'module' | 'reference'): Ids => ({
  labelOf: (zeroLabelId) => pairs.labelOfZero.get(zeroLabelId) ?? `?L:${zeroLabelId}`,
  artistOf: (participantId) => (space === 'reference' ? participantId : (pairs.nickOfZero.get(pairs.zeroCanon(participantId)) ?? `z:${pairs.zeroCanon(participantId)}`)),
});
const idMapPath = join(outDir, 'id_map.json');
await writeFile(idMapPath, JSON.stringify({ pairs: [...pairs.nickOfZero] }) + '\n');

// ───────────────────────────── steps 1–3: the working copy ─────────────────────────────
/** The newest table of the branch: a copy that has it has every migration of the branch. */
const NEWEST_TABLE = 'royalty_ad_expenses';
async function tableState(): Promise<{ table: boolean; newest: boolean; rows: number; migrationsTable: number }> {
  const copy = createPostgres({ ...workTarget, ...READ_ONLY });
  try {
    logCommand(logPath, TAG, `pg ${workTarget.user}@${at}/${work}: the table royalty_participations and the rows of _prisma_migrations  [read only]`, `${at}/${work}`);
    const table = (await copy.pool.query<{ t: string | null }>("SELECT to_regclass('public.royalty_participations')::text AS t")).rows[0]?.t != null;
    const newest = (await copy.pool.query<{ t: string | null }>(`SELECT to_regclass('public.${NEWEST_TABLE}')::text AS t`)).rows[0]?.t != null;
    const rows = table ? Number((await copy.pool.query<{ n: string }>('SELECT count(*)::text AS n FROM royalty_participations')).rows[0]?.n ?? 0) : 0;
    const migrationsTable = Number((await copy.pool.query<{ n: string }>('SELECT count(*)::text AS n FROM _prisma_migrations')).rows[0]?.n ?? 0);
    return { table, newest, rows, migrationsTable };
  } finally {
    await copy.close();
  }
}

/** Steps 1–3. `prefix` names the logs of a second build (the rebuild after the sensitivity change). */
async function buildWorkCopy(prefix: string): Promise<boolean> {
  let ok = true;
  if (keepWork && prefix === '') {
    step('1 working copy', true, { rebuilt: false }, 'kept as it is (--keep-work): not rebuilt');
  } else {
    const built = await erpScript(`${prefix}1-build-work`, 'real/build-work.ts', ['--work', work, '--out', join(outDir, `${prefix}build`), '--log', logPath, ...(dumpArg ? ['--dump', resolve(dumpArg)] : [])], `${at}/${work} (DROP, CREATE, pg_restore) + ${at}/parity_2026_11_25 (read only)`);
    const summaryPath = join(outDir, `${prefix}build`, 'build_summary.json');
    const s = built.code === 0 && existsSync(summaryPath) ? (JSON.parse(await readFile(summaryPath, 'utf8')) as { tables: number; loadedTables: number; loadedRows: string; excludedTables: number; differingTables: string[]; ok: boolean }) : null;
    ok = step(`${prefix}1 working copy`, built.code === 0 && s?.ok === true, { rebuilt: true, exitCode: built.code, tables: s?.tables ?? null, loadedTables: s?.loadedTables ?? null, loadedRows: s?.loadedRows ?? null, tablesWithoutData: s?.excludedTables ?? null, tablesDifferingFromPristine: s?.differingTables.length ?? null, seconds: built.seconds }, s ? `${s.tables} tables, ${s.loadedTables} loaded with ${s.loadedRows} rows, ${s.differingTables.length} differ from the pristine copy` : `build-work.ts exit ${built.code} (logs/${prefix}1-build-work.log)`) && ok;
    if (!ok) return false;
  }

  // 2. the migrations of the branch, through psql
  const before = await tableState();
  let applied = 0;
  if (!before.table) {
    const maintenance = createPostgres({ ...workTarget, ...READ_ONLY, max: 1 });
    try {
      logCommand(logPath, TAG, `pg ${workTarget.user}@${at}/${work} and docker exec -i ${POSTGRES_CONTAINER} psql -U ${workTarget.user} -d postgres -XAtc "<server identity>"  [read only]`, `${at}/${work} + container ${POSTGRES_CONTAINER}/postgres`);
      await sameServer(maintenance.pool, workTarget.user);
    } finally {
      await maintenance.close();
    }
    for (const file of migrations) {
      logCommand(logPath, TAG, `docker exec -i ${POSTGRES_CONTAINER} psql -U ${workTarget.user} -d ${work} -v ON_ERROR_STOP=1 -X -q -1 < ${file}  [WRITE]`, `${at}/${work}`);
      const r = await inContainer(['psql', '-U', workTarget.user, '-d', work, '-v', 'ON_ERROR_STOP=1', '-X', '-q', '-1'], { file: join(zeroRoot, file) });
      await writeFile(join(logsDir, `${prefix}2-migration-${applied + 1}.log`), `${file}\n${r.stdout}${r.stderr}exit=${r.code}\n`);
      if (r.code !== 0) break;
      applied++;
    }
  }
  const after = await tableState();
  // a kept copy (--keep-work) built before the newest migration lacks its tables: it must be rebuilt, never patched here
  ok = step(`${prefix}2 migrations`, migrations.length > 0 && after.table && after.newest && (before.table || applied === migrations.length) && after.migrationsTable === before.migrationsTable, { files: migrations.length, applied, alreadyThere: before.table, tableExists: after.table, newestTableExists: after.newest, prismaMigrationsRows: after.migrationsTable }, !after.newest && before.table ? `the copy lacks ${NEWEST_TABLE}: it was built before the newest migration of the branch, rebuild it (run without --keep-work)` : before.table ? 'the tables of the branch are already there: nothing applied' : `${applied} of ${migrations.length} file(s) applied through psql; _prisma_migrations untouched (${after.migrationsTable} rows)`) && ok;
  if (!ok) return false;

  // 3. the participations
  const loaded = await erpScript(`${prefix}3-load-participations`, 'real/load-participations.ts', ['--work', work, '--apply', '--out', join(outDir, `${prefix}load`)], `${at}/erp (read only) + ${at}/${work} (WRITE: royalty_participations)`);
  const loadPath = join(outDir, `${prefix}load`, 'load_summary.json');
  const l = loaded.code === 0 && existsSync(loadPath) ? (JSON.parse(await readFile(loadPath, 'utf8')) as { erpParticipations: number; outcomes: Record<string, number>; referenceSidecar: number; after?: { rows: number; secondRun: { insert: number; update: number; remove: number } } }) : null;
  const second = l?.after?.secondRun;
  ok = step(`${prefix}3 participations`, loaded.code === 0 && !!l && !!second && second.insert + second.update + second.remove === 0 && l.after?.rows === l.outcomes.loaded && l.outcomes.loaded === l.referenceSidecar, { exitCode: loaded.code, participationsOfErp: l?.erpParticipations ?? null, outcomes: l?.outcomes ?? null, rowsInTable: l?.after?.rows ?? null, sidecarOfTheReference: l?.referenceSidecar ?? null }, l ? `${l.outcomes.loaded} of ${l.erpParticipations} participations loaded (${JSON.stringify(l.outcomes)}); the table holds ${l.after?.rows} rows; a second run changes nothing` : `load-participations.ts exit ${loaded.code}`) && ok;
  if (!ok) return false;

  // 3b. the operations, holds, payees, answers and ad records (positions and payouts, stage 2)
  const settleDir = join(outDir, `${prefix}load-settlements`);
  const settled = await erpScript(`${prefix}3b-load-settlements`, 'real/load-settlements.ts', ['--work', work, '--apply', '--out', settleDir, '--lists', join(settleDir, 'lists'), '--log', logPath, '--tag', TAG], `${at}/erp (read only) + ${at}/${work} (WRITE: royalty_operations, royalty_holds, royalty_payees, royalty_payout_answers, royalty_ad_expenses)`);
  const settlePath = join(settleDir, 'settlements_load_summary.json');
  type Counted = { read: number; outcomes: Record<string, number> };
  const st = settled.code === 0 && existsSync(settlePath) ? (JSON.parse(await readFile(settlePath, 'utf8')) as { operations: Counted; holds: Counted; payees: Counted; answers: Counted; ads: Counted; after: Record<string, { rows: number; secondRun: { insert: number; update: number; remove: number } }> | null }) : null;
  const tablesAfter = st?.after ? Object.values(st.after) : [];
  ok = step(
    `${prefix}3b operations, holds, payees, answers, ad records`,
    settled.code === 0 && !!st && tablesAfter.length === 5 && tablesAfter.every((a) => a.secondRun.insert + a.secondRun.update + a.secondRun.remove === 0) && (st.operations.outcomes.loaded ?? 0) > 0,
    { exitCode: settled.code, operations: st?.operations.outcomes ?? null, holds: st?.holds.outcomes ?? null, payees: st?.payees.outcomes ?? null, answers: st?.answers.outcomes ?? null, ads: st?.ads.outcomes ?? null, rows: st?.after ? Object.fromEntries(Object.entries(st.after).map(([k, v]) => [k, v.rows])) : null },
    st ? `operations ${JSON.stringify(st.operations.outcomes)}; holds ${st.holds.outcomes.loaded} of ${st.holds.read}; payees ${st.payees.outcomes.loaded} of ${st.payees.read}; answers ${st.answers.outcomes.loaded} of ${st.answers.read}; ad records ${JSON.stringify(st.ads.outcomes)}; the five tables equal the plan` : `load-settlements.ts exit ${settled.code}`,
  ) && ok;
  if (!ok || !withPromo) return ok;

  // 3c. the promo rows of the marketing export (spec_реклама_по_isrc): ISRC rows, remainders, the replaced ERP rows
  const promoDir = join(outDir, `${prefix}load-promo`);
  const promoRun = await erpScript(`${prefix}3c-load-promo`, 'real/load-promo-ads.ts', ['--work', work, '--apply', '--out', promoDir, '--lists', join(promoDir, 'lists'), '--log', logPath, '--tag', TAG], `${at}/erp (read only) + ${at}/parity_2026_11_25 (read only) + clickhouse believe (read only) + ${at}/${work} (WRITE: royalty_ad_expenses)`);
  const promoPath = join(promoDir, 'promo_load_summary.json');
  const pr = promoRun.code === 0 && existsSync(promoPath) ? (JSON.parse(await readFile(promoPath, 'utf8')) as { promo: { outcomes: Record<string, number>; usdTotal: string; usdLoaded: string; isrcRows: number }; erp: { replaced: number }; remainders: { rows: number; usdRows: string }; after: { promoRows: number; erpDeactivated: number; secondRun: { insert: number; update: number; remove: number } } | null }) : null;
  const again = pr?.after?.secondRun;
  ok = step(
    `${prefix}3c promo rows of the marketing export`,
    promoRun.code === 0 && !!pr && !!again && again.insert + again.update + again.remove === 0 && pr.after?.erpDeactivated === pr.erp.replaced && pr.after?.promoRows === pr.promo.isrcRows + pr.remainders.rows,
    { exitCode: promoRun.code, outcomes: pr?.promo.outcomes ?? null, usdTotal: pr?.promo.usdTotal ?? null, usdIntoIsrcRows: pr?.promo.usdLoaded ?? null, isrcRows: pr?.promo.isrcRows ?? null, remainderRows: pr?.remainders.rows ?? null, replacedErpRows: pr?.erp.replaced ?? null },
    pr ? `ISRC rows ${pr.promo.isrcRows} for ${pr.promo.usdLoaded} of ${pr.promo.usdTotal}; remainder rows ${pr.remainders.rows} for ${pr.remainders.usdRows}; ERP rows replaced ${pr.erp.replaced}; the table equals the plan` : `load-promo-ads.ts exit ${promoRun.code}`,
  ) && ok;
  return ok;
}

// ───────────────────────────── step 4: the lines in the local ClickHouse ─────────────────────────────
interface Lines { ok: boolean; problems: string[]; lines: string; net: string; jobsWithLines: number; publishedJobs: number; jobsWithoutLines: number; erpFiles: number; erpLines: string; erpNet: string; netByLabelMonth: Map<string, bigint> }
async function linesState(): Promise<Lines> {
  const problems: string[] = [];
  const copy = createPostgres({ ...workTarget, ...READ_ONLY });
  let jobs: { id: string; labelId: string; month: string; rows: string; verified: boolean }[];
  try {
    logCommand(logPath, TAG, `pg ${workTarget.user}@${at}/${work}: the loaded Believe import jobs  [read only]`, `${at}/${work}`);
    jobs = (
      await copy.pool.query<{ id: string; label_id: string; month: string; rows: string; verified: boolean }>(
        `SELECT id, label_id, to_char(reporting_month, 'YYYY-MM') AS month, rows_loaded::text AS rows, verified_at IS NOT NULL AS verified
           FROM import_jobs WHERE platform = 'believe' AND status = 'loaded' AND reporting_month IS NOT NULL ORDER BY id`,
      )
    ).rows.map((r) => ({ id: r.id, labelId: r.label_id, month: r.month, rows: r.rows, verified: r.verified }));
  } finally {
    await copy.close();
  }
  const erp = createPostgres({ ...erpTarget, ...READ_ONLY });
  let files: string[];
  try {
    logCommand(logPath, TAG, `pg ${erpTarget.user}@${at}/erp: the loaded Believe files of the organization  [read only]`, `${at}/erp`);
    files = (await erp.pool.query<{ id: string }>("SELECT id FROM public.source_files WHERE org_id = $1 AND source = 'believe' AND status = 'loaded' ORDER BY id", [org])).rows.map((r) => r.id);
  } finally {
    await erp.close();
  }
  const ch = createClickHouse({ ...chEnv, url: clickhouseUrl });
  const netByLabelMonth = new Map<string, bigint>();
  let lines = '0';
  let net = '0';
  let erpLines: string;
  let erpNet: string;
  let jobsWithLines = 0;
  let publishedRows = 0;
  try {
    logCommand(logPath, TAG, `clickhouse ${chEnv.username}@${HOST}:${LOCAL_CLICKHOUSE_PORT}: SELECT counts and exact sums of ${work}.${FACTS}, ${work}.${PUBLISHED} and believe.rows  [read only]`, `clickhouse ${HOST}:${LOCAL_CLICKHOUSE_PORT}/${work} + believe`);
    const read = async <T>(query: string, params: Record<string, unknown> = {}) => (await ch.query({ query, query_params: params, format: 'JSONEachRow' })).json<T>();
    const tables = await read<{ name: string }>('SELECT name FROM system.tables WHERE database = {db:String}', { db: work });
    if (!tables.some((t) => t.name === FACTS) || !tables.some((t) => t.name === PUBLISHED)) {
      problems.push(`the ClickHouse database ${work} has no ${FACTS} / ${PUBLISHED}`);
    } else {
      const perJob = await read<{ job: string; labels: string; label: string; month: string; months: string; n: string; net: string }>(
        `SELECT toString(import_job_id) AS job, toString(uniqExact(label_id)) AS labels, toString(any(label_id)) AS label, formatDateTime(any(reporting_month), '%Y-%m') AS month,
                toString(uniqExact(reporting_month)) AS months, toString(count()) AS n, toString(sum(net_revenue)) AS net
           FROM ${work}.${FACTS} GROUP BY import_job_id`,
      );
      const byId = new Map(jobs.map((j) => [j.id, j]));
      for (const r of perJob) {
        const job = byId.get(r.job);
        if (!job) problems.push('lines of a job the working copy does not have');
        else if (job.rows !== r.n || r.labels !== '1' || r.label !== job.labelId || r.months !== '1' || r.month !== job.month || !job.verified) problems.push('a job whose lines differ from its import job (count, label, month or not verified)');
        const key = `${pairs.labelOfZero.get(r.label) ?? `?L:${r.label}`}|${r.month}`;
        netByLabelMonth.set(key, (netByLabelMonth.get(key) ?? 0n) + parsePico(r.net));
      }
      jobsWithLines = perJob.length;
      const total = await read<{ n: string; net: string }>(`SELECT toString(count()) AS n, toString(sum(net_revenue)) AS net FROM ${work}.${FACTS}`);
      lines = total[0]?.n ?? '0';
      net = total[0]?.net ?? '0';
      const index = await read<{ job: string }>(`SELECT toString(import_job_id) AS job FROM ${work}.${PUBLISHED} FINAL`);
      publishedRows = index.length;
      const verified = new Set(jobs.filter((j) => j.verified).map((j) => j.id));
      if (index.length !== verified.size || index.some((r) => !verified.has(r.job))) problems.push('the publish index is not the verified jobs of the working copy');
    }
    const erpTotal = await read<{ n: string; net: string }>(`SELECT toString(count()) AS n, toString(sum(net_revenue)) AS net FROM believe.rows WHERE file_id IN ({ids:Array(UUID)})`, { ids: files });
    erpLines = erpTotal[0]?.n ?? '0';
    erpNet = erpTotal[0]?.net ?? '0';
    if (problems.length === 0 && (erpLines !== lines || parsePico(erpNet) !== parsePico(net) || jobsWithLines !== files.length)) problems.push('the lines of the working ClickHouse are not the lines of the ERP (files, count or exact sum)');
  } finally {
    await ch.close();
  }
  return { ok: problems.length === 0, problems: [...new Set(problems)], lines, net, jobsWithLines, publishedJobs: publishedRows, jobsWithoutLines: publishedRows - jobsWithLines, erpFiles: files.length, erpLines, erpNet, netByLabelMonth };
}

async function clickhouseLines(): Promise<Lines> {
  let state = await linesState();
  let filled = false;
  if (!state.ok) {
    const fill = await erpScript('4-fill-clickhouse', 'real/fill-clickhouse.ts', ['--work', work, '--out', join(outDir, 'clickhouse')], `${at}/erp + ${at}/${work} (read only) + clickhouse believe (read only) + clickhouse ${work} (WRITE)`);
    filled = true;
    state = await linesState();
    if (fill.code !== 0) state = { ...state, ok: false, problems: [...state.problems, `fill-clickhouse.ts exit ${fill.code}`] };
  }
  step('4 clickhouse lines', state.ok, { filledNow: filled, lines: state.lines, net: state.net, jobsWithLines: state.jobsWithLines, publishedJobs: state.publishedJobs, publishedJobsWithoutLines: state.jobsWithoutLines, erpFiles: state.erpFiles, erpLines: state.erpLines, erpNet: state.erpNet, problems: state.problems }, `${filled ? 'filled now' : 'already in place, verified by counts'}: ${state.lines} lines of ${state.jobsWithLines} jobs, Σ net ${state.net}; the ERP: ${state.erpLines} lines of ${state.erpFiles} files, Σ net ${state.erpNet}; published jobs ${state.publishedJobs} (${state.jobsWithoutLines} without lines)${state.ok ? '' : `; ${state.problems.join('; ')}`}`);
  return state;
}

// ───────────────────────────── steps 5–6: the driver and the comparison ─────────────────────────────
const RUNS = [
  { name: 'default', args: [] as string[], reference: '', space: 'module' as const },
  { name: 'none', args: ['--option', 'participations=none'], reference: 'default', space: 'module' as const },
  { name: 'default-idmap', args: ['--id-map', idMapPath], reference: '', space: 'reference' as const },
  { name: 'none-idmap', args: ['--option', 'participations=none', '--id-map', idMapPath], reference: 'default', space: 'reference' as const },
];
const sideFiles = async (dir: string): Promise<SideFiles> => ({ labelMonths: await readFile(join(dir, 'label_months.csv'), 'utf8'), pseudonyms: await readFile(join(dir, 'pseudonyms.csv'), 'utf8') });
const comparisonJson = (c: Comparison): Json => ({
  labelMonths: { module: c.labelMonths.module, reference: c.labelMonths.reference, moduleRowsWhoseAIsNotBCOurs: c.labelMonths.discrepancyRows, ...(statsJson(c.labelMonths.stats) as { [key: string]: Json }) },
  totals: Object.fromEntries(Object.entries(c.labelMonths.totals).map(([f, t]) => [f, { module: usd(t.module), reference: usd(t.reference) }])),
  pseudonymLabelMonths: { keys: c.pseudonyms.keys, keysOnOneSideOnly: c.pseudonyms.keysOnOneSideOnly, moduleKeys: c.pseudonyms.moduleKeys, referenceKeys: c.pseudonyms.referenceKeys, ...(statsJson(c.pseudonyms.stats) as { [key: string]: Json }), earned: { module: usd(c.pseudonyms.earned.module), reference: usd(c.pseudonyms.earned.reference) }, waiting: { module: usd(c.pseudonyms.waiting.module), reference: usd(c.pseudonyms.waiting.reference) } },
  exact: c.exact,
  toTheCent: c.toTheCent,
});
const comparisonLine = (c: Comparison) =>
  `label-months ${c.labelMonths.module} / ${c.labelMonths.reference}, values ${c.labelMonths.stats.values}: differing ${c.labelMonths.stats.differing}, a cent or more ${c.labelMonths.stats.aCentOrMore}, largest ${usd(c.labelMonths.stats.largest)}; ` +
  `pseudonym × label × month keys ${c.pseudonyms.keys} (one side only ${c.pseudonyms.keysOnOneSideOnly}), earned and waiting: differing ${c.pseudonyms.stats.differing}, a cent or more ${c.pseudonyms.stats.aCentOrMore}, printed cents differ ${c.pseudonyms.stats.printedCentsDiffer}, largest ${usd(c.pseudonyms.stats.largest)}`;

/** Step 5 for the named runs: the driver of the branch. Returns the folders of the runs that finished. */
async function drive(prefix: string, names: readonly string[]): Promise<Map<string, string>> {
  const dirs = new Map<string, string>();
  for (const r of RUNS.filter((x) => names.includes(x.name))) {
    const dir = join(outDir, `${prefix}dump-${r.name}`);
    const ran = await zeroScript(`${prefix}5-dump-${r.name}`, 'dump.ts', ['--out', dir, ...r.args]);
    const summaryPath = join(dir, 'summary.json');
    const s = ran.code === 0 && existsSync(summaryPath) ? (JSON.parse(await readFile(summaryPath, 'utf8')) as { labels: number; options: Record<string, string>; totals: { labelMonths: number; A: string; B: string; C: string; ours: string; discrepancyRows: number; waitingByReason: Record<string, string>; pseudonymRows: number; pseudonyms: number } }) : null;
    if (s) dirs.set(r.name, dir);
    step(`${prefix}5 driver ${r.name}`, !!s && s.totals.labelMonths === LABEL_MONTHS && s.totals.discrepancyRows === 0, { exitCode: ran.code, seconds: ran.seconds, labels: s?.labels ?? null, options: s?.options ?? null, totals: s?.totals ?? null }, s ? `${s.totals.labelMonths} label-months: A ${s.totals.A}  B ${s.totals.B}  C ${s.totals.C}  ours ${s.totals.ours}; ${JSON.stringify(s.totals.waitingByReason)}; pseudonyms ${s.totals.pseudonyms}` : `dump.ts exit ${ran.code} (logs/${prefix}5-dump-${r.name}.log)`);
  }
  return dirs;
}

/** Step 6 for the named runs. `expect` = the result a run must have: equal, or (the sensitivity change) different. */
async function compare(prefix: string, dirs: Map<string, string>, referenceDir: string, expect: 'equal' | 'different'): Promise<Map<string, Comparison>> {
  const out = new Map<string, Comparison>();
  for (const r of RUNS) {
    const dir = dirs.get(r.name);
    if (!dir) continue;
    const c = compareSides(await sideFiles(dir), await sideFiles(join(referenceDir, r.reference)), ids(r.space));
    out.set(r.name, c);
    await mkdir(join(outDir, 'compare'), { recursive: true });
    await writeFile(
      join(outDir, 'compare', `${prefix}${r.name}.csv`),
      csv([['key', 'field', 'module', 'reference', 'module − reference'], ...c.differences.map((d) => [d.key, d.field, d.module === null ? '' : usd(d.module), d.reference === null ? '' : usd(d.reference), d.module !== null && d.reference !== null ? usd(d.module - d.reference) : ''])]),
    );
    // in the ids of the module a tie of equal amounts may put the last pico on another recipient (I-227): to the cent.
    // in the ids of the reference nothing may differ at any decimal.
    const equal = r.space === 'reference' ? c.exact : c.toTheCent;
    const ok = (expect === 'equal' ? equal : !equal) && c.labelMonths.module === LABEL_MONTHS;
    step(`${prefix}6 compare ${r.name}`, ok, { against: r.reference === '' ? 'side O, participations = erp_sidecar' : 'side O, default (no participations)', idSpace: r.space, required: expect === 'different' ? 'differences (the sensitivity change)' : r.space === 'reference' ? 'exact at 12 decimals' : 'to the cent', ...(comparisonJson(c) as { [key: string]: Json }) }, `${expect === 'different' ? 'must DIFFER: ' : ''}${c.exact ? 'EXACT' : c.toTheCent ? 'equal to the cent' : 'DIFFERENT'}; ${comparisonLine(c)}`);
  }
  return out;
}

// ───────────────────────────── the summary ─────────────────────────────
async function finish(acceptance: Comparison | null): Promise<never> {
  const passed = failures.length === 0;
  await writeFile(
    join(outDir, 'summary.json'),
    JSON.stringify(
      {
        passed,
        failures,
        date: new Date().toISOString(),
        seconds: Math.round((performance.now() - started) / 1000),
        work,
        zeroErp: { branch, head, base: FROZEN_MAIN, uncommittedFiles: dirty === '' ? 0 : dirty.split('\n').length },
        rebuiltFromTheDump: !keepWork,
        buildOnly,
        sensitivityRun: withSensitivity,
        acceptance: acceptance ? comparisonJson(acceptance) : null,
        steps,
      },
      null,
      2,
    ) + '\n',
  );
  console.log(`\naccept-g${buildOnly ? ' --build-only' : ''}: ${passed ? 'PASSED' : `FAILED (${failures.join(', ')})`}; summary.json and logs/ in ${outDir} (${elapsed()})`);
  process.exit(passed ? 0 : 1);
}

// ═════════════════════════════ the run ═════════════════════════════
let ready = await buildWorkCopy('');
if (buildOnly) await finish(null);
const lines = ready ? await clickhouseLines() : null;
ready = ready && !!lines?.ok;

// 6a. the reference, by the proven reference run
const referenceDir = join(outDir, 'reference');
const reference = await erpScript('6-reference', 'real/three-way.ts', ['--variant-reference', referenceDir], `${at}/erp + ${at}/parity_2026_11_25 + clickhouse believe  [read only]`);
const refSummaryPath = join(referenceDir, 'summary.json');
const ref = reference.code === 0 && existsSync(refSummaryPath) ? (JSON.parse(await readFile(refSummaryPath, 'utf8')) as { control: number; sidecar: number; labelMonths: number; reconcileGaps: number; units: number; O: Record<string, Json>; againstDefault: Record<string, Json> }) : null;
const referenceOk = step('6 reference', !!ref && ref.control === 0 && ref.reconcileGaps === 0 && ref.labelMonths === LABEL_MONTHS && existsSync(join(referenceDir, 'default', 'label_months.csv')), { exitCode: reference.code, seconds: reference.seconds, controlOfTheCoreOverRows: ref?.control ?? null, sidecar: ref?.sidecar ?? null, labelMonths: ref?.labelMonths ?? null, labelMonthsNotReconciled: ref?.reconcileGaps ?? null, units: ref?.units ?? null, O: ref?.O ?? null, variantAgainstDefault: ref?.againstDefault ?? null }, ref ? `side O with participations = erp_sidecar (${ref.sidecar} rows) and the default side O: ${ref.labelMonths} label-months, ${ref.units} units, control of the core ${ref.control}, label-months not reconciled ${ref.reconcileGaps}` : `three-way.ts exit ${reference.code} (logs/6-reference.log)`);

// 5 and 6
let firstRun = new Map<string, string>();
let comparisons = new Map<string, Comparison>();
if (ready && referenceOk) {
  firstRun = await drive('', RUNS.map((r) => r.name));
  comparisons = await compare('', firstRun, referenceDir, 'equal');
  if (firstRun.size !== RUNS.length) step('5 driver', false, { runs: firstRun.size }, `${RUNS.length - firstRun.size} driver run(s) did not finish`);
} else step('5 driver', false, {}, 'not run: the working copy, the lines or the reference are not ready');

// 7. the control of the engine package against calculate() of the ERP
{
  const built = await run('7-engine-build', 'pnpm', ['--filter', '@zero-erp/royalty-engine', 'build'], { cwd: zeroRoot, env: { DO_NOT_TRACK: '1', NO_COLOR: '1' }, inherit: false, targets: 'no database' });
  const sync = await erpScript('7-engine-sync-check', 'engine-sync.ts', ['--check'], 'no database (files of the two repositories)');
  const controlDir = join(outDir, 'engine-control');
  const control = await erpScript('7-engine-control', 'compare.ts', ['--engine', join(zeroRoot, 'packages', 'royalty-engine'), '--out', controlDir], `${at}/erp + clickhouse believe  [read only]`);
  const path = join(controlDir, 'summary.json');
  const s = control.code === 0 && existsSync(path) ? (JSON.parse(await readFile(path, 'utf8')) as { engine: Record<string, Json>; erp: Record<string, Json>; controlOfCore: number; differences: number; byKind: Record<string, number> }) : null;
  step('7 control of the engine package', built.code === 0 && sync.code === 0 && !!s && s.differences === 0 && s.controlOfCore === 0, { buildExit: built.code, engineSyncCheckExit: sync.code, engineSyncCheck: sync.stdout.trim().split('\n').at(-1) ?? '', exitCode: control.code, seconds: control.seconds, engine: s?.engine ?? null, erp: s?.erp ?? null, differences: s?.differences ?? null, byKind: s?.byKind ?? null }, s ? `the package on the rows of the ERP against calculate(): ${s.differences} differences (${JSON.stringify(s.byKind)}); ${JSON.stringify(s.erp)}; ${sync.stdout.trim().split('\n').at(-1) ?? ''}` : `build ${built.code}, engine-sync ${sync.code}, compare.ts --engine ${control.code}`);
}

// 8. the reconciliation of every label-month of the module
if (lines && firstRun.size > 0 && referenceOk) {
  const facts: Record<string, Json> = {};
  let allOk = true;
  for (const name of ['default', 'none'] as const) {
    const dir = firstRun.get(name);
    if (!dir) continue;
    const rows = tableOf(await readFile(join(dir, 'label_months.csv'), 'utf8'), 'label_months.csv');
    const refRows = tableOf(await readFile(join(referenceDir, name === 'default' ? '' : 'default', 'label_months.csv'), 'utf8'), 'label_months.csv');
    const erpLinesOf = new Map(refRows.map((r) => [`${r.label}|${r.month}`, parsePico(r['A of the report lines'] ?? '0')]));
    let notSummed = 0;
    let notWorkLines = 0;
    let notErpLines = 0;
    for (const r of rows) {
      const key = `${pairs.labelOfZero.get(r.label ?? '') ?? '?'}|${r.month}`;
      const a = parsePico(r.A ?? '0');
      if (a !== parsePico(r.B ?? '0') + parsePico(r.C ?? '0') + parsePico(r.ours ?? '0') || parsePico(r['A - (B + C + ours)'] ?? '0') !== 0n) notSummed++;
      if (lines.netByLabelMonth.get(key) !== a) notWorkLines++;
      if (erpLinesOf.get(key) !== a) notErpLines++;
    }
    const good = rows.length === LABEL_MONTHS && lines.netByLabelMonth.size === LABEL_MONTHS && notSummed === 0 && notWorkLines === 0 && notErpLines === 0;
    allOk = allOk && good;
    facts[name] = { labelMonths: rows.length, aIsNotBPlusCPlusOurs: notSummed, aIsNotTheLinesOfTheWorkingClickHouse: notWorkLines, aIsNotTheLinesOfTheErp: notErpLines };
  }
  step('8 reconciliation', allOk && Object.keys(facts).length === 2, { labelMonthsOfTheLines: lines.netByLabelMonth.size, ...facts }, `per label-month of the module (default and participations = none): ${JSON.stringify(facts)}; label-months of the lines ${lines.netByLabelMonth.size}`);
} else step('8 reconciliation', false, {}, 'not run: no driver run to reconcile');

// 9. the routes at service level; the flag is on for that process only
if (ready) {
  const dir = join(outDir, 'route-check');
  const ran = await zeroScript('9-route-check', 'route-check.ts', ['--out', dir], { ROYALTY_ENGINE_ENABLED: 'true' });
  const path = join(dir, 'route_check.json');
  const s = existsSync(path) && ran.code !== 1 ? (JSON.parse(await readFile(path, 'utf8')) as { guard: { withFlag: Json; withoutFlag: Json }; problems: number; labels: { pseudonym?: { months: number; differences: number }; queue?: { reason: string; rows: number; differences: number }; track?: { months: number; differences: number }; schemaFailures?: number; problems: number }[] }) : null;
  step('9 routes at service level', ran.code === 0 && !!s && s.problems === 0 && s.guard.withFlag === true && s.guard.withoutFlag === 404, { exitCode: ran.code, seconds: ran.seconds, guard: s?.guard ?? null, problems: s?.problems ?? null, labels: s?.labels.map((l) => ({ pseudonymMonths: l.pseudonym?.months ?? null, pseudonymDifferences: l.pseudonym?.differences ?? null, queueReason: l.queue?.reason ?? null, queueRows: l.queue?.rows ?? null, queueDifferences: l.queue?.differences ?? null, trackMonths: l.track?.months ?? null, trackDifferences: l.track?.differences ?? null, schemaFailures: l.schemaFailures ?? null })) ?? null }, s ? `guard with the flag ${JSON.stringify(s.guard.withFlag)}, without ${JSON.stringify(s.guard.withoutFlag)}; one pseudonym, one queue and one track per label of ${s.labels.length}: problems ${s.problems}` : `route-check.ts exit ${ran.code}`);
  if (withModuleCheck) {
    const mdir = join(outDir, 'module-check');
    const m = await zeroScript('9-module-check', 'module-check.ts', ['--out', mdir], { ROYALTY_ENGINE_ENABLED: 'true' });
    const mpath = join(mdir, 'module_check.json');
    const ms = existsSync(mpath) && m.code !== 1 ? (JSON.parse(await readFile(mpath, 'utf8')) as { problems: number; labels: Record<string, Json>[] }) : null;
    step('9 module check (every pseudonym and queue)', m.code === 0 && ms?.problems === 0, { exitCode: m.code, seconds: m.seconds, problems: ms?.problems ?? null, labels: ms?.labels.map((l) => ({ pseudonyms: l.pseudonyms ?? null, pseudonymMonthRows: l.pseudonymMonthRows ?? null, queueRows: l.queueRows ?? null, tracksSampled: l.tracksSampled ?? null, problems: l.problems ?? null })) ?? null }, ms ? `problems ${ms.problems}` : `module-check.ts exit ${m.code}`);
  }
} else step('9 routes at service level', false, {}, 'not run: the working copy or the lines are not ready');

// ───────────────────────────── the sensitivity: the acceptance can fail ─────────────────────────────
if (withSensitivity) {
  if (failures.length > 0 || !firstRun.has('default')) step('sensitivity', false, {}, 'not run: the acceptance itself failed');
  else {
    // the split row: the artist row with the largest share of the current split of the track that received the most
    const ch = createClickHouse({ ...chEnv, url: clickhouseUrl });
    let top: { label: string; isrc: string }[];
    try {
      logCommand(logPath, TAG, `clickhouse ${chEnv.username}@${HOST}:${LOCAL_CLICKHOUSE_PORT}: the 20 ISRCs of ${work}.${FACTS} with the largest net  [read only]`, `clickhouse ${HOST}:${LOCAL_CLICKHOUSE_PORT}/${work}`);
      top = await (await ch.query({ query: `SELECT toString(label_id) AS label, isrc FROM ${work}.${FACTS} WHERE isrc != '' GROUP BY label_id, isrc ORDER BY sum(net_revenue) DESC, isrc LIMIT 20`, format: 'JSONEachRow' })).json<{ label: string; isrc: string }>();
    } finally {
      await ch.close();
    }
    const writer = createPostgres({ ...workTarget, max: 1 });
    let changed: { rowsUpdated: number; before: string; after: string; rank: number } | null = null;
    try {
      const where = (await writer.pool.query<{ db: string }>('SELECT current_database() AS db')).rows[0]?.db;
      if (where !== work) throw new Error('accept-g: refused, connected to another database');
      logCommand(logPath, TAG, `pg ${workTarget.user}@${at}/${work}: UPDATE split_participants SET share_percent = share_percent - 1 of ONE row (the sensitivity change)  [WRITE]`, `${at}/${work}`);
      for (const [rank, t] of top.entries()) {
        const row = (
          await writer.pool.query<{ id: string; share: string }>(
            `SELECT sp.id, sp.share_percent::text AS share FROM split_participants sp JOIN splits s ON s.id = sp.split_id JOIN tracks t ON t.id = s.track_id
              WHERE upper(replace(t.isrc, '-', '')) = upper($1) AND t.label_id = $2 AND s.status = 'current' AND s.effective_to IS NULL AND NOT sp.is_label_share AND sp.share_percent >= 2
              ORDER BY s.effective_from DESC, sp.share_percent DESC, sp.id LIMIT 1`,
            [t.isrc, t.label],
          )
        ).rows[0];
        if (!row) continue;
        const updated = await writer.pool.query<{ share: string }>('UPDATE split_participants SET share_percent = share_percent - 1 WHERE id = $1 RETURNING share_percent::text AS share', [row.id]);
        changed = { rowsUpdated: updated.rowCount ?? 0, before: row.share, after: updated.rows[0]?.share ?? '', rank: rank + 1 };
        break;
      }
    } finally {
      await writer.close();
    }
    if (!changed || changed.rowsUpdated !== 1) step('sensitivity change', false, {}, 'no split row was changed');
    else {
      step('sensitivity change', true, { ...changed }, `one percent of one split row changed: ${changed.before} → ${changed.after} (the artist row of the current split of the track with the ${changed.rank}. largest net)`);
      const changedRun = await drive('changed-', ['default']);
      const changedCompare = await compare('changed-', changedRun, referenceDir, 'different');
      const c = changedCompare.get('default');
      // the copy is rebuilt whatever the comparison said: the change must not stay
      const rebuilt = await buildWorkCopy('rebuild-');
      const againRun = rebuilt ? await drive('rebuilt-', ['default', 'default-idmap']) : new Map<string, string>();
      const againCompare = await compare('rebuilt-', againRun, referenceDir, 'equal');
      const first = firstRun.get('default') as string;
      const again = againRun.get('default');
      const sameBytes = !!again && ['label_months.csv', 'pseudonyms.csv'].every((f) => sha256(join(first, f)) === sha256(join(again, f)));
      step('sensitivity', !!c && !c.toTheCent && rebuilt && againCompare.get('default')?.toTheCent === true && againCompare.get('default-idmap')?.exact === true && sameBytes, { changedRunDiffersByACentOrMore: c ? c.labelMonths.stats.aCentOrMore + c.pseudonyms.stats.aCentOrMore : null, changedRunLargestDifference: c ? usd(c.pseudonyms.stats.largest > c.labelMonths.stats.largest ? c.pseudonyms.stats.largest : c.labelMonths.stats.largest) : null, rebuilt, rebuiltRunEqualToTheFirstByteForByte: sameBytes }, `with the change the acceptance ${c && !c.toTheCent ? 'FAILS as it must' : 'did NOT fail'} (${c ? c.labelMonths.stats.aCentOrMore + c.pseudonyms.stats.aCentOrMore : '?'} values differ by a cent or more); after the rebuild it ${againCompare.get('default')?.toTheCent ? 'passes' : 'does NOT pass'}; the files of the driver equal the first run byte for byte: ${sameBytes}`);
    }
  }
}

await finish(comparisons.get('default') ?? null);
