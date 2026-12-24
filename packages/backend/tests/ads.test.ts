import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { Decimal } from '../src/shared/money';
import type { AdExpense, RecoupTerm, RecoupTermAction } from '../src/modules/ads';
import type { SplitAtDate } from '../src/modules/splits';
import type { LabelOfRecord } from '../src/modules/labels';
import { adPositionsByOwner, adsOutsideBook, allocateAd, recoupTermIndex, type AdContext } from '../src/facade/ads';
import { legacyAllocateAd } from './helpers/ads-legacy';
import { approvedAppendix, confirmedOwner, newFacade, writeBelieve, type TestFacade } from './helpers/fixtures';
import { testStack } from './helpers/test-sources';

// Advertising expenses (D-155, D-156, D-340): an expense is a fact, a no-recoup rule the exception. Synthetic data only.

const I1 = 'QZTST2600001';
const I2 = 'QZTST2600002';
const UPC = '1234567890123';
const D = (v: string) => new Decimal(v);

const ad = (over: Partial<AdExpense> = {}): AdExpense => ({
  id: 'ad1',
  isrc: I1,
  month: '2026-07',
  amount: '100',
  labelId: 'L-own',
  bookId: 'B-own',
  comment: '',
  createdAt: '2026-11-03T00:00:00.000Z',
  active: true,
  deactivatedReason: null,
  ...over,
});

/** A live rule: `to` inclusive (YYYY-MM) or open. */
const term = (artistId: string, percent: string, from = '2020-01', to: string | null = null, over: Partial<RecoupTerm> = {}): RecoupTerm => {
  const next = (m: string) => {
    const [y, mo] = m.split('-').map(Number) as [number, number];
    return mo === 12 ? `${y + 1}-01-01` : `${y}-${String(mo + 1).padStart(2, '0')}-01`;
  };
  return {
    id: `t-${artistId}-${from}`,
    artistId,
    isrc: I1,
    recoveryPercent: percent,
    from,
    to,
    validFrom: `${from}-01`,
    validTo: to ? next(to) : null,
    bearerSublabelId: null,
    comment: '',
    createdAt: '',
    createdBy: 'tester',
    closedAt: null,
    closedBy: null,
    cancelledAt: null,
    cancelledBy: null,
    cancelReason: null,
    ...over,
  };
};

/** A hand-built context: artists a, b (persons), mc (MC pseudonym), brand (a label owner), sub (a label owner's pseudonym), lone (no owner). */
function world(opts: { split?: [string, string][] | null; mc?: string[]; buyouts?: [string, string | null][]; terms?: RecoupTerm[] } = {}) {
  const artists = new Map(
    [
      ['a', 'Artist A', 'oa'],
      ['b', 'Artist B', 'ob'],
      ['mc', 'MC Test', 'omc'],
      ['brand', 'Brand', 'olabel'],
      ['sub', 'Sub Label', 'osub'],
      ['lone', 'Lone', null],
    ].map(([id, pseudonym, ownerId]) => [id as string, { id: id as string, pseudonym: pseudonym as string, ownerId: ownerId as string | null }]),
  );
  const split: SplitAtDate | undefined =
    opts.split === null
      ? undefined
      : {
          splitId: 's1',
          documentId: null,
          ourShare: D('0'),
          shares: (opts.split ?? [['a', '30'], ['b', '20']]).map(([artistId, p]) => ({
            artistId,
            percent: D(p),
            documentId: null,
            isMc: (opts.mc ?? ['mc']).includes(artistId),
          })),
        };
  const label: LabelOfRecord = { id: 'L-own', name: '0to8' };
  const ctx: AdContext = {
    splitAt: () => split,
    labelOf: () => label,
    labelName: (id) => (id === 'L-own' ? '0to8' : undefined),
    artistIndex: artists as AdContext['artistIndex'],
    labelOwners: new Set(['olabel', 'osub']),
    labelStringOf: () => 'Test Label',
    bookOf: () => 'L-own',
    buyoutsAt: () => (opts.buyouts ?? []).map(([artistId, p], i) => ({ itemId: `i${i}`, dealId: 'd1', artistId, boughtPoints: p === null ? null : D(p) })),
    ...(opts.terms ? { termAt: recoupTermIndex(opts.terms) } : {}),
  };
  return ctx;
}

const partsOf = (r: ReturnType<typeof allocateAd>) => r.parts.map((p) => [p.artistId, p.amount.toFixed(), p.recovered.toFixed()]);

describe('ads: allocation of one expense (pure, D-340)', () => {
  it('by default every part is charged in full (30/20 -> 60/40), nothing is unrecovered', () => {
    const r = allocateAd(ad(), world());
    expect(r.status).toBe('allocated');
    expect(partsOf(r)).toEqual([
      ['a', '60', '60'],
      ['b', '40', '40'],
    ]);
    expect(r.parts.map((p) => [p.termId, p.percent.toFixed(), p.bought.toFixed(), p.unrecovered.toFixed(), p.noOwner])).toEqual([
      [null, '100', '0', '0', false],
      [null, '100', '0', '0', false],
    ]);
    expect(r.unrecovered.toFixed()).toBe('0');
  });

  it("the owner's example: 200 $, A 25 / B 25 / label 50, A no-recoup 0 % -> A 0, B 100, unrecovered 100", () => {
    const r = allocateAd(ad({ amount: '200' }), world({ split: [['a', '25'], ['b', '25']], terms: [term('a', '0')] }));
    expect(partsOf(r)).toEqual([
      ['a', '100', '0'],
      ['b', '100', '100'],
    ]);
    expect([r.parts[0]?.termId, r.parts[0]?.percent.toFixed(), r.parts[0]?.unrecovered.toFixed()]).toEqual(['t-a-2020-01', '0', '100']);
    expect(r.unrecovered.toFixed()).toBe('100');
    // the part of A is not moved to B (§1 p. 7); A has no position
    expect(adPositionsByOwner([r]).get('oa')).toBeUndefined();
    expect(adPositionsByOwner([r]).get('ob')?.map((p) => p.amount.toFixed())).toEqual(['100']);
  });

  it('a rule of 50 % and of 100 %', () => {
    expect(partsOf(allocateAd(ad(), world({ terms: [term('a', '50')] })))).toEqual([
      ['a', '60', '30'],
      ['b', '40', '40'],
    ]);
    const full = allocateAd(ad(), world({ terms: [term('a', '100')] }));
    expect(partsOf(full)).toEqual(partsOf(allocateAd(ad(), world())));
    expect(full.parts[0]?.termId).toBe('t-a-2020-01');
  });

  it('a rule and a part bought: two pieces of the unrecovered part (bought 20, by the rule 20)', () => {
    // a 30 / b 20: a part 60; 10 of 30 bought -> 20 never charged; of the 40 left a rule of 50 % recovers 20
    const r = allocateAd(ad(), world({ buyouts: [['a', '10']], terms: [term('a', '50')] }));
    const a = r.parts[0];
    expect([a?.amount, a?.bought, a?.recovered, a?.unrecovered].map((x) => x?.toFixed())).toEqual(['60', '20', '20', '40']);
    expect(r.unrecovered.toFixed()).toBe('40');
    // a seller bought whole: the whole part is bought, the rule changes nothing
    const whole = allocateAd(ad(), world({ buyouts: [['a', null]], terms: [term('a', '0')] }));
    expect([whole.parts[0]?.bought.toFixed(), whole.parts[0]?.recovered.toFixed()]).toEqual(['60', '0']);
  });

  it('MC rows, label rows, rows with share 0 bear nothing (outside); a rule on them does nothing', () => {
    const r = allocateAd(
      ad(),
      world({ split: [['a', '30'], ['mc', '20'], ['brand', '50'], ['b', '0']], terms: [term('mc', '0'), term('brand', '0'), term('b', '0')] }),
    );
    expect(partsOf(r)).toEqual([['a', '100', '100']]);
    expect(r.outside.map((o) => [o.artistId, o.share.toFixed(), o.source])).toEqual([
      ['mc', '20', 'mc'],
      ['brand', '50', 'label_row'],
      ['b', '0', 'zero_share'],
    ]);
  });

  it('D-233: the mark of the row decides, never the name', () => {
    const r = allocateAd(ad(), world({ split: [['a', '30'], ['b', '20'], ['mc', '50']], mc: ['b'] }));
    expect(r.parts.map((p) => [p.artistId, p.amount.toFixed()])).toEqual([
      ['a', '37.5'],
      ['mc', '62.5'],
    ]);
  });

  it('a rule of a pseudonym outside the split (or only a participant) changes nothing', () => {
    const base = partsOf(allocateAd(ad(), world()));
    expect(partsOf(allocateAd(ad(), world({ terms: [term('x', '0')] })))).toEqual(base);
    // a rule of another ISRC changes nothing either
    expect(partsOf(allocateAd(ad(), world({ terms: [term('a', '0', '2020-01', null, { isrc: I2 })] })))).toEqual(base);
  });

  it('the bounds of a rule: from its first month, to its last month inclusive; closed, cancelled', () => {
    const july = (terms: RecoupTerm[]) => allocateAd(ad(), world({ terms })).parts[0]?.recovered.toFixed();
    expect(july([term('a', '0', '2026-08')])).toBe('60'); // starts after July
    expect(july([term('a', '0', '2026-07')])).toBe('0'); // starts in July
    expect(july([term('a', '0', '2026-01', '2026-07')])).toBe('0'); // ends in July, inclusive
    expect(july([term('a', '0', '2026-01', '2026-06')])).toBe('60'); // closed before July
    expect(july([term('a', '0', '2020-01', null, { cancelledAt: '2026-12-01T00:00:00Z', cancelledBy: 'x' })])).toBe('60');
    // replaced from August: July 0 %, August 50 %
    const terms = [term('a', '0', '2026-01', '2026-07'), term('a', '50', '2026-08')];
    expect(allocateAd(ad({ month: '2026-08' }), world({ terms })).parts[0]?.recovered.toFixed()).toBe('30');
    expect(july(terms)).toBe('0');
  });

  it('a pseudonym without an owner: the charge counts on the pseudonym (noOwner), no book position until it has one', () => {
    const r = allocateAd(ad(), world({ split: [['a', '30'], ['lone', '20']] }));
    expect(r.parts.map((p) => [p.artistId, p.recovered.toFixed(), p.noOwner])).toEqual([
      ['a', '60', false],
      ['lone', '40', true],
    ]);
    expect([...adPositionsByOwner([r]).keys()]).toEqual(['oa']);
  });

  it('no split: the whole expense is unrecovered, status no_split; only MC: no_artist', () => {
    const r = allocateAd(ad(), world({ split: null }));
    expect([r.status, r.parts, r.unrecovered.toFixed()]).toEqual(['no_split', [], '100']);
    const mc = allocateAd(ad(), world({ split: [['mc', '50']] }));
    expect([mc.status, mc.unrecovered.toFixed()]).toEqual(['no_artist', '100']);
  });

  it('exact: 12 decimals of an amount; three equal artists and a rule of 33.33 % sum back to the amount', () => {
    const r = allocateAd(
      ad({ amount: '100.000000000001' }),
      world({ split: [['a', '10'], ['b', '10'], ['sub', '0'], ['x', '10']], terms: [term('a', '33.33'), term('b', '33.33'), term('x', '33.33')] }),
    );
    expect(r.parts.reduce((s, p) => s.add(p.amount), D('0')).toFixed()).toBe('100.000000000001');
    const recovered = r.parts.reduce((s, p) => s.add(p.recovered), D('0'));
    expect(recovered.add(r.unrecovered).toFixed()).toBe('100.000000000001');
    for (const p of r.parts) expect(p.recovered.add(p.unrecovered).eq(p.amount)).toBe(true);
  });

  it('equality with the old allocateAd (SPEC §2.1): an expense with an ISRC and no rules = the old record at 100 % without a pseudonym', () => {
    const worlds: Parameters<typeof world>[0][] = [
      {},
      { split: null },
      { split: [['mc', '50']] },
      { split: [['a', '30'], ['mc', '20'], ['brand', '50'], ['b', '0']] },
      { split: [['a', '33.333333'], ['b', '33.333333'], ['lone', '33.333334']] },
      { buyouts: [['a', null]] },
      { buyouts: [['a', '10']] },
      { split: [['a', '7'], ['b', '13'], ['lone', '1']], buyouts: [['b', '3'], ['b', '4']] },
      { split: [['a', '30'], ['b', '20'], ['mc', '50']], mc: ['b'] },
    ];
    for (const amount of ['100', '0.01', '1234.567890123456', '33.33']) {
      for (const w of worlds) {
        const ctx = world(w);
        const now = allocateAd(ad({ amount }), ctx);
        const cents = Math.round(Number(amount) * 100);
        // the old record stored cents: compare on amounts it could hold
        if (!new Decimal(cents).div(100).eq(amount)) continue;
        const old = legacyAllocateAd(
          { id: 'ad1', isrc: I1, month: '2026-07', amountCents: cents, recoveryPercent: '100', scope: 'any', artistId: null, labelId: 'L-own', bearerSublabelId: null },
          ctx,
        );
        const pick = (r: { parts: { artistId: string; ownerId: string | null; weight: Decimal; amount: Decimal; recovered: Decimal }[]; unrecovered: Decimal; status: string }) =>
          JSON.stringify([r.status, r.unrecovered.toFixed(), r.parts.map((p) => [p.artistId, p.ownerId, p.weight.toFixed(), p.amount.toFixed(), p.recovered.toFixed()])]);
        expect(pick(now), JSON.stringify(w)).toBe(pick(old));
        expect(now.parts.every((p) => p.termId === null && p.percent.eq(100))).toBe(true);
        const positions = (m: ReturnType<typeof adPositionsByOwner>) =>
          JSON.stringify([...m].map(([o, l]) => [o, l.map((p) => [p.id, p.artistId, p.amount.toFixed(), p.scope, p.labelId, p.isrc, p.adMonth])]));
        expect(positions(adPositionsByOwner([now]))).toBe(positions(adPositionsByOwner([old as unknown as Parameters<typeof adPositionsByOwner>[0][number]])));
      }
    }
  });

  it('the payer is the record label (D-169); adsOutsideBook compares it with the income book', () => {
    const ctx = { ...world(), labelName: (id: string) => ({ 'L-own': '0to8', 'L-echo': 'Echo8' })[id], bookOf: () => 'L-echo' };
    const r = allocateAd(ad({ labelId: 'L-own' }), ctx);
    expect([r.ourLabelId, r.ourLabelName, r.incomeBookLabelId, r.incomeBookLabelName]).toEqual(['L-own', '0to8', 'L-echo', 'Echo8']);
    expect(adsOutsideBook([r]).map((x) => [x.adId, x.isrc, x.month, x.amount.toFixed(), x.payerLabelName, x.bookLabelName])).toEqual([
      ['ad1', I1, '2026-07', '100', '0to8', 'Echo8'],
    ]);
    expect(adsOutsideBook([allocateAd(ad(), world())])).toEqual([]);
    expect(adsOutsideBook([allocateAd(ad(), { ...world(), bookOf: () => undefined })])).toEqual([]);
  });
});

/** Owner A (artist A1) with a 50 % split on I1 and I2; July income 100 on I1 and 20 on I2. */
async function stackWorld(f: TestFacade) {
  const a = await confirmedOwner(f, 'Owner A', ['A1']);
  const a1 = a.artists[0] as { id: string };
  const o = f.modules.owners;
  for (const isrc of [I1, I2]) await o.createTrack({ title: isrc, isrc, upc: UPC });
  const appendix = await approvedAppendix(f, a.owner.id);
  for (const isrc of [I1, I2])
    await f.createSplit({ isrc, validFrom: '2020-01-01', shares: [{ artistId: a1.id, percent: '50' }], documentId: appendix.id });
  await f.ingestBelieve(
    writeBelieve('2026-07', [
      { isrc: I1, upc: UPC, net: '100' },
      { isrc: I2, upc: UPC, net: '20' },
    ]),
    f.testLabels['0to8'],
  );
  return { a, a1 };
}

/** Classifies and writes a batch of rule actions through the module (the facade's preview / apply come with D-342). */
async function terms(f: TestFacade, actions: RecoupTermAction[]) {
  const m = f.modules.ads;
  return f.db.transaction(async () => m.writeTerms(await m.classifyTerms(actions), 'tester'));
}

describe('ads: the owner balance (stack)', () => {
  it('D-155 example: income 100, split 50/50, ad 40 -> the artist gets 10; a rule of 0 % -> 50, back in time; cancelled -> 10', async () => {
    const f = await newFacade();
    const { a, a1 } = await stackWorld(f);
    expect((await f.ownerBalance(a.owner.id)).total.payable.toFixed()).toBe('60');
    await f.createAds([{ isrc: I1, month: '2026-07', amount: '40', labelId: f.testLabels['0to8'] }]);
    const b = await f.ownerBalance(a.owner.id);
    expect([b.total.payable, b.total.adsCharged, b.total.recouped].map((x) => x.toFixed())).toEqual(['20', '40', '0']);
    expect(b.ads.map((x) => [x.isrc, x.amount.toFixed(), x.role])).toEqual([[I1, '40', 'artist']]);
    const { created } = await terms(f, [{ action: 'set', artistId: a1.id, isrc: I1, recoveryPercent: '0', from: '2026-01' }]);
    expect((await f.ownerBalance(a.owner.id)).total.payable.toFixed()).toBe('60');
    await terms(f, [{ action: 'cancel', id: created[0] as string, reason: 'wrong' }]);
    expect((await f.ownerBalance(a.owner.id)).total.payable.toFixed()).toBe('20');
    // D-157: charged at once and in full, above the income too: payable goes negative (shown as 0)
    await f.createAds([{ isrc: I1, month: '2026-12', amount: '100', labelId: f.testLabels['0to8'] }]);
    const more = await f.ownerBalance(a.owner.id);
    expect([more.total.adsCharged.toFixed(), more.total.payable.toFixed(), more.total.payableShown.toFixed(), more.total.payableNegative]).toEqual([
      '140',
      '-80',
      '0',
      true,
    ]);
  });

  it('the whole amount is charged whatever the income of the ISRC; deactivation removes it', async () => {
    const f = await newFacade();
    const { a } = await stackWorld(f);
    const { created } = await f.createAds([{ isrc: I2, month: '2026-07', amount: '30', labelId: f.testLabels['0to8'] }]);
    const b = await f.ownerBalance(a.owner.id);
    expect([b.total.adsCharged.toFixed(), b.total.payable.toFixed()]).toEqual(['30', '30']);
    await f.deactivateAd(created[0]?.id as string, 'entered twice');
    expect((await f.ownerBalance(a.owner.id)).total.payable.toFixed()).toBe('60');
    expect((await f.listAds()).count).toBe(0);
    expect((await f.listAds({ includeInactive: true })).items[0]?.allocation).toBeNull();
    expect((await f.getAd(created[0]?.id as string)).allocation).toBeNull();
    await expect(f.getAd('nope')).rejects.toMatchObject({ statusCode: 404 });
  });

  it('a repeated record is a new record (no guard: a repeat is deactivated); 12 decimals are kept', async () => {
    const f = await newFacade();
    await stackWorld(f);
    const rec = { isrc: I2, month: '2026-07', amount: '10.123456789012', labelId: f.testLabels['0to8'] };
    await f.createAds([rec]);
    const again = await f.createAds([rec]);
    expect(again.created.map((x) => x.amount)).toEqual(['10.123456789012']);
    expect((await f.listAds()).count).toBe(2);
  });

  it('refuses a bad record: no ISRC, amount 0 or above 12 decimals, no label, an unknown label', async () => {
    const f = await newFacade();
    const L = f.testLabels['0to8'];
    await expect(f.createAds([{ isrc: '', month: '2026-07', amount: '1', labelId: L }])).rejects.toMatchObject({ statusCode: 400, code: 'isrc_required' });
    await expect(f.createAds([{ isrc: I1, month: '2026-07', amount: '0', labelId: L }])).rejects.toMatchObject({ statusCode: 400, code: 'amount_invalid' });
    await expect(f.createAds([{ isrc: I1, month: '2026-07', amount: '1.0000000000001', labelId: L }])).rejects.toMatchObject({ statusCode: 400 });
    await expect(f.createAds([{ isrc: I1, month: '2026-07', amount: '5', labelId: '' }])).rejects.toMatchObject({
      code: 'label_required',
      message: expect.stringMatching(/^Item 1: /),
    });
    await expect(f.createAds([{ isrc: I1, month: '2026-07', amount: '5', labelId: 'no-such-label' }])).rejects.toMatchObject({ statusCode: 404 });
    expect((await f.listAds()).count).toBe(0);
  });

  it('the payer and the comment are changed by PATCH, nothing else', async () => {
    const f = await newFacade();
    const { a } = await stackWorld(f);
    const zero = f.testLabels['0to8'];
    const echo = f.testLabels.Echo8;
    const { created } = await f.createAds([{ isrc: I1, month: '2026-07', amount: '40', labelId: zero }]);
    const id = created[0]?.id as string;
    const books = async () =>
      Object.fromEntries(Object.entries((await f.ownerBalance(a.owner.id)).byLabel).map(([k, x]) => [k, [x.adsCharged.toFixed(), x.payable.toFixed()]]));
    expect(await books()).toEqual({ '0to8': ['40', '20'] });
    const moved = await f.updateAd(id, { labelId: echo, comment: 'agency' });
    expect([moved.labelId, moved.comment, moved.amount]).toEqual([echo, 'agency', '40']);
    expect(await books()).toEqual({ '0to8': ['0', '60'], Echo8: ['40', '-40'] });
    expect((await f.getAd(id)).allocation).toMatchObject({ ourLabelId: echo, ourLabelName: 'Echo8', incomeBookLabelId: zero, incomeBookLabelName: '0to8' });
    expect((await f.signals()).adOutsideBook.map((x) => [x.adId, x.payerLabelName, x.bookLabelName])).toEqual([[id, 'Echo8', '0to8']]);
    await expect(f.updateAd(id, { labelId: 'no-such-label' })).rejects.toMatchObject({ statusCode: 404 });
    await expect(f.updateAd(id, {})).rejects.toMatchObject({ statusCode: 400 });
  });

  it('the owner charged under a label is visible under it', async () => {
    const f = await newFacade();
    await stackWorld(f);
    const zero = f.testLabels['0to8'];
    const echo = f.testLabels.Echo8;
    const I3 = 'QZTST2600003';
    const b = await confirmedOwner(f, 'Owner B', ['B1']);
    const b1 = b.artists[0] as { id: string };
    await f.modules.owners.createTrack({ title: I3, isrc: I3, upc: UPC });
    await f.createSplit({ isrc: I3, validFrom: '2020-01-01', shares: [{ artistId: b1.id, percent: '50' }], documentId: (await approvedAppendix(f, b.owner.id)).id });
    await f.ingestBelieve(writeBelieve('2026-07', [{ isrc: I3, upc: UPC, net: '30', labelName: 'Echo8' }], { account: '1055956' }), echo);
    expect((await f.ownerList({ label: zero })).map((o) => o.id)).not.toContain(b.owner.id);
    await f.createAds([{ isrc: I3, month: '2026-07', amount: '8', labelId: zero }]);
    expect((await f.ownerList({ label: zero })).map((o) => o.id)).toContain(b.owner.id);
    const under = await f.ownerBalance(b.owner.id, {}, zero);
    expect([under.total.earned.toFixed(), under.total.adsCharged.toFixed(), under.total.payable.toFixed()]).toEqual(['0', '8', '-8']);
    for (const id of [zero, echo]) expect((await f.signals({}, id)).adOutsideBook.map((x) => [x.isrc, x.payerLabelName, x.bookLabelName])).toEqual([[I3, '0to8', 'Echo8']]);
  });
});

describe('ads: the no-recoup rules of the module (stack, D-340)', () => {
  const A = 'artist-a';
  const B = 'artist-b';
  const set = (artistId: string, percent: string, from: string, to?: string): RecoupTermAction => ({
    action: 'set',
    artistId,
    isrc: I1,
    recoveryPercent: percent,
    from,
    ...(to ? { to } : {}),
  });

  it('months: «to» is inclusive (valid_to = the next month); a period ending before it starts is empty_period', async () => {
    const f = await newFacade();
    const m = f.modules.ads;
    await terms(f, [set(A, '25', '2026-03', '2026-06')]);
    const [t] = await m.listTerms({ artistId: A });
    expect([t?.from, t?.to, t?.validFrom, t?.validTo, t?.recoveryPercent]).toEqual(['2026-03', '2026-06', '2026-03-01', '2026-07-01', '25']);
    expect((await m.listTerms({ at: '2026-06' })).length).toBe(1);
    expect((await m.listTerms({ at: '2026-07' })).length).toBe(0);
    const [bad] = await m.classifyTerms([set(A, '25', '2026-06', '2026-05')]);
    expect([bad?.class, bad?.error?.code]).toEqual(['error', 'empty_period']);
    const [pct] = await m.classifyTerms([set(A, '101', '2026-06')]);
    expect([pct?.class, pct?.error?.code]).toEqual(['error', 'percent_invalid']);
  });

  it('a later rule replaces the open one from its month; unchanged; any other overlap refused (in the batch too)', async () => {
    const f = await newFacade();
    const m = f.modules.ads;
    const first = await terms(f, [set(A, '0', '2026-01')]);
    // the same period, percent and bearer: unchanged, nothing written
    expect((await m.classifyTerms([set(A, '0', '2026-01')])).map((r) => r.class)).toEqual(['unchanged']);
    // a later start closes the open one at its month
    const plan = await m.classifyTerms([set(A, '50', '2026-05')]);
    expect(plan.map((r) => [r.class, r.termId, r.newValidTo])).toEqual([['replaces', first.created[0], '2026-05-01']]);
    await f.db.transaction(async () => m.writeTerms(plan, 'tester'));
    expect((await m.listTerms({ artistId: A })).map((t) => [t.from, t.to, t.recoveryPercent])).toEqual([
      ['2026-01', '2026-04', '0'],
      ['2026-05', null, '50'],
    ]);
    // the same start, or an earlier one, overlaps
    expect((await m.classifyTerms([set(A, '10', '2026-05')])).map((r) => r.class)).toEqual(['overlap']);
    expect((await m.classifyTerms([set(A, '10', '2026-03', '2026-03')])).map((r) => r.class)).toEqual(['overlap']);
    await expect(terms(f, [set(A, '10', '2026-03', '2026-03')])).rejects.toMatchObject({ statusCode: 409, code: 'recoup_term_overlap' });
    // in the batch: two rules of a new pair overlapping each other; another pseudonym is apart
    expect((await m.classifyTerms([set(B, '0', '2026-01', '2026-06'), set(B, '0', '2026-03')])).map((r) => r.class)).toEqual(['new', 'overlap']);
    // a rule of the batch is never replaced or repeated in the same batch (the write would leave two open rules)
    expect((await m.classifyTerms([set(B, '0', '2026-01'), set(B, '20', '2026-04')])).map((r) => r.class)).toEqual(['new', 'overlap']);
    expect((await m.classifyTerms([set(B, '0', '2026-01'), set(B, '0', '2026-01')])).map((r) => [r.class, r.termId])).toEqual([
      ['new', null],
      ['overlap', null],
    ]);
    await expect(terms(f, [set(B, '0', '2026-01'), set(B, '20', '2026-04')])).rejects.toMatchObject({ code: 'recoup_term_overlap' });
    expect(await m.listTerms({ artistId: B })).toEqual([]);
  });

  it('close with a last month, never later than a bound it has; cancel never reopens what it closed', async () => {
    const f = await newFacade();
    const m = f.modules.ads;
    const { created } = await terms(f, [set(A, '0', '2026-01')]);
    const id = created[0] as string;
    expect((await m.classifyTerms([{ action: 'close', id, lastMonth: '2025-12' }]))[0]?.error?.code).toBe('empty_period');
    await terms(f, [{ action: 'close', id, lastMonth: '2026-06' }]);
    expect((await m.getTerm(id)).to).toBe('2026-06');
    expect((await m.classifyTerms([{ action: 'close', id, lastMonth: '2026-08' }]))[0]?.error?.code).toBe('term_already_closed');
    await terms(f, [{ action: 'close', id, lastMonth: '2026-03' }]);
    expect((await m.getTerm(id)).to).toBe('2026-03');
    // a replacement then the cancel of the new rule: the old one stays closed
    const later = await terms(f, [set(A, '50', '2026-04')]);
    await terms(f, [{ action: 'cancel', id: later.created[0] as string, reason: 'by mistake' }]);
    expect((await m.listTerms({ artistId: A })).map((t) => [t.from, t.to])).toEqual([['2026-01', '2026-03']]);
    expect((await m.listTerms({ artistId: A, includeCancelled: true })).length).toBe(2);
    expect((await m.classifyTerms([{ action: 'cancel', id: later.created[0] as string, reason: 'x' }]))[0]?.error?.code).toBe('term_cancelled');
    expect((await m.classifyTerms([{ action: 'cancel', id, reason: ' ' }]))[0]?.error?.code).toBe('reason_required');
    expect((await m.classifyTerms([{ action: 'close', id: 'nope', lastMonth: '2026-01' }]))[0]?.error?.code).toBe('not_found');
    // the comment is the only edit
    expect((await m.updateTermComment(id, ' from the contract ')).comment).toBe('from the contract');
  });

  it('migration 0048 refuses a non-empty ads.expenses', async () => {
    const f = await newFacade();
    await f.createAds([{ isrc: I1, month: '2026-07', amount: '1', labelId: f.testLabels['0to8'] }]);
    const sql = readFileSync(join(import.meta.dirname, '..', 'migrations', 'postgres', '0048_ads_fact_and_recoup_terms.sql'), 'utf8');
    const guard = sql.slice(sql.indexOf('DO $$'), sql.indexOf('END $$;') + 'END $$;'.length);
    const { db } = await testStack();
    await expect(db.query(guard)).rejects.toThrow(/ads\.expenses is not empty/);
  });
});
