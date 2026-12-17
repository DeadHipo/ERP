/**
 * The ERP core as a library on zero-erp's own data (the owner's option «Г»), first step: ACCRUALS of the master money,
 * three ways, with a cause for every difference.
 *
 *   T  what the engine of zero-erp allocated: its stored runs in the local copy of production (`parity_*`);
 *   O  what OUR core gives on THEIR splits: `adapter-main.ts` → `../core.ts` (the functions of `src/facade`, as they are);
 *   E  what the ERP gives on OUR data: `calculate()` over the live database through the real services.
 *
 * T against O: the same report lines. It is taken apart by a ladder (a): the base rule the stored runs were computed
 * with (`RUNS_RULE` of `their-engine.ts`) is replayed and one thing is changed per step — their overlays, the data
 * changed since the run, then each rule from theirs to ours; the last step is the real core. A separate ladder (c)
 * starts from the rule of `main` TODAY (`MAIN_TODAY_RULE`, replayed on the same data): what today's code of zero-erp
 * would do differently from our core. Every step tests its own cause on the track-month; what fails is «NOT EXPLAINED». O against E: the same rules, so the difference is the DATA. It is taken apart
 * by a second ladder: one group of the input is replaced by the ERP's per step; after the last step the input is the
 * ERP's and the result must be E to the last digit. A step's money is what lies elsewhere after it (half the sum of
 * the absolute changes per label, month, track and recipient); a difference no step names is printed as a residue.
 *
 * Everything is in ONE id space, the ERP's: a participant of zero-erp is the pseudonym the parity kit paired it with
 * (`pairs.ts`), or `z:<id>` when it has no pair; a label is its ERP label.
 *
 * Reads only: PostgreSQL 127.0.0.1:5432 (`parity_*` in a READ ONLY transaction; the ERP database with
 * `default_transaction_read_only`), the local ClickHouse of the ERP (SELECT). Writes: files in `--out`, outside the
 * repository (ids and amounts per pseudonym). stdout holds counters and totals only.
 *
 *   NODE_OPTIONS=--max-old-space-size=12288 npx tsx packages/backend/scripts/zero-sandbox/real/three-way.ts [--out <dir>] [--no-sensitivity]
 *
 * `--variant-reference <dir>` (option «Г», stage 4) is another run: side O with the option `participations = erp_sidecar`
 * (the participations of the ERP whose pseudonyms have a pair, beside their splits), written per label and month and
 * per pseudonym in the columns of `label_months.csv` and `pseudonyms.csv`, with the rows of the sidecar. The default
 * side O of the same process (no participations) is written in the same columns to `<dir>/default/` (stage 7: the
 * reference of the option `participations = none`). It stops there: the ladders are not run and nothing is written to
 * `--out`. Without the flag the script is unchanged.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { decimalToPico, picoToString } from '../../../src/shared/money';
import { orgScope } from '../../../src/shared/org-scope';
import { clickHouseConfigFromEnv } from '../../../src/shared/clickhouse';
import { postgresConfigFromEnv } from '../../../src/shared/postgres';
import { connectOrg, orgFilesDir, takeOrgArgument } from '../../../src/connect-sources';
import { normalizeLabelString } from '../../../src/modules/labels';
import { createSourceFilesRegistry, createSourcesService } from '../../../src/modules/sources';
import { openModules } from '../../../src/facade/modules';
import { pubV2Source } from '../../../src/facade/publishing-source';
import { calculate, reconcile, type Calculation, type Modules } from '../../../src/facade/calculation';
import { flatten, rememberUnits, runtimeOver, unitSignature, type Flat } from '../core';
import { readErpInput } from '../erp-input';
import type { CoreInput, FileRow, ParticipationRow } from '../input';
import { CONFIRMING_SPLIT, DEFAULT_OPTIONS, confirmEveryone, coreInputOf, historyOf, readMainRows, withParity, type History, type MainOptions } from './adapter-main';
import { pairMap } from './pairs';
import { MAIN_TODAY_RULE, RUNS_RULE, readTheirResults, replayFrozen, replayLine, versionsByTrack, type ChoiceRule, type Shares, type TheirLine } from './their-engine';

// ───────────────────────────── cells: where the money lies ─────────────────────────────

/** `label|month|group|who|bucket` → pico. `group` is an ISRC (or `ISRC~sales month`); `who` a pseudonym or `L` (the label); `bucket` `B`, `ours` or `C:<reason>`. */
type Cells = Map<string, bigint>;
const put = (cells: Cells, key: string, v: bigint) => {
  if (v !== 0n) cells.set(key, (cells.get(key) ?? 0n) + v);
};
const abs = (x: bigint) => (x < 0n ? -x : x);
const usd = (pico: bigint) => {
  const cents = (abs(pico) + 5_000_000_000n) / 10_000_000_000n;
  return `${pico < 0n ? '-' : ''}${cents / 100n}.${(cents % 100n).toString().padStart(2, '0')}`;
};

function cellsOf(calc: Pick<Calculation, 'units'>, into: Cells = new Map()): Cells {
  for (const u of calc.units) {
    const base = `${u.bookLabelId ?? '?'}|${u.reportingMonth}|${u.isrc}|`;
    put(into, `${base}L|${u.labelShareCategory === 'ours' ? 'ours' : `C:${u.labelShareCategory}`}`, decimalToPico(u.labelShare));
    for (const a of u.allocations) put(into, `${base}${a.artistId}|${a.category === 'B' ? 'B' : `C:${a.reason ?? ''}`}`, decimalToPico(a.amount));
  }
  return into;
}
interface Totals { A: bigint; B: bigint; C: bigint; ours: bigint; reasons: Map<string, bigint> }
const noTotals = (): Totals => ({ A: 0n, B: 0n, C: 0n, ours: 0n, reasons: new Map() });
/** A / B / C / ours per label and month. A is the sum of the cells: `discrepancy` compares it with the lines. */
function totalsOf(cells: Cells): Map<string, Totals> {
  const out = new Map<string, Totals>();
  for (const [key, v] of cells) {
    const [label, month, , , bucket] = key.split('|') as [string, string, string, string, string];
    let t = out.get(`${label}|${month}`);
    if (!t) out.set(`${label}|${month}`, (t = noTotals()));
    t.A += v;
    if (bucket === 'B') t.B += v;
    else if (bucket === 'ours') t.ours += v;
    else {
      t.C += v;
      t.reasons.set(bucket.slice(2), (t.reasons.get(bucket.slice(2)) ?? 0n) + v);
    }
  }
  return out;
}
/** Earned per pseudonym, label and month: everything allocated to it, and the confirmed part. */
function earnedOf(cells: Cells): Map<string, { all: bigint; b: bigint }> {
  const out = new Map<string, { all: bigint; b: bigint }>();
  for (const [key, v] of cells) {
    const [label, month, , who, bucket] = key.split('|') as [string, string, string, string, string];
    if (who === 'L') continue;
    const k = `${who}|${label}|${month}`;
    const e = out.get(k) ?? { all: 0n, b: 0n };
    out.set(k, { all: e.all + v, b: e.b + (bucket === 'B' ? v : 0n) });
  }
  return out;
}

interface GroupFacts { netPrev: bigint; netCur: bigint; maxAbs: bigint; whoChanged: string[]; /** Some recipient (a pseudonym or the label) holds another amount, over all its buckets. */ recipientsChanged: boolean }
interface ClassTotals { moved: bigint; tracks: Set<string>; artists: Set<string>; groups: number }
interface StepDelta {
  id: string;
  title: string;
  moved: bigint;
  /** label|month → after − before. */
  byLabelMonth: Map<string, { B: bigint; C: bigint; ours: bigint; moved: bigint }>;
  byClass: Map<string, ClassTotals>;
  /** who|label|month → after − before of everything allocated to the pseudonym, and of its confirmed part. */
  artists: Map<string, { all: bigint; b: bigint }>;
  tracks: Set<string>;
  /** label|month|group → the class and the money moved there. */
  groups: Map<string, { cls: string; moved: bigint }>;
}

/** What lies elsewhere in `cur` than in `prev`. `only` narrows the comparison to some label-months. */
function stepDelta(
  id: string, title: string, prev: Cells, cur: Cells,
  classify: (label: string, month: string, group: string, facts: GroupFacts) => string = () => '',
  only: (labelMonth: string) => boolean = () => true,
): StepDelta {
  const d: StepDelta = { id, title, moved: 0n, byLabelMonth: new Map(), byClass: new Map(), artists: new Map(), tracks: new Set(), groups: new Map() };
  const perGroup = new Map<string, { sumAbs: bigint; netPrev: bigint; netCur: bigint; maxAbs: bigint; who: Set<string>; changes: [string, string, bigint][] }>();
  const visit = (key: string, before: bigint, after: bigint) => {
    const [label, month, group, who, bucket] = key.split('|') as [string, string, string, string, string];
    if (!only(`${label}|${month}`)) return;
    const gk = `${label}|${month}|${group}`;
    let g = perGroup.get(gk);
    if (!g) perGroup.set(gk, (g = { sumAbs: 0n, netPrev: 0n, netCur: 0n, maxAbs: 0n, who: new Set(), changes: [] }));
    g.netPrev += before;
    g.netCur += after;
    const delta = after - before;
    if (delta === 0n) return;
    g.sumAbs += abs(delta);
    if (abs(delta) > g.maxAbs) g.maxAbs = abs(delta);
    g.who.add(who);
    g.changes.push([who, bucket, delta]);
  };
  for (const [key, before] of prev) visit(key, before, cur.get(key) ?? 0n);
  for (const [key, after] of cur) if (!prev.has(key)) visit(key, 0n, after);
  for (const [gk, g] of perGroup) {
    if (g.sumAbs === 0n) continue;
    const [label, month, group] = gk.split('|') as [string, string, string];
    const lm = `${label}|${month}`;
    // money of a group whose net itself differs is counted once: the larger of what left and what came
    const moved = (g.sumAbs + abs(g.netCur - g.netPrev)) / 2n;
    const perWho = new Map<string, bigint>();
    for (const [w, , delta] of g.changes) perWho.set(w, (perWho.get(w) ?? 0n) + delta);
    const cls = classify(label, month, group, { netPrev: g.netPrev, netCur: g.netCur, maxAbs: g.maxAbs, whoChanged: [...g.who], recipientsChanged: [...perWho.values()].some((v) => v !== 0n) });
    d.moved += moved;
    d.groups.set(gk, { cls, moved });
    const track = `${label}|${group.split('~')[0] ?? ''}`;
    d.tracks.add(track);
    let c = d.byClass.get(cls);
    if (!c) d.byClass.set(cls, (c = { moved: 0n, tracks: new Set(), artists: new Set(), groups: 0 }));
    c.moved += moved;
    c.groups++;
    c.tracks.add(track);
    let t = d.byLabelMonth.get(lm);
    if (!t) d.byLabelMonth.set(lm, (t = { B: 0n, C: 0n, ours: 0n, moved: 0n }));
    t.moved += moved;
    for (const [who, bucket, delta] of g.changes) {
      if (bucket === 'B') t.B += delta;
      else if (bucket === 'ours') t.ours += delta;
      else t.C += delta;
      if (who === 'L') continue;
      c.artists.add(who);
      const k = `${who}|${label}|${month}`;
      const e = d.artists.get(k) ?? { all: 0n, b: 0n };
      d.artists.set(k, { all: e.all + delta, b: e.b + (bucket === 'B' ? delta : 0n) });
    }
  }
  return d;
}
const artistsOf = (d: StepDelta) => new Set([...d.artists].filter(([, v]) => v.all !== 0n || v.b !== 0n).map(([k]) => k.split('|')[0] as string));
const sumOf = (d: StepDelta, f: 'B' | 'C' | 'ours') => [...d.byLabelMonth.values()].reduce((s, t) => s + t[f], 0n);

// ───────────────────────────── arguments and output ─────────────────────────────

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
const csv = (rows: (string | number | bigint)[][]) => rows.map((r) => r.map((c) => (/[;"\n]/.test(String(c)) ? `"${String(c).replaceAll('"', '""')}"` : String(c))).join(';')).join('\n') + '\n';

const REPO_ROOT = resolve(import.meta.dirname, '..', '..', '..', '..', '..');
const REAL_DIR = join(REPO_ROOT, 'data', 'mvp-load', 'integration-zero', '2026-11-25-real');
const org = takeOrgArgument();
const argv = process.argv.slice(2);
const outDir = resolve(takeValue(argv, '--out') ?? join(REAL_DIR, 'three-way'));
const erpExport = resolve(takeValue(argv, '--erp-export') ?? join(REAL_DIR, 'erp_export.csv'));
const zeroExport = resolve(takeValue(argv, '--zero-export') ?? join(REAL_DIR, 'zero_export.csv'));
const kitSummary = resolve(takeValue(argv, '--kit-summary') ?? join(REAL_DIR, 'compare', 'summary.json'));
const withSensitivity = !takeFlag(argv, '--no-sensitivity');
const variantReferenceArg = takeValue(argv, '--variant-reference');
const variantReference = variantReferenceArg === undefined ? null : resolve(variantReferenceArg);
if (argv.length > 0) throw new Error(`Unknown arguments: ${argv.join(' ')}`);

const started = performance.now();
const elapsed = () => `${((performance.now() - started) / 1000).toFixed(0)} s`;
const dataDir = join(REPO_ROOT, 'data');
// every session of the ERP database opened by this process is read only (libpq PGOPTIONS, read by node-postgres)
process.env.PGOPTIONS = '-c default_transaction_read_only=on';
const stack = await connectOrg({ dataDir, ...(org ? { org } : {}) });
try {
  // the ERP side is read only too, and local: the same host and port rule as the copy
  const erpDb = postgresConfigFromEnv();
  if (!['127.0.0.1', 'localhost'].includes(erpDb.host) || erpDb.port !== 5432) throw new Error('three-way: refused, the ERP database is not on 127.0.0.1:5432');
  if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(clickHouseConfigFromEnv().url)) throw new Error('three-way: refused, the ClickHouse of the ERP is not local');
  if ((await stack.pool.query<{ ro: string }>("SELECT current_setting('default_transaction_read_only') AS ro")).rows[0]?.ro !== 'on') throw new Error('three-way: refused, the ERP session is not read only');

  const options = DEFAULT_OPTIONS;
  console.log('options of the run (adapter-main.ts MainOptions)');
  for (const [k, v] of Object.entries(options)) console.log(`  ${k.padEnd(16)} ${v}`);

  // ───────── E: the ERP on its own data, and the control of the core over rows ─────────
  const scope = orgScope(stack.orgId);
  const columnar = rememberUnits(stack.columnar);
  const registry = createSourceFilesRegistry(stack.pool, scope);
  const opened = openModules(stack.db, scope, { publishingDir: orgFilesDir(dataDir, stack.orgId, 'publishing') });
  const sources = createSourcesService({ registry, columnar, storageDir: orgFilesDir(dataDir, stack.orgId, 'sources') });
  const publishing = pubV2Source(stack.db, { pubv2: opened.pubv2, links: opened.links, owners: opened.owners, splits: opened.splits, buyouts: opened.buyouts }); // the signed splits and the registry, as the API
  const erpModules: Modules = { db: stack.db, owners: opened.owners, splits: opened.splits, labels: opened.labels, sources, publishing, ads: opened.ads, buyouts: opened.buyouts, adTerms: opened.adTerms };
  const docIds = (await opened.settlements.allOperations()).flatMap((o) => [o.documentId, o.paymentProofId].filter((x): x is string => !!x));
  const fingerprint = (calc: Calculation) => {
    const recon = new Map<string, Flat>();
    for (const r of reconcile(calc)) {
      const flat: Flat = {};
      flatten({ A: r.A_received, B: r.B_notOurs, C: r.C_waiting, ours: r.ourShare, C_by: r.C_breakdown, book: r.byLabel }, '', flat);
      recon.set(`${r.source}|${r.account}|${r.month}`, flat);
    }
    return { keys: calc.units.map((u) => `${u.account}|${u.isrc}|${u.upc}|${u.reportingMonth}|${u.salesMonth}|${u.labelName}`), sigs: calc.units.map(unitSignature), recon: JSON.stringify([...recon].sort(([a], [b]) => (a < b ? -1 : 1))), publishing: calc.publishing.length };
  };

  const erpCalc = await calculate(erpModules, docIds);
  const E = cellsOf(erpCalc);
  /** What the report lines themselves say, per ERP label: label strings, ISRC + UPC pairs, net per month. */
  const unitFacts = new Map<string, { labelStrings: Set<string>; pairs: Map<string, { isrc: string; upc: string }>; netByMonth: Map<string, bigint>; units: number }>();
  for (const u of erpCalc.units) {
    const label = u.bookLabelId ?? '?';
    let f = unitFacts.get(label);
    if (!f) unitFacts.set(label, (f = { labelStrings: new Set(), pairs: new Map(), netByMonth: new Map(), units: 0 }));
    f.labelStrings.add(u.labelName);
    if (u.isrc !== '') f.pairs.set(`${u.isrc}|${u.upc}`, { isrc: u.isrc, upc: u.upc });
    f.netByMonth.set(u.reportingMonth, (f.netByMonth.get(u.reportingMonth) ?? 0n) + decimalToPico(u.net));
    f.units++;
  }
  const erpPrint = fingerprint(erpCalc);
  const erpUnits = erpCalc.units.length;
  console.log(`\nE: the ERP on its own data: ${erpUnits} master units (${elapsed()})`);

  const erpInput = await readErpInput(stack.pool, stack.db, stack.orgId, opened, registry);
  let controlDifferences: number;
  {
    const control = fingerprint(await calculate(runtimeOver(erpInput, columnar, stack.orgId).modules, docIds));
    const at = new Map(control.keys.map((k, i) => [k, i]));
    let units = Math.abs(control.keys.length - erpPrint.keys.length);
    erpPrint.keys.forEach((k, i) => {
      const j = at.get(k);
      if (j === undefined || control.sigs[j] !== erpPrint.sigs[i]) units++;
    });
    controlDifferences = units + (control.recon === erpPrint.recon ? 0 : 1) + (control.publishing === erpPrint.publishing ? 0 : 1);
    console.log(`control: the rows of the ERP through core.ts against calculate() of the ERP services: ${controlDifferences} differences (units ${units}, reconciliation ${control.recon === erpPrint.recon ? 'equal' : 'DIFFERS'}) (${elapsed()})`);
    if (controlDifferences > 0) throw new Error('three-way: the control differs: the core over rows is not the ERP, nothing below would measure anything');
  }
  erpPrint.keys.length = 0;
  erpPrint.sigs.length = 0;

  // ───────── the copy: the rows of the adapter and the stored results of their engine, one snapshot ─────────
  const { main, their } = await withParity(async (q) => ({ main: await readMainRows(q), their: await readTheirResults(q) }));
  const pairs = pairMap(erpExport, zeroExport);
  const kitPairs = (JSON.parse(await readFile(kitSummary, 'utf8')) as { matched?: { pseudonyms?: number } }).matched?.pseudonyms;
  console.log(`\npairs (the pairing of the parity kit, repeated): labels ${pairs.labelOfZero.size} of ${main.labels.length}; pseudonyms ${pairs.counts.pairs} of ${pairs.counts.erpNicks} (the kit's own run: ${kitPairs ?? '?'}); by name ${pairs.counts.byName}, homonyms by holdings ${pairs.counts.byHoldings}, loose name ${pairs.counts.byLooseName}, by what it holds ${pairs.counts.byWhatItHolds}`);
  if (kitPairs !== pairs.counts.pairs) throw new Error('three-way: the pairs differ from the run of the parity kit: the export files are not the ones it compared');
  const zeroLabelOf = new Map([...pairs.labelOfZero].map(([z, e]) => [e, z]));
  const labelIdOf = (zeroLabelId: string) => pairs.labelOfZero.get(zeroLabelId) ?? `?L:${zeroLabelId}`;
  const artistId = (participantId: string) => pairs.nickOfZero.get(pairs.zeroCanon(participantId)) ?? `z:${pairs.zeroCanon(participantId)}`;
  const isPaired = (id: string) => !id.startsWith('z:') && pairs.zeroOfNick.has(pairs.erpCanon(id));

  // the files: a file of the ERP ClickHouse is an import job of the copy when label, month and rows agree
  const loaded = await registry.loaded();
  const jobKeys = new Map<string, number>();
  for (const j of main.jobs) jobKeys.set(`${labelIdOf(j.labelId)}|${j.reportingMonth}|${j.rows}`, (jobKeys.get(`${labelIdOf(j.labelId)}|${j.reportingMonth}|${j.rows}`) ?? 0) + 1);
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
  const erpLabels = [...files.keys()].sort();
  const labelCode = new Map(erpLabels.map((l) => [l, `label ${String.fromCharCode(65 + [...files].sort(([, a], [, b]) => b.length - a.length).findIndex(([id]) => id === l))}`]));
  console.log(`files: ${loaded.length} loaded in the ERP, ${loaded.length - unmatchedFiles} are import jobs of the copy by label + month + rows (${main.jobs.length} jobs in the copy); ${erpLabels.map((l) => `${labelCode.get(l) ?? l}: ${files.get(l)?.length ?? 0} files`).join(', ')}`);
  if (unmatchedFiles > 0) throw new Error('three-way: a file of the ERP is not an import job of the copy: the line sets differ');

  // ───────── O: our core on their splits ─────────
  const sidecar: ParticipationRow[] = erpInput.participations
    .filter((p) => isPaired(p.artistId) && (p.fromArtistId === null || isPaired(p.fromArtistId)))
    .map((p) => ({ ...p, documentId: CONFIRMING_SPLIT }));
  const histories = new Map<string, History>();
  const historyFor = (opts: MainOptions) => {
    const key = `${opts.midMonth}|${opts.duplicateRows}`;
    let h = histories.get(key);
    if (!h) histories.set(key, (h = historyOf(main, opts)));
    return h;
  };
  const zeroInput = (erpLabel: string, opts: MainOptions): CoreInput => {
    const facts = unitFacts.get(erpLabel);
    return coreInputOf(main, historyFor(opts), opts, {
      labelId: zeroLabelOf.get(erpLabel) ?? '',
      files: files.get(erpLabel) ?? [],
      labelStrings: [...(facts?.labelStrings ?? [])],
      unitPairs: [...(facts?.pairs.values() ?? [])],
      sidecarParticipations: sidecar,
      artistId,
      labelIdOf,
      normalizeLabel: normalizeLabelString,
    });
  };
  /** Every pseudonym of the run: those of the ERP (with its merges) and the participants of the copy without a pair. */
  const everyone = (input: CoreInput) => confirmEveryone([...erpInput.artists.map((a) => ({ id: a.id, pseudonym: '', mergedInto: a.mergedInto })), ...input.artists.filter((a) => a.id.startsWith('z:'))]);
  let runs = 0;
  const runCore = async (build: (erpLabel: string) => CoreInput): Promise<{ cells: Cells; statuses: Map<string, number>; units: number }> => {
    const cells: Cells = new Map();
    const statuses = new Map<string, number>();
    let units = 0;
    for (const label of erpLabels) {
      const calc = await calculate(runtimeOver(build(label), columnar, stack.orgId).modules, []);
      cellsOf(calc, cells);
      units += calc.units.length;
      for (const u of calc.units) statuses.set(u.status, (statuses.get(u.status) ?? 0) + 1);
    }
    runs++;
    return { cells, statuses, units };
  };
  const base = (label: string, opts: MainOptions): CoreInput => {
    const input = zeroInput(label, opts);
    return { ...input, ...everyone(input) };
  };
  const history = historyFor(options);
  console.log('\nadapter: rows read from the copy');
  for (const [k, v] of Object.entries({ labels: main.labels.length, 'import jobs': main.jobs.length, participants: main.participants.length, tracks: main.tracks.length, 'release pairs': main.pairs.length, 'canonical versions': main.versions.length, 'split rows': main.rows.length, 'versions the core reads': history.versions.length, ...main.counts })) console.log(`  ${String(v).padStart(7)}  ${k}`);
  console.log('adapter: data rules checked on read (rule, outcome, rows that break it)');
  for (const c of history.checks) console.log(`  ${c.rule.padEnd(6)} ${c.outcome.padEnd(7)} ${String(c.violations).padStart(7)}  ${c.what}`);
  if (history.checks.some((c) => c.outcome === 'refuse' && c.violations > 0)) throw new Error('three-way: the adapter refuses the data (see the checks above)');
  console.log(`  sidecar: ${sidecar.length} of ${erpInput.participations.length} participations of the ERP have a paired pseudonym`);

  const O = await runCore((l) => base(l, options));
  console.log(`\nO: our core on their splits: ${O.units} units, statuses ${JSON.stringify(Object.fromEntries(O.statuses))} (${elapsed()})`);

  // ───────── `--variant-reference`: side O with the participations of the ERP beside their splits, and nothing else ─────────
  if (variantReference !== null) {
    const variantOptions: MainOptions = { ...options, participations: 'erp_sidecar' };
    const V = await runCore((l) => base(l, variantOptions));
    const totalsV = totalsOf(V.cells);
    const earnedV = earnedOf(V.cells);
    /** Side O of one run per label and month, and per pseudonym: the columns of `label_months.csv` and `pseudonyms.csv`. */
    const sideRows = (totals: Map<string, Totals>, earned: Map<string, { all: bigint; b: bigint }>) => {
      let sideGaps = 0;
      const monthsOfSide: (string | number | bigint)[][] = [['label', 'month', 'side', 'A', 'B (to pseudonyms)', 'C (waiting)', 'ours', 'A of the report lines', 'A − (B + C + ours)', 'C by reason']];
      for (const [lm, t] of [...totals].sort(([a], [b]) => (a < b ? -1 : 1))) {
        const [label, month] = lm.split('|') as [string, string];
        const reportNet = unitFacts.get(label)?.netByMonth.get(month) ?? 0n;
        if (reportNet !== t.A || t.A !== t.B + t.C + t.ours) sideGaps++;
        monthsOfSide.push([label, month, 'O', picoToString(t.A), picoToString(t.B), picoToString(t.C), picoToString(t.ours), picoToString(reportNet), picoToString(t.A - t.B - t.C - t.ours), JSON.stringify(Object.fromEntries([...t.reasons].map(([k, v]) => [k, picoToString(v)])))]);
      }
      const pseudonymsOfSide: (string | number | bigint)[][] = [['pseudonym (ERP id, or z:<participant> without a pair)', 'participant of zero-erp', 'paired', 'label', 'month', 'O our core on their splits', 'O confirmed (B)']];
      for (const [key, e] of [...earned].sort(([a], [b]) => (a < b ? -1 : 1))) {
        const [artist, label, month] = key.split('|') as [string, string, string];
        pseudonymsOfSide.push([artist, artist.startsWith('z:') ? artist.slice(2) : (pairs.zeroOfNick.get(pairs.erpCanon(artist)) ?? ''), isPaired(artist) ? 1 : 0, label, month, picoToString(e.all), picoToString(e.b)]);
      }
      return { gaps: sideGaps, months: monthsOfSide, pseudonyms: pseudonymsOfSide };
    };
    const variantSide = sideRows(totalsV, earnedV);
    // the default O of the same process (no participations), in the same columns: the reference of `participations = none`
    const defaultSide = sideRows(totalsOf(O.cells), earnedOf(O.cells));
    const gaps = variantSide.gaps + defaultSide.gaps;
    const vMonths = variantSide.months;
    const vPseudonyms = variantSide.pseudonyms;
    const sidecarIds = new Set(sidecar.map((p) => p.id));
    const vParticipations: (string | number)[][] = [['participation of the ERP', 'in the sidecar', 'ISRC', 'pseudonym of the ERP', 'participant of zero-erp', 'source pseudonym of the ERP', 'source participant of zero-erp', 'funded from', 'base', 'percent', 'valid from', 'valid to']];
    for (const p of erpInput.participations)
      vParticipations.push([p.id, sidecarIds.has(p.id) ? 1 : 0, p.isrc, p.artistId, pairs.zeroOfNick.get(pairs.erpCanon(p.artistId)) ?? '', p.fromArtistId ?? '', p.fromArtistId === null ? '' : (pairs.zeroOfNick.get(pairs.erpCanon(p.fromArtistId)) ?? ''), p.fundedFrom, p.base, p.percent, p.validFrom, p.validTo ?? '']);
    const d = stepDelta('s', 'participations = erp_sidecar', O.cells, V.cells);
    const gv = noTotals();
    for (const x of totalsV.values()) {
      gv.A += x.A; gv.B += x.B; gv.C += x.C; gv.ours += x.ours;
      for (const [k, v] of x.reasons) gv.reasons.set(k, (gv.reasons.get(k) ?? 0n) + v);
    }
    await mkdir(variantReference, { recursive: true });
    await writeFile(join(variantReference, 'label_months.csv'), csv(vMonths));
    await writeFile(join(variantReference, 'pseudonyms.csv'), csv(vPseudonyms));
    await mkdir(join(variantReference, 'default'), { recursive: true });
    await writeFile(join(variantReference, 'default', 'label_months.csv'), csv(defaultSide.months));
    await writeFile(join(variantReference, 'default', 'pseudonyms.csv'), csv(defaultSide.pseudonyms));
    await writeFile(join(variantReference, 'participations.csv'), csv(vParticipations));
    await writeFile(
      join(variantReference, 'summary.json'),
      JSON.stringify(
        {
          options: variantOptions,
          control: controlDifferences,
          pairs: pairs.counts,
          participationsOfErp: erpInput.participations.length,
          sidecar: sidecar.length,
          labelMonths: totalsV.size,
          reconcileGaps: gaps,
          units: V.units,
          statuses: Object.fromEntries(V.statuses),
          O: { A: picoToString(gv.A), B: picoToString(gv.B), C: picoToString(gv.C), ours: picoToString(gv.ours), C_by: Object.fromEntries([...gv.reasons].map(([k, v]) => [k, picoToString(v)])) },
          againstDefault: { moved: usd(d.moved), dB: usd(sumOf(d, 'B')), dC: usd(sumOf(d, 'C')), dOurs: usd(sumOf(d, 'ours')), pseudonyms: artistsOf(d).size, tracks: d.tracks.size },
          pseudonymRows: earnedV.size,
        },
        null,
        2,
      ) + '\n',
    );
    console.log(`\nvariant reference: O with participations = erp_sidecar (${sidecar.length} of ${erpInput.participations.length} participations): ${V.units} units, ${totalsV.size} label-months, ${earnedV.size} pseudonym × label × month (${elapsed()})`);
    console.log(`  A ${picoToString(gv.A)}  B ${picoToString(gv.B)}  C ${picoToString(gv.C)}  ours ${picoToString(gv.ours)}; label-months whose A differs from the report lines or from B + C + ours: ${gaps}`);
    console.log(`  against the default O: money that lies elsewhere ${usd(d.moved)}; Δ B ${usd(sumOf(d, 'B'))}  Δ C ${usd(sumOf(d, 'C'))}  Δ ours ${usd(sumOf(d, 'ours'))}; pseudonyms ${artistsOf(d).size}, tracks ${d.tracks.size}`);
    console.log(`files in ${variantReference}; the ladders were not run`);
    await stack.close();
    process.exit(gaps > 0 ? 1 : 0);
  }

  // ───────── the three totals, and the reconciliation of each side ─────────
  const covered = new Set(their.runs.map((r) => `${labelIdOf(r.labelId)}|${r.month}`));
  const inCovered = (lm: string) => covered.has(lm);
  const who = (recipient: string): string => (recipient.startsWith('P:') ? `${artistId(recipient.slice(2))}|B` : recipient === 'house' ? 'L|ours' : `L|C:${recipient.slice('unresolved:'.length)}`);
  const lineCells = (shares: (line: TheirLine) => Shares, withSales: boolean): Cells => {
    const cells: Cells = new Map();
    for (const line of their.lines) {
      const prefix = `${labelIdOf(line.labelId)}|${line.month}|${line.isrc}${withSales ? `~${line.salesDay.slice(0, 7)}` : ''}|`;
      for (const [recipient, v] of shares(line)) put(cells, prefix + who(recipient), v);
    }
    return cells;
  };
  const NONE: Shares = new Map();
  const T = lineCells((l) => their.stored.get(l.id) ?? NONE, true);
  const totalsT = totalsOf(T);
  const totalsO = totalsOf(O.cells);
  const totalsE = totalsOf(E);
  const linesNet = new Map<string, bigint>();
  for (const l of their.lines) linesNet.set(`${labelIdOf(l.labelId)}|${l.month}`, (linesNet.get(`${labelIdOf(l.labelId)}|${l.month}`) ?? 0n) + l.net);
  const months = [...new Set([...totalsO.keys(), ...totalsE.keys()])].sort();
  const monthRows: (string | number | bigint)[][] = [['label', 'month', 'side', 'A', 'B (to pseudonyms)', 'C (waiting)', 'ours', 'A of the report lines', 'A − (B + C + ours)', 'C by reason']];
  let reconcileGaps = 0;
  console.log('\nthree totals per label and reporting month (USD). T = their engine, O = our core on their splits, E = the ERP on its data');
  console.log('  label    month    side            A              B              C           ours   | A of the lines − A');
  for (const lm of months) {
    const [label, month] = lm.split('|') as [string, string];
    const reportNet = unitFacts.get(label)?.netByMonth.get(month) ?? 0n;
    for (const [side, totals] of [['T', totalsT], ['O', totalsO], ['E', totalsE]] as const) {
      const t = totals.get(lm);
      if (!t) continue;
      // A of the side against the report lines of the ERP ClickHouse; for T also against its own frozen lines
      const own = side === 'T' ? (linesNet.get(lm) ?? 0n) - t.A : 0n;
      const gap = reportNet - t.A !== 0n ? reportNet - t.A : own;
      if (gap !== 0n || t.A !== t.B + t.C + t.ours) reconcileGaps++;
      monthRows.push([label, month, side, picoToString(t.A), picoToString(t.B), picoToString(t.C), picoToString(t.ours), picoToString(reportNet), picoToString(t.A - t.B - t.C - t.ours), JSON.stringify(Object.fromEntries([...t.reasons].map(([k, v]) => [k, picoToString(v)])))]);
      if (inCovered(lm) || side !== 'T') console.log(`  ${(labelCode.get(label) ?? label).padEnd(8)} ${month}  ${side}  ${usd(t.A).padStart(14)} ${usd(t.B).padStart(14)} ${usd(t.C).padStart(14)} ${usd(t.ours).padStart(14)}   | ${usd(gap)}`);
    }
  }
  console.log(`reconciliation: label-months whose A differs from the report lines or from B + C + ours: ${reconcileGaps}`);
  const grand = (totals: Map<string, Totals>, only: (lm: string) => boolean) => {
    const t = noTotals();
    for (const [lm, x] of totals) {
      if (!only(lm)) continue;
      t.A += x.A; t.B += x.B; t.C += x.C; t.ours += x.ours;
      for (const [k, v] of x.reasons) t.reasons.set(k, (t.reasons.get(k) ?? 0n) + v);
    }
    return t;
  };
  const show = (name: string, t: Totals) => console.log(`  ${name.padEnd(34)} A ${usd(t.A).padStart(14)}  B ${usd(t.B).padStart(14)}  C ${usd(t.C).padStart(13)}  ours ${usd(t.ours).padStart(14)}  C by reason ${JSON.stringify(Object.fromEntries([...t.reasons].map(([k, v]) => [k, usd(v)])))}`);
  console.log(`\nthe ${covered.size} label-months their runs cover`);
  show('T their engine', grand(totalsT, inCovered));
  show('O our core on their splits', grand(totalsO, inCovered));
  show('E the ERP on its data', grand(totalsE, inCovered));
  console.log(`all ${months.length} label-months of the ${loaded.length} files`);
  show('O our core on their splits', grand(totalsO, () => true));
  show('E the ERP on its data', grand(totalsE, () => true));

  // ───────── (a) T against O: the ladder of the rules ─────────
  // Every step tests ITS cause on the track-month where money moved; a track-month that fails the test is «NOT EXPLAINED».
  const NOT = 'NOT EXPLAINED: ';
  const versions = versionsByTrack(main);
  const rule = (change: Partial<ChoiceRule>, from: ChoiceRule): ChoiceRule => ({ ...from, ...change });
  const asWritten = rule({ date: 'reporting_month' }, RUNS_RULE); // our rule of choice with the dates of the copy as written
  const floored = rule({ floor: true }, asWritten);
  const ourRule = rule({ duplicates: 'summed' }, floored);
  // the run froze the track of a line too: a track created after the run is found by the ISRC of the line, under its label
  const trackNow = new Map(main.tracks.map((t) => [`${t.labelId}|${t.isrc}`, t.id]));
  const now = (l: TheirLine): TheirLine => (l.trackId !== null || l.isrc === '' ? l : { ...l, trackId: trackNow.get(`${l.labelId}|${l.isrc}`) ?? null });
  // facts of a track of the copy (label + ISRC), read from its canonical versions as written
  const trackFacts = new Map<string, { starts: string[]; midMonth: boolean; duplicate: boolean; windows: { from: string; to: string | null }[] }>();
  for (const t of main.tracks) {
    const list = (versions.get(t.id) ?? []).filter((v) => v.to === null || v.to > v.from);
    trackFacts.set(`${labelIdOf(t.labelId)}|${t.isrc}`, {
      starts: list.map((v) => v.from),
      windows: list.map((v) => ({ from: v.from, to: v.to })),
      midMonth: (versions.get(t.id) ?? []).some((v) => v.from.slice(8) !== '01' || (v.to !== null && v.to.slice(8) !== '01')),
      duplicate: (versions.get(t.id) ?? []).some((v) => {
        const ids = v.people.filter((p) => !p.isLabelShare).map((p) => p.participantId);
        return new Set(ids).size !== ids.length;
      }),
    });
  }
  const factsOf = (label: string, group: string) => trackFacts.get(`${label}|${group.split('~')[0] ?? ''}`);
  const coveredOn = (label: string, group: string, day: string) => (factsOf(label, group)?.windows ?? []).some((w) => w.from <= day && (w.to === null || w.to > day));
  const sameShares = (a: Shares, b: Shares) => a.size === b.size && [...a].every(([k, v]) => b.get(k) === v);
  const frozenOf = new Map<string, { shares: Shares; splitId: string | null }>();
  const S1 = lineCells((l) => {
    const r = replayFrozen(l, their.frozen);
    frozenOf.set(l.id, r);
    return r.shares;
  }, true);
  // what the run recorded per line, and what changed since the run, per group of lines
  const groupOf = (l: TheirLine) => `${labelIdOf(l.labelId)}|${l.month}|${l.isrc}~${l.salesDay.slice(0, 7)}`;
  const overlayOfGroup = new Map<string, Set<string>>();
  const changeOfGroup = new Map<string, Set<string>>();
  for (const l of their.lines) for (const kind of their.overlays.get(l.id) ?? []) overlayOfGroup.set(groupOf(l), (overlayOfGroup.get(groupOf(l)) ?? new Set()).add(kind));
  const S2 = lineCells((l) => {
    const at = now(l);
    const r = replayLine(at, versions, RUNS_RULE);
    const before = frozenOf.get(l.id);
    if (before && !sameShares(before.shares, r.shares)) {
      const frozenAt = their.frozenAt.get(l.runId) ?? '';
      const after = (id: string | null | undefined, of: Map<string, string>) => frozenAt !== '' && id != null && (of.get(id) ?? '') > frozenAt;
      const newTrack = l.trackId === null && at.trackId !== null;
      const touched = newTrack ? after(at.trackId, their.trackCreated) : after(before.splitId, their.splitTouched) || after(r.splitId, their.splitTouched);
      const what = newTrack ? 'the track was created after the run' : before.splitId === r.splitId ? 'the rows of the same version were edited after the run' : before.splitId === null ? 'a version exists now, the run found none' : r.splitId === null ? 'the version the run used is not in force now' : 'another version is chosen now';
      changeOfGroup.set(groupOf(l), (changeOfGroup.get(groupOf(l)) ?? new Set()).add(touched ? `${what} (the track or version is stamped after the run)` : `${NOT}${what}, but nothing is stamped after the run`));
    }
    return r.shares;
  }, true);
  const replay = (r: ChoiceRule, withSales: boolean) => lineCells((l) => replayLine(now(l), versions, r).shares, withSales);
  const ROUNDING = 1_000_000n; // 0.000001 USD per recipient of a track-month: below it a difference is rounding
  const midMonthClass = (label: string, _m: string, group: string) => (factsOf(label, group)?.midMonth ? 'a version of the track starts or ends inside a month' : `${NOT}no version of the track has a date inside a month`);
  const duplicateClass = (label: string, _m: string, group: string) => (factsOf(label, group)?.duplicate ? 'a participant is named twice in a version of the track' : `${NOT}no version of the track names a participant twice`);
  const coreClass = (_l: string, _m: string, group: string, f: GroupFacts) => {
    if (f.netPrev !== f.netCur) return group === '' ? 'lines without ISRC leave: the ERP spreads an album line over the tracks of its release (D-209)' : 'the same money arrives: the track received a part of an album line (D-209)';
    if (f.maxAbs <= ROUNDING) return 'rounding at 12 places (lines grouped by artist name there, by account here)';
    return `${NOT}the replay and the core differ`;
  };
  const aSteps: StepDelta[] = [];
  aSteps.push(stepDelta('a1', 'their overlays → their base split alone (the frozen rows of the run)', T, S1, (label, month, group, f) => {
    const kinds = overlayOfGroup.get(`${label}|${month}|${group}`);
    if (kinds) return `their overlay: ${[...kinds].sort().join(' + ')}`;
    if (f.maxAbs <= ROUNDING) return 'rounding at 12 places';
    return `${NOT}the stored allocation differs from the base split, no overlay recorded`;
  }));
  aSteps.push(stepDelta('a2', 'the tracks and splits the run froze (2026-10-20) → those of the copy now, by the rule of the runs (sales month, covering version only)', S1, S2, (label, month, group) => {
    const set = [...(changeOfGroup.get(`${label}|${month}|${group}`) ?? [`${NOT}no line of the track-month changed`])].sort();
    return set.find((c) => c.startsWith(NOT)) ?? set.join(' / ');
  }));
  const S3 = replay(asWritten, true);
  aSteps.push(stepDelta('a3', 'the date of the split: the sales month of the line (the runs) → the reporting month (D-025; main today too)', S2, S3, (_l, month, group) => (group.split('~')[1] !== month ? 'the sales month of the lines is not the reporting month' : `${NOT}the sales month is the reporting month`)));
  aSteps.push(stepDelta('a6', 'dates inside a month as written → floored to the first day (M52, option midMonth = floor)', S3, replay(floored, true), midMonthClass));
  const S7 = replay(ourRule, false);
  aSteps.push(stepDelta('a7', 'a participant named twice: their refusal (invalid_split) → rows summed', replay(floored, false), S7, duplicateClass));
  // the real core, with the reasons of C named as zero-erp names them
  const Oa: Cells = new Map();
  for (const [key, v] of O.cells) {
    const [label, month, group, w, bucket] = key.split('|') as [string, string, string, string, string];
    if (!inCovered(`${label}|${month}`)) continue;
    put(Oa, `${label}|${month}|${group}|${w}|${bucket === 'C:unknown_pair' || bucket === 'C:no_isrc' ? 'C:no_track' : bucket}`, v);
  }
  aSteps.push(stepDelta('a8', 'the replay under our rules → the real core over the units of the ERP ClickHouse (album money is counted twice: leaving and arriving)', S7, Oa, coreClass));

  const notExplained = (steps: StepDelta[]) => steps.flatMap((d) => [...d.byClass].filter(([cls]) => cls.startsWith(NOT)).map(([, c]) => c.moved)).reduce((x, y) => x + y, 0n);
  const printSteps = (title: string, steps: StepDelta[], A: bigint) => {
    console.log(`\n${title}`);
    for (const d of steps) {
      console.log(`  ${d.id}  ${d.title}`);
      console.log(`      money that lies elsewhere ${usd(d.moved).padStart(14)} (${A === 0n ? '0' : ((Number(d.moved) / Number(A)) * 100).toFixed(3)} % of A);  Δ B ${usd(sumOf(d, 'B'))}  Δ C ${usd(sumOf(d, 'C'))}  Δ ours ${usd(sumOf(d, 'ours'))};  pseudonyms ${artistsOf(d).size}, tracks ${d.tracks.size}, track-months ${d.groups.size}`);
      for (const [cls, c] of [...d.byClass].sort(([, x], [, y]) => (y.moved > x.moved ? 1 : -1))) console.log(`        ${usd(c.moved).padStart(14)}  ${String(c.tracks.size).padStart(6)} tracks ${String(c.groups).padStart(6)} track-months ${String(c.artists.size).padStart(5)} pseudonyms  ${cls === '' ? '(the step has no test of its own)' : cls}`);
    }
  };
  const coveredA = grand(totalsT, inCovered).A;
  printSteps(`(a) T → O on the ${covered.size} label-months their runs cover: the stored runs against our core, one difference per step`, aSteps, coveredA);
  const direct = stepDelta('a', 'T → O directly', lineCells((l) => their.stored.get(l.id) ?? NONE, false), Oa);
  console.log(`  T → O directly: money that lies elsewhere ${usd(direct.moved)}; Δ B ${usd(sumOf(direct, 'B'))}  Δ C ${usd(sumOf(direct, 'C'))}  Δ ours ${usd(sumOf(direct, 'ours'))}; pseudonyms ${artistsOf(direct).size}, tracks ${direct.tracks.size}`);
  const unexplainedA = notExplained(aSteps);
  console.log(`  not explained in (a) (track-months that fail the test of their step): ${usd(unexplainedA)}`);

  // ───────── (c) main today against O: what today's code of zero-erp would do differently on the same data ─────────
  // The base rule of `main` today (MAIN_TODAY_RULE: the reporting month and the two fallbacks) replayed over the copy as
  // it is, on the same frozen lines; its overlays are not replayed. No stored run was computed this way.
  const dayOf = (month: string) => `${month}-01`;
  const M = replay(MAIN_TODAY_RULE, false);
  const withoutEarliest = replay(rule({ earliestLater: false }, MAIN_TODAY_RULE), false);
  const asWrittenCells = replay(asWritten, false);
  const cSteps: StepDelta[] = [];
  cSteps.push(stepDelta('c1', 'no version on the date: main today takes the earliest later version → no split', M, withoutEarliest, (label, month, group) => {
    const f = factsOf(label, group);
    return f && f.starts.length > 0 && f.starts.every((from) => from > dayOf(month)) ? 'every version of the track starts after the first day of the reporting month' : `${NOT}a version of the track starts on or before the first day of the month`;
  }));
  cSteps.push(stepDelta('c2', 'no version on the first day: main today takes the version that starts inside the month → dates as written, no split', withoutEarliest, asWrittenCells, (label, month, group) => {
    const f = factsOf(label, group);
    return f && !coveredOn(label, group, dayOf(month)) && f.starts.some((from) => from.slice(0, 7) === month) ? 'no version covers the first day and one starts inside the reporting month' : `${NOT}no version of the track starts inside the month`;
  }));
  const flooredCells = replay(floored, false);
  cSteps.push(stepDelta('c3', 'dates inside a month as written → floored to the first day (M52)', asWrittenCells, flooredCells, midMonthClass));
  cSteps.push(stepDelta('c4', 'a participant named twice: their refusal → rows summed', flooredCells, S7, duplicateClass));
  cSteps.push(stepDelta('c5', 'the replay under our rules → the real core (album money is counted twice: leaving and arriving)', S7, Oa, coreClass));
  printSteps(`(c) main TODAY → O on the same ${covered.size} label-months and the same splits: what today's code of zero-erp (base rule, no overlays) would do differently from our core`, cSteps, coveredA);
  const directC = stepDelta('c', 'main today → O directly', M, Oa);
  const fallbacksC = stepDelta('c', 'the two fallbacks together', M, asWrittenCells);
  const fallbacksAndFloor = stepDelta('c', 'the two fallbacks and the floor together', M, flooredCells);
  console.log(`  the two fallbacks together: ${usd(fallbacksC.moved)}; with the floor of the dates: ${usd(fallbacksAndFloor.moved)}`);
  console.log(`  main today → O directly: money that lies elsewhere ${usd(directC.moved)}; Δ B ${usd(sumOf(directC, 'B'))}  Δ C ${usd(sumOf(directC, 'C'))}  Δ ours ${usd(sumOf(directC, 'ours'))}; pseudonyms ${artistsOf(directC).size}, tracks ${directC.tracks.size}`);
  const unexplainedC = notExplained(cSteps);
  console.log(`  not explained in (c): ${usd(unexplainedC)}`);

  // ───────── (b) O against E: the ladder of the data ─────────
  // the split in force per ISRC and month on each side, for naming what differs in a history
  const zeroAt = new Map<string, History['versions']>();
  for (const v of history.versions) zeroAt.set(`${labelIdOf(v.labelId)}|${v.isrc}`, [...(zeroAt.get(`${labelIdOf(v.labelId)}|${v.isrc}`) ?? []), v]);
  const zeroTracks = new Map<string, Set<string>>();
  for (const t of main.tracks) zeroTracks.set(t.isrc, (zeroTracks.get(t.isrc) ?? new Set()).add(labelIdOf(t.labelId)));
  const millionths = (text: string) => {
    const [whole = '0', frac = ''] = text.split('.');
    return BigInt(whole) * 1_000_000n + BigInt(frac.padEnd(6, '0').slice(0, 6) || '0');
  };
  const erpRows = new Map<string, Map<string, bigint>>();
  for (const s of erpInput.splitShares) {
    const m = erpRows.get(s.splitId) ?? new Map<string, bigint>();
    const id = pairs.erpCanon(s.artistId);
    const v = millionths(s.percent);
    if (v !== 0n) m.set(id, (m.get(id) ?? 0n) + v);
    erpRows.set(s.splitId, m);
  }
  const erpAt = new Map<string, { validFrom: string; validTo: string | null; rows: Map<string, bigint> }[]>();
  for (const s of erpInput.splits) erpAt.set(s.isrc, [...(erpAt.get(s.isrc) ?? []), { validFrom: s.validFrom, validTo: s.validTo, rows: erpRows.get(s.id) ?? new Map<string, bigint>() }]);
  const covers = (v: { validFrom: string; validTo: string | null }, day: string) => v.validFrom <= day && (v.validTo === null || day < v.validTo);
  const sameRows = (a: Map<string, bigint>, b: Map<string, bigint>) => a.size === b.size && [...a].every(([k, v]) => b.get(k) === v);
  const historyClass = (label: string, month: string, isrc: string): string => {
    const day = `${month}-01`;
    const zs = zeroAt.get(`${label}|${isrc}`) ?? [];
    const es = erpAt.get(isrc) ?? [];
    const z = zs.find((v) => covers(v, day));
    const e = es.find((v) => covers(v, day));
    const zRows = new Map<string, bigint>((z?.rows ?? []).filter((r) => r.hundredths !== 0n).map((r) => [artistId(r.participantId), r.hundredths * 10000n]));
    if (!z && !e) return 'no version on either side that month';
    if (!z) return zs.length > 0 ? 'zero-erp: no version that month (its history starts later or has a gap), the ERP has one' : zeroTracks.get(isrc)?.has(label) ? 'zero-erp: the track has no canonical version, the ERP has a split' : 'zero-erp: no track under this label, the ERP has a split';
    if (!e) return es.length > 0 ? 'ERP: no version that month, zero-erp has one' : 'ERP: no split for the ISRC at all (zero-erp has one)';
    if (sameRows(zRows, e.rows)) return 'the same rows that month';
    const ids = new Set([...zRows.keys(), ...e.rows.keys()]);
    const differing = [...ids].filter((id) => zRows.get(id) !== e.rows.get(id));
    if (differing.some((id) => !isPaired(id))) return 'a row of a pseudonym without a pair (it is another id on the other side)';
    if (differing.every((id) => zRows.has(id) && e.rows.has(id) && abs((zRows.get(id) ?? 0n) - (e.rows.get(id) ?? 0n)) <= 5000n)) return 'percent precision: two decimals in zero-erp, six in the ERP';
    if (es.some((v) => sameRows(zRows, v.rows))) return 'the same rows exist in the ERP in another period (version dates differ: buyout shape, start date)';
    if (zs.some((v) => sameRows(new Map(v.rows.filter((r) => r.hundredths !== 0n).map((r) => [artistId(r.participantId), r.hundredths * 10000n])), e.rows))) return 'the same rows exist in zero-erp in another period (version dates differ)';
    return 'the rows differ (participants or percents)';
  };
  const perimeterClass = (label: string, _month: string, isrc: string): string => {
    if (isrc === '') return 'lines without ISRC';
    const labels = zeroTracks.get(isrc);
    if (!labels) return 'zero-erp: the ISRC is not a track at all';
    if (!labels.has(label)) return 'zero-erp: the ISRC is a track of the other label only';
    return 'ERP: the ISRC + UPC pair is not in its catalog (zero-erp has the track)';
  };
  const erpMc = new Set(erpInput.splitShares.filter((s) => s.isMc).map((s) => `${s.splitId}|${s.artistId}`));
  const b1 = (l: string): CoreInput => ({ ...base(l, options), participations: erpInput.participations.map((p) => ({ ...p, documentId: CONFIRMING_SPLIT })) });
  const b2 = (l: string): CoreInput => ({ ...b1(l), splits: erpInput.splits.map((s) => ({ ...s, documentId: CONFIRMING_SPLIT })), splitShares: erpInput.splitShares.map((s) => ({ ...s, documentId: null, isMc: false })) });
  const b3 = (l: string): CoreInput => ({ ...b2(l), knownPairs: erpInput.knownPairs });
  const b4 = (l: string): CoreInput => {
    const input = b3(l);
    return { ...input, splitShares: input.splitShares.map((s) => ({ ...s, isMc: erpMc.has(`${s.splitId}|${s.artistId}`) })) };
  };
  const b5 = (l: string): CoreInput => ({ ...b4(l), labelAliases: erpInput.labelAliases });
  const b6 = (l: string): CoreInput => ({ ...b5(l), labels: erpInput.labels, artists: erpInput.artists, owners: erpInput.owners, documents: erpInput.documents, contracts: erpInput.contracts, splits: erpInput.splits, splitShares: erpInput.splitShares, participations: erpInput.participations });
  // every step tests its own cause on the track-month; what fails the test is «NOT EXPLAINED»
  const participationIsrcs = new Set(erpInput.participations.map((p) => p.isrc));
  const mcIsrcs = new Set<string>();
  {
    const isrcOfSplit = new Map(erpInput.splits.map((x) => [x.id, x.isrc]));
    for (const x of erpInput.splitShares) if (x.isMc) mcIsrcs.add(isrcOfSplit.get(x.splitId) ?? '');
  }
  const erpPairs = new Set(erpInput.knownPairs.map((x) => `${x.isrc}|${x.upc}`));
  type Classify = (label: string, month: string, group: string, f: GroupFacts) => string;
  const tested = (classify: Classify): Classify => (label, month, group, f) => {
    const cls = classify(label, month, group, f);
    return cls === 'the same rows that month' || cls === 'no version on either side that month' ? `${NOT}${cls}` : cls;
  };
  const bPlan: [string, string, (l: string) => CoreInput, Classify][] = [
    ['b1', 'participations: none → the ERP\'s (simplification 3)', b1, (_l, _m, isrc) => (participationIsrcs.has(isrc) ? 'the ISRC has a participation in the ERP' : `${NOT}the ISRC has no participation in the ERP`)],
    ['b2', 'split history: the versions of zero-erp → the versions of the ERP (all confirmed, no MC)', b2, tested(historyClass)],
    ['b3', 'perimeter: «the ISRC is a track of the label in zero-erp» → the ISRC + UPC pairs of the ERP catalog', b3, (label, month, isrc) => {
      const cls = perimeterClass(label, month, isrc);
      if (!cls.startsWith('ERP:')) return cls;
      return [...(unitFacts.get(label)?.pairs.values() ?? [])].some((x) => x.isrc === isrc && !erpPairs.has(`${x.isrc}|${x.upc}`)) ? cls : `${NOT}the track is known on both sides`;
    }],
    ['b4', 'MC mark: none → the ERP\'s (simplification 2)', b4, (_l, _m, isrc) => (mcIsrcs.has(isrc) ? 'the ISRC has an MC row in the ERP' : `${NOT}the ISRC has no MC row in the ERP`)],
    ['b5', 'label of record: «every line of the file is ours» → the label aliases of the ERP', b5, () => `${NOT}a label string of the file is not an alias of its label in the ERP (not tested per track)`],
    ['b6', 'documents and owners: everything confirmed → the documents, contracts and owners of the ERP (simplification 1); the input is the ERP\'s after it', b6, (_l, _m, _g, f) => (f.recipientsChanged ? `${NOT}a recipient holds another amount` : 'every recipient keeps its amount: confirmed (B) → waiting (C) by a document or an owner of the ERP')],
  ];
  const bSteps: StepDelta[] = [];
  let prev = O.cells;
  // b6 by the sign of the money: a negative amount (a return) leaves B with the opposite sign, so Δ B nets it out
  const b6Sign = { leftBPositive: 0n, leftBNegative: 0n };
  for (const [id, title, build, classify] of bPlan) {
    const next = (await runCore(build)).cells;
    if (id === 'b6')
      for (const [key, before] of prev) {
        if (!key.endsWith('|B')) continue;
        const delta = (next.get(key) ?? 0n) - before;
        if (delta < 0n) b6Sign.leftBPositive -= delta;
        else b6Sign.leftBNegative += delta;
      }
    bSteps.push(stepDelta(id, title, prev, next, classify));
    console.log(`  … ${id} done (${elapsed()})`);
    prev = next;
  }
  const residue = stepDelta('b7', 'after the last step against E', prev, E);
  const allA = grand(totalsE, () => true).A;
  printSteps(`(b) O → E on all ${months.length} label-months: the DATA, one group of the input replaced per step`, bSteps, allA);
  console.log(`  b6 by sign: positive amounts that left B ${usd(b6Sign.leftBPositive)}; negative amounts (returns) that left B ${usd(-b6Sign.leftBNegative)}; the step counts both: ${usd(b6Sign.leftBPositive + b6Sign.leftBNegative)}`);
  console.log(`  not explained in (b) (track-months that fail the test of their step): ${usd(notExplained(bSteps))}`);
  console.log(`  after the last step against E (calculate() of the ERP services): ${residue.groups.size} track-months differ, money ${usd(residue.moved)} (0 by construction: after b6 the input is the ERP's, so this repeats the control)`);
  const directB = stepDelta('b', 'O → E directly', O.cells, E);
  console.log(`  O → E directly: money that lies elsewhere ${usd(directB.moved)}; Δ B ${usd(sumOf(directB, 'B'))}  Δ C ${usd(sumOf(directB, 'C'))}  Δ ours ${usd(sumOf(directB, 'ours'))}; pseudonyms ${artistsOf(directB).size}, tracks ${directB.tracks.size}`);
  const directBCovered = stepDelta('b', 'O → E directly, covered months', O.cells, E, undefined, inCovered);
  console.log(`  O → E on the ${covered.size} covered label-months only: money that lies elsewhere ${usd(directBCovered.moved)}; pseudonyms ${artistsOf(directBCovered).size}, tracks ${directBCovered.tracks.size}`);

  // ───────── sensitivity: one option flipped ─────────
  const sensitivity: (string | number)[][] = [['option flipped', 'money that lies elsewhere, all months', 'Δ B', 'Δ C', 'Δ ours', 'pseudonyms', 'tracks', 'money that lies elsewhere, covered months', 'units']];
  if (withSensitivity) {
    console.log('\nsensitivity: O with one option flipped, against O (money that lies elsewhere; all months | the covered months)');
    const flips: [string, MainOptions][] = [
      ['midMonth = as_written (dates inside a month read as written)', { ...options, midMonth: 'as_written' }],
      ['trackScope = isrc (a split counts for the ISRC under any label)', { ...options, trackScope: 'isrc' }],
      ['perimeter = release_pair (a unit is known only by its ISRC + UPC release pair)', { ...options, perimeter: 'release_pair' }],
      ['participations = erp_sidecar (the ERP\'s participations of paired pseudonyms)', { ...options, participations: 'erp_sidecar' }],
    ];
    for (const [name, opts] of flips) {
      const run = await runCore((l) => base(l, opts));
      const d = stepDelta('s', name, O.cells, run.cells);
      const dc = stepDelta('s', name, O.cells, run.cells, undefined, inCovered);
      sensitivity.push([name, usd(d.moved), usd(sumOf(d, 'B')), usd(sumOf(d, 'C')), usd(sumOf(d, 'ours')), artistsOf(d).size, d.tracks.size, usd(dc.moved), run.units]);
      console.log(`  ${usd(d.moved).padStart(14)} | ${usd(dc.moved).padStart(12)}   Δ B ${usd(sumOf(d, 'B')).padStart(13)}  Δ C ${usd(sumOf(d, 'C')).padStart(13)}  Δ ours ${usd(sumOf(d, 'ours')).padStart(13)}  pseudonyms ${String(artistsOf(d).size).padStart(4)}  tracks ${String(d.tracks.size).padStart(5)}  ${name} (${elapsed()})`);
    }
  }

  // ───────── per pseudonym: the three numbers and the steps ─────────
  const earnedT = earnedOf(T);
  const earnedO = earnedOf(O.cells);
  const earnedE = earnedOf(E);
  const pseudonymKeys = [...new Set([...earnedT.keys(), ...earnedO.keys(), ...earnedE.keys()])].sort();
  const pRows: (string | number | bigint)[][] = [['pseudonym (ERP id, or z:<participant> without a pair)', 'participant of zero-erp', 'paired', 'label', 'month', 'covered by their run', 'T their engine', 'O our core on their splits', 'E earned incl. waiting', 'E confirmed (B)', ...aSteps.map((s) => `Δ ${s.id}`), ...bSteps.map((s) => `Δ ${s.id} (incl. waiting)`), ...bSteps.map((s) => `Δ ${s.id} (B)`)]];
  const TOLERANCE = 5_000_000_000n; // half a cent
  const count = { paired: 0, pairedCovered: 0, sameTO: 0, sameOE: 0, sameOEb: 0, unpairedZero: 0, unpairedErp: 0, unpairedZeroMoney: 0n, unpairedErpMoney: 0n };
  const perArtist = new Map<string, { t: bigint; oCovered: bigint; o: bigint; e: bigint; eb: bigint; covered: boolean }>();
  for (const key of pseudonymKeys) {
    const [artist, label, month] = key.split('|') as [string, string, string];
    const isCovered = inCovered(`${label}|${month}`);
    const t = earnedT.get(key)?.all ?? 0n;
    const o = earnedO.get(key)?.all ?? 0n;
    const e = earnedE.get(key) ?? { all: 0n, b: 0n };
    pRows.push([artist, artist.startsWith('z:') ? artist.slice(2) : (pairs.zeroOfNick.get(pairs.erpCanon(artist)) ?? ''), isPaired(artist) ? 1 : 0, label, month, isCovered ? 1 : 0, isCovered ? picoToString(t) : '', picoToString(o), picoToString(e.all), picoToString(e.b),
      ...aSteps.map((s) => picoToString(s.artists.get(key)?.all ?? 0n)), ...bSteps.map((s) => picoToString(s.artists.get(key)?.all ?? 0n)), ...bSteps.map((s) => picoToString(s.artists.get(key)?.b ?? 0n))]);
    const a = perArtist.get(artist) ?? { t: 0n, oCovered: 0n, o: 0n, e: 0n, eb: 0n, covered: false };
    perArtist.set(artist, { t: a.t + (isCovered ? t : 0n), oCovered: a.oCovered + (isCovered ? o : 0n), o: a.o + o, e: a.e + e.all, eb: a.eb + e.b, covered: a.covered || (isCovered && (t !== 0n || o !== 0n)) });
  }
  for (const [artist, a] of perArtist) {
    if (artist.startsWith('z:')) {
      count.unpairedZero++;
      count.unpairedZeroMoney += a.o;
    } else if (!isPaired(artist)) {
      count.unpairedErp++;
      count.unpairedErpMoney += a.e;
    } else {
      count.paired++;
      if (a.covered) {
        count.pairedCovered++;
        if (abs(a.t - a.oCovered) <= TOLERANCE) count.sameTO++;
      }
      if (abs(a.o - a.e) <= TOLERANCE) count.sameOE++;
      if (abs(a.o - a.eb) <= TOLERANCE) count.sameOEb++;
    }
  }
  console.log(`\npseudonyms with money on any side: paired ${count.paired}; participants of zero-erp without a pair ${count.unpairedZero} (O earned ${usd(count.unpairedZeroMoney)}); pseudonyms of the ERP without a pair ${count.unpairedErp} (E earned incl. waiting ${usd(count.unpairedErpMoney)})`);
  console.log(`  paired, with money in the covered months: ${count.pairedCovered}; T = O within half a cent (sum of the covered months): ${count.sameTO}`);
  console.log(`  paired: O = E incl. waiting within half a cent (sum of all months): ${count.sameOE}; O = E confirmed: ${count.sameOEb}`);

  // ───────── the ledger of zero-erp, as counters for the next step ─────────
  console.log('\nthe ledger of zero-erp (financial_entries): category, source, direction → entries, participants, sum');
  const ledger = new Map<string, { entries: number; amount: bigint; rows: number }>();
  for (const r of their.ledger) {
    const k = `${r.category}|${r.sourceType}|${r.direction}`;
    const e = ledger.get(k) ?? { entries: 0, amount: 0n, rows: 0 };
    ledger.set(k, { entries: e.entries + r.entries, amount: e.amount + BigInt(r.amount.replace('.', '')) * 10_000_000_000n, rows: e.rows + 1 });
  }
  for (const [k, e] of ledger) console.log(`  ${k.padEnd(40)} ${String(e.entries).padStart(6)} entries  ${usd(e.amount).padStart(14)}`);
  for (const [k, v] of Object.entries(their.counts)) console.log(`  ${String(v).padStart(7)}  ${k}`);
  console.log(`  runs in force ${their.runs.length} (not superseded), other runs ${their.otherRuns}; statuses ${JSON.stringify(their.statuses)}; economic date policy of the runs in force ${their.runPolicies.join(', ')}; frozen lines ${their.lines.length}; lines with an overlay ${their.overlays.size}`);

  // ───────── files ─────────
  await mkdir(outDir, { recursive: true });
  const stepRows = (steps: StepDelta[]) => [
    ['step', 'title', 'class', 'money that lies elsewhere', 'Δ B', 'Δ C', 'Δ ours', 'pseudonyms', 'tracks', 'track-months'],
    ...steps.flatMap((d) => [
      [d.id, d.title, '(the whole step)', picoToString(d.moved), picoToString(sumOf(d, 'B')), picoToString(sumOf(d, 'C')), picoToString(sumOf(d, 'ours')), artistsOf(d).size, d.tracks.size, d.groups.size],
      ...[...d.byClass].sort(([, x], [, y]) => (y.moved > x.moved ? 1 : -1)).map(([cls, c]) => [d.id, d.title, cls, picoToString(c.moved), '', '', '', c.artists.size, c.tracks.size, c.groups]),
    ]),
  ];
  const stepMonthRows = (steps: StepDelta[]) => [['step', 'label', 'month', 'money that lies elsewhere', 'Δ B', 'Δ C', 'Δ ours'], ...steps.flatMap((d) => [...d.byLabelMonth].sort(([a], [b]) => (a < b ? -1 : 1)).map(([lm, t]) => [d.id, ...lm.split('|'), picoToString(t.moved), picoToString(t.B), picoToString(t.C), picoToString(t.ours)]))];
  const trackRows = (steps: StepDelta[]) => [['step', 'class', 'label', 'month', 'ISRC', 'sales month', 'money that lies elsewhere'], ...steps.flatMap((d) => [...d.groups].map(([gk, g]) => {
    const [label, month, group] = gk.split('|') as [string, string, string];
    return [d.id, g.cls, label, month, group.split('~')[0] ?? '', group.split('~')[1] ?? '', picoToString(g.moved)];
  }))];
  await writeFile(join(outDir, 'label_months.csv'), csv(monthRows));
  await writeFile(join(outDir, 'pseudonyms.csv'), csv(pRows));
  await writeFile(join(outDir, 'causes_a.csv'), csv(stepRows(aSteps)));
  await writeFile(join(outDir, 'causes_b.csv'), csv(stepRows([...bSteps, residue])));
  await writeFile(join(outDir, 'causes_c.csv'), csv(stepRows(cSteps)));
  await writeFile(join(outDir, 'tracks_c.csv'), csv(trackRows(cSteps)));
  await writeFile(join(outDir, 'causes_a_label_month.csv'), csv(stepMonthRows(aSteps)));
  await writeFile(join(outDir, 'causes_b_label_month.csv'), csv(stepMonthRows(bSteps)));
  await writeFile(join(outDir, 'tracks_a.csv'), csv(trackRows(aSteps)));
  await writeFile(join(outDir, 'tracks_b.csv'), csv(trackRows([...bSteps, residue])));
  await writeFile(join(outDir, 'sensitivity.csv'), csv(sensitivity));
  await writeFile(join(outDir, 'adapter_checks.csv'), csv([['rule', 'outcome', 'violations', 'what'], ...history.checks.map((c) => [c.rule, c.outcome, c.violations, c.what]), ...Object.entries(main.counts).map(([k, v]) => ['count', 'count', v, k])]));
  await writeFile(join(outDir, 'ledger_counters.csv'), csv([['category', 'source type', 'direction', 'label', 'recoupable', 'entries', 'participants', 'sum'], ...their.ledger.map((r) => [r.category, r.sourceType, r.direction, r.label, r.recoupable, r.entries, r.participants, r.amount])]));
  const totalsJson = (t: Totals) => ({ A: picoToString(t.A), B: picoToString(t.B), C: picoToString(t.C), ours: picoToString(t.ours), C_by: Object.fromEntries([...t.reasons].map(([k, v]) => [k, picoToString(v)])) });
  const stepJson = (d: StepDelta) => ({ id: d.id, title: d.title, moved: picoToString(d.moved), dB: picoToString(sumOf(d, 'B')), dC: picoToString(sumOf(d, 'C')), dOurs: picoToString(sumOf(d, 'ours')), pseudonyms: artistsOf(d).size, tracks: d.tracks.size, classes: Object.fromEntries([...d.byClass].map(([cls, c]) => [cls, { moved: picoToString(c.moved), tracks: c.tracks.size, pseudonyms: c.artists.size }])) });
  await writeFile(
    join(outDir, 'summary.json'),
    JSON.stringify(
      {
        options,
        control: controlDifferences,
        reconcileGaps,
        runsOfTheCore: runs,
        pairs: pairs.counts,
        files: { erp: loaded.length, matched: loaded.length - unmatchedFiles, jobs: main.jobs.length },
        labels: Object.fromEntries(erpLabels.map((l) => [labelCode.get(l) ?? l, { erpLabelId: l, files: files.get(l)?.length ?? 0 }])),
        adapter: { counts: main.counts, checks: history.checks, versionsRead: history.versions.length, sidecar: sidecar.length, participationsOfErp: erpInput.participations.length },
        covered: { labelMonths: covered.size, T: totalsJson(grand(totalsT, inCovered)), O: totalsJson(grand(totalsO, inCovered)), E: totalsJson(grand(totalsE, inCovered)) },
        all: { labelMonths: months.length, O: totalsJson(grand(totalsO, () => true)), E: totalsJson(grand(totalsE, () => true)) },
        byLabelMonth: Object.fromEntries(months.map((lm) => [`${labelCode.get(lm.split('|')[0] ?? '') ?? ''} ${lm.split('|')[1] ?? ''}`, { covered: inCovered(lm), ...(totalsT.get(lm) && inCovered(lm) ? { T: totalsJson(totalsT.get(lm) as Totals) } : {}), O: totalsJson(totalsO.get(lm) ?? noTotals()), E: totalsJson(totalsE.get(lm) ?? noTotals()) }])),
        a: { rule: RUNS_RULE, steps: aSteps.map(stepJson), direct: stepJson(direct), notExplained: picoToString(unexplainedA) },
        c: { rule: MAIN_TODAY_RULE, steps: cSteps.map(stepJson), direct: stepJson(directC), fallbacksTogether: picoToString(fallbacksC.moved), fallbacksAndFloor: picoToString(fallbacksAndFloor.moved), notExplained: picoToString(unexplainedC) },
        b: { notExplained: picoToString(notExplained(bSteps)), b6Sign: { leftBPositive: picoToString(b6Sign.leftBPositive), leftBNegative: picoToString(-b6Sign.leftBNegative) }, steps: bSteps.map(stepJson), residue: stepJson(residue), direct: stepJson(directB), directCovered: stepJson(directBCovered) },
        sensitivity,
        pseudonyms: { ...count, unpairedZeroMoney: picoToString(count.unpairedZeroMoney), unpairedErpMoney: picoToString(count.unpairedErpMoney) },
        their: { runs: their.runs.length, otherRuns: their.otherRuns, lines: their.lines.length, linesWithOverlay: their.overlays.size, economicPolicies: their.economicPolicies, runPolicies: their.runPolicies, statuses: their.statuses, counts: their.counts, ledger: Object.fromEntries([...ledger].map(([k, e]) => [k, { entries: e.entries, sum: picoToString(e.amount) }])) },
      },
      null,
      2,
    ) + '\n',
  );
  console.log(`\nfiles in ${outDir}`);
  console.log(`done in ${elapsed()}; the core ran ${runs} times over all files`);
  if (reconcileGaps > 0 || residue.moved !== 0n) process.exitCode = 1;
} finally {
  await stack.close();
}
