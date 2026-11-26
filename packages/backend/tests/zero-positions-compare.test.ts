import { describe, expect, it } from 'vitest';
import { REFERENCE_HEADER, comparePositions, labelTotals, positionOfParts } from '../scripts/zero-sandbox/real/positions-compare';

/** The two files of the acceptance of the positions, built by hand: synthetic ids, synthetic amounts. */
const MODULE_HEADER = REFERENCE_HEADER.filter((h) => h !== 'reference id' && h !== 'reference label');
const line = (cells: (string | number)[]) => cells.join(';');
interface Row { participant: string; label: string; referenceId: string; earned: string; paid: string; position: string; allowed: 0 | 1; reason: string; cents: number; operations?: number }
const parts = (r: Row) => [r.earned, '0', '0', r.paid, '0', '0', '0', '0', r.position, '0', r.allowed, r.reason, r.cents, r.operations ?? 0, 0, '0'];
const moduleCsv = (rows: Row[], ids: 'module' | 'reference' = 'module') => [line(MODULE_HEADER), ...rows.map((r) => line([ids === 'module' ? r.participant : r.referenceId, r.label, ...parts(r)]))].join('\n') + '\n';
const referenceCsv = (rows: Row[]) => [line(REFERENCE_HEADER), ...rows.map((r) => line([r.participant, r.label, r.referenceId, 'erp-label', ...parts(r)]))].join('\n') + '\n';

const A: Row = { participant: 'p-1', label: 'L1', referenceId: 'nick-1', earned: '100', paid: '40', position: '60', allowed: 1, reason: '', cents: 6000, operations: 1 };
const B: Row = { participant: 'p-2', label: 'L1', referenceId: 'z:p-2', earned: '10.5', paid: '0', position: '10.5', allowed: 0, reason: 'below_threshold', cents: 1050 };

describe('the comparison of the positions of the module with the reference', () => {
  it('equal files are exact, in either id space', () => {
    const c = comparePositions(moduleCsv([A, B]), referenceCsv([A, B]), 'module');
    expect(c).toMatchObject({ passes: true, exact: true, toTheCent: true, keys: 2, moneyValues: 22, moneyDiffering: 0, onModuleOnly: 0, onReferenceOnly: 0 });
    expect(comparePositions(moduleCsv([A, B], 'reference'), referenceCsv([A, B]), 'reference')).toMatchObject({ passes: true, exact: true });
  });

  it('a difference below half a cent passes to the cent, and fails in the ids of the reference', () => {
    const moved = { ...A, position: '60.000000000406' };
    const c = comparePositions(moduleCsv([moved, B]), referenceCsv([A, B]), 'module');
    expect(c).toMatchObject({ passes: true, exact: false, toTheCent: true, moneyDiffering: 1, aCentOrMore: 0, largest: '0.000000000406' });
    expect(comparePositions(moduleCsv([moved, B], 'reference'), referenceCsv([A, B]), 'reference').passes).toBe(false);
  });

  it('a cent, a gate, a count and a key on one side only are differences', () => {
    expect(comparePositions(moduleCsv([{ ...A, paid: '40.01', position: '59.99' }, B]), referenceCsv([A, B]), 'module')).toMatchObject({ passes: false, aCentOrMore: 2, keysWithADifference: 1 });
    expect(comparePositions(moduleCsv([{ ...A, allowed: 0, reason: 'hold' }, B]), referenceCsv([A, B]), 'module')).toMatchObject({ passes: false, aCentOrMore: 0, gateDifferences: 2 });
    expect(comparePositions(moduleCsv([{ ...A, operations: 2 }, B]), referenceCsv([A, B]), 'module')).toMatchObject({ passes: false, wholeDifferences: 1 });
    expect(comparePositions(moduleCsv([A]), referenceCsv([A, B]), 'module')).toMatchObject({ passes: false, onReferenceOnly: 1, onModuleOnly: 0 });
    expect(comparePositions(moduleCsv([A, B]), referenceCsv([A]), 'module')).toMatchObject({ passes: false, onModuleOnly: 1 });
  });

  it('the same pseudonym under another label is another key', () => {
    const c = comparePositions(moduleCsv([{ ...A, label: 'L2' }]), referenceCsv([A]), 'module');
    expect(c).toMatchObject({ passes: false, keys: 2, onModuleOnly: 1, onReferenceOnly: 1 });
    expect(Object.keys(c.perLabel).sort()).toEqual(['L1', 'L2']);
  });

  it('a pseudonym that stands twice in a file stops the comparison', () => {
    expect(() => comparePositions(moduleCsv([A, A]), referenceCsv([A]), 'module')).toThrow(/twice/);
  });
});

describe('the totals of a label and the invariant of the position', () => {
  it('the position is the sum of the parts, with their signs', () => {
    expect(positionOfParts({ earned: 100n, recouped: 10n, adsCharged: 5n, paid: 40n, returns: 3n, credits: 2n, adjustments: -1n, writtenOff: 4n })).toBe(45n);
  });

  it('sums every part per label and counts the rows that break the invariant', () => {
    const [l1, l2] = labelTotals(referenceCsv([A, B, { ...A, participant: 'p-3', referenceId: 'nick-3', label: 'L2', position: '61' }]), 'test');
    expect(l1).toMatchObject({ label: 'L1', rows: 2, rowsWhosePositionIsNotItsParts: 0, positionIsTheSumOfTheParts: true, allowed: 1, allowedCents: 6000 });
    expect(l1?.sums.earned).toBe(110_500_000_000_000n);
    expect(l1?.sums.position).toBe(70_500_000_000_000n);
    expect(l2).toMatchObject({ label: 'L2', rows: 1, rowsWhosePositionIsNotItsParts: 1, positionIsTheSumOfTheParts: false });
  });
});
