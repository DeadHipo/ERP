/**
 * Positions and payouts: the comparison of the positions of the module with the reference, as pure functions over the
 * two files — `positions.csv` of the driver of the zero-erp branch and `reference_positions.csv` of
 * `positions-reference.ts`. Used by the reference script itself and by the acceptance (`accept-p.ts`), which compares
 * more than one run of the driver with one reference.
 *
 * Compared per pseudonym and label, in whole pico: every part of the position, the position, the buyouts, what is
 * left of the advances; the gate (allowed, reason, cents) and two counts as texts. «To the cent» = no value differs
 * by half a cent or more, the gate and the counts are the same, no key stands on one side only.
 */
import { parsePico, picoToString } from '../../../src/shared/money';
import { HALF_CENT, tableOf } from './accept-compare';

/** The parts of a position, in the order of the files. */
export const PARTS = ['earned', 'recouped', 'adsCharged', 'paid', 'returns', 'credits', 'adjustments', 'writtenOff'] as const;
export type Part = (typeof PARTS)[number];
/** The decimal fields of a row of the two files; the rest are whole numbers and the reason. */
export const MONEY = [...PARTS, 'position', 'buyouts', 'advances remaining'] as const;
export const WHOLE = ['gate allowed', 'gate amount cents', 'operations', 'advances'] as const;
export const REFERENCE_HEADER = ['participant', 'label', 'reference id', 'reference label', ...PARTS, 'position', 'buyouts', 'gate allowed', 'gate reason', 'gate amount cents', 'operations', 'advances', 'advances remaining'];

const abs = (x: bigint) => (x < 0n ? -x : x);

/** `position = earned − recouped − adsCharged − paid + returns + credits + adjustments − writtenOff`, in pico. */
export const positionOfParts = (p: Record<Part, bigint>): bigint => p.earned - p.recouped - p.adsCharged - p.paid + p.returns + p.credits + p.adjustments - p.writtenOff;

export interface PositionsComparison {
  /** The driver ran in the ids of the reference (`--id-map`): then nothing may differ at any decimal. */
  space: 'module' | 'reference';
  required: string;
  passes: boolean;
  exact: boolean;
  toTheCent: boolean;
  moduleRows: number;
  referenceRows: number;
  keys: number;
  onModuleOnly: number;
  onReferenceOnly: number;
  moneyValues: number;
  moneyDiffering: number;
  aCentOrMore: number;
  largest: string;
  gateDifferences: number;
  wholeDifferences: number;
  keysWithADifference: number;
  perField: Record<string, { differing: number; aCentOrMore: number; largest: string }>;
  perLabel: Record<string, { keys: number; oneSideOnly: number; aCentOrMore: number; gateDifferences: number }>;
  /** Header and one row per difference: who, label, field, module, reference. Ids and amounts: never in a repository. */
  differences: (string | number)[][];
}

/** `moduleCsv` = `positions.csv` of the driver; `referenceCsv` = `reference_positions.csv`. */
export function comparePositions(moduleCsv: string, referenceCsv: string, space: 'module' | 'reference'): PositionsComparison {
  const moduleRows = tableOf(moduleCsv, 'positions.csv of the module');
  const referenceRows = tableOf(referenceCsv, 'the reference');
  // the key of a pseudonym: the participant of zero-erp, or the id of the reference when the driver ran in its ids
  const keyOfReference = (r: Record<string, string>) => `${space === 'reference' ? r['reference id'] : r.participant}|${r.label}`;
  const moduleBy = new Map(moduleRows.map((r) => [`${r.participant}|${r.label}`, r]));
  const referenceBy = new Map(referenceRows.map((r) => [keyOfReference(r), r]));
  if (moduleBy.size !== moduleRows.length || referenceBy.size !== referenceRows.length) throw new Error('positions-compare: a pseudonym and label stand twice in a file');
  const differences: (string | number)[][] = [['participant or reference id', 'label', 'field', 'module', 'reference']];
  const stats = { keys: 0, onModuleOnly: 0, onReferenceOnly: 0, moneyValues: 0, moneyDiffering: 0, aCentOrMore: 0, largest: 0n, gateDifferences: 0, wholeDifferences: 0, keysWithADifference: 0 };
  const perField: Record<string, { differing: number; aCentOrMore: number; largest: bigint }> = {};
  const perLabel: PositionsComparison['perLabel'] = {};
  for (const key of [...new Set([...moduleBy.keys(), ...referenceBy.keys()])].sort()) {
    const m = moduleBy.get(key);
    const ref = referenceBy.get(key);
    const [who, label] = key.split('|') as [string, string];
    const l = (perLabel[label] ??= { keys: 0, oneSideOnly: 0, aCentOrMore: 0, gateDifferences: 0 });
    stats.keys++;
    l.keys++;
    if (!m || !ref) {
      if (m) stats.onModuleOnly++;
      else stats.onReferenceOnly++;
      l.oneSideOnly++;
      stats.keysWithADifference++;
      differences.push([who, label, '(the whole row)', m ? 'present' : 'absent', ref ? 'present' : 'absent']);
      continue;
    }
    let differs = false;
    for (const field of MONEY) {
      stats.moneyValues++;
      const a = parsePico(m[field] ?? '0');
      const b = parsePico(ref[field] ?? '0');
      if (a === b) continue;
      differs = true;
      stats.moneyDiffering++;
      const d = abs(a - b);
      const f = (perField[field] ??= { differing: 0, aCentOrMore: 0, largest: 0n });
      f.differing++;
      if (d > f.largest) f.largest = d;
      if (d > stats.largest) stats.largest = d;
      if (d >= HALF_CENT) {
        stats.aCentOrMore++;
        f.aCentOrMore++;
        l.aCentOrMore++;
      }
      differences.push([who, label, field, m[field] ?? '', ref[field] ?? '']);
    }
    for (const field of [...WHOLE, 'gate reason'] as const) {
      if ((m[field] ?? '') === (ref[field] ?? '')) continue;
      differs = true;
      if (field.startsWith('gate')) {
        stats.gateDifferences++;
        l.gateDifferences++;
      } else stats.wholeDifferences++;
      differences.push([who, label, field, m[field] ?? '', ref[field] ?? '']);
    }
    if (differs) stats.keysWithADifference++;
  }
  const exact = differences.length === 1;
  const toTheCent = stats.onModuleOnly + stats.onReferenceOnly + stats.aCentOrMore + stats.gateDifferences + stats.wholeDifferences === 0;
  return {
    space,
    required: space === 'reference' ? 'equal at every decimal' : 'to the cent, the same gate',
    passes: space === 'reference' ? exact : toTheCent,
    exact,
    toTheCent,
    moduleRows: moduleRows.length,
    referenceRows: referenceRows.length,
    ...stats,
    largest: picoToString(stats.largest),
    perField: Object.fromEntries(Object.entries(perField).map(([k, v]) => [k, { ...v, largest: picoToString(v.largest) }])),
    perLabel,
    differences,
  };
}

export interface LabelTotals {
  label: string;
  rows: number;
  /** Σ of every money field over the rows of the label, in pico. */
  sums: Record<(typeof MONEY)[number], bigint>;
  /** Rows whose position is not the sum of its parts, at 12 decimals. */
  rowsWhosePositionIsNotItsParts: number;
  /** Σ positions of the label = the formula over the Σ of the parts. */
  positionIsTheSumOfTheParts: boolean;
  allowed: number;
  allowedCents: number;
}

/** The totals of every part per label of one file (either side), and the invariant «the position is its parts». */
export function labelTotals(csvText: string, name: string): LabelTotals[] {
  const by = new Map<string, LabelTotals>();
  for (const r of tableOf(csvText, name)) {
    const label = r.label ?? '';
    let t = by.get(label);
    if (!t) by.set(label, (t = { label, rows: 0, sums: Object.fromEntries(MONEY.map((f) => [f, 0n])) as LabelTotals['sums'], rowsWhosePositionIsNotItsParts: 0, positionIsTheSumOfTheParts: false, allowed: 0, allowedCents: 0 }));
    t.rows++;
    const parts = Object.fromEntries(PARTS.map((p) => [p, parsePico(r[p] ?? '0')])) as Record<Part, bigint>;
    for (const f of MONEY) t.sums[f] += parsePico(r[f] ?? '0');
    if (positionOfParts(parts) !== parsePico(r.position ?? '0')) t.rowsWhosePositionIsNotItsParts++;
    if (r['gate allowed'] === '1') {
      t.allowed++;
      t.allowedCents += Number(r['gate amount cents'] ?? '0');
    }
  }
  for (const t of by.values()) t.positionIsTheSumOfTheParts = positionOfParts(t.sums) === t.sums.position;
  return [...by.values()].sort((a, b) => (a.label < b.label ? -1 : 1));
}
