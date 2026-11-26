/**
 * Positions and payouts, stage 6: the accruals of a calculation as the two files of the acceptance of option «Г»
 * (`label_months.csv`, `pseudonyms.csv` of side O), for the reference run that carries the advertising records.
 *
 * The functions are those of `three-way.ts` (`cellsOf`, `totalsOf`, `earnedOf` and the rows of `--variant-reference`),
 * restated here because `three-way.ts` is a script, not a module. That they are the same is not taken on trust: the
 * acceptance (`accept-p.ts`) requires the files written from here to equal the files of `three-way.ts
 * --variant-reference` byte for byte.
 */
import { decimalToPico, picoToString } from '../../../src/shared/money';
import type { Calculation } from '../../../src/facade/calculation';

/** `label|month|isrc|who|bucket` → pico. `who` = a pseudonym or `L` (the label); bucket = `B`, `ours`, `C:<reason>`. */
export type Cells = Map<string, bigint>;
const put = (cells: Cells, key: string, v: bigint) => {
  if (v !== 0n) cells.set(key, (cells.get(key) ?? 0n) + v);
};

export function cellsOf(calc: Pick<Calculation, 'units'>, into: Cells = new Map()): Cells {
  for (const u of calc.units) {
    const base = `${u.bookLabelId ?? '?'}|${u.reportingMonth}|${u.isrc}|`;
    put(into, `${base}L|${u.labelShareCategory === 'ours' ? 'ours' : `C:${u.labelShareCategory}`}`, decimalToPico(u.labelShare));
    for (const a of u.allocations) put(into, `${base}${a.artistId}|${a.category === 'B' ? 'B' : `C:${a.reason ?? ''}`}`, decimalToPico(a.amount));
  }
  return into;
}

export interface Totals { A: bigint; B: bigint; C: bigint; ours: bigint; reasons: Map<string, bigint> }
/** A / B / C / ours per label and month. A is the sum of the cells. */
export function totalsOf(cells: Cells): Map<string, Totals> {
  const out = new Map<string, Totals>();
  for (const [key, v] of cells) {
    const [label, month, , , bucket] = key.split('|') as [string, string, string, string, string];
    let t = out.get(`${label}|${month}`);
    if (!t) out.set(`${label}|${month}`, (t = { A: 0n, B: 0n, C: 0n, ours: 0n, reasons: new Map() }));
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
export function earnedOf(cells: Cells): Map<string, { all: bigint; b: bigint }> {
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

export interface SideContext {
  /** Σ net of the report lines of a label and month, in pico. */
  reportNet: (label: string, month: string) => bigint;
  /** The participant of zero-erp behind an id of the run; '' = none. */
  participantOf: (artist: string) => string;
  isPaired: (artist: string) => boolean;
}

/** Side O per label and month, and per pseudonym: the rows of `label_months.csv` and `pseudonyms.csv` of the reference. */
export function sideRows(cells: Cells, ctx: SideContext): { gaps: number; months: (string | number)[][]; pseudonyms: (string | number)[][] } {
  let gaps = 0;
  const months: (string | number)[][] = [['label', 'month', 'side', 'A', 'B (to pseudonyms)', 'C (waiting)', 'ours', 'A of the report lines', 'A − (B + C + ours)', 'C by reason']];
  for (const [lm, t] of [...totalsOf(cells)].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const [label, month] = lm.split('|') as [string, string];
    const reportNet = ctx.reportNet(label, month);
    if (reportNet !== t.A || t.A !== t.B + t.C + t.ours) gaps++;
    months.push([label, month, 'O', picoToString(t.A), picoToString(t.B), picoToString(t.C), picoToString(t.ours), picoToString(reportNet), picoToString(t.A - t.B - t.C - t.ours), JSON.stringify(Object.fromEntries([...t.reasons].map(([k, v]) => [k, picoToString(v)])))]);
  }
  const pseudonyms: (string | number)[][] = [['pseudonym (ERP id, or z:<participant> without a pair)', 'participant of zero-erp', 'paired', 'label', 'month', 'O our core on their splits', 'O confirmed (B)']];
  for (const [key, e] of [...earnedOf(cells)].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const [artist, label, month] = key.split('|') as [string, string, string];
    pseudonyms.push([artist, ctx.participantOf(artist), ctx.isPaired(artist) ? 1 : 0, label, month, picoToString(e.all), picoToString(e.b)]);
  }
  return { gaps, months, pseudonyms };
}
