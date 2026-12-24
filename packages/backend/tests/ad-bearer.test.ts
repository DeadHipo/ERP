import { describe, expect, it } from 'vitest';
import { Decimal } from '../src/shared/money';
import { adBearerPieces, sublabelTermIndex, type SublabelTermAt } from '../src/facade/ad-bearer';
import { allocateAd, recoupTermIndex, type AdContext, type AdResult } from '../src/facade/ads';
import type { AdExpense, RecoupTerm } from '../src/modules/ads';
import type { SplitAtDate } from '../src/modules/splits';

// D-341 (SPEC §2.2): who bears the unrecovered part of an expense in the reports. Pure; synthetic ids only.

const I1 = 'QZTST2600001';
const PAYER = 'label-0to8';
const D = (v: string) => new Decimal(v);

function term(over: Partial<RecoupTerm> & Pick<RecoupTerm, 'id' | 'artistId'>): RecoupTerm {
  return {
    isrc: I1,
    recoveryPercent: '0',
    from: '2026-01',
    to: null,
    validFrom: '2026-01-01',
    validTo: null,
    bearerSublabelId: null,
    comment: '',
    createdAt: '2026-01-01T00:00:00Z',
    createdBy: 'tester',
    closedAt: null,
    closedBy: null,
    cancelledAt: null,
    cancelledBy: null,
    cancelReason: null,
    ...over,
  };
}

const ad = (amount: string, month = '2026-03'): AdExpense => ({
  id: 'ad1',
  isrc: I1,
  month,
  amount,
  labelId: PAYER,
  bookId: PAYER,
  comment: '',
  createdAt: '2026-03-01T00:00:00Z',
  active: true,
  deactivatedReason: null,
});

/** A world: one split on I1 of the rows given, the rules, the buyout items. */
function world(rows: [string, string][], terms: RecoupTerm[] = [], bought: { artistId: string; points: string | null }[] = []): AdContext {
  const split: SplitAtDate = {
    splitId: 's1',
    documentId: null,
    ourShare: D('0'),
    shares: rows.map(([artistId, percent]) => ({ artistId, percent: D(percent), documentId: null, isMc: false })),
  };
  const index = new Map(rows.map(([id]) => [id, { id, ownerId: `o-${id}`, pseudonym: id }]));
  return {
    splitAt: () => split,
    labelOf: () => ({ id: PAYER, name: '0to8' }),
    labelName: (id) => (id === PAYER ? '0to8' : undefined),
    artistIndex: index as AdContext['artistIndex'],
    labelOwners: new Set(),
    labelStringOf: () => 'Test Label',
    bookOf: () => PAYER,
    buyoutsAt: () => bought.map((b, i) => ({ itemId: `i${i}`, dealId: 'd1', artistId: b.artistId, boughtPoints: b.points === null ? null : D(b.points) })),
    termAt: recoupTermIndex(terms),
  };
}

const noSublabel: SublabelTermAt = () => undefined;
const sumOf = (xs: { amount: Decimal }[]) => xs.reduce((s, x) => s.add(x.amount), D('0'));
const view = (r: AdResult, terms: RecoupTerm[], at: SublabelTermAt) =>
  adBearerPieces(r, PAYER, (id) => terms.find((t) => t.id === id), at).map((p) => [p.cause, p.artistId, p.bearer.kind, p.bearer.id, p.amount.toFixed()]);

describe('ad-bearer (D-341)', () => {
  it('the order of bearers: the rule\'s sublabel, else the sublabel of the ISRC, else the payer', () => {
    const terms = [term({ id: 't1', artistId: 'A', bearerSublabelId: 'sub-R' }), term({ id: 't2', artistId: 'B' })];
    const r = allocateAd(ad('200'), world([['A', '25'], ['B', '25']], terms));
    const isrcSub: SublabelTermAt = () => ({ sublabelId: 'sub-I', percent: D('50') });
    expect(view(r, terms, isrcSub)).toEqual([
      ['term', 'A', 'sublabel', 'sub-R', '100'],
      ['term', 'B', 'sublabel', 'sub-I', '100'],
    ]);
    expect(view(r, terms, noSublabel)).toEqual([
      ['term', 'A', 'sublabel', 'sub-R', '100'],
      ['term', 'B', 'label', PAYER, '100'],
    ]);
  });

  it('a rule and a partial buyout: two pieces, the bought one always on the payer', () => {
    const terms = [term({ id: 't1', artistId: 'A', recoveryPercent: '50', bearerSublabelId: 'sub-R' })];
    // A 30 signed, 10 bought: part 60 of 100; bought 20; charged 40, recovered 20 → the rule's piece 20
    const r = allocateAd(ad('100'), world([['A', '30'], ['B', '20']], terms, [{ artistId: 'A', points: '10' }]));
    const isrcSub: SublabelTermAt = () => ({ sublabelId: 'sub-I', percent: D('50') });
    expect(view(r, terms, isrcSub)).toEqual([
      ['bought', 'A', 'label', PAYER, '20'],
      ['term', 'A', 'sublabel', 'sub-R', '20'],
    ]);
    expect(sumOf(adBearerPieces(r, PAYER, (id) => terms.find((t) => t.id === id), isrcSub)).toFixed()).toBe(r.unrecovered.toFixed());
  });

  it('a whole buyout: the whole part is a bought piece on the payer, never the sublabel of the ISRC', () => {
    const r = allocateAd(ad('100'), world([['A', '30'], ['B', '20']], [], [{ artistId: 'A', points: null }]));
    expect(view(r, [], () => ({ sublabelId: 'sub-I', percent: D('50') }))).toEqual([['bought', 'A', 'label', PAYER, '60']]);
  });

  it('no split / no artist: one piece by the order without a rule', () => {
    const empty = { ...world([]), splitAt: () => undefined };
    const r = allocateAd(ad('70'), empty);
    expect(r.status).toBe('no_split');
    expect(view(r, [], () => ({ sublabelId: 'sub-I', percent: D('50') }))).toEqual([['no_split', null, 'sublabel', 'sub-I', '70']]);
    const r2 = allocateAd(ad('70'), world([]));
    expect(r2.status).toBe('no_artist');
    expect(view(r2, [], noSublabel)).toEqual([['no_artist', null, 'label', PAYER, '70']]);
  });

  it('nothing unrecovered: no pieces (zero pieces are left out)', () => {
    const r = allocateAd(ad('100'), world([['A', '25'], ['B', '25']]));
    expect(adBearerPieces(r, PAYER, () => undefined, noSublabel)).toEqual([]);
  });

  it('Σ pieces = unrecovered exactly at 12 decimals over random worlds', () => {
    let seed = 7;
    const rnd = () => ((seed = (seed * 48271) % 2147483647) / 2147483647);
    for (let n = 0; n < 200; n += 1) {
      const rows: [string, string][] = ['A', 'B', 'C'].slice(0, 1 + Math.floor(rnd() * 3)).map((id) => [id, (1 + Math.floor(rnd() * 3300)) / 100 + '']);
      const terms = rows.filter(() => rnd() < 0.6).map(([id], i) => term({ id: `t${i}`, artistId: id, recoveryPercent: String(Math.floor(rnd() * 101)), bearerSublabelId: rnd() < 0.5 ? 'sub-R' : null }));
      const bought = rows.filter(() => rnd() < 0.3).map(([id]) => ({ artistId: id, points: rnd() < 0.5 ? null : '1' }));
      const amount = (rnd() * 10000).toFixed(12);
      if (new Decimal(amount).isZero()) continue;
      const r = allocateAd(ad(amount), world(rows, terms, bought));
      const pieces = adBearerPieces(r, PAYER, (id) => terms.find((t) => t.id === id), rnd() < 0.5 ? noSublabel : () => ({ sublabelId: 'sub-I', percent: D('50') }));
      expect(sumOf(pieces).eq(r.unrecovered)).toBe(true);
      for (const p of pieces) expect(p.amount.isZero()).toBe(false);
    }
  });

  it('the sublabel of the ISRC by the term of the month', () => {
    const at = sublabelTermIndex(
      [
        { isrc: I1, sublabelId: 'sub-X', percent: '50', validFrom: '2026-01-01', validTo: '2026-04-01' },
        { isrc: I1, sublabelId: 'sub-Y', percent: '40', validFrom: '2026-04-01', validTo: null },
      ],
      D,
    );
    expect([at(I1, '2025-12')?.sublabelId, at(I1, '2026-03')?.sublabelId, at(I1, '2026-04')?.sublabelId, at('QZTST2600009', '2026-04')]).toEqual([
      undefined,
      'sub-X',
      'sub-Y',
      undefined,
    ]);
  });
});
