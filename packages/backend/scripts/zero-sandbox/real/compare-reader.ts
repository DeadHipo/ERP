/**
 * Option «Г», stage 3: the numbers of the readers of the zero-erp branch against the reference run.
 *
 *   module     what `scripts/royalty-acceptance/dump.ts` of the zero-erp branch wrote: `RoyaltyCalculationService` (its
 *              Prisma readers, its ClickHouse read, the engine package) on the working copy `parity_work_*`;
 *   reference  side O of `three-way.ts` (our core on their splits, default options, WITHOUT participations):
 *              `label_months.csv` and `pseudonyms.csv` of the run of 2026-11-25.
 *
 * Compared in whole pico (1e-12 USD), nothing is rounded before the comparison:
 *  - per label and reporting month: A, B, C, ours and C per reason;
 *  - per pseudonym, label and month: everything allocated to the pseudonym (confirmed + waiting).
 * A difference is «within a cent» when both values print the same number of cents; the largest absolute difference
 * is printed. The exit code is 1 when any value differs by a cent or more, or a row exists on one side only.
 *
 * The ids: the reference is in the id space of the ERP. A label of zero-erp is the ERP label whose files became its
 * import jobs (`clickhouse_fill.json` of `fill-clickhouse.ts`); a participant is the pseudonym the parity kit paired
 * it with, or `z:<id>` without a pair (`pairs.ts`, the same call as `three-way.ts`).
 *
 * Reads files only, opens no database. Writes `--out` (outside the repository: ids and amounts per pseudonym).
 * stdout holds counters and totals only.
 *
 * The engine breaks a tie of equal amounts by the id of the recipient (`layers/split.ts`, `capToBase`), so the last
 * pico of a unit may lie on another recipient when the ids are zero-erp's and not the ERP's. To prove that this is the
 * only cause, `--write-id-map <file>` writes the pairs of the parity kit for the driver (`dump.ts --id-map`), and
 * `--ids reference` compares a dump made that way (its participants are already the ids of the reference).
 *
 *   npx tsx packages/backend/scripts/zero-sandbox/real/compare-reader.ts [--module <dir>] [--reference <dir>] [--out <dir>]
 *     [--ids module|reference] [--write-id-map <file>]
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { parsePico, picoToString } from '../../../src/shared/money';
import { pairMap } from './pairs';

const REPO_ROOT = resolve(import.meta.dirname, '..', '..', '..', '..', '..');
const ZERO_DIR = join(REPO_ROOT, 'data', 'mvp-load', 'integration-zero');
const REAL_DIR = join(ZERO_DIR, '2026-11-25-real');
const STAGE_DIR = join(ZERO_DIR, '2026-11-25-g', 'stage3');

function takeValue(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(name);
  if (i < 0) return undefined;
  const v = argv.splice(i, 2)[1];
  if (!v) throw new Error(`${name} needs a value`);
  return v;
}

/** A `;` separated file with `"` quoting, as both sides write it. */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i] as string;
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ';') {
      row.push(cell);
      cell = '';
    } else if (c === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else cell += c;
  }
  if (cell !== '' || row.length > 0) rows.push([...row, cell]);
  return rows;
}
async function table(path: string): Promise<Record<string, string>[]> {
  const [header, ...rows] = parseCsv(await readFile(path, 'utf8'));
  if (!header) throw new Error(`compare-reader: ${path} is empty`);
  return rows.map((r) => Object.fromEntries(header.map((h, i) => [h, r[i] ?? ''])));
}
const csv = (rows: (string | number)[][]) => rows.map((r) => r.map((c) => (/[;"\n]/.test(String(c)) ? `"${String(c).replaceAll('"', '""')}"` : String(c))).join(';')).join('\n') + '\n';
const abs = (x: bigint) => (x < 0n ? -x : x);
/** Whole cents, half away from zero: what a printed amount shows. */
const cents = (pico: bigint) => {
  const c = (abs(pico) + 5_000_000_000n) / 10_000_000_000n;
  return pico < 0n ? -c : c;
};
const pico = (text: string) => (text === '' ? 0n : parsePico(text));

const argv = process.argv.slice(2);
const moduleDir = resolve(takeValue(argv, '--module') ?? join(STAGE_DIR, 'dump'));
const referenceDir = resolve(takeValue(argv, '--reference') ?? join(REAL_DIR, 'three-way'));
const outDir = resolve(takeValue(argv, '--out') ?? join(STAGE_DIR, 'compare'));
const fillPath = resolve(takeValue(argv, '--fill') ?? join(STAGE_DIR, 'clickhouse_fill.json'));
const erpExport = resolve(takeValue(argv, '--erp-export') ?? join(REAL_DIR, 'erp_export.csv'));
const zeroExport = resolve(takeValue(argv, '--zero-export') ?? join(REAL_DIR, 'zero_export.csv'));
const ids = takeValue(argv, '--ids') ?? 'module';
const idMapOut = takeValue(argv, '--write-id-map');
if (argv.length > 0) throw new Error(`Unknown arguments: ${argv.join(' ')}`);
if (ids !== 'module' && ids !== 'reference') throw new Error('--ids is module or reference');

const fill = JSON.parse(await readFile(fillPath, 'utf8')) as { labels: { zeroLabelId: string; erpLabelId: string }[] };
const erpLabelOf = new Map(fill.labels.map((l) => [l.zeroLabelId, l.erpLabelId]));
const pairs = pairMap(erpExport, zeroExport);
for (const [zero, erp] of erpLabelOf) if (pairs.labelOfZero.get(zero) !== erp) throw new Error('compare-reader: the labels of the file map differ from the pairs of the parity kit');
const labelOf = (zeroLabelId: string) => erpLabelOf.get(zeroLabelId) ?? `?L:${zeroLabelId}`;
const artistOf = (participantId: string) => (ids === 'reference' ? participantId : (pairs.nickOfZero.get(pairs.zeroCanon(participantId)) ?? `z:${pairs.zeroCanon(participantId)}`));
if (idMapOut) {
  await mkdir(resolve(idMapOut, '..'), { recursive: true });
  await writeFile(resolve(idMapOut), JSON.stringify({ pairs: [...pairs.nickOfZero] }) + '\n');
  console.log(`id map: ${pairs.nickOfZero.size} pairs written to ${resolve(idMapOut)}`);
}

interface Diff { key: string; field: string; module: bigint | null; reference: bigint | null }
const diffs: Diff[] = [];
const stats = (list: Diff[]) => {
  const both = list.filter((d) => d.module !== null && d.reference !== null);
  const largest = both.reduce((m, d) => (abs((d.module as bigint) - (d.reference as bigint)) > m ? abs((d.module as bigint) - (d.reference as bigint)) : m), 0n);
  return {
    differing: list.length,
    oneSideOnly: list.length - both.length,
    aCentOrMore: both.filter((d) => cents(d.module as bigint) !== cents(d.reference as bigint)).length,
    largest,
  };
};

// ───────── per label and reporting month ─────────
type Money = Map<string, bigint>;
const monthFields = (r: { A: string; B: string; C: string; ours: string; reasons: string }): Money => {
  const m: Money = new Map([['A', pico(r.A)], ['B', pico(r.B)], ['C', pico(r.C)], ['ours', pico(r.ours)]]);
  for (const [reason, v] of Object.entries(JSON.parse(r.reasons || '{}') as Record<string, string>)) m.set(`C:${reason}`, pico(v));
  return m;
};
const moduleMonths = new Map<string, Money>();
let moduleDiscrepancies = 0;
for (const r of await table(join(moduleDir, 'label_months.csv'))) {
  moduleMonths.set(`${labelOf(r.label ?? '')}|${r.month}`, monthFields({ A: r.A ?? '', B: r.B ?? '', C: r.C ?? '', ours: r.ours ?? '', reasons: r['C by reason'] ?? '' }));
  if (pico(r['A - (B + C + ours)'] ?? '') !== 0n) moduleDiscrepancies++;
}
const referenceMonths = new Map<string, Money>();
for (const r of await table(join(referenceDir, 'label_months.csv'))) {
  if (r.side !== 'O') continue;
  referenceMonths.set(`${r.label}|${r.month}`, monthFields({ A: r.A ?? '', B: r['B (to pseudonyms)'] ?? '', C: r['C (waiting)'] ?? '', ours: r.ours ?? '', reasons: r['C by reason'] ?? '' }));
}
const monthDiffs: Diff[] = [];
let monthValues = 0;
for (const key of new Set([...moduleMonths.keys(), ...referenceMonths.keys()])) {
  const m = moduleMonths.get(key);
  const ref = referenceMonths.get(key);
  for (const field of new Set([...(m?.keys() ?? []), ...(ref?.keys() ?? [])])) {
    monthValues++;
    // a reason one side does not name is a zero there, when the side has the label-month at all
    const a = m ? (m.get(field) ?? 0n) : null;
    const b = ref ? (ref.get(field) ?? 0n) : null;
    if (a !== b) monthDiffs.push({ key, field, module: a, reference: b });
  }
}
const total = (months: Map<string, Money>, field: string) => [...months.values()].reduce((s, m) => s + (m.get(field) ?? 0n), 0n);

// ───────── per pseudonym, label and month ─────────
const moduleEarned = new Map<string, bigint>();
let moduleWaiting = 0n;
let moduleRows = 0;
for (const r of await table(join(moduleDir, 'pseudonyms.csv'))) {
  moduleRows++;
  const key = `${artistOf(r.participant ?? '')}|${labelOf(r.label ?? '')}|${r.month}`;
  const waiting = pico(r['waiting (C)'] ?? '');
  moduleWaiting += waiting;
  moduleEarned.set(key, (moduleEarned.get(key) ?? 0n) + pico(r['earned (B)'] ?? '') + waiting);
}
const referenceEarned = new Map<string, bigint>();
for (const r of await table(join(referenceDir, 'pseudonyms.csv'))) {
  const v = pico(r['O our core on their splits'] ?? '');
  if (v === 0n) continue; // a row of the other sides only
  const key = `${r['pseudonym (ERP id, or z:<participant> without a pair)']}|${r.label}|${r.month}`;
  referenceEarned.set(key, (referenceEarned.get(key) ?? 0n) + v);
}
const earnedDiffs: Diff[] = [];
const earnedKeys = new Set([...[...moduleEarned].filter(([, v]) => v !== 0n).map(([k]) => k), ...referenceEarned.keys()]);
for (const key of earnedKeys) {
  const a = moduleEarned.get(key) ?? null;
  const b = referenceEarned.get(key) ?? null;
  if (a !== b) earnedDiffs.push({ key, field: 'earned', module: a, reference: b });
}
diffs.push(...monthDiffs, ...earnedDiffs);

const months = stats(monthDiffs);
const earned = stats(earnedDiffs);
const sumOf = (m: Map<string, bigint>) => [...m.values()].reduce((s, v) => s + v, 0n);
console.log(`module:    ${moduleDir}`);
console.log(`reference: ${referenceDir} (side O)`);
console.log(`label-months: module ${moduleMonths.size}, reference ${referenceMonths.size}; module rows whose A is not B + C + ours: ${moduleDiscrepancies}`);
for (const field of ['A', 'B', 'C', 'ours', 'C:no_split', 'C:unknown_pair']) console.log(`  ${field.padEnd(15)} module ${picoToString(total(moduleMonths, field)).padStart(26)}   reference ${picoToString(total(referenceMonths, field)).padStart(26)}`);
console.log(`  values compared ${monthValues} (A, B, C, ours and C per reason of every label-month): differing ${months.differing}, on one side only ${months.oneSideOnly}, differing by a cent or more ${months.aCentOrMore}, largest absolute difference ${picoToString(months.largest)}`);
console.log(`pseudonym × label × month with money: module ${[...moduleEarned.values()].filter((v) => v !== 0n).length} (of ${moduleRows} rows), reference ${referenceEarned.size}`);
console.log(`  Σ earned: module ${picoToString(sumOf(moduleEarned))}, reference ${picoToString(sumOf(referenceEarned))}; waiting inside the module's sum ${picoToString(moduleWaiting)}`);
console.log(`  keys compared ${earnedKeys.size}: differing ${earned.differing}, on one side only ${earned.oneSideOnly}, differing by a cent or more ${earned.aCentOrMore}, largest absolute difference ${picoToString(earned.largest)}`);
const exact = diffs.length === 0;
const toTheCent = months.aCentOrMore === 0 && earned.aCentOrMore === 0 && months.oneSideOnly === 0 && earned.oneSideOnly === 0 && moduleMonths.size === referenceMonths.size;
console.log(`result: ${exact ? 'EXACT decimal equality' : toTheCent ? 'equal to the cent, NOT exact at 12 decimals' : 'DIFFERENT'}`);

await mkdir(outDir, { recursive: true });
await writeFile(join(outDir, 'differences.csv'), csv([['key', 'field', 'module', 'reference', 'module − reference'], ...diffs.map((d) => [d.key, d.field, d.module === null ? '' : picoToString(d.module), d.reference === null ? '' : picoToString(d.reference), d.module !== null && d.reference !== null ? picoToString(d.module - d.reference) : ''])]));
await writeFile(
  join(outDir, 'summary.json'),
  JSON.stringify(
    {
      module: moduleDir,
      reference: referenceDir,
      labelMonths: { module: moduleMonths.size, reference: referenceMonths.size, values: monthValues, ...months, largest: picoToString(months.largest) },
      pseudonymMonths: { module: [...moduleEarned.values()].filter((v) => v !== 0n).length, reference: referenceEarned.size, keys: earnedKeys.size, ...earned, largest: picoToString(earned.largest) },
      totals: Object.fromEntries(['A', 'B', 'C', 'ours', 'C:no_split', 'C:unknown_pair'].map((f) => [f, { module: picoToString(total(moduleMonths, f)), reference: picoToString(total(referenceMonths, f)) }])),
      exact,
      toTheCent,
    },
    null,
    2,
  ) + '\n',
);
console.log(`files in ${outDir}`);
if (!toTheCent) process.exitCode = 1;
