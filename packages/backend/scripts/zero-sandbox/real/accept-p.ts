/**
 * Positions and payouts, stage 6: THE ACCEPTANCE of the positions and of the payout gate on the local copy of the
 * zero-erp production database, from scratch.
 *
 *  A. the acceptance of option «Г» (`accept-g.ts`, as it is): the working copy `parity_work_*` rebuilt from the dump,
 *     ALL migration files of the branch applied through `psql`, the participations of the ERP and the records of the
 *     positions job loaded (operations of the master area, holds, payees, answers «pay», advertising records); the
 *     accruals of the module against side O of `three-way.ts`: 48 label-months, to the cent; the control of the engine
 *     package against `calculate()` and the balances of the ERP on its own rows; the routes at service level;
 *  B. the driver of the branch for the positions (`positions-dump.ts`: the REAL readers, the engine package,
 *     `royaltyPositions`), every pseudonym × label, in the ids of the module (with the routes of the controller and the
 *     fingerprint check) and in the ids of the reference (`--id-map`);
 *  C. the reference: the ERP core on exactly the same inputs (`positions-reference.ts`), with `--accruals` (what the
 *     advertising records change in the accruals of the reference, and the accruals of the reference WITH them) and
 *     `--erp-positions` (for information only: the module against the positions the ERP shows on its own data);
 *  D. the comparison per PAIRED pseudonym × label: every part of the position, the position, the buyouts, the rest of
 *     the advances, the gate — to the cent in the ids of the module, at every decimal in the ids of the reference; a key
 *     on one side only is a difference;
 *  E. the totals of every part per label, module against reference;
 *  F. the invariants: per pseudonym the position is the sum of its parts; per label the sum of the positions is the
 *     sum of the parts; the engine's own check Σ positions = payable of every holder: 0 violations, on both sides;
 *  G. the accruals, like with like: the module (which reads the advertising records) against the reference that got
 *     the same records — 48 label-months to the cent, every pseudonym × label × month;
 *  H. the control of the engine package (step 7 of A), named on its own;
 *  I. the writes at service level (`settlements-check.ts --write`): a payout the gate allows lowers the position by
 *     exactly its amount; a payout of a pseudonym on hold is refused and writes nothing;
 *  J. the copy is rebuilt (`accept-g.ts --build-only`) and the driver gives the first file again, byte for byte.
 *
 * `--sensitivity` then proves that the acceptance can fail: the amount of ONE loaded operation is changed in the
 * working copy, the comparison D must report differences; the copy is rebuilt and D must pass again, byte for byte.
 *
 * Exit code 1 on any failure. `summary.json` and `logs/` go to `--out` (outside the repository: the files of the runs
 * hold ids and amounts per pseudonym); one line per command with a database goes to `commands.log`. stdout holds
 * counters and totals of a label only. The part «for information» never decides the exit code.
 *
 * Safety (spec_позиции_и_выплаты §9): PostgreSQL 127.0.0.1:5432 only; writes go to `parity_work_*` only (guards of
 * `work-copy.ts`, tested by `tests/zero-real-guard.test.ts`, never by a run with another address); the ERP database,
 * the pristine copy and the ClickHouse of the ERP are read only. No network, no `.env*` of zero-erp. A payout here is a
 * row of a table of the working copy: no payment system, no mail.
 *
 *   NODE_OPTIONS=--max-old-space-size=12288 npx tsx packages/backend/scripts/zero-sandbox/real/accept-p.ts
 *     [--work parity_work_2026_11_25] [--out <dir>] [--log <commands.log>] [--zero <zero-erp repo>] [--tag <tag>]
 *     [--sensitivity] [--keep-work] [--allow-dirty]
 *
 * `--keep-work` (development only) starts from the copy as it is; the summary says so. Node 22+ must be first in PATH.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { picoToString } from '../../../src/shared/money';
import { clickHouseConfigFromEnv } from '../../../src/shared/clickhouse';
import { createPostgres, postgresConfigFromEnv } from '../../../src/shared/postgres';
import { HALF_CENT, compareSides, type Comparison, type Ids, type SideFiles } from './accept-compare';
import { runner } from './accept-run';
import { logCommand } from './command-log';
import { pairMap } from './pairs';
import { MONEY, comparePositions, labelTotals, type PositionsComparison } from './positions-compare';
import { DEFAULT_WORK_DATABASE, LOCAL_CLICKHOUSE_PORT, assertWorkClickHouse, assertWorkCopy } from './work-copy';

const REPO_ROOT = resolve(import.meta.dirname, '..', '..', '..', '..', '..');
const ZERO_DIR = join(REPO_ROOT, 'data', 'mvp-load', 'integration-zero');
const REAL_DIR = join(ZERO_DIR, '2026-11-25-real');
const JOB_DIR = join(ZERO_DIR, '2026-11-26-p');
const SCRIPTS = 'packages/backend/scripts/zero-sandbox';
const BRANCH = 'feature/royalty-engine-main';
const LABEL_MONTHS = 48;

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
  process.loadEnvFile(join(REPO_ROOT, '.env')); // the ERP's own .env; does not override variables already set
} catch {
  // no .env: the variables may come from the environment
}
const argv = process.argv.slice(2);
const work = takeValue(argv, '--work') ?? DEFAULT_WORK_DATABASE;
const outDir = resolve(takeValue(argv, '--out') ?? join(JOB_DIR, 'accept'));
const logPath = resolve(takeValue(argv, '--log') ?? join(JOB_DIR, 'commands.log'));
const zeroRoot = resolve(takeValue(argv, '--zero') ?? join(REPO_ROOT, '..', 'zero-erp'));
const TAG = takeValue(argv, '--tag') ?? 'stage 6 accept-p';
const withSensitivity = takeFlag(argv, '--sensitivity');
const keepWork = takeFlag(argv, '--keep-work');
/** `--promo` (spec_реклама_по_isrc): the copy gets the promo rows of the marketing export, the reference the same rows. */
const withPromo = takeFlag(argv, '--promo');
const allowDirty = takeFlag(argv, '--allow-dirty');
const erpExport = resolve(takeValue(argv, '--erp-export') ?? join(REAL_DIR, 'erp_export.csv'));
const zeroExport = resolve(takeValue(argv, '--zero-export') ?? join(REAL_DIR, 'zero_export.csv'));
if (argv.length > 0) throw new Error(`Unknown arguments: ${argv.join(' ')}`);
if (!relative(REPO_ROOT, outDir).startsWith('data/') && !relative(REPO_ROOT, outDir).startsWith('..')) throw new Error('accept-p: --out must be outside the tracked tree (under data/ or outside the repository)');

// ───────────────────────────── targets ─────────────────────────────
const HOST = '127.0.0.1';
const PORT = 5432;
const erpEnv = postgresConfigFromEnv();
const workTarget = { ...erpEnv, host: HOST, port: PORT, database: work };
assertWorkCopy(workTarget);
const chEnv = clickHouseConfigFromEnv();
const clickhouseUrl = `http://${HOST}:${LOCAL_CLICKHOUSE_PORT}`;
assertWorkClickHouse({ url: clickhouseUrl, database: work });
const at = `${HOST}:${PORT}`;
const READ_ONLY = { options: '-c default_transaction_read_only=on', max: 1 };
const ERP_ENV = { DB_HOST: HOST, DB_PORT: String(PORT), DB_DATABASE: 'erp', CLICKHOUSE_HOST: HOST, CLICKHOUSE_HTTP_PORT: LOCAL_CLICKHOUSE_PORT, CLICKHOUSE_DATABASE: 'believe', NODE_OPTIONS: '--max-old-space-size=12288' };
const ZERO_ENV = {
  DATABASE_URL: `postgresql://${encodeURIComponent(erpEnv.user)}:${encodeURIComponent(erpEnv.password)}@${HOST}:${PORT}/${work}`,
  CLICKHOUSE_URL: clickhouseUrl,
  CLICKHOUSE_USER: chEnv.username,
  CLICKHOUSE_PASSWORD: chEnv.password,
  CLICKHOUSE_DATABASE: work,
  ROYALTY_ENGINE_ENABLED: 'true',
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
const { erpScript, zeroScript } = runner({ logPath, tag: TAG, logsDir, erpRoot: REPO_ROOT, scripts: SCRIPTS, erpEnv: ERP_ENV, zeroRoot, zeroEnv: ZERO_ENV, zeroTargets: `${at}/${work} + clickhouse ${HOST}:${LOCAL_CLICKHOUSE_PORT}/${work}` });
const git = (...args: string[]) => execFileSync('git', ['-C', zeroRoot, ...args], { encoding: 'utf8' }).trim();
const sha256 = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');
const json = async <T>(path: string): Promise<T | null> => (existsSync(path) ? (JSON.parse(await readFile(path, 'utf8')) as T) : null);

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

const branch = git('branch', '--show-current');
if (branch !== BRANCH) throw new Error(`accept-p: zero-erp is on the branch "${branch}", not ${BRANCH}: stop`);
const head = git('rev-parse', 'HEAD');
const dirty = git('status', '--porcelain');

// ═════════════════════════════ A. option «Г», from scratch ═════════════════════════════
interface GSummary {
  passed: boolean;
  failures: string[];
  seconds: number;
  rebuiltFromTheDump: boolean;
  acceptance: { labelMonths: { module: number; reference: number; differing: number; aCentOrMore: number }; totals: Record<string, { module: string; reference: string }>; pseudonymLabelMonths: { keys: number; keysOnOneSideOnly: number; aCentOrMore: number }; toTheCent: boolean } | null;
  steps: Record<string, { ok: boolean } & Record<string, Json>>;
}
const gDir = join(outDir, 'option-g');
const gRun = await erpScript('A-option-g', 'real/accept-g.ts', ['--work', work, '--out', gDir, '--log', logPath, '--tag', TAG, '--zero', zeroRoot, ...(withPromo ? ['--promo'] : []), ...(keepWork ? ['--keep-work'] : []), ...(allowDirty ? ['--allow-dirty'] : [])], `${at}/${work} (DROP, CREATE, pg_restore, the migrations of the branch, the loads) + ${at}/erp, ${at}/parity_2026_11_25, clickhouse believe (read only)`);
const g = await json<GSummary>(join(gDir, 'summary.json'));
const gOk = step(
  'A option Г from scratch',
  gRun.code === 0 && g?.passed === true && g.acceptance?.toTheCent === true && g.acceptance.labelMonths.module === LABEL_MONTHS,
  { exitCode: gRun.code, seconds: gRun.seconds, rebuiltFromTheDump: g?.rebuiltFromTheDump ?? null, failures: g?.failures ?? null, steps: g ? Object.fromEntries(Object.entries(g.steps).map(([k, v]) => [k, v.ok])) : null, migrations: g?.steps['2 migrations'] ?? null, loaded: g?.steps['3b operations, holds, payees, answers, ad records'] ?? null, participations: g?.steps['3 participations'] ?? null, acceptance: (g?.acceptance ?? null) as Json },
  g?.acceptance ? `${Object.keys(g.steps).length} steps, failed ${g.failures.length}; label-months ${g.acceptance.labelMonths.module} / ${g.acceptance.labelMonths.reference}, differing by a cent or more ${g.acceptance.labelMonths.aCentOrMore}; pseudonym × label × month ${g.acceptance.pseudonymLabelMonths.keys}, one side only ${g.acceptance.pseudonymLabelMonths.keysOnOneSideOnly}, by a cent or more ${g.acceptance.pseudonymLabelMonths.aCentOrMore}; A ${g.acceptance.totals.A?.module} = B ${g.acceptance.totals.B?.module} + C ${g.acceptance.totals.C?.module} + ours ${g.acceptance.totals.ours?.module}` : `accept-g.ts exit ${gRun.code} (logs/A-option-g.log, option-g/summary.json)`,
);

// ═════════════════════════════ B. the positions of the module ═════════════════════════════
interface DumpSummary {
  unbalanced: number;
  positionsThatAreNotTheSumOfTheirParts: number;
  options: Record<string, Json>;
  labels: { labelId: string; participants: number; rows: number; listed: number; unbalanced: number; parts: Record<string, string>; position: string; positionIsTheSumOfTheParts: boolean; buyouts: string; gates: Record<string, { pseudonyms: number; amountCents: number }>; operations: number; holds: number; payees: number; answers: number; ads: number }[];
  routes: { problems: number; labels: { listed: number; positionsAsked: number; notVisibleUnderTheLabel: number; differences: number; schemaFailures: number }[] } | null;
  fingerprint: { table: string; rows: number; moved: boolean }[] | null;
}
const idMapPath = join(gDir, 'id_map.json');
/** One run of the positions driver. `mode`: the ids of the module (optionally with the routes), or of the reference. */
async function dumpPositions(name: string, mode: 'module' | 'module-routes' | 'reference'): Promise<{ dir: string; summary: DumpSummary | null; code: number; seconds: number }> {
  const dir = join(outDir, name);
  const args = mode === 'module-routes' ? ['--routes', '--fingerprint-check'] : mode === 'reference' ? ['--id-map', idMapPath] : [];
  const ran = await zeroScript(`B-${name}`, 'positions-dump.ts', ['--out', dir, ...args], {}, mode === 'module-routes' ? 'read only, plus five single-row UPDATEs inside transactions that are ROLLED BACK' : 'read only');
  return { dir, summary: ran.code === 0 || ran.code === 1 ? await json<DumpSummary>(join(dir, 'summary.json')) : null, code: ran.code, seconds: ran.seconds };
}
const labelsJson = (s: DumpSummary): Json => s.labels.map((l, i) => ({ label: i + 1, participants: l.participants, rows: l.rows, parts: l.parts, position: l.position, buyouts: l.buyouts, gates: l.gates, operations: l.operations, holds: l.holds, payees: l.payees, answers: l.answers, ads: l.ads }));

let first: Awaited<ReturnType<typeof dumpPositions>> | null = null;
let inReferenceIds: Awaited<ReturnType<typeof dumpPositions>> | null = null;
if (gOk) {
  first = await dumpPositions('positions', 'module-routes');
  const s = first.summary;
  step(
    'B positions of the module (the driver of the branch, the routes, the fingerprint)',
    first.code === 0 && !!s && s.unbalanced === 0 && s.positionsThatAreNotTheSumOfTheirParts === 0 && s.routes?.problems === 0 && (s.fingerprint ?? []).length === 5 && (s.fingerprint ?? []).every((f) => f.moved),
    { exitCode: first.code, seconds: first.seconds, options: (s?.options ?? null) as Json, labels: s ? labelsJson(s) : null, unbalanced: s?.unbalanced ?? null, positionsThatAreNotTheSumOfTheirParts: s?.positionsThatAreNotTheSumOfTheirParts ?? null, routes: (s?.routes ?? null) as Json, fingerprintTablesMoved: s?.fingerprint?.filter((f) => f.moved).length ?? null },
    s ? `${s.labels.map((l, i) => `label ${i + 1}: rows ${l.rows}, earned ${l.parts.earned}, position ${l.position}, open gates ${l.gates.allowed?.pseudonyms ?? 0} for ${((l.gates.allowed?.amountCents ?? 0) / 100).toFixed(2)}`).join('; ')}; unbalanced ${s.unbalanced}; routes against the dump: problems ${s.routes?.problems ?? '?'}; fingerprint moved ${s.fingerprint?.filter((f) => f.moved).length ?? '?'} of 5` : `positions-dump.ts exit ${first.code} (logs/B-positions.log)`,
  );
  inReferenceIds = await dumpPositions('positions-idmap', 'reference');
  step('B positions of the module in the ids of the reference', inReferenceIds.code === 0 && inReferenceIds.summary?.unbalanced === 0, { exitCode: inReferenceIds.code, seconds: inReferenceIds.seconds, unbalanced: inReferenceIds.summary?.unbalanced ?? null }, `exit ${inReferenceIds.code}, unbalanced ${inReferenceIds.summary?.unbalanced ?? '?'}`);
} else step('B positions of the module (the driver of the branch, the routes, the fingerprint)', false, {}, 'not run: step A failed');

// ═════════════════════════════ C. the reference ═════════════════════════════
interface ReferenceSummary {
  thresholdCents: number;
  control: number | null;
  unbalanced: number;
  sidecar: number;
  plan: Record<string, { rows: number; outcomes: Record<string, number> }>;
  labels: { labelId: string; pseudonyms: number; rows: number; units: number; parts: Record<string, string>; position: string; buyouts: string; gates: Record<string, { pseudonyms: number; amountCents: number }>; operations: number; holds: number; payees: number; answers: number; ads: number }[];
  comparison: (Omit<PositionsComparison, 'differences'> & { module: string }) | null;
  accruals: { units: number; unitsThatDifferWithoutTheRecords: number; reconciliationRowsThatDiffer: number; unitsThatDifferFromThePositionsRun: number; adResults: Record<string, number>; adRecordsCharged: number; labelMonths: number; labelMonthsNotReconciled: number; pseudonymRows: number } | null;
  erpPositions: Json;
}
const referenceDir = join(outDir, 'reference');
const erpDir = join(outDir, 'erp');
let reference: ReferenceSummary | null = null;
if (first?.summary) {
  const ran = await erpScript('C-reference', 'real/positions-reference.ts', ['--out', referenceDir, '--module', first.dir, '--accruals', '--erp-positions', erpDir, '--log', logPath, '--tag', TAG, ...(withPromo ? ['--promo'] : [])], `${at}/erp + ${at}/parity_2026_11_25 + clickhouse believe  [read only]`);
  reference = ran.code === 0 || ran.code === 1 ? await json<ReferenceSummary>(join(referenceDir, 'reference_summary.json')) : null;
  // the labels of the reference in the order of the module's file: «label 1» is the same label in every step
  const order = new Map(first.summary.labels.map((l, i) => [l.labelId, i]));
  reference?.labels.sort((x, y) => (order.get(x.labelId) ?? 99) - (order.get(y.labelId) ?? 99));
  step(
    'C reference of the positions (the ERP core on the same inputs)',
    !!reference && reference.control === 0 && reference.unbalanced === 0 && existsSync(join(referenceDir, 'reference_positions.csv')),
    { exitCode: ran.code, seconds: ran.seconds, thresholdCents: reference?.thresholdCents ?? null, controlOfTheCoreOverRows: reference?.control ?? null, unbalanced: reference?.unbalanced ?? null, participationsBeside: reference?.sidecar ?? null, rowsOfThePlanOfTheLoader: reference ? Object.fromEntries(Object.entries(reference.plan).map(([k, v]) => [k, v.rows])) : null, labels: reference ? reference.labels.map((l, i) => ({ label: i + 1, pseudonyms: l.pseudonyms, rows: l.rows, units: l.units, parts: l.parts, position: l.position, buyouts: l.buyouts, gates: l.gates })) : null },
    reference ? `control of the core over rows ${reference.control}; unbalanced ${reference.unbalanced}; ${reference.labels.map((l, i) => `label ${i + 1}: rows ${l.rows}, earned ${l.parts.earned}, position ${l.position}`).join('; ')}` : `positions-reference.ts exit ${ran.code} (logs/C-reference.log)`,
  );
} else step('C reference of the positions (the ERP core on the same inputs)', false, {}, 'not run: no positions of the module');

// ═════════════════════════════ D. the comparison per pseudonym × label ═════════════════════════════
const referenceCsv = existsSync(join(referenceDir, 'reference_positions.csv')) ? await readFile(join(referenceDir, 'reference_positions.csv'), 'utf8') : null;
const comparisonFacts = (c: Omit<PositionsComparison, 'differences'>): Record<string, Json> => ({ idSpace: c.space, required: c.required, passes: c.passes, exact: c.exact, toTheCent: c.toTheCent, moduleRows: c.moduleRows, referenceRows: c.referenceRows, keys: c.keys, onModuleOnly: c.onModuleOnly, onReferenceOnly: c.onReferenceOnly, moneyValues: c.moneyValues, differingAt12Decimals: c.moneyDiffering, byHalfACentOrMore: c.aCentOrMore, largest: c.largest, gateDifferences: c.gateDifferences, countDifferences: c.wholeDifferences, keysWithADifference: c.keysWithADifference, perField: c.perField, perLabel: Object.values(c.perLabel) });
const comparisonLine = (c: Omit<PositionsComparison, 'differences'>) => `${c.exact ? 'EXACT' : c.toTheCent ? 'equal to the cent' : 'DIFFERENT'}: keys ${c.keys} (module ${c.moduleRows}, reference ${c.referenceRows}), one side only ${c.onModuleOnly + c.onReferenceOnly}; money values ${c.moneyValues}, differing at 12 decimals ${c.moneyDiffering}, by half a cent or more ${c.aCentOrMore}, largest ${c.largest}; gate differences ${c.gateDifferences}; count differences ${c.wholeDifferences}`;
/** Compares a run of the driver with the reference; writes the differences beside (ids and amounts: outside the repository). */
async function compareRun(name: string, dir: string, space: 'module' | 'reference'): Promise<Omit<PositionsComparison, 'differences'> | null> {
  const path = join(dir, 'positions.csv');
  if (referenceCsv === null || !existsSync(path)) return null;
  const { differences, ...c } = comparePositions(await readFile(path, 'utf8'), referenceCsv, space);
  await mkdir(join(outDir, 'compare'), { recursive: true });
  await writeFile(join(outDir, 'compare', `${name}.csv`), csv(differences));
  return c;
}
const mainComparison = first ? await compareRun('positions', first.dir, 'module') : null;
step('D positions and gate: module = reference, per pseudonym × label, to the cent', mainComparison?.passes === true && reference?.comparison?.passes === true && mainComparison.keys > 0, mainComparison ? comparisonFacts(mainComparison) : {}, mainComparison ? comparisonLine(mainComparison) : 'not run');
const exactComparison = inReferenceIds ? await compareRun('positions-idmap', inReferenceIds.dir, 'reference') : null;
step('D positions and gate in the ids of the reference: at every decimal', exactComparison?.passes === true && exactComparison.keys > 0, exactComparison ? comparisonFacts(exactComparison) : {}, exactComparison ? comparisonLine(exactComparison) : 'not run');

// ═════════════════════════════ E, F. the totals of a label and the invariants ═════════════════════════════
if (first && referenceCsv !== null && existsSync(join(first.dir, 'positions.csv'))) {
  const moduleTotals = labelTotals(await readFile(join(first.dir, 'positions.csv'), 'utf8'), 'positions.csv of the module');
  const referenceTotals = labelTotals(referenceCsv, 'the reference');
  const referenceBy = new Map(referenceTotals.map((t) => [t.label, t]));
  let fieldsApart = 0;
  let largest = 0n;
  const perLabel: Json[] = [];
  for (const [i, m] of moduleTotals.entries()) {
    const r = referenceBy.get(m.label);
    const fields: Record<string, Json> = {};
    for (const f of MONEY) {
      const d = r ? m.sums[f] - r.sums[f] : m.sums[f];
      const abs = d < 0n ? -d : d;
      if (!r || abs >= HALF_CENT) fieldsApart++;
      if (abs > largest) largest = abs;
      fields[f] = { module: usd(m.sums[f]), reference: r ? usd(r.sums[f]) : null };
    }
    if (!r || r.rows !== m.rows || r.allowed !== m.allowed || r.allowedCents !== m.allowedCents) fieldsApart++;
    perLabel.push({ label: i + 1, rows: { module: m.rows, reference: r?.rows ?? null }, openGates: { module: m.allowed, reference: r?.allowed ?? null }, openGatesCents: { module: m.allowedCents, reference: r?.allowedCents ?? null }, totals: fields });
  }
  step('E totals of every part per label: module = reference', fieldsApart === 0 && moduleTotals.length === referenceTotals.length && moduleTotals.length > 0, { labels: perLabel, totalsThatDifferByHalfACentOrMore: fieldsApart, largestDifferenceOfATotal: usd(largest) }, `labels ${moduleTotals.length} / ${referenceTotals.length}; ${MONEY.length} totals, the rows, the open gates and their cents per label: apart ${fieldsApart}; the largest difference of a total ${usd(largest)}`);

  const invariant = (totals: typeof moduleTotals) => ({ rows: totals.reduce((s, t) => s + t.rows, 0), rowsWhosePositionIsNotItsParts: totals.reduce((s, t) => s + t.rowsWhosePositionIsNotItsParts, 0), labelsWhoseSumOfPositionsIsNotTheSumOfTheParts: totals.filter((t) => !t.positionIsTheSumOfTheParts).length });
  const im = invariant(moduleTotals);
  const ir = invariant(referenceTotals);
  const engineModule = first.summary ? first.summary.unbalanced + first.summary.positionsThatAreNotTheSumOfTheirParts : null;
  step(
    'F invariants: position = Σ parts per pseudonym and per label; Σ positions = payable per holder',
    im.rowsWhosePositionIsNotItsParts + im.labelsWhoseSumOfPositionsIsNotTheSumOfTheParts + ir.rowsWhosePositionIsNotItsParts + ir.labelsWhoseSumOfPositionsIsNotTheSumOfTheParts === 0 && engineModule === 0 && reference?.unbalanced === 0 && (first.summary?.labels.every((l) => l.positionIsTheSumOfTheParts) ?? false),
    { module: im, reference: ir, holdersWhosePositionsDoNotAddUpToThePayable: { module: first.summary?.unbalanced ?? null, reference: reference?.unbalanced ?? null }, everyPseudonymOfTheModuleNotOnlyTheListed: { positionsThatAreNotTheSumOfTheirParts: first.summary?.positionsThatAreNotTheSumOfTheirParts ?? null, labelsWhoseSumIsTheSumOfTheParts: first.summary?.labels.filter((l) => l.positionIsTheSumOfTheParts).length ?? null } },
    `module: ${im.rows} rows, position ≠ Σ parts ${im.rowsWhosePositionIsNotItsParts}, labels whose Σ positions ≠ Σ parts ${im.labelsWhoseSumOfPositionsIsNotTheSumOfTheParts}; reference: ${ir.rows} rows, ${ir.rowsWhosePositionIsNotItsParts}, ${ir.labelsWhoseSumOfPositionsIsNotTheSumOfTheParts}; holders whose Σ positions ≠ payable: module ${first.summary?.unbalanced ?? '?'}, reference ${reference?.unbalanced ?? '?'}`,
  );
} else {
  step('E totals of every part per label: module = reference', false, {}, 'not run');
  step('F invariants: position = Σ parts per pseudonym and per label; Σ positions = payable per holder', false, {}, 'not run');
}

// ═════════════════════════════ G. the accruals, like with like ═════════════════════════════
{
  const pairs = pairMap(erpExport, zeroExport);
  const ids = (space: 'module' | 'reference'): Ids => ({
    labelOf: (zeroLabelId) => pairs.labelOfZero.get(zeroLabelId) ?? `?L:${zeroLabelId}`,
    artistOf: (participantId) => (space === 'reference' ? participantId : (pairs.nickOfZero.get(pairs.zeroCanon(participantId)) ?? `z:${pairs.zeroCanon(participantId)}`)),
  });
  const withRecords = join(referenceDir, 'accruals');
  const sides = async (dir: string): Promise<SideFiles | null> => (existsSync(join(dir, 'label_months.csv')) && existsSync(join(dir, 'pseudonyms.csv')) ? { labelMonths: await readFile(join(dir, 'label_months.csv'), 'utf8'), pseudonyms: await readFile(join(dir, 'pseudonyms.csv'), 'utf8') } : null);
  const ref = await sides(withRecords);
  const moduleSide = await sides(join(gDir, 'dump-default'));
  const moduleInReferenceIds = await sides(join(gDir, 'dump-default-idmap'));
  const a = reference?.accruals ?? null;
  if (ref && moduleSide && moduleInReferenceIds && a) {
    const c: Comparison = compareSides(moduleSide, ref, ids('module'));
    const exact: Comparison = compareSides(moduleInReferenceIds, ref, ids('reference'));
    // the reference of step A got no advertising record: are its two files the files of the reference that got them?
    const withoutRecords = join(gDir, 'reference');
    const sameBytes = ['label_months.csv', 'pseudonyms.csv'].every((f) => existsSync(join(withoutRecords, f)) && sha256(join(withoutRecords, f)) === sha256(join(withRecords, f)));
    step(
      'G accruals, like with like: the module against the reference that got the same advertising records',
      c.toTheCent && exact.exact && c.labelMonths.module === LABEL_MONTHS && a.labelMonths === LABEL_MONTHS && a.labelMonthsNotReconciled === 0 && a.unitsThatDifferFromThePositionsRun === 0 && (a.unitsThatDifferWithoutTheRecords > 0 || sameBytes),
      {
        whatTheAdvertisingRecordsChangeInTheAccrualsOfTheReference: { units: a.units, unitsThatDiffer: a.unitsThatDifferWithoutTheRecords, reconciliationRowsThatDiffer: a.reconciliationRowsThatDiffer, theTwoFilesOfTheReferenceAreTheSameByteForByte: sameBytes },
        advertisingResultsByStatus: a.adResults, advertisingRecordsThatChargeAPseudonym: a.adRecordsCharged,
        labelMonths: { module: c.labelMonths.module, reference: c.labelMonths.reference, values: c.labelMonths.stats.values, differing: c.labelMonths.stats.differing, aCentOrMore: c.labelMonths.stats.aCentOrMore, largest: usd(c.labelMonths.stats.largest) },
        totals: Object.fromEntries(Object.entries(c.labelMonths.totals).map(([f, t]) => [f, { module: usd(t.module), reference: usd(t.reference) }])),
        pseudonymLabelMonths: { keys: c.pseudonyms.keys, keysOnOneSideOnly: c.pseudonyms.keysOnOneSideOnly, differing: c.pseudonyms.stats.differing, aCentOrMore: c.pseudonyms.stats.aCentOrMore, largest: usd(c.pseudonyms.stats.largest) },
        inTheIdsOfTheReference: { exact: exact.exact, differing: exact.labelMonths.stats.differing + exact.pseudonyms.stats.differing },
      },
      `the advertising records in the accruals of the reference: of ${a.units} units ${a.unitsThatDifferWithoutTheRecords} differ, reconciliation rows that differ ${a.reconciliationRowsThatDiffer}, the two files equal the reference without records byte for byte: ${sameBytes}; module against the reference WITH the records: label-months ${c.labelMonths.module} / ${c.labelMonths.reference}, by a cent or more ${c.labelMonths.stats.aCentOrMore}; pseudonym × label × month ${c.pseudonyms.keys}, one side only ${c.pseudonyms.keysOnOneSideOnly}, by a cent or more ${c.pseudonyms.stats.aCentOrMore}; in the ids of the reference ${exact.exact ? 'EXACT' : 'DIFFERENT'}`,
    );
  } else step('G accruals, like with like: the module against the reference that got the same advertising records', false, {}, 'not run: a file of one of the sides is missing');
}

// ═════════════════════════════ H. the control of the engine package ═════════════════════════════
{
  const control = g?.steps['7 control of the engine package'];
  step('H control: the engine package on the rows of the ERP = calculate() and the balances of the ERP', control?.ok === true && control.differences === 0, { ...(control ?? {}) }, control ? `differences ${JSON.stringify(control.differences)} by kind ${JSON.stringify(control.byKind)}; ${JSON.stringify(control.engineSyncCheck)}` : 'not run');
}

// ═════════════════════════════ I, J. the writes, and the copy back ═════════════════════════════
interface WriteCheck {
  problems: number;
  rowsWritten: Record<string, number>;
  labels: ({ label: number } & Record<string, Json>)[];
}
/** The copy rebuilt and loaded (steps 1–3 of `accept-g.ts`), then the driver again: its file must be the first one. */
async function rebuildAndDump(name: string, why: string): Promise<boolean> {
  const dir = join(outDir, `rebuild-${name}`);
  const built = await erpScript(`J-rebuild-${name}`, 'real/accept-g.ts', ['--build-only', '--work', work, '--out', dir, '--log', logPath, '--tag', TAG, '--zero', zeroRoot, ...(withPromo ? ['--promo'] : []), ...(allowDirty ? ['--allow-dirty'] : [])], `${at}/${work} (DROP, CREATE, pg_restore, the migrations of the branch, the loads) + ${at}/erp, ${at}/parity_2026_11_25 (read only)`);
  const s = await json<GSummary>(join(dir, 'summary.json'));
  const again = built.code === 0 ? await dumpPositions(`positions-${name}`, 'module') : null;
  const c = again ? await compareRun(`positions-${name}`, again.dir, 'module') : null;
  const sameBytes = !!first && !!again && existsSync(join(again.dir, 'positions.csv')) && sha256(join(first.dir, 'positions.csv')) === sha256(join(again.dir, 'positions.csv'));
  // what the copy holds now: the loaded rows only
  const copy = createPostgres({ ...workTarget, ...READ_ONLY });
  let state: { operations: number; writtenHere: number; holds: number; payees: number; answers: number; ads: number; events: number } | null = null;
  try {
    logCommand(logPath, TAG, `pg ${workTarget.user}@${at}/${work}: the row counts of the six tables of the positions  [read only]`, `${at}/${work}`);
    const r = (
      await copy.pool.query<{ operations: string; written_here: string; holds: string; payees: string; answers: string; ads: string; events: string }>(
        `SELECT (SELECT count(*) FROM royalty_operations)::text AS operations, (SELECT count(*) FROM royalty_operations WHERE source_system <> 'erp')::text AS written_here, (SELECT count(*) FROM royalty_holds)::text AS holds,
                (SELECT count(*) FROM royalty_payees)::text AS payees, (SELECT count(*) FROM royalty_payout_answers)::text AS answers, (SELECT count(*) FROM royalty_ad_expenses)::text AS ads, (SELECT count(*) FROM royalty_change_events)::text AS events`,
      )
    ).rows[0];
    if (r) state = { operations: Number(r.operations), writtenHere: Number(r.written_here), holds: Number(r.holds), payees: Number(r.payees), answers: Number(r.answers), ads: Number(r.ads), events: Number(r.events) };
  } finally {
    await copy.close();
  }
  return step(
    `J the copy rebuilt ${why}`,
    built.code === 0 && s?.passed === true && c?.passes === true && sameBytes && state?.writtenHere === 0 && state.events === 0,
    { exitCode: built.code, seconds: built.seconds, steps: s ? Object.fromEntries(Object.entries(s.steps).map(([k, v]) => [k, v.ok])) : null, positionsEqualTheReferenceToTheCent: c?.passes ?? null, fileOfTheDriverEqualsTheFirstRunByteForByte: sameBytes, rows: state },
    `rebuild exit ${built.code}; the positions equal the reference to the cent: ${c?.passes ?? '?'}; the file of the driver equals the first run byte for byte: ${sameBytes}; rows: ${JSON.stringify(state)}`,
  );
}

const readyForWrites = failures.length === 0 && !!first;
if (readyForWrites) {
  const dir = join(outDir, 'writes');
  const ran = await zeroScript('I-writes', 'settlements-check.ts', ['--out', dir, '--write'], {}, 'WRITES the working copy: payouts, operations, holds, payees, answers of the check; the copy is rebuilt after it');
  const w = ran.code === 0 || ran.code === 1 ? await json<WriteCheck>(join(dir, 'settlements-check.json')) : null;
  const fact = (l: Record<string, Json>, name: string): Record<string, Json> | null => (typeof l[name] === 'object' && l[name] !== null && !Array.isArray(l[name]) ? l[name] : null);
  const paid = (w?.labels ?? []).filter((l) => fact(l, 'payout')?.positionAfterIsBeforeLessAmount === true && fact(l, 'payout')?.paidUpByAmount === true && fact(l, 'payout')?.oneRow === true);
  const refusedOnLoadedHold = (w?.labels ?? []).filter((l) => fact(l, 'payoutOnLoadedHold')?.refused === 'royalty_payout_hold' && fact(l, 'payoutOnLoadedHold')?.nothingWritten === true);
  const refusedOnNewHold = (w?.labels ?? []).filter((l) => fact(l, 'hold')?.payoutWhileHeld === 'royalty_payout_hold' && fact(l, 'hold')?.nothingWrittenWhileHeld === true);
  step(
    'I writes at service level: a payout lowers the position by its amount; a payout on hold is refused',
    ran.code === 0 && !!w && w.problems === 0 && paid.length > 0 && refusedOnLoadedHold.length + refusedOnNewHold.length > 0,
    { exitCode: ran.code, seconds: ran.seconds, problems: w?.problems ?? null, rowsWritten: w?.rowsWritten ?? null, labelsWithAPayoutThatLoweredThePositionByItsAmount: paid.map((l) => l.label), labelsWithAPayoutRefusedOnALoadedHold: refusedOnLoadedHold.map((l) => l.label), labelsWithAPayoutRefusedOnAHoldSetByTheCheck: refusedOnNewHold.map((l) => l.label), labels: (w?.labels ?? null) as Json },
    w ? `problems ${w.problems}; rows written ${JSON.stringify(w.rowsWritten)}; a payout the gate allows lowered the position by exactly its amount in ${paid.length} label(s); a payout of a pseudonym on hold refused, nothing written: a loaded hold in ${refusedOnLoadedHold.length} label(s), a hold set by the check in ${refusedOnNewHold.length}` : `settlements-check.ts exit ${ran.code} (logs/I-writes.log)`,
  );
  // the copy is rebuilt whatever the check said: its rows must not stay
  await rebuildAndDump('after-writes', 'after the writes');
} else step('I writes at service level: a payout lowers the position by its amount; a payout on hold is refused', false, {}, 'not run: an earlier step failed (nothing was written)');

// ═════════════════════════════ the sensitivity: the acceptance can fail ═════════════════════════════
if (withSensitivity) {
  if (failures.length > 0) step('sensitivity', false, {}, 'not run: the acceptance itself failed');
  else {
    const writer = createPostgres({ ...workTarget, max: 1 });
    let changed: number;
    try {
      const where = (await writer.pool.query<{ db: string }>('SELECT current_database() AS db')).rows[0]?.db;
      if (where !== work) throw new Error('accept-p: refused, connected to another database');
      if (withPromo) {
        // spec_реклама_по_isrc §7.4: one promo row changes by one dollar — a remainder row of a pseudonym charged in full,
        // which the core always puts on that pseudonym (an ISRC row may find no split and stay the label's)
        logCommand(logPath, TAG, `pg ${workTarget.user}@${at}/${work}: UPDATE royalty_ad_expenses SET amount_cents = amount_cents + 100 of ONE promo remainder row (the sensitivity change)  [WRITE]`, `${at}/${work}`);
        changed = (await writer.pool.query(`UPDATE royalty_ad_expenses SET amount_cents = amount_cents + 100 WHERE id = (SELECT id FROM royalty_ad_expenses WHERE source_system = 'promo' AND isrc IS NULL AND participant_id IS NOT NULL AND recovery_percent = 100 AND deactivated_at IS NULL ORDER BY amount_cents DESC, id LIMIT 1)`)).rowCount ?? 0;
      } else {
        logCommand(logPath, TAG, `pg ${workTarget.user}@${at}/${work}: UPDATE royalty_operations SET amount_cents = amount_cents + 100 (one dollar, the sign of the row kept) of ONE loaded payout (the sensitivity change)  [WRITE]`, `${at}/${work}`);
        changed = (await writer.pool.query(`UPDATE royalty_operations SET amount_cents = amount_cents + 100 * sign(amount_cents) WHERE id = (SELECT id FROM royalty_operations WHERE kind = 'payout' AND area = 'master' AND deactivated_at IS NULL AND source_system = 'erp' ORDER BY id LIMIT 1)`)).rowCount ?? 0;
      }
    } finally {
      await writer.close();
    }
    if (changed !== 1) step('sensitivity change', false, { rowsUpdated: changed }, 'no operation was changed');
    else {
      step('sensitivity change', true, { rowsUpdated: changed }, withPromo ? 'the amount of one promo remainder row changed by one dollar in the working copy' : 'the amount of one loaded payout changed by one dollar in the working copy');
      const run = await dumpPositions('positions-changed', 'module');
      const c = await compareRun('positions-changed', run.dir, 'module');
      const fails = !!c && !c.passes;
      // the copy is rebuilt whatever the comparison said: the change must not stay
      const back = await rebuildAndDump('after-sensitivity', 'after the sensitivity change');
      step('sensitivity', fails && back, { withTheChange: c ? comparisonFacts(c) : null, rebuiltAndPassesAgain: back }, `with the change the acceptance ${fails ? 'FAILS as it must' : 'did NOT fail'} (${c ? `${c.aCentOrMore} values differ by half a cent or more, gate differences ${c.gateDifferences}, keys with a difference ${c.keysWithADifference}` : 'no comparison'}); after the rebuild it ${back ? 'passes, byte for byte' : 'does NOT pass'}`);
    }
  }
}

// ═════════════════════════════ for information, and the summary ═════════════════════════════
const information = reference?.erpPositions ?? null;
if (information && typeof information === 'object' && !Array.isArray(information) && Array.isArray(information.labels)) {
  console.log('\nFOR INFORMATION (not a condition): the positions of the module against the positions of the ERP on its own data');
  const order = new Map((first?.summary?.labels ?? []).map((l, i) => [l.labelId, i + 1]));
  for (const l of information.labels as Record<string, Json>[]) {
    console.log(`  label ${order.get(String(l.zeroLabelId)) ?? '?'}: paired pseudonyms ${JSON.stringify(l.pairedPseudonyms)}; the same payable to the cent ${JSON.stringify(l.samePayableToTheCent)}, another ${JSON.stringify(l.payableDiffers)}; payable: module ${JSON.stringify(l.payableOfTheModule)}, ERP ${JSON.stringify(l.payableOfTheErp)}, Σ |difference| ${JSON.stringify(l.absolutePayableDifference)}; position: module − ERP ${JSON.stringify(l.positionDifference)}`);
  }
}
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
      zeroErp: { branch, head, uncommittedFiles: dirty === '' ? 0 : dirty.split('\n').length },
      startedFromTheDump: !keepWork,
      promoRowsOfTheMarketingExport: withPromo,
      sensitivityRun: withSensitivity,
      steps,
      forInformationOnly: information,
    },
    null,
    2,
  ) + '\n',
);
console.log(`\naccept-p: ${passed ? 'PASSED' : `FAILED (${failures.join(', ')})`}; summary.json and logs/ in ${outDir} (${elapsed()})`);
process.exit(passed ? 0 : 1);
