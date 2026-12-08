// The text of «Добавить списком»: one expense per line, pasted from a sheet (tabs) or typed (semicolons).
// Only the shape is checked here (strings and patterns, no arithmetic: R1); the API decides everything else.
// Columns (D-340): ISRC; month; amount; [comment]. The percent and the link columns are gone: a line with more than four
// columns, or a number in the fourth, is the old format and an error of its line (never read silently).

export type BatchError = 'columns' | 'old_format' | 'isrc' | 'month' | 'amount';

export interface BatchRow {
  /** The line of the pasted text, from 1. */
  line: number;
  isrc: string;
  month: string;
  amount: string;
  comment: string;
  error: BatchError | null;
}

const ISRC = /^[A-Z]{2}[A-Z0-9]{3}\d{7}$/;
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const AMOUNT = /^\d+(\.\d{1,12})?$/;
const NOT_ZERO = /[1-9]/;
const NUMBER = /^[\d\s.,%]+$/;

/** A decimal comma becomes a point; the spaces of a sheet's thousands go. */
const decimal = (v: string) => v.replace(/\s/g, '').replace(',', '.');

function errorOf(r: Pick<BatchRow, 'isrc' | 'month' | 'amount'>, cells: string[]): BatchError | null {
  if (cells.length < 3) return 'columns';
  if (cells.length > 4 || NUMBER.test(cells[3] ?? 'x')) return 'old_format';
  if (!ISRC.test(r.isrc)) return 'isrc';
  if (!MONTH.test(r.month)) return 'month';
  if (!AMOUNT.test(r.amount) || !NOT_ZERO.test(r.amount)) return 'amount';
  return null;
}

/** Columns: ISRC, month, amount, comment. Empty lines and a header line are left out. */
export function parseBatch(text: string): BatchRow[] {
  const rows: BatchRow[] = [];
  text.split(/\r?\n/).forEach((raw, i) => {
    if (!raw.trim()) return;
    const cells = raw.split(raw.includes('\t') ? '\t' : ';').map((c) => c.trim());
    if (i === 0 && /isrc/i.test(cells[0] ?? '')) return;
    const row = {
      line: i + 1,
      isrc: (cells[0] ?? '').replace(/[-\s]/g, '').toUpperCase(),
      month: cells[1] ?? '',
      amount: decimal(cells[2] ?? ''),
      comment: cells[3] ?? '',
    };
    rows.push({ ...row, error: errorOf(row, cells) });
  });
  return rows;
}
