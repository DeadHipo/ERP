// The text of «Добавить списком»: one expense per line, pasted from a sheet (tabs) or typed (semicolons).
// Only the shape is checked here (strings and patterns, no arithmetic: R1); the API decides everything else.
// Columns (D-340): ISRC; date; amount; [comment]. The percent and the link columns are gone: a line with more than four
// columns, or a number in the fourth, is the old format and an error of its line (never read silently).
// D-343: the date is `YYYY-MM`, `YYYY-MM-DD` or `DD.MM.YYYY` (→ its month); the amount drops `$` and spaces, and with
// both a comma and a point the last one is the decimal mark (`1 040,50`, `1,040.50`); up to 12 decimals, never rounded.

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

/** The month of a date: `YYYY-MM`, `YYYY-MM-DD` or `DD.MM.YYYY`; anything else stays as typed (and is an error). */
export function monthOf(v: string): string {
  const t = v.trim();
  const iso = /^(\d{4})-(\d{2})(?:-(\d{2}))?$/.exec(t);
  if (iso) return `${iso[1]}-${iso[2]}`;
  const ru = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(t);
  if (ru) return `${ru[3]}-${ru[2]}`;
  return t;
}

/**
 * The amount as a plain decimal string (text only, no number): `$` and every space go; with both a comma and a point
 * the last of them is the decimal mark and the other the thousands; a single kind of mark is decimal when it occurs
 * once, thousands when it repeats (`1,040,500`). What is left is checked by the pattern.
 */
export function amountOf(v: string): string {
  const t = v.replace(/[$\s\u00a0\u202f]/g, '');
  const comma = t.lastIndexOf(',');
  const point = t.lastIndexOf('.');
  if (comma >= 0 && point >= 0) {
    const mark = comma > point ? ',' : '.';
    const other = mark === ',' ? '.' : ',';
    return t.split(other).join('').replace(mark, '.');
  }
  const mark = comma >= 0 ? ',' : point >= 0 ? '.' : '';
  if (mark === '') return t;
  const parts = t.split(mark);
  return parts.length > 2 ? parts.join('') : parts.join('.');
}

function errorOf(r: Pick<BatchRow, 'isrc' | 'month' | 'amount'>, cells: string[]): BatchError | null {
  if (cells.length < 3) return 'columns';
  if (cells.length > 4 || NUMBER.test(cells[3] ?? 'x')) return 'old_format';
  if (!ISRC.test(r.isrc)) return 'isrc';
  if (!MONTH.test(r.month)) return 'month';
  if (!AMOUNT.test(r.amount) || !NOT_ZERO.test(r.amount)) return 'amount';
  return null;
}

/** Columns: ISRC, date, amount, comment. Empty lines and a header line are left out. */
export function parseBatch(text: string): BatchRow[] {
  const rows: BatchRow[] = [];
  text.split(/\r?\n/).forEach((raw, i) => {
    if (!raw.trim()) return;
    const cells = raw.split(raw.includes('\t') ? '\t' : ';').map((c) => c.trim());
    if (i === 0 && /isrc/i.test(cells[0] ?? '')) return;
    const row = {
      line: i + 1,
      isrc: (cells[0] ?? '').replace(/[-\s]/g, '').toUpperCase(),
      month: monthOf(cells[1] ?? ''),
      amount: amountOf(cells[2] ?? ''),
      comment: cells[3] ?? '',
    };
    rows.push({ ...row, error: errorOf(row, cells) });
  });
  return rows;
}
