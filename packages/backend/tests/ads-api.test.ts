import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/api/app';
import { Decimal } from '../src/shared/money';
import { approvedAppendix, confirmedOwner, newFacade, TMP, writeBelieve, type TestFacade } from './helpers/fixtures';
import { writer } from './helpers/writer';

// The API of the advertising (D-342, SPEC R4): the catalog of the ISRCs, the money as rows (the very allocation the
// balance reads), the preview / apply of the facts and of the no-recoup rules. Synthetic data only.

const I1 = 'QZTST2600001';
const I2 = 'QZTST2600002';
const I3 = 'QZTST2600003';
const UPC = '1234567890123';
const fixed = (x: Decimal | undefined) => (x ?? new Decimal(-1)).toFixed();

/**
 * Owner A (pseudonyms A1, A2) and owner B (B1). I1: A1 25 / B1 25 (the label 50); I2: A1 50; I3: A2 40; July income on
 * each. Expenses: I1 200 (July), I2 40 (July), I3 10 (August, paid by Echo8); a rule A1 × I1 0 %.
 */
async function world(f: TestFacade) {
  const a = await confirmedOwner(f, 'Owner A', ['A1', 'A2']);
  const b = await confirmedOwner(f, 'Owner B', ['B1']);
  const a1 = a.artists[0] as { id: string };
  const a2 = a.artists[1] as { id: string };
  const b1 = b.artists[0] as { id: string };
  const o = f.modules.owners;
  for (const isrc of [I1, I2, I3]) await o.createTrack({ title: `Track ${isrc.slice(-1)}`, isrc, upc: UPC });
  const docA = await approvedAppendix(f, a.owner.id);
  await f.createSplit({ isrc: I1, validFrom: '2020-01-01', shares: [{ artistId: a1.id, percent: '25' }, { artistId: b1.id, percent: '25' }], documentId: docA.id });
  await f.createSplit({ isrc: I2, validFrom: '2020-01-01', shares: [{ artistId: a1.id, percent: '50' }], documentId: docA.id });
  await f.createSplit({ isrc: I3, validFrom: '2020-01-01', shares: [{ artistId: a2.id, percent: '40' }], documentId: docA.id });
  await f.ingestBelieve(
    writeBelieve('2026-07', [
      { isrc: I1, upc: UPC, net: '100' },
      { isrc: I2, upc: UPC, net: '20' },
      { isrc: I3, upc: UPC, net: '50' },
    ]),
    f.testLabels['0to8'],
  );
  const zero = f.testLabels['0to8'];
  const echo = f.testLabels.Echo8;
  const { created } = await f.applyAds([
    { isrc: I1, month: '2026-07', amount: '200', labelId: zero },
    { isrc: I2, month: '2026-07', amount: '40', labelId: zero },
    { isrc: I3, month: '2026-08', amount: '10', labelId: echo },
  ]);
  const plan = await f.previewRecoupTerms([{ action: 'set', artistId: a1.id, isrc: I1, recoveryPercent: '0', from: '2026-01', comment: 'deal' }]);
  const terms = await f.applyRecoupTerms([{ action: 'set', artistId: a1.id, isrc: I1, recoveryPercent: '0', from: '2026-01', comment: 'deal' }], plan.rows.map((r) => r.class), 'tester');
  return { a, b, a1, a2, b1, zero, echo, ads: created, term: terms.created[0] as string };
}

const counts = async (f: TestFacade) => ({
  ads: (await f.listAds({ includeInactive: true })).count,
  terms: (await f.listRecoupTerms({ includeCancelled: true })).total,
});

describe('POST /money/ads/query: the allocation the balance reads (D-342)', () => {
  it('Σ charged of a pseudonym = adsCharged of its balance; Σ of an owner = the owner\'s; Σ bearer = Σ unrecovered', async () => {
    const f = await newFacade();
    const w = await world(f);
    for (const [artist, expected] of [
      [w.a1, '40'], // I1: 0 % → 0; I2: 40 × 100 % (its whole part, the only bearing row)
      [w.a2, '10'],
      [w.b1, '100'],
    ] as const) {
      const rows = await f.adsMoney({ grain: 'artist', artistIds: [artist.id] });
      const charged = rows.rows.reduce((s, r) => s.add(r.charged ?? 0), new Decimal(0));
      expect([charged.toFixed(), rows.totals.charged.toFixed()]).toEqual([expected, expected]);
      expect((await f.artistBalance(artist.id)).total.adsCharged.toFixed(), artist.id).toBe(expected);
    }
    // the owner A: Σ over its pseudonyms
    const ofA = await f.adsMoney({ grain: 'artist', artistIds: [w.a1.id, w.a2.id] });
    expect(ofA.totals.charged.toFixed()).toBe((await f.ownerBalance(w.a.owner.id)).total.adsCharged.toFixed());
    // the bearers: Σ = Σ unrecovered of every row (I1: A1's part of 100 by the rule)
    const all = await f.adsMoney({ grain: 'isrc' });
    const bearers = await f.adsMoney({ grain: 'bearer' });
    const sum = (xs: Decimal[]) => xs.reduce((s, x) => s.add(x), new Decimal(0)).toFixed();
    expect(sum(bearers.rows.map((r) => r.unrecovered))).toBe(sum(all.rows.map((r) => r.unrecovered)));
    expect([all.totals.spend, all.totals.charged, all.totals.unrecovered].map((x) => x.toFixed())).toEqual(['250', '150', '100']);
    expect(all.rows.map((r) => [r.isrc, fixed(r.spend), fixed(r.charged), fixed(r.unrecovered)])).toEqual([
      [I1, '200', '100', '100'],
      [I2, '40', '40', '0'],
      [I3, '10', '10', '0'],
    ]);
  });

  it('the grain artist,isrc,month: share, percent, source, the rule and its comment, the pieces; filters by label and period', async () => {
    const f = await newFacade();
    const w = await world(f);
    const r = await f.adsMoney({ grain: 'artist,isrc,month', isrcs: [I1] });
    expect(r.rows.map((x) => [x.pseudonym, fixed(x.part), fixed(x.share ?? undefined), fixed(x.percent ?? undefined), x.source, x.termId, x.termComment, fixed(x.charged), fixed(x.unrecovered)])).toEqual([
      ['A1', '100', '25', '0', 'term', w.term, 'deal', '0', '100'],
      ['B1', '100', '25', '100', 'default', null, null, '100', '0'],
    ]);
    expect(r.rows[0]?.pieces?.map((p) => [fixed(p.amount), p.cause, p.bearer.kind, p.bearer.id])).toEqual([['100', 'term', 'label', w.zero]]);
    // under Echo8: only the expense it pays; the period cuts by the month of the expense
    expect((await f.adsMoney({ grain: 'isrc' }, w.echo)).rows.map((x) => x.isrc)).toEqual([I3]);
    expect((await f.adsMoney({ grain: 'month', from: '2026-08' })).rows.map((x) => [x.month, fixed(x.spend)])).toEqual([['2026-08', '10']]);
    expect((await f.adsMoney({ grain: 'isrc', isrcs: ['QZTST2600099'] })).rows).toEqual([]);
  });
});

describe('POST /ads/preview, /ads/apply (D-342)', () => {
  it('the preview writes nothing and leaves no audit row; hints no_split and same_as; the apply writes what the preview called new', async () => {
    const f = await newFacade();
    const w = await world(f);
    const app = createApp(f, { tmpDir: join(TMP, 'ads-api-uploads') });
    const audit = async () => (await f.recentActions(500)).length;
    const before = { ...(await counts(f)), audit: await audit() };
    const items = [
      { isrc: I1, month: '2026-07', amount: '200', labelId: w.zero }, // a repeat of the first record
      { isrc: 'QZTST2600009', month: '2026-07', amount: '5', labelId: w.zero }, // no split
      { isrc: I2, month: '2026-09', amount: '1.000000000001', labelId: w.zero },
    ];
    const res = await writer(app).post('/api/v1/ads/preview').send({ items }).expect(200);
    const p = res.body as { rows: { class: string; warnings: { code: string; adId: string | null }[]; charged: string; unrecovered: string }[]; totals: Record<string, unknown> };
    expect(p.rows.map((r) => [r.class, r.warnings.map((x) => [x.code, x.adId]), r.charged, r.unrecovered])).toEqual([
      ['new', [['same_as', w.ads[0]?.id]], '100', '100'],
      ['new', [['no_split', null]], '0', '5'],
      ['new', [], '1.000000000001', '0'],
    ]);
    expect(p.totals).toMatchObject({ rows: 3, new: 3, errors: 0, warnings: 2, spend: '206.000000000001' });
    expect({ ...(await counts(f)), audit: await audit() }).toEqual(before);
    const applied = await writer(app).post('/api/v1/ads/apply').send({ items }).expect(201);
    expect((applied.body as { created: { isrc: string; amount: string }[] }).created.map((x) => [x.isrc, x.amount])).toEqual(items.map((i) => [i.isrc, i.amount]));
    expect((await counts(f)).ads).toBe(before.ads + 3);
    expect(await audit()).toBe(before.audit + 1);
  });

  it('an invalid row refuses the batch: 422 ads_invalid with the rows; the removed fields are 400', async () => {
    const f = await newFacade();
    const w = await world(f);
    const app = createApp(f, { tmpDir: join(TMP, 'ads-api-uploads') });
    const before = await counts(f);
    const bad = await writer(app)
      .post('/api/v1/ads/apply')
      .send({ items: [{ isrc: I1, month: '2026-07', amount: '1', labelId: w.zero }, { isrc: I1, month: '2026-07', amount: '0', labelId: w.zero }] })
      .expect(422);
    expect(bad.body.error).toMatchObject({ code: 'ads_invalid', details: { rows: [{ index: 1, error: { code: 'amount_invalid' } }] } });
    const strict = await writer(app)
      .post('/api/v1/ads/preview')
      .send({ items: [{ isrc: I1, month: '2026-07', amount: '1', labelId: w.zero, recoveryPercent: '50' }] })
      .expect(400);
    expect(strict.body.error.code).toBe('validation_error');
    const preview = await f.previewAds([{ isrc: I1, month: '2026-07', amount: '1.0000000000001', labelId: w.zero }]);
    expect(preview.rows.map((r) => [r.class, r.error?.code])).toEqual([['error', 'amount_invalid']]);
    expect(await counts(f)).toEqual(before);
  });

  it('a batch above the 1 MB of the other routes is read (D-344): 6 000 rows with a comment', async () => {
    const f = await newFacade();
    const w = await world(f);
    const app = createApp(f, { tmpDir: join(TMP, 'ads-api-uploads') });
    const comment = 'выгрузка рекламы, длинный комментарий для объёма тела запроса';
    // every row an error (amount 0): the parser must read the body; the answer is the batch refusal, not a 400 too large
    const items = Array.from({ length: 6000 }, () => ({ isrc: I1, month: '2026-07', amount: '0', labelId: w.zero, comment }));
    expect(JSON.stringify({ items }).length).toBeGreaterThan(1024 * 1024);
    const before = await counts(f);
    const prev = await writer(app).post('/api/v1/ads/preview').send({ items }).expect(200);
    expect((prev.body as { totals: { rows: number; errors: number } }).totals).toMatchObject({ rows: 6000, errors: 6000 });
    const apply = await writer(app).post('/api/v1/ads/apply').send({ items }).expect(422);
    expect(apply.body.error.code).toBe('ads_invalid');
    expect(await counts(f)).toEqual(before);
  });
});

describe('the no-recoup rules: preview / apply (D-342)', () => {
  it('the preview gives the class, the hints and the charge before / after; the apply = the classes of the preview', async () => {
    const f = await newFacade();
    const w = await world(f);
    const before = await counts(f);
    const actions = [
      // B1 on I1 from August: 50 % (no expense in August: no change); from July: the July expense halves
      { action: 'set' as const, artistId: w.b1.id, isrc: I1, recoveryPercent: '50', from: '2026-07', to: '2026-07' },
      // A1 on I3 is not in its split: the hint
      { action: 'set' as const, artistId: w.a1.id, isrc: I3, recoveryPercent: '0', from: '2026-07', to: '2026-08' },
      // the rule of A1 on I1 replaced from 2026-07 by 100 %
      { action: 'set' as const, artistId: w.a1.id, isrc: I1, recoveryPercent: '100', from: '2026-07' },
    ];
    const p = await f.previewRecoupTerms(actions);
    expect(p.rows.map((r) => [r.class, r.termId, r.warnings.map((x) => [x.code, x.firstMonth, x.lastMonth, x.months])])).toEqual([
      ['new', null, []],
      ['new', null, [['not_in_split', '2026-07', '2026-08', 2]]],
      ['replaces', w.term, []],
    ]);
    expect(p.changes.map((c) => [c.pseudonym, c.isrc, c.month, c.before.toFixed(), c.after.toFixed(), c.positionChange.toFixed()])).toEqual([
      ['A1', I1, '2026-07', '0', '100', '-100'],
      ['B1', I1, '2026-07', '100', '50', '50'],
    ]);
    expect(p.totals).toMatchObject({ new: 2, replaces: 1, error: 0 });
    expect(await counts(f)).toEqual(before); // nothing written
    const done = await f.applyRecoupTerms(actions, p.rows.map((r) => r.class), 'tester');
    expect([done.created.length, done.closed, done.cancelled]).toEqual([3, [w.term], []]);
    // the money now is the «after» of the preview
    const after = await f.adsMoney({ grain: 'artist,isrc,month', isrcs: [I1] });
    expect(after.rows.map((r) => [r.pseudonym, fixed(r.charged)])).toEqual([
      ['A1', '100'],
      ['B1', '50'],
    ]);
  });

  it('the store changed between the preview and the apply: 409 recoup_terms_changed; an overlap: 409; unknown pseudonym / sublabel: 404', async () => {
    const f = await newFacade();
    const w = await world(f);
    const set = { action: 'set' as const, artistId: w.b1.id, isrc: I1, recoveryPercent: '0', from: '2026-01' };
    const seen = (await f.previewRecoupTerms([set])).rows.map((r) => r.class);
    expect(seen).toEqual(['new']);
    await f.applyRecoupTerms([set], seen, 'other'); // another operator applies first
    await expect(f.applyRecoupTerms([set], seen, 'tester')).rejects.toMatchObject({ statusCode: 409, code: 'recoup_terms_changed' });
    // an overlap the operator saw is still refused
    const over = { action: 'set' as const, artistId: w.b1.id, isrc: I1, recoveryPercent: '10', from: '2025-06', to: '2026-03' };
    const classes = (await f.previewRecoupTerms([over])).rows.map((r) => r.class);
    expect(classes).toEqual(['overlap']);
    await expect(f.applyRecoupTerms([over], classes, 'tester')).rejects.toMatchObject({ statusCode: 409, code: 'recoup_term_overlap' });
    await expect(f.previewRecoupTerms([{ ...set, artistId: 'no-such-artist' }])).rejects.toMatchObject({ statusCode: 404 });
    await expect(f.previewRecoupTerms([{ ...set, bearerSublabelId: 'no-such-sublabel' }])).rejects.toMatchObject({ statusCode: 404 });
    // close and cancel are rows of the apply too; the comment is the one change without a preview
    const close = [{ action: 'close' as const, id: w.term, lastMonth: '2026-06' }];
    const closed = await f.applyRecoupTerms(close, (await f.previewRecoupTerms(close)).rows.map((r) => r.class), 'tester');
    expect(closed.closed).toEqual([w.term]);
    expect((await f.updateRecoupTermComment(w.term, 'checked')).comment).toBe('checked');
    const list = await f.listRecoupTerms({ isrc: I1, at: '2026-07' });
    expect(list.items.map((t) => [t.artistId, t.recoveryPercent])).toEqual([[w.b1.id, '0']]);
  });
});

describe('GET /ads/catalog (D-342)', () => {
  it('sorts, pages and filters: q, artistId, hasTerm, period, label; spend = the sum of the facts', async () => {
    const f = await newFacade();
    const w = await world(f);
    await f.applyAds([{ isrc: I2, month: '2026-08', amount: '0.5', labelId: w.zero }]);
    const page = await f.adsCatalogPage({});
    expect(page.items.map((i) => [i.isrc, i.spend.toFixed(), i.expenses, i.terms, i.firstMonth, i.lastMonth])).toEqual([
      [I1, '200', 1, 1, '2026-07', '2026-07'],
      [I2, '40.5', 2, 0, '2026-07', '2026-08'],
      [I3, '10', 1, 0, '2026-08', '2026-08'],
    ]);
    expect(page.total).toBe(3);
    expect((await f.adsCatalogPage({ sort: 'spend', dir: 'desc' })).items.map((i) => i.isrc)).toEqual([I1, I2, I3]);
    expect((await f.adsCatalogPage({ sort: 'spend' })).items.map((i) => i.isrc)).toEqual([I3, I2, I1]);
    expect((await f.adsCatalogPage({ sort: 'title', dir: 'desc' })).items.map((i) => i.isrc)).toEqual([I3, I2, I1]);
    const second = await f.adsCatalogPage({ limit: 2, offset: 2 });
    expect([second.items.map((i) => i.isrc), second.total, second.limit, second.offset]).toEqual([[I3], 3, 2, 2]);
    expect((await f.adsCatalogPage({ q: 'b1' })).items.map((i) => i.isrc)).toEqual([I1]);
    expect((await f.adsCatalogPage({ q: I3.toLowerCase() })).items.map((i) => i.isrc)).toEqual([I3]);
    expect((await f.adsCatalogPage({ artistId: w.a1.id })).items.map((i) => i.isrc)).toEqual([I1, I2]);
    expect((await f.adsCatalogPage({ hasTerm: true })).items.map((i) => i.isrc)).toEqual([I1]);
    expect((await f.adsCatalogPage({ hasTerm: false })).items.map((i) => i.isrc)).toEqual([I2, I3]);
    expect((await f.adsCatalogPage({ from: '2026-08' })).items.map((i) => [i.isrc, i.spend.toFixed()])).toEqual([
      [I2, '0.5'],
      [I3, '10'],
    ]);
    expect((await f.adsCatalogPage({ label: w.echo })).items.map((i) => i.isrc)).toEqual([I3]);
  });
});
