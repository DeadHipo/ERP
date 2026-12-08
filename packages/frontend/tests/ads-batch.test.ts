import { describe, expect, it } from 'vitest';
import { amountOf, monthOf, parseBatch } from '../src/pages/ads/parse-batch';

describe('parseBatch: the pasted list of advertising expenses (D-340: ISRC; month; amount; [comment])', () => {
  it('reads semicolons and tabs, a decimal comma, a comment, and leaves out a header and empty lines', () => {
    const rows = parseBatch('ISRC;Месяц;Сумма\nqztst2600001;2026-07;12,50\n\nQZ-TST-26-00002\t2026-08\t1 040.00\tпромо');
    expect(rows).toEqual([
      { line: 2, isrc: 'QZTST2600001', month: '2026-07', amount: '12.50', comment: '', error: null },
      { line: 4, isrc: 'QZTST2600002', month: '2026-08', amount: '1040.00', comment: 'промо', error: null },
    ]);
  });

  it('names the first wrong column of a line; the old percent / link columns are an error, never read', () => {
    const errors = (t: string) => parseBatch(t).map((r) => r.error);
    expect(errors('QZTST2600001;2026-07')).toEqual(['columns']);
    expect(errors('QZTST2600001;2026-07;1;50')).toEqual(['old_format']);
    expect(errors('QZTST2600001;2026-07;1;100;https://post;промо')).toEqual(['old_format']);
    expect(errors('nope;2026-07;1')).toEqual(['isrc']);
    expect(errors('QZTST2600001;2026-13;1')).toEqual(['month']);
    expect(errors('QZTST2600001;2026-07;0')).toEqual(['amount']);
    expect(errors('QZTST2600001;2026-07;1.1234567890123')).toEqual(['amount']);
    expect(errors('QZTST2600001;2026-07;1.123456789012')).toEqual([null]);
  });

  it('D-343: a date as YYYY-MM, YYYY-MM-DD or DD.MM.YYYY is its month; anything else is the month error', () => {
    expect(monthOf('2026-07')).toBe('2026-07');
    expect(monthOf('2026-07-31')).toBe('2026-07');
    expect(monthOf('15.07.2026')).toBe('2026-07');
    const rows = parseBatch('QZTST2600001;15.07.2026;1\nQZTST2600001;2026-07-01;1\nQZTST2600001;07/2026;1\nQZTST2600001;15.13.2026;1');
    expect(rows.map((r) => [r.month, r.error])).toEqual([
      ['2026-07', null],
      ['2026-07', null],
      ['07/2026', 'month'],
      ['2026-13', 'month'],
    ]);
  });

  it('D-343: an amount drops $ and spaces; with a comma and a point the last is decimal; up to 12 decimals, never rounded', () => {
    expect(amountOf('$1 040,50')).toBe('1040.50');
    expect(amountOf('1,040.50')).toBe('1040.50');
    expect(amountOf('1.040,50')).toBe('1040.50');
    expect(amountOf('1\u00a0040.5')).toBe('1040.5');
    expect(amountOf('1,040,500')).toBe('1040500');
    expect(amountOf('12,5')).toBe('12.5');
    expect(amountOf('$ 7')).toBe('7');
    const errors = (t: string) => parseBatch(t).map((r) => [r.amount, r.error]);
    expect(errors('QZTST2600001;2026-07;$1 040,123456789012')).toEqual([['1040.123456789012', null]]);
    expect(errors('QZTST2600001;2026-07;1 040,1234567890123')).toEqual([['1040.1234567890123', 'amount']]);
    expect(errors('QZTST2600001;2026-07;1,2,3.4,5')[0]?.[1]).toBe('amount');
    expect(errors('QZTST2600001;2026-07;abc')).toEqual([['abc', 'amount']]);
  });
});
