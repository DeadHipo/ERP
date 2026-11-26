/**
 * Positions and payouts, stage 2: the operations, holds, payees, answers «pay» and advertising expenses of the ERP →
 * the tables `royalty_operations`, `royalty_holds`, `royalty_payees`, `royalty_payout_answers`, `royalty_ad_expenses`
 * of the zero-erp branch, in a LOCAL copy of the zero-erp production database.
 *
 * Reads: `settlements.*`, `ads.expenses` and `owners.artists` of the ERP (a read-only session, only SELECT,
 * `org_id = $1`), the two export files of the parity kit (the pair map of `pairs.ts`), and the copy (labels, tracks,
 * participants, the rows of this loader). Writes: ONLY the five tables of the copy `parity_work_*` (or `parity_view_*`
 * with `--view`) on 127.0.0.1:5432 (`settlementTargets` of `settlements-plan.ts`; the refusal is covered by
 * `tests/zero-settlements-plan.test.ts` — never run this script with another address to see it refuse), and only the
 * rows whose `source_system` is `erp`. No requisite of a payee is read: the query names the columns it takes.
 *
 * NO publishing: an operation of the area `publishing` is counted, its label totals are printed and it goes to the
 * operator list; it is never written. The plan and its reasons are in `settlements-plan.ts`.
 *
 * Dry run by default: prints what a run would insert, update and delete. `--apply` writes all five tables in one
 * transaction and reads them again: a second run must change nothing.
 *
 * stdout holds counters and label totals only. `--out` (outside the repository) gets `settlements_load_summary.json`;
 * `--lists` (outside the repository) gets one file per entity with the records that were not loaded (ids and amounts)
 * and `operations_publishing_area.csv`.
 *
 *   npx tsx packages/backend/scripts/zero-sandbox/real/load-settlements.ts [--work parity_work_2026_11_25] [--apply]
 *     [--only operations,holds,payees,answers,ads] [--out <dir>] [--lists <dir>] [--log <commands.log>] [--tag <tag>]
 *     [--org <id>] [--erp-export <file>] [--zero-export <file>] [--view]
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { createPostgres, postgresConfigFromEnv } from '../../../src/shared/postgres';
import { logCommand } from './command-log';
import { pairMap } from './pairs';
import {
  AD_REASONS,
  ADMISSION_REASONS,
  ENTITIES,
  KINDS,
  OPERATION_REASONS,
  SOURCE_SYSTEM,
  TABLES,
  contextOf,
  diffRows,
  insertSql,
  paramsOf,
  planAds,
  planAnswers,
  planHolds,
  planOperations,
  planPayees,
  readSql,
  settlementTargets,
  storedRow,
  sumCents,
  updateSql,
  usd,
  type Catalog,
  type Column,
  type Entity,
  type ErpAd,
  type ErpAnswer,
  type ErpArtist,
  type ErpHold,
  type ErpOperation,
  type ErpPayee,
  type Outcome,
  type Plan,
  type Row,
} from './settlements-plan';
import { readCopyCatalog, readErpSettlements } from './settlements-source';
import { DEFAULT_VIEW_DATABASE, DEFAULT_WORK_DATABASE } from './work-copy';

const REPO_ROOT = resolve(import.meta.dirname, '..', '..', '..', '..', '..');
const ZERO_DIR = join(REPO_ROOT, 'data', 'mvp-load', 'integration-zero');
const REAL_DIR = join(ZERO_DIR, '2026-11-25-real');
const JOB_DIR = join(ZERO_DIR, '2026-11-26-p');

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

try {
  process.loadEnvFile(join(REPO_ROOT, '.env')); // does not override variables already set
} catch {
  // no .env: the variables may come from the environment
}
const argv = process.argv.slice(2);
/** `--view`: the target is the viewing copy `parity_view_*` of the stand, not the working copy. */
const kind = takeFlag(argv, '--view') ? 'view' : 'work';
const work = takeValue(argv, '--work') ?? (kind === 'view' ? DEFAULT_VIEW_DATABASE : DEFAULT_WORK_DATABASE);
const apply = takeFlag(argv, '--apply');
const only = (takeValue(argv, '--only') ?? ENTITIES.join(',')).split(',').map((s) => s.trim());
const outDir = resolve(takeValue(argv, '--out') ?? join(JOB_DIR, 'stage2', 'load'));
const listsDir = resolve(takeValue(argv, '--lists') ?? join(JOB_DIR, 'lists'));
const logArg = takeValue(argv, '--log');
const logPath = logArg === undefined ? undefined : resolve(logArg);
const TAG = takeValue(argv, '--tag') ?? 'stage 2 load-settlements';
const org = takeValue(argv, '--org') ?? process.env.ERP_ORG ?? process.env.ERP_DEFAULT_ORG;
const erpExport = resolve(takeValue(argv, '--erp-export') ?? join(REAL_DIR, 'erp_export.csv'));
const zeroExport = resolve(takeValue(argv, '--zero-export') ?? join(REAL_DIR, 'zero_export.csv'));
if (argv.length > 0) throw new Error(`Unknown arguments: ${argv.join(' ')}`);
if (!org) throw new Error('load-settlements: no organization (--org, ERP_ORG or ERP_DEFAULT_ORG)');
const unknown = only.filter((e) => !(ENTITIES as string[]).includes(e));
if (unknown.length > 0) throw new Error(`load-settlements: --only names ${unknown.join(', ')}; the entities are ${ENTITIES.join(', ')}`);
const entities = ENTITIES.filter((e) => only.includes(e));
// the lists hold ids and amounts per record: never inside the tracked tree
for (const dir of [outDir, listsDir]) if (!relative(REPO_ROOT, dir).startsWith('data/') && !relative(REPO_ROOT, dir).startsWith('..')) throw new Error('load-settlements: --out and --lists must be outside the tracked tree (under data/ or outside the repository)');

const targets = settlementTargets(postgresConfigFromEnv(), work, kind);
const READ_ONLY = { options: '-c default_transaction_read_only=on', max: 2 };
const at = `${targets.copy.host}:${targets.copy.port}`;

// ───────── the ERP: its records, read only ─────────
const erpDb = createPostgres({ ...targets.erp, ...READ_ONLY });
let artists: ErpArtist[];
let operations: ErpOperation[];
let holds: ErpHold[];
let payees: ErpPayee[];
let answers: ErpAnswer[];
let ads: ErpAd[];
try {
  logCommand(logPath, TAG, `pg ${targets.erp.user}@${at}/${targets.erp.database}: SELECT of settlements.operations, holds, payees (no reference column), payout_answers, ads.expenses, owners.artists  [read only session]`, `${at}/${targets.erp.database}`);
  const session = await erpDb.pool.query<{ ro: string }>("SELECT current_setting('default_transaction_read_only') AS ro");
  if (session.rows[0]?.ro !== 'on') throw new Error('load-settlements: refused, the ERP session is not read only');
  const client = await erpDb.pool.connect();
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    ({ artists, operations, holds, payees, answers, ads } = await readErpSettlements((sql, params) => client.query(sql, params).then((r) => r.rows as never), org));
  } finally {
    await client.query('ROLLBACK').catch(() => undefined);
    client.release();
  }
} finally {
  await erpDb.close();
}

// ───────── the pairs of the parity kit ─────────
const pairs = pairMap(erpExport, zeroExport);

// ───────── the copy: what the plan needs, and the rows of this loader ─────────
const copy = createPostgres({ ...targets.copy, ...READ_ONLY });
let catalog: Catalog;
const existing = {} as Record<Entity, Row[]>;
const others = {} as Record<Entity, number>;
try {
  logCommand(logPath, TAG, `pg ${targets.copy.user}@${at}/${work}: labels, tracks, participants and the rows of this loader in the five tables  [read only session]`, `${at}/${work}`);
  const where = await copy.pool.query<{ db: string; ro: string }>("SELECT current_database() AS db, current_setting('default_transaction_read_only') AS ro");
  if (where.rows[0]?.db !== work || where.rows[0]?.ro !== 'on') throw new Error('load-settlements: refused, the session of the copy is not the read-only one asked for');
  const client = await copy.pool.connect();
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    catalog = await readCopyCatalog((sql, params) => client.query(sql, params).then((r) => r.rows as never));
    for (const e of ENTITIES) {
      const columns: readonly Column[] = TABLES[e].columns;
      existing[e] = (await client.query<Record<string, string | null>>(readSql(e), [SOURCE_SYSTEM])).rows.map((r) => storedRow(columns, r));
      others[e] = Number((await client.query<{ n: string }>(`SELECT count(*)::text AS n FROM ${TABLES[e].table} WHERE source_system <> $1`, [SOURCE_SYSTEM])).rows[0]?.n ?? 0);
    }
  } finally {
    await client.query('ROLLBACK').catch(() => undefined);
    client.release();
  }
} finally {
  await copy.close();
}

// ───────── the plan ─────────
const ctx = contextOf(catalog, pairs, artists);
const plans: Record<Entity, Plan> = {
  operations: planOperations(operations, ctx),
  holds: planHolds(holds, ctx),
  payees: planPayees(payees, ctx),
  answers: planAnswers(answers, ctx),
  ads: planAds(ads, ctx),
};
const REASONS: Record<Entity, readonly string[]> = { operations: OPERATION_REASONS, holds: ADMISSION_REASONS, payees: ADMISSION_REASONS, answers: ADMISSION_REASONS, ads: AD_REASONS };
/** A label of the ERP as the reports name it: the number of its paired label of the copy (by id), never a name. */
const labelName = (erpLabelId: string | null): string => {
  if (erpLabelId === null) return 'no label';
  const paired = ctx.labelOf(erpLabelId);
  return paired ? `label ${catalog.labels.findIndex((l) => l.id === paired.id) + 1}` : 'label without a pair';
};
const zeroLabelName = (labelId: string) => `label ${catalog.labels.findIndex((l) => l.id === labelId) + 1}`;
const countBy = <T>(items: readonly T[], keyOf: (x: T) => string): Record<string, number> => {
  const out: Record<string, number> = {};
  for (const x of items) out[keyOf(x)] = (out[keyOf(x)] ?? 0) + 1;
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
};
const outcomeOf = (e: Entity) => new Map(plans[e].outcomes.map((o) => [o.erpId, o]));
const reasonCounts = (e: Entity) => Object.fromEntries(REASONS[e].map((r) => [r, plans[e].outcomes.filter((o) => o.reason === r).length]));
const otherBy = (e: Entity) => countBy(plans[e].outcomes.filter((o) => o.reason === 'other'), (o) => o.detail);

const opOutcome = outcomeOf('operations');
const adOutcome = outcomeOf('ads');
const answerOutcome = outcomeOf('answers');
const reasonOfOp = (o: ErpOperation) => (opOutcome.get(o.id) as Outcome).reason;
const activeOps = operations.filter((o) => o.active);
const report = {
  operations: {
    read: operations.length,
    active: activeOps.length,
    outcomes: reasonCounts('operations'),
    otherBy: otherBy('operations'),
    activeByKind: Object.fromEntries(KINDS.map((k) => [k, activeOps.filter((o) => o.kind === k).length]).filter(([, n]) => n !== 0)),
    loadedByKind: Object.fromEntries(KINDS.map((k) => [k, activeOps.filter((o) => o.kind === k && reasonOfOp(o) === 'loaded').length]).filter(([, n]) => n !== 0)),
    /** reason → label → kind: the number of operations and Σ of their cents. */
    byReasonLabelKind: Object.fromEntries(
      OPERATION_REASONS.filter((r) => r !== 'inactive').map((r) => {
        const list = activeOps.filter((o) => reasonOfOp(o) === r);
        const key = (o: ErpOperation) => `${labelName(o.labelId)} | ${o.kind}`;
        const n = countBy(list, key);
        const sums = sumCents(list, key, (o) => o.amountCents);
        return [r, Object.fromEntries(Object.keys(n).map((k) => [k, { operations: n[k] as number, usd: usd(sums[k] as string) }]))];
      }),
    ),
    /** Loaded operations of the master area whose recoup scope names publishing income: nothing recoups them without publishing. */
    loadedWithPublishingScope: plans.operations.rows.filter((r) => typeof r.recoup_scope === 'string' && /"kind":"(publishing|master_publishing)"/.test(r.recoup_scope)).length,
    rowsPerLabel: countBy(plans.operations.rows, (r) => zeroLabelName(r.label_id as string)),
  },
  holds: { read: holds.length, outcomes: reasonCounts('holds'), otherBy: otherBy('holds'), rows: plans.holds.rows.length, rowsPerLabel: countBy(plans.holds.rows, (r) => zeroLabelName(r.label_id as string)), rowsBlocking: plans.holds.rows.filter((r) => r.blocks === 'true' && r.released_at === null).length },
  payees: { read: payees.length, readActive: payees.filter((p) => p.deactivatedAt === null).length, outcomes: reasonCounts('payees'), otherBy: otherBy('payees'), rows: plans.payees.rows.length, rowsActive: plans.payees.rows.filter((r) => r.deactivated_at === null).length, rowsPerLabel: countBy(plans.payees.rows, (r) => zeroLabelName(r.label_id as string)) },
  answers: {
    read: answers.length,
    outcomes: reasonCounts('answers'),
    otherBy: otherBy('answers'),
    rows: plans.answers.rows.length,
    rowsPerLabel: countBy(plans.answers.rows, (r) => zeroLabelName(r.label_id as string)),
    usdByReason: Object.fromEntries(Object.entries(sumCents(answers, (a) => (answerOutcome.get(a.id) as Outcome).reason, (a) => a.dueCents)).map(([k, v]) => [k, usd(v)])),
  },
  ads: {
    read: ads.length,
    active: ads.filter((a) => a.active).length,
    outcomes: reasonCounts('ads'),
    otherBy: otherBy('ads'),
    byReasonLabel: Object.fromEntries(
      AD_REASONS.map((r) => {
        const list = ads.filter((a) => (adOutcome.get(a.id) as Outcome).reason === r);
        const n = countBy(list, (a) => labelName(a.labelId));
        const sums = sumCents(list, (a) => labelName(a.labelId), (a) => a.amountCents);
        return [r, Object.fromEntries(Object.keys(n).map((k) => [k, { records: n[k] as number, usd: usd(sums[k] as string) }]))];
      }),
    ),
    loadedWithoutIsrc: plans.ads.rows.filter((r) => r.isrc === null).length,
  },
};

const changes = Object.fromEntries(entities.map((e) => [e, diffRows(TABLES[e].columns, plans[e].rows, existing[e])])) as Partial<Record<Entity, ReturnType<typeof diffRows>>>;

console.log(`load-settlements: ${work}, ${apply ? 'APPLY' : 'dry run'}; entities: ${entities.join(', ')}`);
console.log(`pairs of the parity kit: pseudonyms ${pairs.counts.pairs} of ${pairs.counts.erpNicks}, labels ${ctx.labels.length} of ${catalog.labels.length}`);
console.log(`operations of the ERP: ${report.operations.read}, active ${report.operations.active}; outcomes ${JSON.stringify(report.operations.outcomes)}${Object.keys(report.operations.otherBy).length > 0 ? `; other by rule ${JSON.stringify(report.operations.otherBy)}` : ''}`);
console.log(`  active by kind  ${JSON.stringify(report.operations.activeByKind)}`);
console.log(`  loaded by kind  ${JSON.stringify(report.operations.loadedByKind)}`);
for (const [reason, groups] of Object.entries(report.operations.byReasonLabelKind)) for (const [key, v] of Object.entries(groups)) console.log(`  ${reason.padEnd(19)} ${key.padEnd(34)} ${String(v.operations).padStart(5)}  ${v.usd.padStart(14)} USD`);
console.log(`  loaded operations whose recoup scope names publishing income: ${report.operations.loadedWithPublishingScope}`);
console.log(`holds: ${report.holds.read}; outcomes ${JSON.stringify(report.holds.outcomes)}${Object.keys(report.holds.otherBy).length > 0 ? `; other by rule ${JSON.stringify(report.holds.otherBy)}` : ''}; rows ${report.holds.rows} ${JSON.stringify(report.holds.rowsPerLabel)}, of them active and blocking ${report.holds.rowsBlocking}`);
console.log(`payees: ${report.payees.read} (active ${report.payees.readActive}); outcomes ${JSON.stringify(report.payees.outcomes)}${Object.keys(report.payees.otherBy).length > 0 ? `; other by rule ${JSON.stringify(report.payees.otherBy)}` : ''}; rows ${report.payees.rows} (active ${report.payees.rowsActive}) ${JSON.stringify(report.payees.rowsPerLabel)}`);
console.log(`answers: ${report.answers.read}; outcomes ${JSON.stringify(report.answers.outcomes)}${Object.keys(report.answers.otherBy).length > 0 ? `; other by rule ${JSON.stringify(report.answers.otherBy)}` : ''}; rows ${report.answers.rows} ${JSON.stringify(report.answers.rowsPerLabel)}; Σ due by outcome ${JSON.stringify(report.answers.usdByReason)}`);
console.log(`ad records: ${report.ads.read}, active ${report.ads.active}; outcomes ${JSON.stringify(report.ads.outcomes)}${Object.keys(report.ads.otherBy).length > 0 ? `; other by rule ${JSON.stringify(report.ads.otherBy)}` : ''}; loaded without an ISRC ${report.ads.loadedWithoutIsrc}`);
for (const [reason, groups] of Object.entries(report.ads.byReasonLabel)) for (const [key, v] of Object.entries(groups)) console.log(`  ${reason.padEnd(19)} ${key.padEnd(22)} ${String(v.records).padStart(5)}  ${v.usd.padStart(14)} USD`);
for (const e of entities) {
  const c = changes[e] as ReturnType<typeof diffRows>;
  console.log(`${TABLES[e].table}: ${existing[e].length} rows of this loader, ${others[e]} of other sources (never touched); a run would insert ${c.insert.length}, update ${c.update.length}, leave ${c.unchanged}, delete ${c.remove.length}`);
}

// ───────── the write ─────────
let after: Record<string, { rows: number; secondRun: { insert: number; update: number; remove: number } }> | null = null;
if (apply) {
  const target = createPostgres({ ...targets.copy, max: 1 });
  try {
    logCommand(logPath, TAG, `pg ${targets.copy.user}@${at}/${work}: one transaction, rows with source_system = '${SOURCE_SYSTEM}' of ${entities.map((e) => TABLES[e].table).join(', ')}  [WRITE]`, `${at}/${work}`);
    const client = await target.pool.connect();
    try {
      const where = await client.query<{ db: string }>('SELECT current_database() AS db');
      if (where.rows[0]?.db !== work) throw new Error('load-settlements: refused, connected to another database');
      await client.query('BEGIN');
      try {
        after = {};
        for (const e of entities) {
          const c = changes[e] as ReturnType<typeof diffRows>;
          const columns: readonly Column[] = TABLES[e].columns;
          if (c.remove.length > 0) await client.query(`DELETE FROM ${TABLES[e].table} WHERE source_system = $1 AND id = ANY($2::text[])`, [SOURCE_SYSTEM, c.remove]);
          for (const r of c.update) await client.query(updateSql(e), paramsOf(e, r));
          for (const r of c.insert) await client.query(insertSql(e), paramsOf(e, r));
          const now = (await client.query<Record<string, string | null>>(readSql(e), [SOURCE_SYSTEM])).rows.map((r) => storedRow(columns, r));
          const again = diffRows(columns, plans[e].rows, now);
          if (again.insert.length + again.update.length + again.remove.length > 0) throw new Error(`load-settlements: ${TABLES[e].table} differs from the plan after the write`);
          after[e] = { rows: now.length, secondRun: { insert: again.insert.length, update: again.update.length, remove: again.remove.length } };
        }
        await client.query('COMMIT');
      } catch (e) {
        await client.query('ROLLBACK').catch(() => undefined);
        after = null;
        throw e;
      }
    } finally {
      client.release();
    }
  } finally {
    await target.close();
  }
  for (const e of entities) {
    const c = changes[e] as ReturnType<typeof diffRows>;
    console.log(`written ${TABLES[e].table}: inserted ${c.insert.length}, updated ${c.update.length}, deleted ${c.remove.length}; the table holds ${after?.[e]?.rows} rows of this loader and equals the plan`);
  }
} else {
  console.log('dry run: nothing was written (--apply writes)');
}

// ───────── the files (outside the repository) ─────────
await mkdir(outDir, { recursive: true });
await mkdir(listsDir, { recursive: true });
await writeFile(
  join(outDir, 'settlements_load_summary.json'),
  JSON.stringify(
    {
      work,
      applied: apply,
      entities,
      pairs: { pseudonyms: pairs.counts.pairs, erpNicks: pairs.counts.erpNicks, labels: ctx.labels.length },
      ...report,
      tableBefore: Object.fromEntries(ENTITIES.map((e) => [e, { ofThisLoader: existing[e].length, ofOtherSources: others[e] }])),
      change: Object.fromEntries(entities.map((e) => [e, { insert: changes[e]?.insert.length, update: changes[e]?.update.length, unchanged: changes[e]?.unchanged, remove: changes[e]?.remove.length }])),
      after,
    },
    null,
    2,
  ) + '\n',
);
const opHeader = ['operation of the ERP', 'kind', 'area', 'label of the ERP', 'label', 'pseudonym of the ERP', 'date', 'amount, cents', 'reason', 'rule'];
const opLine = (o: ErpOperation) => [o.id, o.kind, o.area, o.labelId, labelName(o.labelId), o.artistId, o.date, o.amountCents, reasonOfOp(o), (opOutcome.get(o.id) as Outcome).detail];
await writeFile(join(listsDir, 'operations_publishing_area.csv'), csv([opHeader, ...activeOps.filter((o) => reasonOfOp(o) === 'publishing_area').map(opLine)]));
await writeFile(join(listsDir, 'operations_not_loaded.csv'), csv([opHeader, ...activeOps.filter((o) => !['loaded', 'publishing_area'].includes(reasonOfOp(o))).map(opLine)]));
const ofOwner = (e: Entity, list: readonly { id: string; ownerId: string; labelId?: string | null; artistId?: string | null }[], extra: (id: string) => (string | null)[], extraHeader: string[]) =>
  csv([
    ['record of the ERP', 'owner of the ERP', 'label of the ERP', 'pseudonym of the ERP', ...extraHeader, 'reason', 'rule'],
    ...list.filter((r) => outcomeOf(e).get(r.id)?.reason !== 'loaded').map((r) => [r.id, r.ownerId, r.labelId ?? '', r.artistId ?? '', ...extra(r.id), outcomeOf(e).get(r.id)?.reason ?? '', outcomeOf(e).get(r.id)?.detail ?? '']),
  ]);
const holdById = new Map(holds.map((h) => [h.id, h]));
const payeeById = new Map(payees.map((p) => [p.id, p]));
const answerById = new Map(answers.map((a) => [a.id, a]));
await writeFile(join(listsDir, 'holds_not_loaded.csv'), ofOwner('holds', holds, (id) => [holdById.get(id)?.kind ?? '', holdById.get(id)?.status ?? '', String(holdById.get(id)?.blocks ?? '')], ['kind', 'status', 'blocks']));
await writeFile(join(listsDir, 'payees_not_loaded.csv'), ofOwner('payees', payees, (id) => [payeeById.get(id)?.channel ?? '', payeeById.get(id)?.status ?? '', payeeById.get(id)?.deactivatedAt === null ? 'active' : 'deactivated'], ['channel', 'status', 'state']));
await writeFile(join(listsDir, 'answers_not_loaded.csv'), ofOwner('answers', answers, (id) => [answerById.get(id)?.decision ?? '', answerById.get(id)?.dueCents ?? ''], ['decision', 'due, cents']));
await writeFile(
  join(listsDir, 'ad_expenses_not_loaded.csv'),
  csv([
    ['ad record of the ERP', 'label of the ERP', 'label', 'pseudonym of the ERP', 'ISRC', 'month', 'amount, cents', 'recovery percent', 'scope', 'reason', 'rule'],
    ...ads.filter((a) => a.active && adOutcome.get(a.id)?.reason !== 'loaded').map((a) => [a.id, a.labelId, labelName(a.labelId), a.artistId, a.isrc, a.month, a.amountCents, a.recoveryPercent, a.scope, adOutcome.get(a.id)?.reason ?? '', adOutcome.get(a.id)?.detail ?? '']),
  ]),
);
console.log(`summary in ${outDir}; the lists of what was not loaded in ${listsDir}`);
