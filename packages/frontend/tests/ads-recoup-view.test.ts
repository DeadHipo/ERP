import { describe, expect, it } from 'vitest';
import { defaultPicks, isNonZero, percentText, pickedBody, pickedState, ruleCandidates, termState } from '../src/pages/ads/recoup-view';

// The pure helpers of the advertising screens (D-342, R5): text and selection only, no money arithmetic.

describe('percentText and isNonZero', () => {
  it('trims the zeros of the decimals only', () => {
    expect(percentText('100.00')).toBe('100');
    expect(percentText('12.50')).toBe('12.5');
    expect(percentText('0')).toBe('0');
    expect(percentText('0.00')).toBe('0');
    expect(percentText('100')).toBe('100');
  });
  it('a decimal string is zero when it has no digit 1-9', () => {
    expect(isNonZero('0.000')).toBe(false);
    expect(isNonZero('0.01')).toBe(true);
    expect(isNonZero(null)).toBe(false);
  });
});

describe('termState', () => {
  it('cancelled wins, then a last month closes', () => {
    expect(termState({ cancelledAt: '2026-12-01T00:00:00Z', to: null })).toBe('cancelled');
    expect(termState({ cancelledAt: null, to: '2026-04' })).toBe('closed');
    expect(termState({ cancelledAt: null, to: null })).toBe('open');
  });
});

describe('ruleCandidates: a split row of the pseudonym, not MC, with a share above 0 as signed, in any version', () => {
  const share = (artistId: string, percent: string, isMc = false, signed?: string) => ({
    artistId,
    percent,
    isMc,
    documentId: null,
    pseudonym: artistId,
    ownerId: null,
    ...(signed ? { buyout: { dealId: 'd', itemId: 'i', buyoutDate: '2026-01-01', startDate: '2026-01-01', boughtPoints: null, signedPercent: signed, state: 'active' as const } } : {}),
  });
  const split = (isrc: string, shares: ReturnType<typeof share>[]) => ({ isrc, shares });
  it('keeps the tracks of the rule and drops MC rows, share 0 and other pseudonyms', () => {
    const detail = {
      splits: [
        split('QZTST2600003', [share('a', '25'), share('b', '25')]),
        split('QZTST2600001', [share('a', '0')]),
        split('QZTST2600001', [share('a', '40')]), // a later version with a share: the ISRC counts
        split('QZTST2600002', [share('a', '50', true)]), // MC
        split('QZTST2600004', [share('b', '50')]),
        split('QZTST2600005', [share('a', '0', false, '30')]), // sold whole: the signed share counts
      ],
    } as unknown as Parameters<typeof ruleCandidates>[0];
    expect(ruleCandidates(detail, 'a')).toEqual(['QZTST2600001', 'QZTST2600003', 'QZTST2600005']);
  });
});

describe('the picks of a preview', () => {
  const items = [
    { action: 'set' as const, artistId: 'a', isrc: 'QZTST2600001', recoveryPercent: '0', from: '2026-01' },
    { action: 'set' as const, artistId: 'a', isrc: 'QZTST2600002', recoveryPercent: '0', from: '2026-01' },
    { action: 'set' as const, artistId: 'a', isrc: 'QZTST2600003', recoveryPercent: '0', from: '2026-01' },
  ];
  it('an overlap and an error are unchecked by default', () => {
    expect(defaultPicks(['new', 'overlap', 'error', 'replaces', 'unchanged'])).toEqual([true, false, false, true, true]);
  });
  it('the body is the picked items with the classes the operator saw, in order', () => {
    expect(pickedBody(items, ['new', 'overlap', 'replaces'], [true, false, true])).toEqual({
      items: [items[0], items[2]],
      expected: ['new', 'replaces'],
    });
  });
  it('nothing to save without a writing row; blocked with an overlap or an error picked', () => {
    expect(pickedState(['new', 'overlap'], [true, false])).toBe('ok');
    expect(pickedState(['new', 'overlap'], [true, true])).toBe('blocked');
    expect(pickedState(['unchanged'], [true])).toBe('nothing');
    expect(pickedState(['new'], [false])).toBe('nothing');
  });
});
