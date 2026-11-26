/**
 * Advertising by ISRC (spec_реклама_по_isrc.md), stages 1–3: the promo rows of the marketing export of zero-erp →
 * `royalty_ad_expenses` of a LOCAL copy of zero-erp, with `source_system = 'promo'`; the ERP rows they replace are
 * deactivated (`deactivated_reason` names this job), never deleted. The plan is `promo-plan.ts`.
 *
 * Reads: the frozen export (`--promo`, sha256 checked against `SHA256SUMS` beside it), the payment export for the
 * control (`--payments`, optional), the Main mapping of the ERP ads (`--mapping`, the month of spending), the ERP
 * (`ads.expenses`, `owners.artists`: a read-only session, SELECT only, `org_id = $1`), the pair map of the parity kit,
 * the pristine copy `parity_2026_11_25` (the split history and the label names, READ ONLY transaction) and the target
 * copy (its catalog and the rows of the ads table, read only). Writes: ONLY `royalty_ad_expenses` of `parity_work_*`
 * (or `parity_view_*` with `--view`) on 127.0.0.1:5432 — the rows with `source_system = 'promo'`, and
 * `deactivated_at` / `deactivated_reason` of the ERP rows the plan replaces (and back, if a row is no longer replaced).
 *
 * The ERP rows themselves must be in the copy first (`load-settlements.ts --apply`): the plan replaces rows it finds.
 *
 * Dry run by default. stdout holds counters and totals per month and label only. `--out` (outside the repository) gets
 * `promo_load_summary.json`; `--lists` (outside the repository) gets the operator lists: promo rows not loaded (with the
 * manager), the remainders per pseudonym, the replaced ERP rows.
 *
 *   npx tsx packages/backend/scripts/zero-sandbox/real/load-promo-ads.ts [--work parity_work_2026_11_25] [--view]
 *     [--apply] [--promo <csv>] [--payments <csv>] [--mapping <json>] [--out <dir>] [--lists <dir>]
 *     [--log <commands.log>] [--tag <tag>] [--org <id>] [--erp-export <file>] [--zero-export <file>]
 */
import { createHash } from 'node:crypto';
import { createReadStream, readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { Decimal } from '../../../src/shared/money';
import { createPostgres, postgresConfigFromEnv } from '../../../src/shared/postgres';
import { DEFAULT_OPTIONS, historyOf, readMainRows, withParity } from './adapter-main';
import { logCommand } from './command-log';
import { pairMap } from './pairs';
import { DEFAULT_PROMO_OPTIONS, PROMO_LOADED, PROMO_REASONS, PROMO_SOURCE_SYSTEM, REPLACED_REASON, centsByReason, planPromo, spendMonths } from './promo-plan';
import { readPayments, readPromo } from './promo-source';
import { SOURCE_SYSTEM, TABLES, contextOf, diffRows, insertSql, planAds, readSql, settlementTargets, storedRow, updateSql, usd, type Column, type Row } from './settlements-plan';
import { readCopyCatalog, readErpAdRefs, readErpSettlements } from './settlements-source';
import { DEFAULT_VIEW_DATABASE, DEFAULT_WORK_DATABASE } from './work-copy';

const REPO_ROOT = resolve(import.meta.dirname, '..', '..', '..', '..', '..');
const ZERO_DIR = join(REPO_ROOT, 'data', 'mvp-load', 'integration-zero');
const REAL_DIR = join(ZERO_DIR, '2026-11-25-real');
export const PROMO_JOB_DIR = join(ZERO_DIR, '2026-11-26-a');
export const PROMO_EXPORT = join(PROMO_JOB_DIR, 'input', 'marketing-promo-expenses.csv');
export const PAYMENT_EXPORT = join(PROMO_JOB_DIR, 'input', 'marketing-payment-operations.csv');
export const ADS_MAPPING = join(REPO_ROOT, 'data', 'mvp-load', 'ads', 'main_ads_mapping.json');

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
const csv = (rows: (string | number | null)[][]) => rows.map((r) => r.map((c) => (/[;"\n]/.test(String(c ?? '')) ? `"${String(c ?? '').replaceAll('"', '""')}"` : String(c ?? ''))).join(';')).join('\n') + '\n';

/** The sha256 of a frozen export must be the one written beside it in `SHA256SUMS`. */
async function assertFrozen(path: string): Promise<string> {
  const sums = readFileSync(join(dirname(path), 'SHA256SUMS'), 'utf8');
  const want = sums.split('\n').map((l) => l.trim().split(/\s+/)).find((p) => p[1] && basename(p[1]) === basename(path))?.[0];
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  const got = hash.digest('hex');
  if (!want || want !== got) throw new Error(`load-promo-ads: ${basename(path)} is not the frozen export (SHA256SUMS)`);
  return got;
}

try {
  process.loadEnvFile(join(REPO_ROOT, '.env')); // the ERP's own .env; does not override variables already set
} catch {
  // no .env: the variables may come from the environment
}
const argv = process.argv.slice(2);
const kind = takeFlag(argv, '--view') ? 'view' : 'work';
const work = takeValue(argv, '--work') ?? (kind === 'view' ? DEFAULT_VIEW_DATABASE : DEFAULT_WORK_DATABASE);
const apply = takeFlag(argv, '--apply');
const promoPath = resolve(takeValue(argv, '--promo') ?? PROMO_EXPORT);
const paymentsArg = takeValue(argv, '--payments');
const paymentsPath = paymentsArg === 'none' ? null : resolve(paymentsArg ?? PAYMENT_EXPORT);
const mappingPath = resolve(takeValue(argv, '--mapping') ?? ADS_MAPPING);
const outDir = resolve(takeValue(argv, '--out') ?? join(PROMO_JOB_DIR, 'load'));
const listsDir = resolve(takeValue(argv, '--lists') ?? join(PROMO_JOB_DIR, 'lists'));
const logArg = takeValue(argv, '--log');
const logPath = logArg === undefined ? undefined : resolve(logArg);
const TAG = takeValue(argv, '--tag') ?? 'promo load';
const org = takeValue(argv, '--org') ?? process.env.ERP_ORG ?? process.env.ERP_DEFAULT_ORG;
const erpExport = resolve(takeValue(argv, '--erp-export') ?? join(REAL_DIR, 'erp_export.csv'));
const zeroExport = resolve(takeValue(argv, '--zero-export') ?? join(REAL_DIR, 'zero_export.csv'));
if (argv.length > 0) throw new Error(`Unknown arguments: ${argv.join(' ')}`);
if (!org) throw new Error('load-promo-ads: no organization (--org, ERP_ORG or ERP_DEFAULT_ORG)');
for (const dir of [outDir, listsDir]) if (!relative(REPO_ROOT, dir).startsWith('data/') && !relative(REPO_ROOT, dir).startsWith('..')) throw new Error('load-promo-ads: --out and --lists must be outside the tracked tree (under data/ or outside the repository)');

const promoSha = await assertFrozen(promoPath);
const paymentsSha = paymentsPath === null ? null : await assertFrozen(paymentsPath);
const promo = await readPromo(promoPath);
const payments = paymentsPath === null ? [] : await readPayments(paymentsPath);
const mapping = JSON.parse(readFileSync(mappingPath, 'utf8')) as { records: { source: string; row: number; spendMonth: string | null; charged: string; gross: string }[] };

const targets = settlementTargets(postgresConfigFromEnv(), work, kind);
const READ_ONLY = { options: '-c default_transaction_read_only=on', max: 2 };
const at = `${targets.copy.host}:${targets.copy.port}`;

// ───────── the ERP: its ad records and their references, read only ─────────
const erpDb = createPostgres({ ...targets.erp, ...READ_ONLY });
let erp: Awaited<ReturnType<typeof readErpSettlements>>;
let refs: Map<string, string | null>;
try {
  logCommand(logPath, TAG, `pg ${targets.erp.user}@${at}/${targets.erp.database}: SELECT of ads.expenses (with external_ref), owners.artists  [read only session]`, `${at}/${targets.erp.database}`);
  const session = await erpDb.pool.query<{ ro: string }>("SELECT current_setting('default_transaction_read_only') AS ro");
  if (session.rows[0]?.ro !== 'on') throw new Error('load-promo-ads: refused, the ERP session is not read only');
  const client = await erpDb.pool.connect();
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const q = (sql: string, params?: unknown[]) => client.query(sql, params).then((r) => r.rows as never);
    erp = await readErpSettlements(q, org);
    refs = await readErpAdRefs(q, org);
  } finally {
    await client.query('ROLLBACK').catch(() => undefined);
    client.release();
  }
} finally {
  await erpDb.close();
}

// ───────── the pristine copy: the split history and the names of the labels ─────────
logCommand(logPath, TAG, `pg ${targets.erp.user}@${at}/parity_2026_11_25: the rows of adapter-main.ts  [READ ONLY transaction, rolled back]`, `${at}/parity_2026_11_25`);
const main = await withParity(readMainRows);
const history = historyOf(main, DEFAULT_OPTIONS);
const tenantLabel = main.labels.find((l) => l.name === DEFAULT_PROMO_OPTIONS.tenant);
if (!tenantLabel) throw new Error('load-promo-ads: the copy has no label of the tenant');

// ───────── the target copy: its catalog and the rows of the ads table ─────────
const pairs = pairMap(erpExport, zeroExport);
const columns: readonly Column[] = TABLES.ads.columns;
const copy = createPostgres({ ...targets.copy, ...READ_ONLY });
let catalog: Awaited<ReturnType<typeof readCopyCatalog>>;
let existing: Row[];
let erpState: { id: string; off: boolean; reason: string | null }[];
try {
  logCommand(logPath, TAG, `pg ${targets.copy.user}@${at}/${work}: labels, tracks, participants, royalty_ad_expenses  [read only session]`, `${at}/${work}`);
  const where = await copy.pool.query<{ db: string; ro: string }>("SELECT current_database() AS db, current_setting('default_transaction_read_only') AS ro");
  if (where.rows[0]?.db !== work || where.rows[0]?.ro !== 'on') throw new Error('load-promo-ads: refused, the session of the copy is not the read-only one asked for');
  const client = await copy.pool.connect();
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    catalog = await readCopyCatalog((sql, params) => client.query(sql, params).then((r) => r.rows as never));
    existing = (await client.query<Record<string, string | null>>(readSql('ads'), [PROMO_SOURCE_SYSTEM])).rows.map((r) => storedRow(columns, r));
    erpState = (await client.query<{ id: string; off: boolean; reason: string | null }>(`SELECT id, deactivated_at IS NOT NULL AS off, deactivated_reason AS reason FROM ${TABLES.ads.table} WHERE source_system = $1 ORDER BY id`, [SOURCE_SYSTEM])).rows;
  } finally {
    await client.query('ROLLBACK').catch(() => undefined);
    client.release();
  }
} finally {
  await copy.close();
}

// ───────── the plan ─────────
const ctx = contextOf(catalog, pairs, erp.artists);
const erpPlan = planAds(erp.ads, ctx);
const spend = spendMonths(mapping, refs);
const plan = planPromo(promo, erpPlan.rows, (id) => spend.get(id), ctx.isTrack, history, { ...DEFAULT_PROMO_OPTIONS, tenantLabelId: tenantLabel.id });
const erpIds = new Set(erpState.map((r) => r.id));
const missing = erpPlan.rows.filter((r) => !erpIds.has(r.id)).length;
if (missing > 0 && apply) throw new Error(`load-promo-ads: ${missing} ERP ad rows of the plan are not in the copy: run load-settlements.ts --apply first`);
if (missing > 0) console.log(`warning: ${missing} ERP ad rows of the plan are not in the copy yet (load-settlements.ts --apply loads them); a write would refuse`);
const replaced = new Set(plan.replaced);
const toDeactivate = erpState.filter((r) => replaced.has(r.id) && !(r.off && r.reason === REPLACED_REASON)).map((r) => r.id);
const toReactivate = erpState.filter((r) => !replaced.has(r.id) && r.off && r.reason === REPLACED_REASON).map((r) => r.id);
const foreignOff = erpState.filter((r) => replaced.has(r.id) && r.off && r.reason !== REPLACED_REASON).length;
if (foreignOff > 0) throw new Error(`load-promo-ads: ${foreignOff} ERP rows to replace are deactivated for another reason: refused`);
const change = diffRows(columns, plan.rows, existing);

// ───────── the report: counters and totals per month and label only ─────────
const byReason = centsByReason(plan.outcomes);
const monthsOf = <T>(items: readonly T[], monthOf: (x: T) => string | null, keyOf: (x: T) => string, centsOf: (x: T) => bigint) => {
  const m = new Map<string, Map<string, bigint>>();
  for (const x of items) {
    const month = monthOf(x) ?? '?';
    const row = m.get(month) ?? new Map<string, bigint>();
    row.set(keyOf(x), (row.get(keyOf(x)) ?? 0n) + centsOf(x));
    m.set(month, row);
  }
  return Object.fromEntries([...m].sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => [k, Object.fromEntries([...v].sort(([a], [b]) => (a < b ? -1 : 1)).map(([kk, c]) => [kk, usd(c.toString())]))]));
};
const erpById = new Map(erpPlan.rows.map((r) => [r.id, r]));
const unknownSpend = erpPlan.rows.filter((r) => !spend.has(r.source_object_id as string)).length;
const positive = plan.remainders.filter((r) => r.remainderCents > 0n);
const negative = plan.remainders.filter((r) => r.remainderCents < 0n);
const sumB = (xs: readonly bigint[]) => xs.reduce((a, b) => a + b, 0n);
const flaggedFromIsrc = plan.remainders.filter((r) => r.erpCentsNotRecovered > 0n).reduce((a, r) => a.add(r.fromIsrc), new Decimal(0));
const report = {
  inputs: { promoSha256: promoSha, paymentsSha256: paymentsSha, promoRows: promo.length, paymentRows: payments.length, mapping: relative(REPO_ROOT, mappingPath) },
  options: DEFAULT_PROMO_OPTIONS,
  promo: {
    outcomes: Object.fromEntries(PROMO_REASONS.map((r) => [r, plan.outcomes.filter((o) => o.reason === r).length])),
    usdByReason: Object.fromEntries(PROMO_REASONS.map((r) => [r, usd(byReason[r].toString())])),
    usdTotal: usd(sumB(Object.values(byReason)).toString()),
    usdLoaded: usd(sumB(PROMO_LOADED.map((r) => byReason[r])).toString()),
    byMonth: monthsOf(plan.outcomes, (o) => o.month, (o) => o.reason, (o) => o.cents),
    isrcRows: plan.rows.filter((r) => r.isrc !== null).length,
    allocationOfIsrcRows: plan.allocation,
  },
  payments: {
    byStatus: Object.fromEntries([...new Set(payments.map((p) => p.status))].sort().map((s) => [s, payments.filter((p) => p.status === s).length])),
    paidUsdByMonthAndTenant: monthsOf(payments.filter((p) => p.status === 'Paid'), (p) => p.month, (p) => p.tenant, (p) => p.usdCents ?? 0n),
    paidWithoutUsdValue: payments.filter((p) => p.status === 'Paid' && p.usdCents === null).length,
  },
  erp: {
    rowsPlanned: erpPlan.rows.length,
    rowsWithoutSpendMonth: unknownSpend,
    replaced: plan.replaced.length,
    replacedUsdBySpendMonth: monthsOf(plan.replaced.map((id) => erpById.get(id) as Row), (r) => spend.get(r.source_object_id as string) ?? null, (r) => (/^0(\.0*)?$/.test(r.recovery_percent as string) ? 'not recovered' : 'recovered'), (r) => BigInt(r.amount_cents as string)),
  },
  remainders: {
    keys: plan.remainders.length,
    positive: { keys: positive.length, usd: usd(sumB(positive.map((r) => r.remainderCents)).toString()) },
    negative: { keys: negative.length, usd: usd(sumB(negative.map((r) => r.remainderCents)).toString()) },
    rows: plan.rows.filter((r) => r.isrc === null).length,
    usdRows: usd(sumB(plan.rows.filter((r) => r.isrc === null).map((r) => BigInt(r.amount_cents as string))).toString()),
    fromIsrcOnFlaggedNickMonths: flaggedFromIsrc.toFixed(2),
    erpOnNickMonthsWithoutIsrcPart: usd(sumB(plan.remainders.filter((r) => r.fromIsrc.isZero()).map((r) => r.erpCents)).toString()),
  },
  table: { promoRowsBefore: existing.length, insert: change.insert.length, update: change.update.length, unchanged: change.unchanged, remove: change.remove.length, erpDeactivate: toDeactivate.length, erpReactivate: toReactivate.length },
};

console.log(`load-promo-ads: ${work}, ${apply ? 'APPLY' : 'dry run'}; promo export ${promo.length} rows (sha256 ${promoSha.slice(0, 8)}…), payments ${payments.length}`);
console.log(`promo outcomes ${JSON.stringify(report.promo.outcomes)}`);
console.log(`  USD by outcome ${JSON.stringify(report.promo.usdByReason)}; total ${report.promo.usdTotal}, into ISRC rows ${report.promo.usdLoaded}`);
console.log(`  ISRC rows ${report.promo.isrcRows}; the core allocates them ${JSON.stringify(plan.allocation)}`);
console.log(`ERP ad rows planned ${erpPlan.rows.length}, without a month of spending ${unknownSpend}; replaced ${plan.replaced.length}`);
console.log(`remainders: ${plan.remainders.length} pseudonym × month; positive ${positive.length} for ${report.remainders.positive.usd}, negative ${negative.length} for ${report.remainders.negative.usd}; rows ${report.remainders.rows} for ${report.remainders.usdRows}; ISRC money on flagged nickname-months ${report.remainders.fromIsrcOnFlaggedNickMonths}`);
console.log(`${TABLES.ads.table}: promo rows ${existing.length}; a run would insert ${change.insert.length}, update ${change.update.length}, leave ${change.unchanged}, delete ${change.remove.length}; ERP rows to deactivate ${toDeactivate.length}, to reactivate ${toReactivate.length}`);

// ───────── the write ─────────
let after: { promoRows: number; erpDeactivated: number; secondRun: { insert: number; update: number; remove: number } } | null = null;
if (apply) {
  const target = createPostgres({ ...targets.copy, max: 1 });
  try {
    logCommand(logPath, TAG, `pg ${targets.copy.user}@${at}/${work}: one transaction, rows with source_system = '${PROMO_SOURCE_SYSTEM}' of ${TABLES.ads.table}; deactivated_at of the replaced rows of '${SOURCE_SYSTEM}'  [WRITE]`, `${at}/${work}`);
    const client = await target.pool.connect();
    try {
      const where = await client.query<{ db: string }>('SELECT current_database() AS db');
      if (where.rows[0]?.db !== work) throw new Error('load-promo-ads: refused, connected to another database');
      await client.query('BEGIN');
      try {
        const params = (r: Row) => [r.id, ...columns.map((c) => r[c.name] ?? null), PROMO_SOURCE_SYSTEM];
        if (change.remove.length > 0) await client.query(`DELETE FROM ${TABLES.ads.table} WHERE source_system = $1 AND id = ANY($2::text[])`, [PROMO_SOURCE_SYSTEM, change.remove]);
        for (const r of change.update) await client.query(updateSql('ads'), params(r));
        for (const r of change.insert) await client.query(insertSql('ads'), params(r));
        if (toDeactivate.length > 0) await client.query(`UPDATE ${TABLES.ads.table} SET deactivated_at = now(), deactivated_reason = $3, updated_at = now() WHERE source_system = $1 AND id = ANY($2::text[])`, [SOURCE_SYSTEM, toDeactivate, REPLACED_REASON]);
        if (toReactivate.length > 0) await client.query(`UPDATE ${TABLES.ads.table} SET deactivated_at = NULL, deactivated_reason = NULL, updated_at = now() WHERE source_system = $1 AND id = ANY($2::text[]) AND deactivated_reason = $3`, [SOURCE_SYSTEM, toReactivate, REPLACED_REASON]);
        const now = (await client.query<Record<string, string | null>>(readSql('ads'), [PROMO_SOURCE_SYSTEM])).rows.map((r) => storedRow(columns, r));
        const again = diffRows(columns, plan.rows, now);
        const off = (await client.query<{ id: string }>(`SELECT id FROM ${TABLES.ads.table} WHERE source_system = $1 AND deactivated_reason = $2 ORDER BY id`, [SOURCE_SYSTEM, REPLACED_REASON])).rows.map((r) => r.id);
        if (again.insert.length + again.update.length + again.remove.length > 0) throw new Error('load-promo-ads: the promo rows differ from the plan after the write');
        if (off.join(',') !== plan.replaced.join(',')) throw new Error('load-promo-ads: the deactivated ERP rows differ from the plan after the write');
        after = { promoRows: now.length, erpDeactivated: off.length, secondRun: { insert: again.insert.length, update: again.update.length, remove: again.remove.length } };
        await client.query('COMMIT');
      } catch (e) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw e;
      }
    } finally {
      client.release();
    }
  } finally {
    await target.close();
  }
  console.log(`written: inserted ${change.insert.length}, updated ${change.update.length}, deleted ${change.remove.length}; ERP rows deactivated ${toDeactivate.length}, reactivated ${toReactivate.length}; the table equals the plan (promo rows ${after?.promoRows}, replaced ERP rows ${after?.erpDeactivated})`);
} else {
  console.log('dry run: nothing was written (--apply writes)');
}

// ───────── the files (outside the repository) ─────────
await mkdir(outDir, { recursive: true });
await mkdir(listsDir, { recursive: true });
await writeFile(join(outDir, 'promo_load_summary.json'), JSON.stringify({ work, applied: apply, ...report, after }, null, 2) + '\n');
const byId = new Map(promo.map((p) => [p.id, p]));
await writeFile(
  join(listsDir, 'promo_not_loaded.csv'),
  csv([['promo row', 'reason', 'month', 'USD', 'ISRC', 'original sound', 'unavailable', 'manager', 'profile'], ...plan.outcomes.filter((o) => !PROMO_LOADED.includes(o.reason)).map((o) => {
    const p = byId.get(o.id);
    return [o.id, o.reason, o.month, usd(o.cents.toString()), o.isrc, String(p?.originalSound ?? ''), String(p?.unavailable ?? ''), p?.manager ?? '', p?.profileId ?? ''];
  })]),
);
await writeFile(join(listsDir, 'promo_isrc_not_track.csv'), csv([['promo row', 'month', 'USD', 'ISRC', 'manager'], ...plan.outcomes.filter((o) => o.reason === 'isrc_not_track').map((o) => [o.id, o.month, usd(o.cents.toString()), o.isrc, byId.get(o.id)?.manager ?? ''])]));
await writeFile(join(listsDir, 'remainders.csv'), csv([['participant', 'label', 'month of spending', 'ERP charged', 'of it not recovered', 'from ISRC rows', 'remainder'], ...plan.remainders.map((r) => [r.participantId, r.labelId, r.month, usd(r.erpCents.toString()), usd(r.erpCentsNotRecovered.toString()), r.fromIsrc.toFixed(2), usd(r.remainderCents.toString())])]));
await writeFile(join(listsDir, 'erp_rows_replaced.csv'), csv([['row of the copy', 'ERP record', 'participant', 'month', 'month of spending', 'USD', 'recovery'], ...plan.replaced.map((id) => {
  const r = erpById.get(id) as Row;
  return [id, r.source_object_id ?? '', r.participant_id ?? '', r.month ?? '', spend.get(r.source_object_id as string) ?? '', usd(r.amount_cents as string), r.recovery_percent ?? ''];
})]));
console.log(`summary in ${outDir}; the lists in ${listsDir}`);
