/**
 * Royalty screens, stage 4 (spec_экраны_royalty §5.1): the VIEWING copy of the zero-erp production database and the
 * empty auxiliary database of the local stand, built from scratch.
 *
 *  1. `parity_view_*` is dropped, created and restored from the production dump exactly like the working copy
 *     (`build-work.ts --view`: the same dump, the same 48 tables without data, the same row check against the
 *     pristine copy `parity_2026_11_25`, which is only read);
 *  2. the migration files the zero-erp branch adds to `main` are applied to it through `psql` (the table
 *     `_prisma_migrations` is not touched: the application does not migrate at start);
 *  3. the participations of the ERP are loaded (`load-participations.ts --view --apply`), then its operations of the
 *     master area, holds, payees, answers and ad records (`load-settlements.ts --view --apply`; positions and payouts,
 *     stage 2);
 *  4. `royalty_local_aux` is dropped and created EMPTY: the stand points `DIST_` / `DOCS_` / `SCOUTS_DATABASE_URL` at
 *     it (zero-erp refuses to boot without them and runs DDL on the DOCS database at start, so it is not a copy).
 *
 * Targets: the server of 127.0.0.1:5432 only; a database named `parity_view_*` and `royalty_local_aux` only
 * (`buildTargets(…, 'view')` of `work-copy.ts`; the refusal is covered by `tests/zero-real-guard.test.ts` and
 * `tests/zero-stand-guard.test.ts` — never run this script with another address to see it refuse). The pristine copy
 * and the working copy `parity_work_*` are never written.
 *
 *   npx tsx packages/backend/scripts/zero-sandbox/real/build-view.ts [--view parity_view_2026_11_25] [--zero <zero-erp>]
 *     [--dump <file>] [--out <dir>] [--log <commands.log>]
 *
 * stdout holds counters only.
 */
import { execFileSync, spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createPostgres, postgresConfigFromEnv } from '../../../src/shared/postgres';
import { logCommand, masked } from './command-log';
import { POSTGRES_CONTAINER, inContainer, sameServer } from './container';
import { AUX_DATABASE, DEFAULT_VIEW_DATABASE, buildTargets } from './work-copy';

const REPO_ROOT = resolve(import.meta.dirname, '..', '..', '..', '..', '..');
const JOB_DIR = join(REPO_ROOT, 'data', 'mvp-load', 'integration-zero', '2026-11-25-s');
const SCRIPTS = 'packages/backend/scripts/zero-sandbox/real';
/** `main` of zero-erp the branch was cut from (`g_freeze.md`): the migrations of the branch are what it adds to it. */
const FROZEN_MAIN = 'fc70a980f8f4c1391f4788b59103520747ec9b81';
const BRANCH = 'feature/royalty-engine-main';
const TAG = 'stage 4 build-view';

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
const view = takeValue(argv, '--view') ?? DEFAULT_VIEW_DATABASE;
const zeroRoot = resolve(takeValue(argv, '--zero') ?? join(REPO_ROOT, '..', 'zero-erp'));
const dumpArg = takeValue(argv, '--dump');
const outDir = resolve(takeValue(argv, '--out') ?? join(JOB_DIR, 'stand', 'build-view'));
const logPath = resolve(takeValue(argv, '--log') ?? join(JOB_DIR, 'commands.log'));
if (argv.length > 0) throw new Error(`Unknown arguments: ${argv.join(' ')}`);

const started = performance.now();
const elapsed = () => `${Math.round((performance.now() - started) / 1000)} s`;
const targets = buildTargets(postgresConfigFromEnv(), view, 'view');
const user = targets.work.user;
const at = `${targets.work.host}:${targets.work.port}`;
await mkdir(outDir, { recursive: true });

function erpScript(name: string, script: string, args: string[], note: string): Promise<number> {
  const shown = `npx tsx ${SCRIPTS}/${script} ${args.join(' ')}`;
  logCommand(logPath, TAG, shown, note);
  return new Promise((done, fail) => {
    const child = spawn('npx', ['tsx', `${SCRIPTS}/${script}`, ...args], { cwd: REPO_ROOT, env: process.env, stdio: ['ignore', 'pipe', 'pipe'] });
    let text = `$ ${masked(shown)}\n`;
    const take = (c: string) => {
      text += c;
      process.stdout.write(c.replace(/^/gm, '  '));
    };
    child.stdout.setEncoding('utf8').on('data', take);
    child.stderr.setEncoding('utf8').on('data', take);
    child.on('error', fail);
    child.on('close', (code) => void writeFile(join(outDir, `${name}.log`), text).then(() => done(code ?? 1)));
  });
}

// ───────── the branch: its head and the migration files it adds to main ─────────
const git = (...args: string[]) => execFileSync('git', ['-C', zeroRoot, ...args], { encoding: 'utf8' }).trim();
const branch = git('branch', '--show-current');
if (branch !== BRANCH) throw new Error(`build-view: refused, zero-erp is on "${branch}", not on ${BRANCH}. Nothing was changed.`);
const head = git('rev-parse', 'HEAD');
const migrations = git('diff', '--name-only', '--diff-filter=A', FROZEN_MAIN, 'HEAD', '--', 'apps/backend/prisma/migrations').split('\n').filter((f) => f.endsWith('/migration.sql')).sort();
if (migrations.length === 0) throw new Error('build-view: the branch adds no migration file. Nothing was changed.');
console.log(`zero-erp: ${BRANCH} at ${head.slice(0, 8)}; migration files the branch adds to main: ${migrations.length}`);

// ───────── 1. the copy, like the working copy ─────────
const built = await erpScript('1-build', 'build-work.ts', ['--view', '--work', view, '--out', join(outDir, 'build'), '--log', logPath, ...(dumpArg ? ['--dump', resolve(dumpArg)] : [])], `${at}/${view} (DROP, CREATE, pg_restore) + ${at}/parity_2026_11_25 (read only)`);
if (built !== 0) throw new Error(`build-view: build-work.ts --view ended with code ${built} (1-build.log in --out)`);

// ───────── 2. the migrations of the branch, through psql ─────────
const copy = createPostgres({ ...targets.work, max: 1 });
let state: { tables: number; participationsTable: boolean; migrationRows: number };
try {
  logCommand(logPath, TAG, `pg ${user}@${at}/${view} and docker exec -i ${POSTGRES_CONTAINER} psql -U ${user} -d postgres -XAtc "<server identity>"  [read only]`, `${at}/${view} + container ${POSTGRES_CONTAINER}/postgres`);
  await sameServer(copy.pool, user);
  const migrationRowsBefore = Number((await copy.pool.query<{ n: string }>('SELECT count(*)::text AS n FROM _prisma_migrations')).rows[0]?.n ?? 0);
  let applied = 0;
  for (const file of migrations) {
    logCommand(logPath, TAG, `docker exec -i ${POSTGRES_CONTAINER} psql -U ${user} -d ${view} -v ON_ERROR_STOP=1 -X -q -1 < ${file}  [WRITE]`, `${at}/${view}`);
    const r = await inContainer(['psql', '-U', user, '-d', view, '-v', 'ON_ERROR_STOP=1', '-X', '-q', '-1'], { file: join(zeroRoot, file) });
    await writeFile(join(outDir, `2-migration-${applied + 1}.log`), `${file}\n${r.stdout}${r.stderr}exit=${r.code}\n`);
    if (r.code !== 0) throw new Error(`build-view: the migration ${file} failed with code ${r.code}`);
    applied++;
  }
  logCommand(logPath, TAG, `pg ${user}@${at}/${view}: tables of public, royalty_participations, rows of _prisma_migrations  [read only]`, `${at}/${view}`);
  const tables = Number((await copy.pool.query<{ n: string }>("SELECT count(*)::text AS n FROM pg_class c JOIN pg_namespace s ON s.oid = c.relnamespace WHERE s.nspname = 'public' AND c.relkind = 'r'")).rows[0]?.n ?? 0);
  const participationsTable = (await copy.pool.query<{ t: string | null }>("SELECT to_regclass('public.royalty_participations')::text AS t")).rows[0]?.t != null;
  const migrationRows = Number((await copy.pool.query<{ n: string }>('SELECT count(*)::text AS n FROM _prisma_migrations')).rows[0]?.n ?? 0);
  if (!participationsTable || migrationRows !== migrationRowsBefore) throw new Error('build-view: after the migrations the table of the branch is missing, or _prisma_migrations changed');
  state = { tables, participationsTable, migrationRows };
  console.log(`${view}: ${applied} migration file(s) applied through psql; ${tables} tables; _prisma_migrations untouched (${migrationRows} rows) (${elapsed()})`);
} finally {
  await copy.close();
}

// ───────── 3. the participations ─────────
const loaded = await erpScript('3-load-participations', 'load-participations.ts', ['--view', '--work', view, '--apply', '--out', join(outDir, 'load')], `${at}/erp (read only) + ${at}/${view} (WRITE: royalty_participations)`);
if (loaded !== 0) throw new Error(`build-view: load-participations.ts ended with code ${loaded} (3-load-participations.log in --out)`);

// ───────── 3b. the operations, holds, payees, answers and ad records (positions and payouts, stage 2) ─────────
const settled = await erpScript('3b-load-settlements', 'load-settlements.ts', ['--view', '--work', view, '--apply', '--out', join(outDir, 'load-settlements'), '--lists', join(outDir, 'load-settlements', 'lists'), '--log', logPath, '--tag', TAG], `${at}/erp (read only) + ${at}/${view} (WRITE: royalty_operations, royalty_holds, royalty_payees, royalty_payout_answers, royalty_ad_expenses)`);
if (settled !== 0) throw new Error(`build-view: load-settlements.ts ended with code ${settled} (3b-load-settlements.log in --out)`);

// ───────── 4. the empty auxiliary database, and the last counts ─────────
const maintenance = createPostgres({ ...targets.maintenance, max: 1 });
let auxTables: number;
let participations: number;
let operations: number;
try {
  logCommand(logPath, TAG, `pg ${user}@${at}/postgres: DROP DATABASE IF EXISTS ${AUX_DATABASE}; CREATE DATABASE ${AUX_DATABASE}  [WRITE: that database only]`, `${at}/postgres (maintenance) → ${at}/${AUX_DATABASE}`);
  await maintenance.pool.query(`DROP DATABASE IF EXISTS "${AUX_DATABASE}" WITH (FORCE)`);
  await maintenance.pool.query(`CREATE DATABASE "${AUX_DATABASE}" TEMPLATE template0`);
} finally {
  await maintenance.close();
}
const aux = createPostgres({ ...targets.work, database: AUX_DATABASE, max: 1 });
try {
  logCommand(logPath, TAG, `pg ${user}@${at}/${AUX_DATABASE}: count of tables  [read only]`, `${at}/${AUX_DATABASE}`);
  auxTables = Number((await aux.pool.query<{ n: string }>("SELECT count(*)::text AS n FROM pg_class c JOIN pg_namespace s ON s.oid = c.relnamespace WHERE s.nspname = 'public' AND c.relkind = 'r'")).rows[0]?.n ?? -1);
} finally {
  await aux.close();
}
const again = createPostgres({ ...targets.work, max: 1 });
try {
  logCommand(logPath, TAG, `pg ${user}@${at}/${view}: count(*) of royalty_participations and royalty_operations  [read only]`, `${at}/${view}`);
  participations = Number((await again.pool.query<{ n: string }>('SELECT count(*)::text AS n FROM royalty_participations')).rows[0]?.n ?? -1);
  operations = Number((await again.pool.query<{ n: string }>('SELECT count(*)::text AS n FROM royalty_operations')).rows[0]?.n ?? -1);
} finally {
  await again.close();
}
const ok = auxTables === 0 && participations > 0 && operations > 0 && state.participationsTable;
console.log(`${AUX_DATABASE}: dropped and created empty (${auxTables} tables)`);
console.log(`${view}: ${state.tables} tables, ${participations} participations, ${operations} operations`);
await writeFile(join(outDir, 'view_summary.json'), JSON.stringify({ view, zeroHead: head, migrations: migrations.length, tables: state.tables, participations, operations, prismaMigrationsRows: state.migrationRows, aux: AUX_DATABASE, auxTables, ok, seconds: Math.round((performance.now() - started) / 1000) }, null, 2) + '\n');
console.log(`build-view: ${ok ? 'OK' : 'FAILED'} (${elapsed()})`);
if (!ok) process.exitCode = 1;
