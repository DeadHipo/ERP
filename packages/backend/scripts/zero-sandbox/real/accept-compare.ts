/**
 * Option «Г», stage 7: the comparison of the acceptance, as pure functions over the files of the two sides.
 *
 *   module     what the driver of the zero-erp branch wrote (`scripts/royalty-acceptance/dump.ts`): `label_months.csv`
 *              and `pseudonyms.csv` of `RoyaltyCalculationService` on the working copy;
 *   reference  side O of `three-way.ts --variant-reference`: the same two files of the proven reference run.
 *
 * Compared in whole pico (1e-12 USD); nothing is rounded before the comparison.
 *  - per label and reporting month: A, B, C, ours and C per reason;
 *  - per pseudonym, label and month: earned (confirmed, B) and waiting (C), each on its own.
 * A key with money on one side only is a difference (the other side counts as absent, not as zero).
 * «To the cent» = no value differs by half a cent or more. The number of values whose printed cents differ is counted
 * too: it can only be above zero without a failure when a value sits on a rounding boundary.
 */
import { parsePico } from '../../../src/shared/money';

/** A `;` separated file with `"` quoting, as both sides write it. */
export function parseCsv(text: string): string[][] {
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
export function tableOf(text: string, name: string): Record<string, string>[] {
  const [header, ...rows] = parseCsv(text);
  if (!header) throw new Error(`accept: ${name} is empty`);
  return rows.map((r) => Object.fromEntries(header.map((h, i) => [h, r[i] ?? ''])));
}

const abs = (x: bigint) => (x < 0n ? -x : x);
/** Whole cents, half away from zero: what a printed amount shows. */
export const cents = (pico: bigint): bigint => {
  const c = (abs(pico) + 5_000_000_000n) / 10_000_000_000n;
  return pico < 0n ? -c : c;
};
/** Half a cent in pico: a difference of this size or more is not «to the cent». */
export const HALF_CENT = 5_000_000_000n;
const pico = (text: string) => (text === '' ? 0n : parsePico(text));

export interface Difference {
  key: string;
  field: string;
  module: bigint | null;
  reference: bigint | null;
}
export interface Stats {
  /** Values compared: a value is one field of one key. */
  values: number;
  /** Values that are not equal at 12 decimals, the one-sided ones included. */
  differing: number;
  oneSideOnly: number;
  /** Values present on both sides that differ by half a cent or more. */
  aCentOrMore: number;
  /** Values present on both sides whose printed cents differ. */
  printedCentsDiffer: number;
  /** The largest absolute difference of the values present on both sides, in pico. */
  largest: bigint;
}
export function statsOf(values: number, list: readonly Difference[]): Stats {
  const both = list.filter((d): d is Difference & { module: bigint; reference: bigint } => d.module !== null && d.reference !== null);
  return {
    values,
    differing: list.length,
    oneSideOnly: list.length - both.length,
    aCentOrMore: both.filter((d) => abs(d.module - d.reference) >= HALF_CENT).length,
    printedCentsDiffer: both.filter((d) => cents(d.module) !== cents(d.reference)).length,
    largest: both.reduce((m, d) => (abs(d.module - d.reference) > m ? abs(d.module - d.reference) : m), 0n),
  };
}

type Money = Map<string, bigint>;
export interface SideFiles {
  labelMonths: string;
  pseudonyms: string;
}
export interface Ids {
  /** The ERP label of a label of the module. */
  labelOf: (zeroLabelId: string) => string;
  /** The id of the reference for a participant of the module. */
  artistOf: (participantId: string) => string;
}
export interface Comparison {
  labelMonths: { module: number; reference: number; discrepancyRows: number; stats: Stats; totals: Record<string, { module: bigint; reference: bigint }> };
  pseudonyms: { keys: number; keysOnOneSideOnly: number; moduleKeys: number; referenceKeys: number; stats: Stats; earned: { module: bigint; reference: bigint }; waiting: { module: bigint; reference: bigint } };
  differences: Difference[];
  /** Nothing differs at 12 decimals. */
  exact: boolean;
  /** The same keys on both sides and no value differs by half a cent or more. */
  toTheCent: boolean;
}

const monthFields = (r: { A: string; B: string; C: string; ours: string; reasons: string }): Money => {
  const m: Money = new Map([['A', pico(r.A)], ['B', pico(r.B)], ['C', pico(r.C)], ['ours', pico(r.ours)]]);
  for (const [reason, v] of Object.entries(JSON.parse(r.reasons || '{}') as Record<string, string>)) m.set(`C:${reason}`, pico(v));
  return m;
};

export function compareSides(module: SideFiles, reference: SideFiles, ids: Ids): Comparison {
  // ───────── per label and reporting month ─────────
  const moduleMonths = new Map<string, Money>();
  let discrepancyRows = 0;
  for (const r of tableOf(module.labelMonths, 'label_months.csv of the module')) {
    moduleMonths.set(`${ids.labelOf(r.label ?? '')}|${r.month}`, monthFields({ A: r.A ?? '', B: r.B ?? '', C: r.C ?? '', ours: r.ours ?? '', reasons: r['C by reason'] ?? '' }));
    if (pico(r['A - (B + C + ours)'] ?? '') !== 0n) discrepancyRows++;
  }
  const referenceMonths = new Map<string, Money>();
  for (const r of tableOf(reference.labelMonths, 'label_months.csv of the reference')) {
    if (r.side !== 'O') continue;
    referenceMonths.set(`${r.label}|${r.month}`, monthFields({ A: r.A ?? '', B: r['B (to pseudonyms)'] ?? '', C: r['C (waiting)'] ?? '', ours: r.ours ?? '', reasons: r['C by reason'] ?? '' }));
  }
  const monthDiffs: Difference[] = [];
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
  const totalFields = new Set(['A', 'B', 'C', 'ours']);
  for (const m of [...moduleMonths.values(), ...referenceMonths.values()]) for (const f of m.keys()) totalFields.add(f);
  const totals = Object.fromEntries([...totalFields].map((f) => [f, { module: total(moduleMonths, f), reference: total(referenceMonths, f) }]));

  // ───────── per pseudonym, label and month: earned and waiting ─────────
  interface Pair { earned: bigint; waiting: bigint }
  const addTo = (into: Map<string, Pair>, key: string, earned: bigint, waiting: bigint) => {
    if (earned === 0n && waiting === 0n) return; // a row without money is not a key
    const at = into.get(key);
    if (at) {
      at.earned += earned;
      at.waiting += waiting;
    } else into.set(key, { earned, waiting });
  };
  const modulePseudonyms = new Map<string, Pair>();
  for (const r of tableOf(module.pseudonyms, 'pseudonyms.csv of the module')) addTo(modulePseudonyms, `${ids.artistOf(r.participant ?? '')}|${ids.labelOf(r.label ?? '')}|${r.month}`, pico(r['earned (B)'] ?? ''), pico(r['waiting (C)'] ?? ''));
  const referencePseudonyms = new Map<string, Pair>();
  for (const r of tableOf(reference.pseudonyms, 'pseudonyms.csv of the reference')) {
    const all = pico(r['O our core on their splits'] ?? '');
    const b = pico(r['O confirmed (B)'] ?? '');
    addTo(referencePseudonyms, `${r['pseudonym (ERP id, or z:<participant> without a pair)']}|${r.label}|${r.month}`, b, all - b);
  }
  const pseudonymDiffs: Difference[] = [];
  const keys = new Set([...modulePseudonyms.keys(), ...referencePseudonyms.keys()]);
  for (const key of keys) {
    const a = modulePseudonyms.get(key);
    const b = referencePseudonyms.get(key);
    for (const field of ['earned', 'waiting'] as const) {
      const x = a ? a[field] : null;
      const y = b ? b[field] : null;
      if (x !== y) pseudonymDiffs.push({ key, field, module: x, reference: y });
    }
  }
  const sumOf = (m: Map<string, Pair>, f: keyof Pair) => [...m.values()].reduce((s, v) => s + v[f], 0n);

  const months = statsOf(monthValues, monthDiffs);
  const pseudonyms = statsOf(keys.size * 2, pseudonymDiffs);
  const differences = [...monthDiffs, ...pseudonymDiffs];
  return {
    labelMonths: { module: moduleMonths.size, reference: referenceMonths.size, discrepancyRows, stats: months, totals },
    pseudonyms: {
      keys: keys.size,
      keysOnOneSideOnly: new Set(pseudonymDiffs.filter((d) => d.module === null || d.reference === null).map((d) => d.key)).size,
      moduleKeys: modulePseudonyms.size,
      referenceKeys: referencePseudonyms.size,
      stats: pseudonyms,
      earned: { module: sumOf(modulePseudonyms, 'earned'), reference: sumOf(referencePseudonyms, 'earned') },
      waiting: { module: sumOf(modulePseudonyms, 'waiting'), reference: sumOf(referencePseudonyms, 'waiting') },
    },
    differences,
    exact: differences.length === 0,
    toTheCent: moduleMonths.size === referenceMonths.size && months.oneSideOnly === 0 && months.aCentOrMore === 0 && pseudonyms.oneSideOnly === 0 && pseudonyms.aCentOrMore === 0,
  };
}
