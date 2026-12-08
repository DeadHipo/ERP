import { describe, expect, it } from 'vitest';
import { parseBatch } from '../src/pages/ads/parse-batch';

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
});
