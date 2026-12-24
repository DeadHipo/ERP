/**
 * Positions and payouts, stage 3: THE REFERENCE of the positions of the pseudonyms and of the payout gate, and its
 * comparison with what the module `royalty` of the zero-erp branch gives.
 *
 * The reference is the ERP's own code path, the functions of `src/facade` as they are: `../core.ts` over rows
 * (`calculate()`, `ownerBalance()`, `artistBalance()`, the recoup, the admission, `payoutGate()`), the very `evaluate()`
 * that is proven equal to the balances of the ERP on its own data. Its input, per label:
 *  - the data of zero-erp read by the reference adapter `adapter-main.ts` from the pristine copy `parity_*`, with the
 *    participations of the ERP beside (side O of `three-way.ts --variant-reference`, built here by the same calls);
 *  - the operations of the master area, the holds, the payees, the answers «pay» and the advertising expenses of the
 *    ERP, read by the statements of the loader (`settlements-source.ts`) and passed IN MEMORY through the plan of the
 *    loader (`settlements-plan.ts`: the same pair map, the same filters), so the rows are the rows the loader writes.
 *    The tables of the copy are not read: what the module reads from them is compared against what the ERP holds.
 *
 * One pseudonym = one holder: every pseudonym has its own owner (`confirmEveryone` of the adapter), every row of a
 * pseudonym is a row of that owner. Every operation counts as the ERP counts its loaded history (`migration`).
 * Everything is in the id space of side O, the ERP's: a participant is the pseudonym the parity kit paired it with,
 * or `z:<id>`; the files written here name the participant and the label of zero-erp beside it.
 *
 * `--module <dir>` compares `positions.csv` of the driver of the branch (`scripts/royalty-acceptance/positions-dump.ts`)
 * with the reference, per pseudonym and label: every part of the position, the position, the buyouts, what is left
 * of the advances, and the gate (allowed, reason, cents). In whole pico; «to the cent» = no value differs by half a
 * cent or more. A key on one side only is a difference. `--module-space reference` says the driver ran with
 * `--id-map` (the ids of this run): then the files must be equal at every decimal.
 *
 * `--accruals` (stage 6) answers what the advertising records change in the ACCRUALS of the reference: per label the
 * calculation runs once more without them and every unit and every reconciliation row is compared; the accruals of
 * the run WITH the records are written as `accruals/label_months.csv` and `accruals/pseudonyms.csv`, in the columns of
 * `three-way.ts --variant-reference`, so that the acceptance compares the module with a reference that got the same
 * records.
 *
 * `--erp-positions <dir>` (stage 6, for information only, needs `--module`) compares the positions of the module with
 * the positions the ERP itself shows on its own data, and divides the difference by cause (`erp-positions.ts`).
 *
 * Reads only: PostgreSQL 127.0.0.1:5432 (the ERP database with `default_transaction_read_only`; `parity_*` in a READ
 * ONLY transaction), the local ClickHouse of the ERP (SELECT). Writes: files in `--out`, outside the repository (ids
 * and amounts per pseudonym). stdout holds counters and totals of a label only.
 *
 *   NODE_OPTIONS=--max-old-space-size=12288 npx tsx packages/backend/scripts/zero-sandbox/real/positions-reference.ts
 *     --out <dir> [--module <dir>] [--module-space module|reference] [--threshold-cents 5000] [--no-control]
 *     [--accruals] [--erp-positions <dir>]
 *     [--log <commands.log>] [--tag <tag>] [--org <id>] [--erp-export <file>] [--zero-export <file>]
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { Decimal, decimalToPico } from '../../../src/shared/money';
import { orgScope } from '../../../src/shared/org-scope';
import { clickHouseConfigFromEnv } from '../../../src/shared/clickhouse';
import { postgresConfigFromEnv } from '../../../src/shared/postgres';
import { connectOrg, orgFilesDir, takeOrgArgument } from '../../../src/connect-sources';
import { normalizeLabelString } from '../../../src/modules/labels';
import { createSourceFilesRegistry, createSourcesService } from '../../../src/modules/sources';
import type { AdExpense } from '../../../src/modules/ads';
import type { HoldView, OperationView, PayeeView, PayoutAnswerView, Scope } from '../../../src/modules/settlements';
import { openModules } from '../../../src/facade/modules';
import { pubV2Source } from '../../../src/facade/publishing-source';
import { calculate, reconcile, type Calculation, type Modules } from '../../../src/facade/calculation';
import { evaluate, flatten, rememberUnits, runtimeOver, unitSignature, type Flat } from '../core';
import { readErpInput } from '../erp-input';
import type { CoreInput, FileRow, ParticipationRow } from '../input';
import { tableOf } from './accept-compare';
import { cellsOf, sideRows, type Cells } from './accrual-cells';
import { CONFIRMING_SPLIT, DEFAULT_OPTIONS, confirmEveryone, coreInputOf, historyOf, readMainRows, withParity, type MainOptions } from './adapter-main';
import { logCommand } from './command-log';
import { erpPositions } from './erp-positions';
import { pairMap } from './pairs';
import { PARTS, REFERENCE_HEADER, comparePositions } from './positions-compare';
import { contextOf, planAds, planAnswers, planHolds, planOperations, planPayees, type Row } from './settlements-plan';
import { readCopyCatalog, readErpSettlements } from './settlements-source';
import { promoInputs } from './promo-inputs';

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

const REPO_ROOT = resolve(import.meta.dirname, '..', '..', '..', '..', '..');
const ZERO_DIR = join(REPO_ROOT, 'data', 'mvp-load', 'integration-zero');
const REAL_DIR = join(ZERO_DIR, '2026-11-25-real');
const org = takeOrgArgument();
const argv = process.argv.slice(2);
const outArg = takeValue(argv, '--out');
const moduleArg = takeValue(argv, '--module');
const moduleSpace = takeValue(argv, '--module-space') ?? 'module';
const thresholdCents = Number(takeValue(argv, '--threshold-cents') ?? '5000');
const withControl = !takeFlag(argv, '--no-control');
const withAccruals = takeFlag(argv, '--accruals');
/** `--promo` (spec_реклама_по_isrc): the advertising rows are those of the copy after `load-promo-ads.ts`, through the same plan. */
const withPromo = takeFlag(argv, '--promo');
const erpPositionsArg = takeValue(argv, '--erp-positions');
const logArg = takeValue(argv, '--log');
const logPath = logArg === undefined ? undefined : resolve(logArg);
const TAG = takeValue(argv, '--tag') ?? 'stage 3 positions-reference';
const erpExport = resolve(takeValue(argv, '--erp-export') ?? join(REAL_DIR, 'erp_export.csv'));
const zeroExport = resolve(takeValue(argv, '--zero-export') ?? join(REAL_DIR, 'zero_export.csv'));
const kitSummary = resolve(takeValue(argv, '--kit-summary') ?? join(REAL_DIR, 'compare', 'summary.json'));
if (argv.length > 0) throw new Error(`Unknown arguments: ${argv.join(' ')}`);
if (!outArg) throw new Error('positions-reference: --out <dir> is required');
if (moduleSpace !== 'module' && moduleSpace !== 'reference') throw new Error('positions-reference: --module-space is module or reference');
if (erpPositionsArg !== undefined && moduleArg === undefined) throw new Error('positions-reference: --erp-positions needs --module');
if (!Number.isSafeInteger(thresholdCents) || thresholdCents < 0) throw new Error('positions-reference: --threshold-cents is a whole number of cents');
const outDir = resolve(outArg);
// the files hold ids and amounts per pseudonym: never inside the tracked tree
if (!relative(REPO_ROOT, outDir).startsWith('data/') && !relative(REPO_ROOT, outDir).startsWith('..')) throw new Error('positions-reference: --out must be outside the tracked tree (under data/ or outside the repository)');

const HEADER = REFERENCE_HEADER;

const started = performance.now();
const elapsed = () => `${((performance.now() - started) / 1000).toFixed(0)} s`;
const dataDir = join(REPO_ROOT, 'data');
// every session of the ERP database opened by this process is read only (libpq PGOPTIONS, read by node-postgres)
process.env.PGOPTIONS = '-c default_transaction_read_only=on';
const stack = await connectOrg({ dataDir, ...(org ? { org } : {}) });
let failed = false;
try {
  // the ERP side is read only, and local: the same host and port rule as the copy
  const erpDb = postgresConfigFromEnv();
  if (!['127.0.0.1', 'localhost'].includes(erpDb.host) || erpDb.port !== 5432) throw new Error('positions-reference: refused, the ERP database is not on 127.0.0.1:5432');
  if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(clickHouseConfigFromEnv().url)) throw new Error('positions-reference: refused, the ClickHouse of the ERP is not local');
  if ((await stack.pool.query<{ ro: string }>("SELECT current_setting('default_transaction_read_only') AS ro")).rows[0]?.ro !== 'on') throw new Error('positions-reference: refused, the ERP session is not read only');
  const at = `${erpDb.host}:${erpDb.port}`;
  logCommand(logPath, TAG, `pg ${erpDb.user}@${at}/${erpDb.database}: the reference data, the files, settlements.operations, holds, payees (no reference column), payout_answers, ads.expenses  [read only session]`, `${at}/${erpDb.database}`);
  logCommand(logPath, TAG, `clickhouse ${clickHouseConfigFromEnv().url}/${clickHouseConfigFromEnv().database}: SELECT of the units of the loaded files`, `${clickHouseConfigFromEnv().url}/${clickHouseConfigFromEnv().database}`);

  // ───────── the ERP on its own data: the facts of the report lines, and the control of the core over rows ─────────
  const scope = orgScope(stack.orgId);
  const columnar = rememberUnits(stack.columnar);
  const registry = createSourceFilesRegistry(stack.pool, scope);
  const opened = openModules(stack.db, scope, { publishingDir: orgFilesDir(dataDir, stack.orgId, 'publishing') });
  const sources = createSourcesService({ registry, columnar, storageDir: orgFilesDir(dataDir, stack.orgId, 'sources') });
  const publishing = pubV2Source(stack.db, { pubv2: opened.pubv2, links: opened.links, owners: opened.owners, splits: opened.splits, buyouts: opened.buyouts }); // the signed splits and the registry, as the API
  const erpModules: Modules = { db: stack.db, owners: opened.owners, splits: opened.splits, labels: opened.labels, sources, publishing, ads: opened.ads, buyouts: opened.buyouts, adTerms: opened.adTerms };
  const docIds = (await opened.settlements.allOperations()).flatMap((o) => [o.documentId, o.paymentProofId].filter((x): x is string => !!x));
  const erpCalc = await calculate(erpModules, docIds);
  /** What the report lines themselves say, per ERP label: label strings and ISRC + UPC pairs. */
  const unitFacts = new Map<string, { labelStrings: Set<string>; pairs: Map<string, { isrc: string; upc: string }>; netByMonth: Map<string, bigint> }>();
  for (const u of erpCalc.units) {
    const label = u.bookLabelId ?? '?';
    let f = unitFacts.get(label);
    if (!f) unitFacts.set(label, (f = { labelStrings: new Set(), pairs: new Map(), netByMonth: new Map() }));
    f.labelStrings.add(u.labelName);
    if (u.isrc !== '') f.pairs.set(`${u.isrc}|${u.upc}`, { isrc: u.isrc, upc: u.upc });
    f.netByMonth.set(u.reportingMonth, (f.netByMonth.get(u.reportingMonth) ?? 0n) + decimalToPico(u.net));
  }
  console.log(`the ERP on its own data: ${erpCalc.units.length} master units (${elapsed()})`);
  const erpInput = await readErpInput(stack.pool, stack.db, stack.orgId, opened, registry);
  let controlDifferences: number | null = null;
  if (withControl) {
    const print = (calc: Calculation) => {
      const recon = new Map<string, Flat>();
      for (const r of reconcile(calc)) {
        const flat: Flat = {};
        flatten({ A: r.A_received, B: r.B_notOurs, C: r.C_waiting, ours: r.ourShare, C_by: r.C_breakdown, book: r.byLabel }, '', flat);
        recon.set(`${r.source}|${r.account}|${r.month}`, flat);
      }
      return { keys: calc.units.map((u) => `${u.account}|${u.isrc}|${u.upc}|${u.reportingMonth}|${u.salesMonth}|${u.labelName}`), sigs: calc.units.map(unitSignature), recon: JSON.stringify([...recon].sort(([a], [b]) => (a < b ? -1 : 1))) };
    };
    const erpPrint = print(erpCalc);
    const control = print(await calculate(runtimeOver(erpInput, columnar, stack.orgId).modules, docIds));
    const where = new Map(control.keys.map((k, i) => [k, i]));
    let units = Math.abs(control.keys.length - erpPrint.keys.length);
    erpPrint.keys.forEach((k, i) => {
      const j = where.get(k);
      if (j === undefined || control.sigs[j] !== erpPrint.sigs[i]) units++;
    });
    controlDifferences = units + (control.recon === erpPrint.recon ? 0 : 1);
    console.log(`control: the rows of the ERP through core.ts against calculate() of the ERP services: ${controlDifferences} differences (${elapsed()})`);
    if (controlDifferences > 0) throw new Error('positions-reference: the control differs: the core over rows is not the ERP, nothing below would measure anything');
  }

  // ───────── the copy: the rows of the reference adapter and the catalog of the plan, one snapshot ─────────
  logCommand(logPath, TAG, `pg ${erpDb.user}@${at}/parity_2026_11_25: the rows of adapter-main.ts, labels, tracks, participants  [READ ONLY transaction, rolled back]`, `${at}/parity_2026_11_25`);
  const { main, catalog } = await withParity(async (q) => ({ main: await readMainRows(q), catalog: await readCopyCatalog(q) }));
  const pairs = pairMap(erpExport, zeroExport);
  const kitPairs = (JSON.parse(await readFile(kitSummary, 'utf8')) as { matched?: { pseudonyms?: number } }).matched?.pseudonyms;
  if (kitPairs !== pairs.counts.pairs) throw new Error('positions-reference: the pairs differ from the run of the parity kit: the export files are not the ones it compared');
  const zeroLabelOf = new Map([...pairs.labelOfZero].map(([z, e]) => [e, z]));
  const labelIdOf = (zeroLabelId: string) => pairs.labelOfZero.get(zeroLabelId) ?? `?L:${zeroLabelId}`;
  const artistId = (participantId: string) => pairs.nickOfZero.get(pairs.zeroCanon(participantId)) ?? `z:${pairs.zeroCanon(participantId)}`;
  const isPaired = (id: string) => !id.startsWith('z:') && pairs.zeroOfNick.has(pairs.erpCanon(id));
  /** The participant of zero-erp behind an id of this run; '' = a pseudonym of the ERP without a pair. */
  const participantOf = (id: string) => (id.startsWith('z:') ? id.slice(2) : (pairs.zeroOfNick.get(pairs.erpCanon(id)) ?? ''));
  /** The surviving id of this run, and its holder: one owner per pseudonym (`confirmEveryone`). */
  const canon = (id: string) => (id.startsWith('z:') ? id : pairs.erpCanon(id));
  const holderOf = (id: string) => `owner:${canon(id)}`;

  // the files: a file of the ERP ClickHouse is an import job of the copy when label, month and rows agree
  const loaded = await registry.loaded();
  const jobKeys = new Set(main.jobs.map((j) => `${labelIdOf(j.labelId)}|${j.reportingMonth}|${j.rows}`));
  const files = new Map<string, FileRow[]>();
  let unmatchedFiles = 0;
  for (const f of loaded) {
    if (!jobKeys.has(`${f.labelId ?? ''}|${f.reportingMonth.slice(0, 7)}|${f.lineCount ?? ''}`)) {
      unmatchedFiles++;
      continue;
    }
    const label = f.labelId as string;
    files.set(label, [...(files.get(label) ?? []), { id: f.id, account: f.account, labelId: label, sha256: f.sha256, reportingMonth: f.reportingMonth, fileName: f.fileName }]);
  }
  if (unmatchedFiles > 0) throw new Error('positions-reference: a file of the ERP is not an import job of the copy: the line sets differ');
  const erpLabels = [...files.keys()].sort();

  // ───────── side O with the participations of the ERP beside their splits (three-way.ts --variant-reference) ─────────
  const options: MainOptions = { ...DEFAULT_OPTIONS, participations: 'erp_sidecar' };
  const sidecar: ParticipationRow[] = erpInput.participations
    .filter((p) => isPaired(p.artistId) && (p.fromArtistId === null || isPaired(p.fromArtistId)))
    .map((p) => ({ ...p, documentId: CONFIRMING_SPLIT }));
  const history = historyOf(main, options);
  if (history.checks.some((c) => c.outcome === 'refuse' && c.violations > 0)) throw new Error('positions-reference: the adapter refuses the data');
  const sideO = (erpLabel: string): CoreInput => {
    const facts = unitFacts.get(erpLabel);
    const input = coreInputOf(main, history, options, {
      labelId: zeroLabelOf.get(erpLabel) ?? '',
      files: files.get(erpLabel) ?? [],
      labelStrings: [...(facts?.labelStrings ?? [])],
      unitPairs: [...(facts?.pairs.values() ?? [])],
      sidecarParticipations: sidecar,
      artistId,
      labelIdOf,
      normalizeLabel: normalizeLabelString,
    });
    // every pseudonym of the run: those of the ERP (with its merges) and the participants of the copy without a pair
    return { ...input, ...confirmEveryone([...erpInput.artists.map((a) => ({ id: a.id, pseudonym: '', mergedInto: a.mergedInto })), ...input.artists.filter((a) => a.id.startsWith('z:'))]) };
  };

  // ───────── the records of the ERP through the plan of the loader, in memory ─────────
  const erpSettlements = await readErpSettlements(async (sql, params) => (await stack.pool.query(sql, params)).rows as never, stack.orgId);
  const ctx = contextOf(catalog, pairs, erpSettlements.artists);
  const plans = {
    operations: planOperations(erpSettlements.operations, ctx),
    holds: planHolds(erpSettlements.holds, ctx),
    payees: planPayees(erpSettlements.payees, ctx),
    answers: planAnswers(erpSettlements.answers, ctx),
    ads: planAds(erpSettlements.ads, ctx),
  };
  if (withPromo) {
    // the promo rows of the marketing export replace the ERP rows of their months, exactly as the loader writes them
    const promo = await promoInputs({
      erpRows: async (sql, params) => (await stack.pool.query(sql, params)).rows as never,
      org: stack.orgId,
      erpAdRows: plans.ads.rows,
      isTrack: ctx.isTrack,
      history,
      labels: main.labels,
      onClickHouse: (url, database) => logCommand(logPath, TAG, `clickhouse ${url}/${database}: SELECT of the label string per ISRC over the loaded files`, `${url}/${database}`),
    });
    const replaced = new Set(promo.plan.replaced);
    plans.ads = { rows: [...plans.ads.rows.filter((r) => !replaced.has(r.id)), ...promo.plan.rows], outcomes: plans.ads.outcomes };
    console.log(`promo rows of the marketing export: ${promo.plan.rows.length} (ISRC ${promo.plan.rows.filter((r) => r.isrc !== null).length}), ERP rows replaced ${replaced.size}`);
  }
  const text = (r: Row, column: string): string => {
    const v = r[column];
    if (v === null || v === undefined) throw new Error(`positions-reference: a row of the plan has no ${column}`);
    return v;
  };
  const wholeCents = (r: Row, column: string): number => {
    const n = Number(text(r, column));
    if (!Number.isSafeInteger(n)) throw new Error(`positions-reference: ${column} is not a whole number of cents`);
    return n;
  };
  const ofLabel = (rows: readonly Row[], zeroLabelId: string) => rows.filter((r) => r.label_id === zeroLabelId);
  /** A row of the plan (ids of zero-erp) as the row the core reads, in the ids of this run. */
  const operationOf = (r: Row, erpLabel: string): OperationView => {
    const artist = artistId(text(r, 'participant_id'));
    const kind = text(r, 'kind') as OperationView['kind'];
    const allocation = r.allocation ? Object.fromEntries(Object.entries(JSON.parse(r.allocation) as Record<string, number>).map(([p, c]) => [artistId(p), c])) : null;
    return {
      id: r.id, kind, direction: text(r, 'direction') as 'in' | 'out', amountCents: wholeCents(r, 'amount_cents'), ownerId: holderOf(artist), artistId: artist, date: text(r, 'occurred_on'), period: null,
      scope: r.recoup_scope ? (JSON.parse(r.recoup_scope) as Scope) : null,
      // zero-erp holds neither document; a loaded operation is the history of the ERP and counts as such
      documentId: null, paymentProofId: null, operationRef: r.ref_operation_id ?? null, deferred: false, migration: true, comment: '', externalRef: null, createdAt: '', active: true, deactivatedReason: null,
      meaning: kind === 'advance' ? 'recoupable_payout' : (kind as OperationView['meaning']), labelId: erpLabel, bookId: erpLabel, labelSource: null, channel: null, area: 'master', allocation, cutId: null,
    };
  };
  const holdOf = (r: Row, erpLabel: string): HoldView => {
    const artist = artistId(text(r, 'participant_id'));
    return {
      id: r.id, ownerId: holderOf(artist), artistId: artist, labelId: erpLabel, bookId: erpLabel, kind: text(r, 'kind') as HoldView['kind'], blocks: text(r, 'blocks') === 'true', reason: '', releaseWhen: null, amountCents: null, period: null,
      reviewOn: null, since: text(r, 'since'), source: null, status: r.released_at === null ? 'active' : 'released', releasedAt: r.released_at ?? null, releasedReason: null, createdAt: '',
    };
  };
  const payeeOf = (r: Row): PayeeView => ({
    id: r.id, ownerId: holderOf(artistId(text(r, 'participant_id'))), channel: text(r, 'channel') as PayeeView['channel'], payeeRef: null, status: text(r, 'status') as PayeeView['status'], basis: '', validFrom: '', source: null,
    createdAt: '', active: r.deactivated_at === null, deactivatedReason: null,
  });
  const answerOf = (r: Row, erpLabel: string): PayoutAnswerView => ({
    id: r.id, ownerId: holderOf(artistId(text(r, 'participant_id'))), artistId: artistId(text(r, 'participant_id')), labelId: erpLabel, bookId: erpLabel, dueCents: wholeCents(r, 'due_cents'), decision: text(r, 'decision') as PayoutAnswerView['decision'], why: '', about: '', answeredBy: '',
    source: null, createdAt: '', active: r.deactivated_at === null, deactivatedReason: null,
  });
  // D-340: an expense is only a fact of an ISRC (a row on a pseudonym, without an ISRC, is not carried over)
  const adOf = (r: Row, erpLabel: string): AdExpense | null =>
    r.isrc
      ? { id: r.id, isrc: r.isrc, month: text(r, 'month').slice(0, 7), amount: new Decimal(wholeCents(r, 'amount_cents')).div(100).toFixed(), labelId: erpLabel, bookId: erpLabel, comment: '', createdAt: '', active: true, deactivatedReason: null }
      : null;
  console.log(`rows of the plan of the loader: operations ${plans.operations.rows.length}, holds ${plans.holds.rows.length}, payees ${plans.payees.rows.length}, answers ${plans.answers.rows.length}, advertising expenses ${plans.ads.rows.length}; participations beside ${sidecar.length} of ${erpInput.participations.length}`);

  // ───────── the core, per label: every pseudonym its own holder ─────────
  const rows: (string | number)[][] = [HEADER];
  const labels: Record<string, unknown>[] = [];
  let unbalanced = 0;
  const ZERO = new Decimal(0);
  /** `--accruals`: the cells of the run with the advertising records, and what the records changed in the accruals. */
  const accrualCells: Cells = new Map();
  const accruals = { units: 0, unitsThatDifferWithoutTheRecords: 0, reconciliationRowsThatDiffer: 0, unitsThatDifferFromThePositionsRun: 0, adResults: {} as Record<string, number>, adRecordsCharged: 0 };
  /** `--erp-positions`: `<pseudonym>|<ERP label>` → ISRC → what the reference allocates to the pseudonym, all time. */
  const referenceTracks = new Map<string, Map<string, Decimal>>();
  const dec = (flat: Flat | undefined, key: string) => new Decimal(flat?.[key] ?? '0');
  for (const erpLabel of erpLabels) {
    const zeroLabel = zeroLabelOf.get(erpLabel) ?? '';
    const base = sideO(erpLabel);
    const operations = ofLabel(plans.operations.rows, zeroLabel).map((r) => operationOf(r, erpLabel));
    const input: CoreInput = {
      ...base,
      operations,
      holds: ofLabel(plans.holds.rows, zeroLabel).map((r) => holdOf(r, erpLabel)),
      payees: ofLabel(plans.payees.rows, zeroLabel).map(payeeOf),
      answers: ofLabel(plans.answers.rows, zeroLabel).map((r) => answerOf(r, erpLabel)),
      ads: ofLabel(plans.ads.rows, zeroLabel).flatMap((r) => adOf(r, erpLabel) ?? []),
    };
    const outcome = await evaluate(runtimeOver(input, columnar, stack.orgId), { thresholdCents });
    if (withAccruals) {
      // the same input calculated with the advertising records and without them: unit by unit, row by row
      const print = (calc: Calculation) => {
        const recon = new Map<string, string>();
        for (const r of reconcile(calc)) {
          const flat: Flat = {};
          flatten({ A: r.A_received, B: r.B_notOurs, C: r.C_waiting, ours: r.ourShare, oursNoSplit: r.ourShareNoSplit, discrepancy: r.discrepancy, C_by: r.C_breakdown, oursByLabel: r.ourShareByLabel, book: r.byLabel }, '', flat);
          recon.set(`${r.source}|${r.account}|${r.month}`, JSON.stringify(flat));
        }
        return { sigs: calc.units.map(unitSignature), recon };
      };
      const withAds = await calculate(runtimeOver(input, columnar, stack.orgId).modules, []);
      const withPrint = print(withAds);
      cellsOf(withAds, accrualCells);
      for (const a of withAds.ads) {
        accruals.adResults[a.status] = (accruals.adResults[a.status] ?? 0) + 1;
        if (a.parts.some((p) => !p.recovered.isZero())) accruals.adRecordsCharged++;
      }
      const withoutPrint = print(await calculate(runtimeOver({ ...input, ads: [] }, columnar, stack.orgId).modules, []));
      accruals.units += withPrint.sigs.length;
      accruals.unitsThatDifferWithoutTheRecords += Math.abs(withPrint.sigs.length - withoutPrint.sigs.length) + withPrint.sigs.filter((s, i) => s !== withoutPrint.sigs[i]).length;
      accruals.unitsThatDifferFromThePositionsRun += Math.abs(withPrint.sigs.length - outcome.unitSigs.length) + withPrint.sigs.filter((s, i) => s !== outcome.unitSigs[i]).length;
      for (const key of new Set([...withPrint.recon.keys(), ...withoutPrint.recon.keys()])) if (withPrint.recon.get(key) !== withoutPrint.recon.get(key)) accruals.reconciliationRowsThatDiffer++;
      console.log(`accruals [label ${zeroLabel}]: units ${withPrint.sigs.length}; with the advertising records against without: units that differ ${accruals.unitsThatDifferWithoutTheRecords}, reconciliation rows that differ ${accruals.reconciliationRowsThatDiffer} (running totals) (${elapsed()})`);
    }
    if (erpPositionsArg !== undefined) {
      for (const [id, flat] of outcome.artists) {
        const tracks = new Map<string, Decimal>();
        for (const [key, value] of Object.entries(flat)) {
          const m = /^tracks\[(.+)\]\.(amount|waiting)$/.exec(key);
          if (m?.[1]) tracks.set(m[1], (tracks.get(m[1]) ?? ZERO).add(value));
        }
        if (tracks.size > 0) referenceTracks.set(`${id}|${erpLabel}`, tracks);
      }
    }
    const operationsOf = new Map<string, number>();
    for (const o of operations) operationsOf.set(o.artistId as string, (operationsOf.get(o.artistId as string) ?? 0) + 1);

    const sums = Object.fromEntries(PARTS.map((p) => [p, ZERO])) as Record<(typeof PARTS)[number], Decimal>;
    let position = ZERO;
    let buyouts = ZERO;
    let written = 0;
    const gates: Record<string, { pseudonyms: number; amountCents: number }> = {};
    for (const [id, flat] of [...outcome.artists].sort(([a], [b]) => (a < b ? -1 : 1))) {
      const owner = outcome.owners.get(`owner:${id}`);
      const parts = Object.fromEntries(PARTS.map((p) => [p, dec(flat, `settlement.total.${p}`)])) as Record<(typeof PARTS)[number], Decimal>;
      const own = dec(flat, 'settlement.total.position');
      const bought = dec(owner, 'total.buyouts');
      // the same check the module makes: the position of the pseudonym is the book of its holder, and the sum of its parts
      const formula = parts.earned.sub(parts.recouped).sub(parts.paid).sub(parts.adsCharged).add(parts.returns).add(parts.credits).add(parts.adjustments).sub(parts.writtenOff);
      if (!owner || !dec(owner, 'total.payable').eq(own) || !dec(owner, 'total.ownerPosition').isZero() || !dec(flat, 'settlement.total.shared').isZero() || !formula.eq(own)) unbalanced++;
      for (const p of PARTS) sums[p] = sums[p].add(parts[p]);
      position = position.add(own);
      buyouts = buyouts.add(bought);
      const advances = Object.keys(flat).filter((k) => k.startsWith('positions[') && k.endsWith('.remaining'));
      const remaining = advances.reduce((s, k) => s.add(flat[k] ?? '0'), ZERO);
      const reason = flat['gate.reason'] ?? '';
      const count = operationsOf.get(id) ?? 0;
      const worthARow = !own.isZero() || !bought.isZero() || count > 0 || advances.length > 0 || reason !== 'nothing_to_pay' || PARTS.some((p) => !parts[p].isZero());
      if (!worthARow) continue;
      written++;
      const gate = flat['gate.allowed'] === 'true' ? 'allowed' : reason;
      gates[gate] = { pseudonyms: (gates[gate]?.pseudonyms ?? 0) + 1, amountCents: (gates[gate]?.amountCents ?? 0) + Number(flat['gate.amountCents'] ?? '0') };
      rows.push([participantOf(id), zeroLabel, id, erpLabel, ...PARTS.map((p) => parts[p].toFixed()), own.toFixed(), bought.toFixed(), flat['gate.allowed'] === 'true' ? 1 : 0, reason, flat['gate.amountCents'] ?? '0', count, advances.length, remaining.toFixed()]);
    }
    labels.push({
      labelId: zeroLabel, erpLabelId: erpLabel, pseudonyms: outcome.artists.size, rows: written, units: outcome.totals.units, unbalanced,
      parts: Object.fromEntries(PARTS.map((p) => [p, sums[p].toFixed()])), position: position.toFixed(), buyouts: buyouts.toFixed(), gates: Object.fromEntries(Object.entries(gates).sort(([a], [b]) => (a < b ? -1 : 1))),
      operations: input.operations.length, holds: input.holds.length, payees: input.payees.length, answers: input.answers.length, ads: input.ads.length,
    });
    console.log(`reference [label ${zeroLabel}]: pseudonyms ${outcome.artists.size}, rows ${written}, units ${outcome.totals.units}; earned ${sums.earned.toFixed()}  recouped ${sums.recouped.toFixed()}  ads ${sums.adsCharged.toFixed()}  paid ${sums.paid.toFixed()}  returns ${sums.returns.toFixed()}  credits ${sums.credits.toFixed()}  adjustments ${sums.adjustments.toFixed()}  written off ${sums.writtenOff.toFixed()}  position ${position.toFixed()}  buyouts ${buyouts.toFixed()}`);
    console.log(`  gates ${JSON.stringify(gates)}; operations ${input.operations.length}, holds ${input.holds.length}, payees ${input.payees.length}, answers ${input.answers.length}, advertising expenses ${input.ads.length} (${elapsed()})`);
  }
  if (unbalanced > 0) failed = true;
  await mkdir(outDir, { recursive: true });
  await writeFile(join(outDir, 'reference_positions.csv'), csv(rows));

  // ───────── the comparison with the driver of the module ─────────
  let comparison: Record<string, unknown> | null = null;
  const moduleCsv = moduleArg === undefined ? null : await readFile(join(resolve(moduleArg), 'positions.csv'), 'utf8');
  if (moduleCsv !== null) {
    const { differences, ...c } = comparePositions(moduleCsv, csv(rows), moduleSpace);
    if (!c.passes) failed = true;
    await writeFile(join(outDir, 'compare_differences.csv'), csv(differences));
    comparison = { module: resolve(moduleArg as string), idSpaceOfTheModule: moduleSpace, ...c };
    console.log(`\ncomparison (${moduleSpace === 'reference' ? 'the driver ran in the ids of the reference: must be EXACT' : 'to the cent'}): ${c.passes ? 'PASSES' : 'FAILS'}${c.exact ? ', EXACT at 12 decimals' : ''}`);
    console.log(`  pseudonym × label: module ${c.moduleRows}, reference ${c.referenceRows}, keys ${c.keys}; on the module only ${c.onModuleOnly}, on the reference only ${c.onReferenceOnly}; keys with any difference ${c.keysWithADifference}`);
    console.log(`  money values ${c.moneyValues}: differing at 12 decimals ${c.moneyDiffering}, by half a cent or more ${c.aCentOrMore}, the largest difference ${c.largest}; gate differences ${c.gateDifferences}; counts (operations, advances) that differ ${c.wholeDifferences}`);
    for (const [field, f] of Object.entries(c.perField)) console.log(`    ${field}: differing ${f.differing}, by half a cent or more ${f.aCentOrMore}, the largest ${f.largest}`);
    for (const [label, l] of Object.entries(c.perLabel)) console.log(`    label ${label}: keys ${l.keys}, one side only ${l.oneSideOnly}, values by half a cent or more ${l.aCentOrMore}, gate differences ${l.gateDifferences}`);
  }

  // ───────── `--accruals`: the accruals of the reference that got the advertising records ─────────
  let accrualsSummary: Record<string, unknown> | null = null;
  if (withAccruals) {
    const side = sideRows(accrualCells, { reportNet: (label, month) => unitFacts.get(label)?.netByMonth.get(month) ?? 0n, participantOf, isPaired });
    await mkdir(join(outDir, 'accruals'), { recursive: true });
    await writeFile(join(outDir, 'accruals', 'label_months.csv'), csv(side.months));
    await writeFile(join(outDir, 'accruals', 'pseudonyms.csv'), csv(side.pseudonyms));
    accrualsSummary = { ...accruals, labelMonths: side.months.length - 1, labelMonthsNotReconciled: side.gaps, pseudonymRows: side.pseudonyms.length - 1 };
    if (side.gaps > 0 || accruals.unitsThatDifferFromThePositionsRun > 0) failed = true;
    console.log(`\naccruals of the reference WITH the advertising records: ${accruals.units} units, ${side.months.length - 1} label-months (not reconciled ${side.gaps}), ${side.pseudonyms.length - 1} pseudonym × label × month`);
    console.log(`  against the same input WITHOUT the records: units that differ ${accruals.unitsThatDifferWithoutTheRecords}, reconciliation rows that differ ${accruals.reconciliationRowsThatDiffer}; advertising results by status ${JSON.stringify(accruals.adResults)}, records that charge a pseudonym ${accruals.adRecordsCharged}`);
  }

  // ───────── `--erp-positions`: for information, the module against the ERP on its own data ─────────
  let erpSummary: unknown = null;
  if (erpPositionsArg !== undefined && moduleCsv !== null) {
    const erpDir = resolve(erpPositionsArg);
    if (!relative(REPO_ROOT, erpDir).startsWith('data/') && !relative(REPO_ROOT, erpDir).startsWith('..')) throw new Error('positions-reference: --erp-positions must be outside the tracked tree');
    const sidecarIds = new Set(sidecar.map((p) => p.id));
    const isrcOfSplit = new Map(erpInput.splits.map((x) => [x.id, x.isrc]));
    const zeroLabelsOf = new Map<string, Set<string>>();
    const isrcOfTrack = new Map<string, string>();
    for (const t of main.tracks) {
      isrcOfTrack.set(t.id, t.isrc);
      zeroLabelsOf.set(t.isrc, (zeroLabelsOf.get(t.isrc) ?? new Set()).add(t.labelId));
    }
    const trackOfVersion = new Map(main.versions.map((v) => [v.id, v.trackId]));
    const unpairedRow = new Set<string>();
    for (const x of erpInput.splitShares) if (!isPaired(x.artistId)) unpairedRow.add(isrcOfSplit.get(x.splitId) ?? '');
    for (const r of main.rows) {
      if (r.participantId === null || r.isLabelShare || pairs.nickOfZero.has(pairs.zeroCanon(r.participantId))) continue;
      unpairedRow.add(isrcOfTrack.get(trackOfVersion.get(r.splitId) ?? '') ?? '');
    }
    const result = erpPositions({
      calc: erpCalc,
      operations: await opened.settlements.listOperations({}),
      labels: erpLabels.map((erpLabelId) => ({ erpLabelId, zeroLabelId: zeroLabelOf.get(erpLabelId) ?? '' })),
      participantOf: (id) => pairs.zeroOfNick.get(pairs.erpCanon(id)),
      modulePositions: tableOf(moduleCsv, 'positions.csv of the module'),
      referenceTracks,
      tracks: {
        zeroLabelsOf,
        participationNotLoaded: new Set(erpInput.participations.filter((p) => !sidecarIds.has(p.id)).map((p) => p.isrc)),
        participationLoaded: new Set(sidecar.map((p) => p.isrc)),
        unpairedRow,
        mc: new Set(erpInput.splitShares.filter((x) => x.isMc).map((x) => isrcOfSplit.get(x.splitId) ?? '')),
      },
    });
    await mkdir(erpDir, { recursive: true });
    await writeFile(join(erpDir, 'erp_positions.csv'), csv(result.table));
    const notLoaded = (plan: { outcomes: readonly { reason: string }[] }) => plan.outcomes.reduce<Record<string, number>>((s, o) => ({ ...s, [o.reason]: (s[o.reason] ?? 0) + 1 }), {});
    erpSummary = { note: 'for information only: not a condition of the acceptance', labels: result.labels, recordsOfTheErpByOutcomeOfTheLoader: { operations: notLoaded(plans.operations), ads: notLoaded(plans.ads) } };
    await writeFile(join(erpDir, 'erp_positions_summary.json'), JSON.stringify(erpSummary, null, 2) + '\n');
    console.log('\nFOR INFORMATION: the positions of the module against the positions of the ERP on its own data');
    for (const l of result.labels) {
      console.log(`  label ${l.zeroLabelId}: paired pseudonyms ${l.pairedPseudonyms}; the same payable to the cent ${l.samePayableToTheCent}, another ${l.payableDiffers}; payable: module ${l.payableOfTheModule}, ERP ${l.payableOfTheErp}, Σ |difference| ${l.absolutePayableDifference}; position: module ${l.positionOfTheModule}, ERP ${l.positionOfTheErp}, module − ERP ${l.positionDifference}`);
      for (const [cause, c] of Object.entries(l.causes)) if (c.pseudonyms > 0 || c.net !== '0.00') console.log(`    ${cause.padEnd(36)} net ${c.net.padStart(15)}  Σ|…| ${c.absolute.padStart(15)}  pseudonyms ${c.pseudonyms}`);
      console.log(`    documents by reason ${JSON.stringify(l.documentsByReason)}; rows whose causes do not add up ${l.rowsWhoseCausesDoNotAddUp}`);
      console.log(`    without a pair: on the ERP only ${JSON.stringify(l.onTheErpOnly)}; on the module only ${JSON.stringify(l.onTheModuleOnly)}`);
    }
  }

  await writeFile(
    join(outDir, 'reference_summary.json'),
    JSON.stringify(
      {
        options, thresholdCents, control: controlDifferences, pairs: pairs.counts, participationsOfErp: erpInput.participations.length, sidecar: sidecar.length,
        plan: Object.fromEntries(Object.entries(plans).map(([entity, plan]) => [entity, { rows: plan.rows.length, outcomes: plan.outcomes.reduce<Record<string, number>>((s, o) => ({ ...s, [o.reason]: (s[o.reason] ?? 0) + 1 }), {}) }])),
        unbalanced, labels, comparison, accruals: accrualsSummary, erpPositions: erpSummary,
      },
      null,
      2,
    ) + '\n',
  );
  console.log(`\nunbalanced pseudonyms of the reference ${unbalanced}; files in ${outDir} (${elapsed()})`);
} finally {
  await stack.close();
}
process.exit(failed ? 1 : 0);
