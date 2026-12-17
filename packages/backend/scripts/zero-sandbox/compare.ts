/**
 * Stage 4.3 of the zero-erp integration (docs/идеи/интеграция_в_zero): LEVEL 1.
 *
 * In ONE Node process (one ICU, one decimal.js, I-008):
 *   1. the ERP: `calculate()` and the balances over the live database, through the real services;
 *   2. the control: the ERP rows as the core's input (`erp-input.ts`) through `core.ts`; must equal 1 byte for byte;
 *   3. level 1: the input the adapter read from `zero_sandbox` (`adapter.ts`) through the same `core.ts`, against 1;
 *   4. the causes: the steps of `causes.ts` from the sandbox input to the ERP input, the core after each.
 *
 * Compared by key, never by order: A / B / C (per reason) / ours per source, account and month and per book; every
 * unit; every pseudonym (its whole money: totals, books, settlement, and every list in full — tracks, publishing
 * lines, advance positions, advertising charges, pending operations — element by element under a stable key, I-130)
 * and its gate; every owner (its whole balance with the same lists, the rows of its pseudonyms, the blocking payouts)
 * and its gate. Exact strings, no tolerance; a field only one side has is a difference.
 *
 *   NODE_OPTIONS=--max-old-space-size=12288 npx tsx packages/backend/scripts/zero-sandbox/compare.ts [--org <id>] [--out <dir>] [--no-causes]
 *
 * LEVEL 2 (step 4.4, `--level 2`): the sandbox built with the schema delta (`transfer.ts --delta`). Steps 1 and 2 are
 * the same; step 3 is the adapter over the delta against the ERP and must give 0 differences byte for byte (the exit
 * code is 1 otherwise); step 4 is the minimality run: every group of the delta (`DELTA_GROUPS` of `adapter.ts`) left
 * out in turn, the core again, what comes back against the ERP. A group that brings nothing back is not justified.
 *
 *   NODE_OPTIONS=--max-old-space-size=12288 npx tsx packages/backend/scripts/zero-sandbox/compare.ts --level 2 [--org <id>] [--out <dir>] [--no-minimality]
 *
 * THE ENGINE PACKAGE (phase 2, `--engine <folder of packages/royalty-engine>`): steps 1 and 2, then the same control
 * with the built package of zero-erp in the place of `core.ts` (`engine-control.ts`): the rows of the ERP through the
 * package against the ERP, 0 differences or the exit code is 1. The sandbox is not read.
 *
 *   NODE_OPTIONS=--max-old-space-size=12288 npx tsx packages/backend/scripts/zero-sandbox/compare.ts --engine ../zero-erp/packages/royalty-engine
 *
 * Reads: the ERP PostgreSQL and ClickHouse (SELECT only) and `zero_sandbox`. Writes: files in `--out` (default
 * `data/mvp-load/integration-zero/2026-11-24/level1` or `level2`, outside the repository: ids and amounts per
 * pseudonym). The counters go to stdout; they hold no id and no amount of a person.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { Decimal } from '../../src/shared/money';
import { orgScope } from '../../src/shared/org-scope';
import { connectOrg, orgFilesDir, takeOrgArgument } from '../../src/connect-sources';
import { createSourceFilesRegistry, createSourcesService } from '../../src/modules/sources';
import { openModules } from '../../src/facade/modules';
import { pubV2Source } from '../../src/facade/publishing-source';
import { DELTA_GROUPS, printAdapterReport, readSandboxInput, refusals, type DeltaGroup } from './adapter';
import { CAUSES, COVERED } from './causes';
import { evaluate, rememberUnits, runtimeOver, type Flat, type Outcome, type Runtime } from './core';
import { engineOutcome, loadEngine } from './engine-control';
import { readErpInput } from './erp-input';
import type { CoreInput } from './input';

const ZERO = new Decimal(0);
const dec = (s: string | undefined) => (s === undefined || s === '' ? ZERO : new Decimal(s));

// ───────────────────────────── the comparison of two outcomes ─────────────────────────────

interface FieldDiff {
  key: string;
  field: string;
  a: string;
  b: string;
}

/** A field one side has and the other has not, in the files of differences. */
const ABSENT = '<absent>';
/**
 * Every field that differs between two maps of flat records. Exact strings, no tolerance: a field that only one side
 * has is a difference even when the other side holds an empty string (I-130).
 */
function diffMaps(a: Map<string, Flat>, b: Map<string, Flat>): FieldDiff[] {
  const out: FieldDiff[] = [];
  for (const key of new Set([...a.keys(), ...b.keys()])) {
    const x = a.get(key) ?? {};
    const y = b.get(key) ?? {};
    for (const field of new Set([...Object.keys(x), ...Object.keys(y)])) if (x[field] !== y[field]) out.push({ key, field, a: x[field] ?? ABSENT, b: y[field] ?? ABSENT });
  }
  return out;
}
const keysOf = (d: FieldDiff[]) => new Set(d.map((x) => x.key));
/** The fields that differ, by name with the keys of list elements left out (`positions[].remaining`): no id, no amount. */
function fieldPatterns(d: FieldDiff[]): [string, number][] {
  const out = new Map<string, number>();
  for (const x of d) {
    const name = x.field.replace(/\[[^\]]*\]/g, '[]');
    out.set(name, (out.get(name) ?? 0) + 1);
  }
  return [...out].sort(([, a], [, b]) => b - a);
}
function printPatterns(d: Delta): void {
  for (const [title, list] of [['pseudonyms', d.diffs.artists], ['owners', d.diffs.owners]] as const) {
    const patterns = fieldPatterns(list);
    if (patterns.length === 0) continue;
    console.log(`  fields of the ${title} that differ (${list.length} values in ${patterns.length} fields; the first 25)`);
    for (const [name, n] of patterns.slice(0, 25)) console.log(`    ${name.padEnd(58)} ${n}`);
  }
}

/** The money of a unit by where it lies: recipient pseudonym (or the label), category and reason. */
function buckets(signature: string): Map<string, Decimal> {
  const s = JSON.parse(signature) as { ls: string; lc: string; a: string[][] };
  const out = new Map<string, Decimal>();
  const add = (k: string, v: string) => out.set(k, (out.get(k) ?? ZERO).add(v));
  add(`label|${s.lc}`, s.ls);
  for (const row of s.a) add(`${row[0]}|${row[8]}|${row[9]}`, row[7] as string);
  return out;
}
/** The money of a unit that lies elsewhere in `b` than in `a`: half the sum of the absolute changes of the buckets. */
function moved(a: string, b: string): Decimal {
  const x = buckets(a);
  const y = buckets(b);
  let total = ZERO;
  for (const k of new Set([...x.keys(), ...y.keys()])) total = total.add((x.get(k) ?? ZERO).sub(y.get(k) ?? ZERO).abs());
  return total.div(2);
}

const ARTIST_MONEY = ['total.position', 'total.earned', 'total.waiting', 'total.publishingEarned', 'total.publishingWaiting', 'total.recouped', 'total.adsCharged', 'total.paid'] as const;
const OWNER_MONEY = ['total.payable', 'total.payableShown', 'total.ownerPosition', 'total.earned', 'total.waiting', 'total.paid', 'total.credits', 'total.buyouts', 'total.recouped', 'total.adsCharged'] as const;

interface Delta {
  reconRows: number;
  reconTotal: number;
  units: number;
  unitsTotal: number;
  unitsMoved: Decimal;
  /** ISRC → the units that differ and the money that moved. */
  isrcs: Map<string, { units: number; moved: Decimal }>;
  publishingKeys: number;
  publishingA: Decimal;
  ads: number;
  artists: number;
  artistsTotal: number;
  artistGates: number;
  owners: number;
  ownersTotal: number;
  ownerGates: number;
  /** Σ |after − before| per money field, over the pseudonyms / the owners. */
  artistAbs: Record<string, Decimal>;
  ownerAbs: Record<string, Decimal>;
  /** after − before of the totals of the reconciliation. */
  totals: Record<'A' | 'B' | 'C' | 'ours', Decimal>;
  artistRows: { id: string; ownerId: string; change: Record<string, Decimal>; gateBefore: string; gateAfter: string }[];
  ownerRows: { id: string; change: Record<string, Decimal>; gateBefore: string; gateAfter: string }[];
  diffs: { recon: FieldDiff[]; artists: FieldDiff[]; owners: FieldDiff[]; publishing: FieldDiff[]; ads: FieldDiff[] };
}

const indexOfUnits = new WeakMap<Outcome, Map<string, number>>();
function unitIndex(o: Outcome): Map<string, number> {
  let m = indexOfUnits.get(o);
  if (!m) indexOfUnits.set(o, (m = new Map(o.unitKeys.map((k, i) => [k, i]))));
  return m;
}
const reconTotals = (o: Outcome) => {
  const t = { A: ZERO, B: ZERO, C: ZERO, ours: ZERO };
  for (const r of o.recon.values()) for (const k of ['A', 'B', 'C', 'ours'] as const) t[k] = t[k].add(dec(r[k]));
  return t;
};
/** C per reason over every row of the reconciliation. */
const reasonTotals = (o: Outcome): Record<string, string> => {
  const t = new Map<string, Decimal>();
  for (const r of o.recon.values()) for (const [k, v] of Object.entries(r)) if (k.startsWith('C_by.')) t.set(k.slice(5), (t.get(k.slice(5)) ?? ZERO).add(v));
  return Object.fromEntries([...t].sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => [k, v.toFixed(2)]));
};
const gateOf = (f: Flat | undefined) => (f ? (f['gate.allowed'] === 'true' ? 'allowed' : (f['gate.reason'] ?? '')) : '');

/** What differs from `before` to `after`, by key. */
function delta(before: Outcome, after: Outcome): Delta {
  const diffs = {
    recon: diffMaps(before.recon, after.recon),
    artists: diffMaps(before.artists, after.artists),
    owners: diffMaps(before.owners, after.owners),
    publishing: diffMaps(before.publishing, after.publishing),
    ads: diffMaps(before.ads, after.ads),
  };
  const d: Delta = {
    reconRows: keysOf(diffs.recon).size, reconTotal: new Set([...before.recon.keys(), ...after.recon.keys()]).size,
    units: 0, unitsTotal: Math.max(before.unitKeys.length, after.unitKeys.length), unitsMoved: ZERO, isrcs: new Map(),
    publishingKeys: keysOf(diffs.publishing).size, publishingA: after.totals.publishingA.sub(before.totals.publishingA), ads: keysOf(diffs.ads).size,
    artists: keysOf(diffs.artists).size, artistsTotal: new Set([...before.artists.keys(), ...after.artists.keys()]).size, artistGates: 0,
    owners: keysOf(diffs.owners).size, ownersTotal: new Set([...before.owners.keys(), ...after.owners.keys()]).size, ownerGates: 0,
    artistAbs: Object.fromEntries(ARTIST_MONEY.map((k) => [k, ZERO])), ownerAbs: Object.fromEntries(OWNER_MONEY.map((k) => [k, ZERO])),
    totals: { A: ZERO, B: ZERO, C: ZERO, ours: ZERO }, artistRows: [], ownerRows: [], diffs,
  };
  const tb = reconTotals(before);
  const ta = reconTotals(after);
  for (const k of ['A', 'B', 'C', 'ours'] as const) d.totals[k] = ta[k].sub(tb[k]);

  // the units, by key: a unit only one side has differs by its whole net
  const idx = unitIndex(after);
  const seen = new Set<number>();
  const note = (key: string, amount: Decimal) => {
    const isrc = key.split('|')[1] ?? '';
    const e = d.isrcs.get(isrc) ?? { units: 0, moved: ZERO };
    d.isrcs.set(isrc, { units: e.units + 1, moved: e.moved.add(amount) });
    d.units++;
    d.unitsMoved = d.unitsMoved.add(amount);
  };
  before.unitKeys.forEach((key, i) => {
    const j = idx.get(key);
    const mine = before.unitSigs[i] as string;
    if (j === undefined) return note(key, new Decimal((JSON.parse(mine) as { n: string }).n).abs());
    seen.add(j);
    const theirs = after.unitSigs[j] as string;
    if (mine !== theirs) note(key, moved(mine, theirs));
  });
  after.unitKeys.forEach((key, j) => {
    if (!seen.has(j)) note(key, new Decimal((JSON.parse(after.unitSigs[j] as string) as { n: string }).n).abs());
  });

  for (const id of keysOf(diffs.artists)) {
    const x = before.artists.get(id);
    const y = after.artists.get(id);
    const change: Record<string, Decimal> = {};
    for (const k of ARTIST_MONEY) {
      change[k] = dec(y?.[k]).sub(dec(x?.[k]));
      d.artistAbs[k] = (d.artistAbs[k] as Decimal).add((change[k] as Decimal).abs());
    }
    if (gateOf(x) !== gateOf(y)) d.artistGates++;
    d.artistRows.push({ id, ownerId: y?.['ownerId'] ?? x?.['ownerId'] ?? '', change, gateBefore: gateOf(x), gateAfter: gateOf(y) });
  }
  for (const id of keysOf(diffs.owners)) {
    const x = before.owners.get(id);
    const y = after.owners.get(id);
    const change: Record<string, Decimal> = {};
    for (const k of OWNER_MONEY) {
      change[k] = dec(y?.[k]).sub(dec(x?.[k]));
      d.ownerAbs[k] = (d.ownerAbs[k] as Decimal).add((change[k] as Decimal).abs());
    }
    if (gateOf(x) !== gateOf(y)) d.ownerGates++;
    d.ownerRows.push({ id, change, gateBefore: gateOf(x), gateAfter: gateOf(y) });
  }
  return d;
}

const differs = (d: Delta) => d.reconRows + d.units + d.publishingKeys + d.ads + d.artists + d.owners;

// ───────────────────────────── output ─────────────────────────────

const csv = (rows: (string | number)[][]) => rows.map((r) => r.map((c) => (/[;"\n]/.test(String(c)) ? `"${String(c).replaceAll('"', '""')}"` : String(c))).join(';')).join('\n') + '\n';
const usd = (d: Decimal) => d.toFixed(2);
const pct = (part: Decimal, whole: Decimal) => (whole.isZero() ? '0.000' : part.mul(100).div(whole).toFixed(3));

function printDelta(title: string, d: Delta, A: Decimal): void {
  console.log(`\n${title}`);
  console.log(`  reconciliation rows that differ   ${d.reconRows} of ${d.reconTotal}`);
  console.log(`  A / B / C / ours (after − before)  ${usd(d.totals.A)} / ${usd(d.totals.B)} / ${usd(d.totals.C)} / ${usd(d.totals.ours)}`);
  console.log(`  units that differ                 ${d.units} of ${d.unitsTotal} (${d.isrcs.size} ISRCs)`);
  console.log(`  money of the units that moved     ${usd(d.unitsMoved)} = ${pct(d.unitsMoved, A)} % of the master A`);
  console.log(`  publishing keys that differ       ${d.publishingKeys}; publishing A after − before ${usd(d.publishingA)}`);
  console.log(`  advertising records that differ   ${d.ads}`);
  console.log(`  pseudonyms that differ            ${d.artists} of ${d.artistsTotal}; gate differs for ${d.artistGates}`);
  for (const k of ARTIST_MONEY) console.log(`    Σ |Δ ${k}|`.padEnd(36) + usd(d.artistAbs[k] as Decimal));
  console.log(`  owners that differ                ${d.owners} of ${d.ownersTotal}; gate differs for ${d.ownerGates}`);
  for (const k of OWNER_MONEY) console.log(`    Σ |Δ ${k}|`.padEnd(36) + usd(d.ownerAbs[k] as Decimal));
}

function gateCounts(o: Outcome, of: 'artists' | 'owners'): Record<string, number> {
  const out: Record<string, number> = {};
  for (const f of o[of].values()) out[gateOf(f)] = (out[gateOf(f)] ?? 0) + 1;
  return out;
}

// ───────────────────────────── the run ─────────────────────────────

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

const REPO_ROOT = resolve(import.meta.dirname, '..', '..', '..', '..');
const org = takeOrgArgument();
const argv = process.argv.slice(2);
const level = takeValue(argv, '--level') ?? '1';
if (level !== '1' && level !== '2') throw new Error('--level is 1 or 2');
const takeOut = takeValue(argv, '--out');
const outDir = resolve(takeOut ?? join(REPO_ROOT, 'data', 'mvp-load', 'integration-zero', '2026-11-24', `level${level}`));
const withCauses = !takeFlag(argv, '--no-causes');
const withMinimality = !takeFlag(argv, '--no-minimality');
/** `--groups a,b`: the minimality run of these groups only (a quick look; the full run names every group). */
const onlyGroups = takeValue(argv, '--groups')?.split(',');
/** `--engine <folder>`: the control of the built engine package of zero-erp (phase 2), then stop. */
const enginePath = takeValue(argv, '--engine');
if (argv.length > 0) throw new Error(`Unknown arguments: ${argv.join(' ')}`);

const started = performance.now();
const elapsed = () => `${((performance.now() - started) / 1000).toFixed(0)} s`;
const thresholdCents = Number(process.env.PAYOUT_THRESHOLD_CENTS ?? 5000); // main.ts:14
const dataDir = join(REPO_ROOT, 'data');
const stack = await connectOrg({ dataDir, ...(org ? { org } : {}) });
try {
  const scope = orgScope(stack.orgId);
  const columnar = rememberUnits(stack.columnar);
  const registry = createSourceFilesRegistry(stack.pool, scope);

  // 1. the ERP itself: the real services over the live database
  const opened = openModules(stack.db, scope, { publishingDir: orgFilesDir(dataDir, stack.orgId, 'publishing') });
  const sources = createSourcesService({ registry, columnar, storageDir: orgFilesDir(dataDir, stack.orgId, 'sources') });
  const publishing = pubV2Source(stack.db, { pubv2: opened.pubv2, links: opened.links, owners: opened.owners, splits: opened.splits, buyouts: opened.buyouts }); // the signed splits and the registry, as the API
  const erpRuntime: Runtime = { modules: { db: stack.db, owners: opened.owners, splits: opened.splits, labels: opened.labels, sources, publishing, ads: opened.ads, buyouts: opened.buyouts, adTerms: opened.adTerms }, settlements: opened.settlements };
  const erp = await evaluate(erpRuntime, { thresholdCents });
  const A = erp.totals.A;
  console.log(`ERP: ${erp.totals.units} units, ${erp.recon.size} reconciliation rows, ${erp.artists.size} pseudonyms, ${erp.owners.size} owners (${elapsed()})`);
  const t = reconTotals(erp);
  console.log(`ERP: A ${usd(t.A)} = B ${usd(t.B)} + C ${usd(t.C)} + ours ${usd(t.ours)}; master A ${usd(A)}, publishing A ${usd(erp.totals.publishingA)}`);

  // 2. the control: the rows of the ERP through the core over rows
  const erpInput = await readErpInput(stack.pool, stack.db, stack.orgId, opened, registry);
  const run = (input: CoreInput) => evaluate(runtimeOver(input, columnar, stack.orgId), { thresholdCents });
  const control = delta(erp, await run(erpInput));
  console.log(`\ncontrol (ERP rows through core.ts against the ERP services): ${differs(control)} differences (${elapsed()})`);
  if (differs(control) > 0) {
    printDelta('control: NOT byte for byte', control, A);
    printPatterns(control);
    await mkdir(outDir, { recursive: true });
    await writeFile(join(outDir, 'control_pseudonyms_diff.csv'), csv([['artistId', 'field', 'erp', 'control'], ...control.diffs.artists.map((x) => [x.key, x.field, x.a, x.b])]));
    await writeFile(join(outDir, 'control_owners_diff.csv'), csv([['ownerId', 'field', 'erp', 'control'], ...control.diffs.owners.map((x) => [x.key, x.field, x.a, x.b])]));
    throw new Error('compare: the control run differs from the ERP: the core over rows is not the ERP, level 1 would measure nothing');
  }

  // 2 (phase 2). the control of the engine package: the same rows through the built package instead of core.ts
  if (enginePath !== undefined) {
    const { engine, info } = loadEngine(enginePath);
    console.log(`\nengine package ${resolve(enginePath)}: version ${info.version}, ${info.files} files of the ERP at ${info.erpCommit}`);
    // the units and the files in force, as calculate() of the ERP read them (the same read, remembered)
    const snapshot = await sources.snapshot();
    const packaged = delta(erp, engineOutcome(engine, erpInput, snapshot.units, snapshot.files, thresholdCents));
    const n = differs(packaged);
    printDelta(`ENGINE CONTROL: ERP rows through the package against the ERP services (${elapsed()})`, packaged, A);
    printPatterns(packaged);
    console.log(
      `\nENGINE CONTROL: ${n} differences byte for byte over ${packaged.unitsTotal} units, ${packaged.reconTotal} reconciliation rows, ${packaged.artistsTotal} pseudonyms, ${packaged.ownersTotal} owners ` +
        `(units ${packaged.units}, recon rows ${packaged.reconRows}, publishing keys ${packaged.publishingKeys}, ad records ${packaged.ads}, pseudonyms ${packaged.artists}, owners ${packaged.owners})`,
    );
    const engineDir = takeOut ? outDir : join(REPO_ROOT, 'data', 'mvp-load', 'integration-zero', '2026-11-24', 'phase2', 'engine-control');
    await mkdir(engineDir, { recursive: true });
    await writeFile(
      join(engineDir, 'summary.json'),
      JSON.stringify(
        {
          engine: info,
          erp: { units: erp.totals.units, reconRows: erp.recon.size, pseudonyms: erp.artists.size, owners: erp.owners.size, masterA: A.toFixed(), publishingA: erp.totals.publishingA.toFixed() },
          controlOfCore: differs(control),
          differences: n,
          byKind: { units: packaged.units, reconRows: packaged.reconRows, publishingKeys: packaged.publishingKeys, adRecords: packaged.ads, pseudonyms: packaged.artists, owners: packaged.owners },
        },
        null,
        2,
      ) + '\n',
    );
    if (n > 0) {
      await writeFile(join(engineDir, 'pseudonyms_diff.csv'), csv([['artistId', 'field', 'erp', 'engine'], ...packaged.diffs.artists.map((x) => [x.key, x.field, x.a, x.b])]));
      await writeFile(join(engineDir, 'owners_diff.csv'), csv([['ownerId', 'field', 'erp', 'engine'], ...packaged.diffs.owners.map((x) => [x.key, x.field, x.a, x.b])]));
      await writeFile(join(engineDir, 'recon_diff.csv'), csv([['source|account|month', 'field', 'erp', 'engine'], ...packaged.diffs.recon.map((x) => [x.key, x.field, x.a, x.b])]));
    }
    console.log(`files in ${engineDir}`);
    console.log(`done in ${elapsed()}`);
    process.exitCode = n > 0 ? 1 : 0;
  } else {

    // 3. the input of the adapter: zero_sandbox as is (level 1) or with the schema delta (level 2)
    const adapter = await readSandboxInput(stack.orgId);
    console.log('');
    printAdapterReport(adapter);
    if (refusals(adapter.checks).length > 0) throw new Error('compare: the adapter refuses the data (see the checks above)');
    const allGroups = Object.keys(DELTA_GROUPS) as DeltaGroup[];
    if (level === '1' && adapter.delta.present.length > 0) throw new Error('compare: level 1 needs the sandbox as is: rebuild it with transfer.ts (without --delta)');
    if (level === '2' && adapter.delta.present.length !== allGroups.length)
      throw new Error(`compare: level 2 needs the sandbox with the whole schema delta (transfer.ts --delta); missing: ${allGroups.filter((g) => !adapter.delta.present.includes(g)).join(', ')}`);
    const level1 = await run(adapter.input);
    const d1 = delta(erp, level1);
    printDelta(level === '1' ? `LEVEL 1: zero_sandbox as is against the ERP (${elapsed()})` : `LEVEL 2: zero_sandbox with the schema delta against the ERP (${elapsed()})`, d1, A);
    if (level === '2') console.log(`\nLEVEL 2: ${differs(d1)} differences byte for byte (recon rows + units + publishing keys + ad records + pseudonyms + owners)`);
    printPatterns(d1);
    const t1 = reconTotals(level1);
    console.log(`  sandbox: A ${usd(t1.A)} = B ${usd(t1.B)} + C ${usd(t1.C)} + ours ${usd(t1.ours)}`);
    console.log(`  C by reason, ERP                 ${JSON.stringify(reasonTotals(erp))}`);
    console.log(`  C by reason, sandbox             ${JSON.stringify(reasonTotals(level1))}`);
    console.log(`  gate of the pseudonyms, ERP      ${JSON.stringify(gateCounts(erp, 'artists'))}`);
    console.log(`  gate of the pseudonyms, sandbox  ${JSON.stringify(gateCounts(level1, 'artists'))}`);
    console.log(`  gate of the owners, ERP          ${JSON.stringify(gateCounts(erp, 'owners'))}`);
    console.log(`  gate of the owners, sandbox      ${JSON.stringify(gateCounts(level1, 'owners'))}`);

    await mkdir(outDir, { recursive: true });
    const summary = {
      erp: { units: erp.totals.units, reconRows: erp.recon.size, pseudonyms: erp.artists.size, owners: erp.owners.size, masterA: A.toFixed(), publishingA: erp.totals.publishingA.toFixed(), totals: Object.fromEntries(Object.entries(t).map(([k, v]) => [k, v.toFixed()])) },
      control: differs(control),
      level: Number(level),
      differences: differs(d1),
      delta: adapter.delta,
      level1: {
        totals: Object.fromEntries(Object.entries(t1).map(([k, v]) => [k, v.toFixed()])),
        reconRows: d1.reconRows, units: d1.units, isrcs: d1.isrcs.size, unitsMoved: d1.unitsMoved.toFixed(), publishingKeys: d1.publishingKeys, ads: d1.ads,
        pseudonyms: d1.artists, pseudonymGates: d1.artistGates, owners: d1.owners, ownerGates: d1.ownerGates,
        pseudonymAbs: Object.fromEntries(Object.entries(d1.artistAbs).map(([k, v]) => [k, v.toFixed()])), ownerAbs: Object.fromEntries(Object.entries(d1.ownerAbs).map(([k, v]) => [k, v.toFixed()])),
        cByReason: { erp: reasonTotals(erp), sandbox: reasonTotals(level1) },
        gates: { erpPseudonyms: gateCounts(erp, 'artists'), sandboxPseudonyms: gateCounts(level1, 'artists'), erpOwners: gateCounts(erp, 'owners'), sandboxOwners: gateCounts(level1, 'owners') },
      },
      adapter: { counts: adapter.counts, checks: adapter.checks },
    };
    await writeFile(join(outDir, 'summary.json'), JSON.stringify(summary, null, 2) + '\n');
    const fieldRows = (d: FieldDiff[]) => d.map((x) => [x.key, x.field, x.a, x.b]);
    await writeFile(join(outDir, 'adapter_checks.csv'), csv([['rule', 'outcome', 'violations', 'what'], ...adapter.checks.map((c) => [c.rule, c.outcome, c.violations, c.what])]));
    await writeFile(join(outDir, 'recon_diff.csv'), csv([['source|account|month', 'field', 'erp', 'sandbox'], ...fieldRows(d1.diffs.recon)]));
    await writeFile(join(outDir, 'pseudonyms_diff.csv'), csv([['artistId', 'field', 'erp', 'sandbox'], ...fieldRows(d1.diffs.artists)]));
    await writeFile(join(outDir, 'owners_diff.csv'), csv([['ownerId', 'field', 'erp', 'sandbox'], ...fieldRows(d1.diffs.owners)]));
    await writeFile(join(outDir, 'publishing_diff.csv'), csv([['reportMonth|label|owner|pseudonym|category|reason', 'field', 'erp', 'sandbox'], ...fieldRows(d1.diffs.publishing)]));
    await writeFile(join(outDir, 'ads_diff.csv'), csv([['adId', 'field', 'erp', 'sandbox'], ...fieldRows(d1.diffs.ads)]));
    await writeFile(join(outDir, 'isrc_diff.csv'), csv([['isrc', 'units that differ', 'money moved'], ...[...d1.isrcs].sort(([, x], [, y]) => y.moved.cmp(x.moved)).map(([isrc, v]) => [isrc, v.units, v.moved.toFixed()])]));

    // 4 (level 2). the minimality run: every group of the delta left out in turn, against the ERP
    if (level === '2' && withMinimality) {
      const head = ['group', 'delta field or table', 'differences', 'recon rows', 'units', 'ISRCs', 'money of units moved', 'share of A, %', 'B', 'C', 'ours', 'publishing A', 'publishing keys', 'ad records',
        'pseudonyms', 'Σ|Δ position|', 'pseudonym gates', 'owners', 'Σ|Δ payable|', 'Σ|Δ payableShown|', 'owner gates'];
      const table: (string | number)[][] = [head];
      const artistLines: (string | number)[][] = [['group', 'artistId', 'ownerId', ...ARTIST_MONEY.map((k) => `Δ ${k}`), 'gate ERP', 'gate without the group']];
      console.log('\nminimality: one group of the delta left out per run, against the ERP (0 differences = the group is not needed)');
      let unjustified = 0;
      const groups = onlyGroups ? allGroups.filter((g) => onlyGroups.includes(g)) : allGroups;
      for (const g of groups) {
        const without = await readSandboxInput(stack.orgId, { without: new Set([g]) });
        const d = delta(erp, await run(without.input));
        if (differs(d) === 0) unjustified++;
        table.push([g, DELTA_GROUPS[g].what, differs(d), d.reconRows, d.units, d.isrcs.size, usd(d.unitsMoved), pct(d.unitsMoved, A), usd(d.totals.B), usd(d.totals.C), usd(d.totals.ours), usd(d.publishingA), d.publishingKeys, d.ads,
          d.artists, usd(d.artistAbs['total.position'] as Decimal), d.artistGates, d.owners, usd(d.ownerAbs['total.payable'] as Decimal), usd(d.ownerAbs['total.payableShown'] as Decimal), d.ownerGates]);
        for (const r of d.artistRows) artistLines.push([g, r.id, r.ownerId, ...ARTIST_MONEY.map((k) => (r.change[k] as Decimal).toFixed()), r.gateBefore, r.gateAfter]);
        console.log(
          `  ${g.padEnd(28)} differences ${String(differs(d)).padStart(7)}  recon ${String(d.reconRows).padStart(2)}  units ${String(d.units).padStart(7)} moved ${usd(d.unitsMoved).padStart(14)}  pubA ${usd(d.publishingA).padStart(14)}  ads ${String(d.ads).padStart(4)}  pseudonyms ${String(d.artists).padStart(5)} Σ|Δpos| ${usd(d.artistAbs['total.position'] as Decimal).padStart(14)}  owners ${String(d.owners).padStart(5)} Σ|Δshown| ${usd(d.ownerAbs['total.payableShown'] as Decimal).padStart(14)}  gates ${d.artistGates}/${d.ownerGates}  (${elapsed()})`,
        );
      }
      console.log(`\nminimality: ${groups.length - unjustified} of ${groups.length} groups bring a difference back when left out; ${unjustified} bring nothing back`);
      await writeFile(join(outDir, onlyGroups ? 'minimality_part.csv' : 'minimality.csv'), csv(table));
      if (!onlyGroups) await writeFile(join(outDir, 'minimality_pseudonyms.csv'), csv(artistLines));
    }

    // 4 (level 1). the causes: one thing put back per step, the core after each
    if (level === '1' && withCauses) {
      const head = ['cause', 'ref', 'what', 'units', 'ISRCs', 'money of units moved', 'share of A, %', 'B after − before', 'C after − before', 'ours after − before', 'publishing A added',
        'pseudonyms', 'Σ|Δ position|', 'Σ|Δ earned|', 'Σ|Δ waiting|', 'Σ|Δ paid|', 'Σ|Δ recouped|', 'pseudonym gates changed', 'owners', 'Σ|Δ payable|', 'Σ|Δ payableShown|', 'owner gates changed', 'ad records'];
      const table: (string | number)[][] = [head];
      const artistLines: (string | number)[][] = [['cause', 'artistId', 'ownerId', ...ARTIST_MONEY.map((k) => `Δ ${k}`), 'gate before', 'gate after']];
      const ownerLines: (string | number)[][] = [['cause', 'ownerId', ...OWNER_MONEY.map((k) => `Δ ${k}`), 'gate before', 'gate after']];
      const causesOfArtist = new Map<string, string[]>();
      let cur = adapter.input;
      let prev = level1;
      console.log('\ncauses: one thing of the ERP put back per step (units / pseudonyms / owners that change at the step)');
      for (const cause of CAUSES) {
        cur = cause.apply(cur, erpInput);
        const next = await run(cur);
        const d = delta(prev, next);
        table.push([cause.id, cause.ref, cause.title, d.units, d.isrcs.size, usd(d.unitsMoved), pct(d.unitsMoved, A), usd(d.totals.B), usd(d.totals.C), usd(d.totals.ours), usd(d.publishingA),
          d.artists, usd(d.artistAbs['total.position'] as Decimal), usd(d.artistAbs['total.earned'] as Decimal), usd(d.artistAbs['total.waiting'] as Decimal), usd(d.artistAbs['total.paid'] as Decimal),
          usd(d.artistAbs['total.recouped'] as Decimal), d.artistGates, d.owners, usd(d.ownerAbs['total.payable'] as Decimal), usd(d.ownerAbs['total.payableShown'] as Decimal), d.ownerGates, d.ads]);
        for (const r of d.artistRows) {
          artistLines.push([cause.id, r.id, r.ownerId, ...ARTIST_MONEY.map((k) => (r.change[k] as Decimal).toFixed()), r.gateBefore, r.gateAfter]);
          causesOfArtist.set(r.id, [...(causesOfArtist.get(r.id) ?? []), cause.id]);
        }
        for (const r of d.ownerRows) ownerLines.push([cause.id, r.id, ...OWNER_MONEY.map((k) => (r.change[k] as Decimal).toFixed()), r.gateBefore, r.gateAfter]);
        console.log(
          `  ${cause.id.padEnd(20)} units ${String(d.units).padStart(7)} moved ${usd(d.unitsMoved).padStart(14)} (${pct(d.unitsMoved, A).padStart(7)} % of A)  pseudonyms ${String(d.artists).padStart(5)} Σ|Δpos| ${usd(d.artistAbs['total.position'] as Decimal).padStart(14)}  owners ${String(d.owners).padStart(5)} Σ|Δshown| ${usd(d.ownerAbs['total.payableShown'] as Decimal).padStart(14)}  gates ${d.artistGates}/${d.ownerGates}  pubA ${usd(d.publishingA)}  ads ${d.ads}  (${elapsed()})`,
        );
        prev = next;
      }
      // after the last step the input is the ERP input, field by field: what still differs has no cause
      const left = COVERED.filter((k) => cur[k] !== erpInput[k]);
      if (left.length > 0) throw new Error(`compare: the steps do not cover the input: ${left.join(', ')}`);
      const rest = delta(erp, prev);
      console.log(`\nafter the last step against the ERP: ${differs(rest)} differences (0 = every level 1 difference has a cause)`);
      const noCause = [...keysOf(d1.diffs.artists)].filter((id) => !causesOfArtist.has(id)).length;
      console.log(`pseudonyms that differ at level 1 and change at no step: ${noCause}`);
      await writeFile(join(outDir, 'by_cause.csv'), csv(table));
      await writeFile(join(outDir, 'pseudonyms_by_cause.csv'), csv(artistLines));
      await writeFile(join(outDir, 'owners_by_cause.csv'), csv(ownerLines));
      await writeFile(join(outDir, 'pseudonym_causes.csv'), csv([['artistId', 'causes'], ...[...causesOfArtist].map(([id, list]) => [id, list.join(' ')])]));
    }
    console.log(`\nfiles in ${outDir}`);
    console.log(`done in ${elapsed()}`);
    // level 2 is a gate: anything but 0 differences fails the run
    if (level === '2' && differs(d1) > 0) process.exitCode = 1;
  }
} finally {
  await stack.close();
}
