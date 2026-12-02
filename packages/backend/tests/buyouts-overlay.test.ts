import { describe, expect, it } from 'vitest';
import {
  actingPositions,
  baseSplitId,
  boundOf,
  cutVersion,
  documentConfirms,
  type DocumentInfo,
  isSyntheticSplitId,
  overlaySplits,
  type OverlayPosition,
} from '../src/facade/buyouts-overlay';
import type { ActiveBuyoutItem } from '../src/modules/buyouts';
import type { ShareRow, SplitRow } from '../src/modules/splits';

// D-321: the buyout registry laid over the versions of the splits (pure). Synthetic ids and ISRCs only.

const I1 = 'QZTST2600001';
const I2 = 'QZTST2600002';

const split = (id: string, isrc: string, validFrom: string, validTo: string | null, documentId: string | null = 'doc'): SplitRow => ({
  id,
  isrc,
  validFrom,
  validTo,
  documentId,
  origin: 'manual',
  note: null,
  createdAt: '2026-01-01T00:00:00.000Z',
});
const share = (splitId: string, artistId: string, percent: string, o: { documentId?: string | null; isMc?: boolean } = {}): ShareRow => ({
  splitId,
  artistId,
  percent,
  documentId: o.documentId ?? null,
  isMc: o.isMc ?? false,
});
const pos = (isrc: string, seller: string, startDate: string, boughtPoints: string | null = null, sellerIds: string[] = [seller]): OverlayPosition => ({
  itemId: `i-${seller}-${startDate}-${boughtPoints ?? 'all'}`,
  dealId: 'deal',
  isrc,
  seller,
  sellerIds: new Set(sellerIds),
  boughtPoints,
  from: boundOf(startDate),
});
const flat = (x: { split: SplitRow; shares: ShareRow[] }[]) =>
  x.map((p) => [p.split.id, p.split.validFrom, p.split.validTo, p.shares.map((s) => [s.artistId, s.percent])]);

describe('the overlay of one version (pure)', () => {
  it('case 1: the whole share from March: the version is cut, the seller row stays with 0 from March, B and the document unchanged', () => {
    const s = split('s1', I1, '2025-01-01', null);
    const sh = [share('s1', 'A', '25'), share('s1', 'B', '25', { documentId: 'rowdoc' })];
    const out = cutVersion(s, sh, [pos(I1, 'A', '2026-03-01')]);
    expect(flat(out)).toEqual([
      ['s1', '2025-01-01', '2026-03-01', [['A', '25'], ['B', '25']]],
      ['s1~2026-03', '2026-03-01', null, [['A', '0'], ['B', '25']]],
    ]);
    expect(out[1]?.split.documentId).toBe('doc');
    expect(out[1]?.shares[1]).toMatchObject({ splitId: 's1~2026-03', documentId: 'rowdoc' });
    // the input is not changed
    expect(sh.map((x) => [x.splitId, x.percent])).toEqual([['s1', '25'], ['s1', '25']]);
  });

  it('case 2: from the start (1970-01-01): no cut, the seller is 0 in the whole version', () => {
    expect(flat(cutVersion(split('s1', I1, '2025-01-01', '2026-01-01'), [share('s1', 'A', '25')], [pos(I1, 'A', '1970-01-01')]))).toEqual([
      ['s1', '2025-01-01', '2026-01-01', [['A', '0']]],
    ]);
  });

  it('case 3: a part: 25 − 12 = 13; a later version 30 − 12 = 18; a version without the seller unchanged', () => {
    const p = [pos(I1, 'A', '2025-01-01', '12')];
    expect(flat(cutVersion(split('s1', I1, '2025-01-01', '2026-01-01'), [share('s1', 'A', '25')], p))).toEqual([['s1', '2025-01-01', '2026-01-01', [['A', '13']]]]);
    expect(flat(cutVersion(split('s2', I1, '2026-01-01', null), [share('s2', 'A', '30'), share('s2', 'B', '10')], p))).toEqual([
      ['s2', '2026-01-01', null, [['A', '18'], ['B', '10']]],
    ]);
    const without = [share('s3', 'B', '40')];
    const out = cutVersion(split('s3', I1, '2026-01-01', null), without, p);
    expect(flat(out)).toEqual([['s3', '2026-01-01', null, [['B', '40']]]]);
    expect(out[0]?.shares[0]).toBe(without[0]);
  });

  it('a part never below 0; two tranches add up; a whole share wins over a part', () => {
    const v = split('s1', I1, '2025-01-01', null);
    expect(flat(cutVersion(v, [share('s1', 'A', '10')], [pos(I1, 'A', '2025-01-01', '12')]))[0]?.[3]).toEqual([['A', '0']]);
    expect(flat(cutVersion(v, [share('s1', 'A', '25')], [pos(I1, 'A', '2025-01-01', '5'), pos(I1, 'A', '2025-06-01', '7.5')]))).toEqual([
      ['s1', '2025-01-01', '2025-06-01', [['A', '20']]],
      ['s1~2025-06', '2025-06-01', null, [['A', '12.5']]],
    ]);
    expect(flat(cutVersion(v, [share('s1', 'A', '25')], [pos(I1, 'A', '2025-01-01', '5'), pos(I1, 'A', '2025-01-01')]))[0]?.[3]).toEqual([['A', '0']]);
  });

  it('case 4: a version from before the bound and going on is cut; a later bound is not applied to an earlier version; a bound outside (a, b) does not cut', () => {
    const out = cutVersion(split('s1', I1, '2025-01-01', '2026-06-01'), [share('s1', 'A', '25')], [pos(I1, 'A', '2026-03-15'), pos(I1, 'A', '2027-01-01', '1')]);
    expect(flat(out)).toEqual([
      ['s1', '2025-01-01', '2026-03-01', [['A', '25']]],
      ['s1~2026-03', '2026-03-01', '2026-06-01', [['A', '0']]],
    ]);
    expect(isSyntheticSplitId('s1~2026-03')).toBe(true);
    expect(baseSplitId('s1~2026-03')).toBe('s1');
    expect(isSyntheticSplitId('zero:abc')).toBe(false);
    // a bound on the start of the version: no cut, the item acts on the whole version
    expect(flat(cutVersion(split('s2', I1, '2026-03-01', null), [share('s2', 'A', '25')], [pos(I1, 'A', '2026-03-20')]))).toEqual([
      ['s2', '2026-03-01', null, [['A', '0']]],
    ]);
  });

  it('case 5: the MC row and the other rows keep their share and mark', () => {
    const out = cutVersion(split('s1', I1, '2025-01-01', null), [share('s1', 'A', '25'), share('s1', 'MC', '10', { isMc: true }), share('s1', 'B', '25')], [pos(I1, 'A', '1970-01-01')]);
    expect(out[0]?.shares.map((s) => [s.artistId, s.percent, s.isMc])).toEqual([
      ['A', '0', false],
      ['MC', '10', true],
      ['B', '25', false],
    ]);
  });

  it('case 6: a row under a merged id of the seller is bought too; a part is taken off the rows in the order of their ids', () => {
    const v = split('s1', I1, '2025-01-01', null);
    expect(flat(cutVersion(v, [share('s1', 'old', '25'), share('s1', 'B', '25')], [pos(I1, 'A', '1970-01-01', null, ['A', 'old'])]))[0]?.[3]).toEqual([
      ['old', '0'],
      ['B', '25'],
    ]);
    expect(flat(cutVersion(v, [share('s1', 'z-old', '10'), share('s1', 'A', '10')], [pos(I1, 'A', '1970-01-01', '15', ['A', 'z-old'])]))[0]?.[3]).toEqual([
      ['z-old', '5'],
      ['A', '0'],
    ]);
  });

  it('an item of another ISRC does nothing; overlaySplits keeps the untouched versions as they are', () => {
    const splits = [split('s1', I1, '2025-01-01', null), split('s2', I2, '2025-01-01', null)];
    const shares = [share('s1', 'A', '25'), share('s2', 'A', '25')];
    const out = overlaySplits(splits, shares, [pos(I1, 'A', '2026-03-01')]);
    expect(out.splits.map((s) => s.id)).toEqual(['s1', 's1~2026-03', 's2']);
    expect(out.shares.map((s) => [s.splitId, s.percent])).toEqual([
      ['s1', '25'],
      ['s1~2026-03', '0'],
      ['s2', '25'],
    ]);
    expect(out.splits[2]).toBe(splits[1]);
    expect(overlaySplits(splits, shares, [])).toEqual({ splits, shares });
  });
});

describe('which items act (pure)', () => {
  const item = (o: Partial<ActiveBuyoutItem>): ActiveBuyoutItem => ({
    itemId: 'i',
    dealId: 'd',
    isrc: I1,
    artistId: 'old',
    boughtPoints: null,
    buyoutDate: '2026-04-20',
    startDate: '2026-03-15',
    ownerId: 'o',
    labelId: null,
    documentId: null,
    ...o,
  });

  it('case 8: no document acts; a document acts by the rule of a split document in the money (approved, not an assumption)', () => {
    const infos: Record<string, DocumentInfo> = {
      ok: { status: 'approved', kind: 'buyout' },
      wait: { status: 'not_approved', kind: 'buyout' },
      nofile: { status: 'not_attached', kind: 'buyout' },
      assumed: { status: 'approved', kind: 'assumption' },
    };
    const acting = actingPositions(
      ['ok', 'wait', 'nofile', 'assumed', 'gone'].map((d) => item({ itemId: d, documentId: d })).concat(item({ itemId: 'none' })),
      (id) => infos[id],
      new Map(),
    );
    expect(acting.map((p) => p.itemId)).toEqual(['ok', 'none']);
    expect([documentConfirms(undefined), documentConfirms(infos.ok), documentConfirms(infos.assumed)]).toEqual([false, true, false]);
  });

  it('case 6/7: the seller is resolved through the index with every id merged into it; the bound is the month of the start date', () => {
    const index = new Map([
      ['old', { id: 'A' }],
      ['A', { id: 'A' }],
      ['older', { id: 'A' }],
      ['B', { id: 'B' }],
    ]);
    const [p] = actingPositions([item({})], () => undefined, index);
    expect(p?.seller).toBe('A');
    expect([...(p?.sellerIds ?? [])].sort()).toEqual(['A', 'old', 'older']);
    expect(p?.from).toBe('2026-03-01');
  });
});

describe('the wrap of the splits repository (D-321): one registry read per snapshot, only the versions asked for', () => {
  it('a one-id read asks for that version only, never for every version of the bought ISRCs; the piece reads with its shares', async () => {
    const { buyoutsWrap } = await import('../src/facade/buyouts-overlay');
    const calls: string[] = [];
    const rows = [split('s1', I1, '2025-01-01', null), split('s2', I2, '2025-01-01', null)];
    const shares = [share('s1', 'A', '25'), share('s1', 'B', '25'), share('s2', 'A', '25')];
    const base = {
      getSplit: async (id: string) => (calls.push(`getSplit ${id}`), rows.find((r) => r.id === id)),
      splitsOfIsrc: async (isrc: string) => (calls.push(`splitsOfIsrc ${isrc}`), rows.filter((r) => r.isrc === isrc)),
      allSplits: async (isrcs?: string[]) => (calls.push(`allSplits ${isrcs?.join(',') ?? '*'}`), rows.filter((r) => !isrcs || isrcs.includes(r.isrc))),
      sharesOf: async (ids: string[]) => (calls.push(`sharesOf ${ids.join(',')}`), shares.filter((s) => ids.includes(s.splitId))),
      allShares: async () => (calls.push('allShares'), shares),
      splitIdsOfArtist: async (a: string) => (calls.push(`ids ${a}`), shares.filter((s) => s.artistId === a).map((s) => s.splitId)),
    };
    let reads = 0;
    const key = {};
    const db = { readSnapshotKey: () => key } as never;
    const items: ActiveBuyoutItem[] = [I1, I2].map((isrc, n) => ({
      itemId: `i${n}`, dealId: 'd', isrc, artistId: 'A', boughtPoints: null, buyoutDate: '2026-03-01', startDate: '2026-03-01', ownerId: 'o', labelId: null, documentId: null,
    }));
    const wrapped = buyoutsWrap(db, {
      buyouts: { activeItems: async () => (reads++, items) } as never,
      owners: { documentInfo: async () => new Map(), artistIndex: async () => new Map() } as never,
    })(base as never);
    const piece = await wrapped.getSplit('s1~2026-03');
    expect([piece?.validFrom, piece?.validTo]).toEqual(['2026-03-01', null]);
    expect((await wrapped.sharesOf(['s1~2026-03'])).map((s) => [s.splitId, s.artistId, s.percent])).toEqual([
      ['s1~2026-03', 'A', '0'],
      ['s1~2026-03', 'B', '25'],
    ]);
    expect(reads).toBe(1);
    expect(calls).toEqual(['getSplit s1', 'sharesOf s1']);
    // the whole index: every version of the bought ISRCs once, the shares from allShares
    calls.length = 0;
    expect((await wrapped.allSplits()).map((r) => r.id)).toEqual(['s1', 's1~2026-03', 's2', 's2~2026-03']);
    expect((await wrapped.allShares()).filter((s) => s.percent === '0').map((s) => s.splitId).sort()).toEqual(['s1~2026-03', 's2~2026-03']);
    expect(calls).toEqual(['allSplits *', 'allShares']);
    expect(reads).toBe(1);
  });
});
