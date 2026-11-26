import { describe, expect, it } from 'vitest';
import type { History } from '../scripts/zero-sandbox/real/adapter-main';
import { DEFAULT_PROMO_OPTIONS, PROMO_REASONS, centsByReason, planPromo, promoRowId, spendMonths, splitLookup, type PromoOptions } from '../scripts/zero-sandbox/real/promo-plan';
import { centsOfPoint, centsOfUsdValue, monthOfDay, paymentOf, promoOf, tenantOf, type PromoRow } from '../scripts/zero-sandbox/real/promo-source';
import type { Row } from '../scripts/zero-sandbox/real/settlements-plan';

// Advertising by ISRC (spec_реклама_по_isrc.md): the parser of the marketing exports and the plan of the promo rows.
// Pure functions on synthetic values; no connection, no value of a real export.

describe('the parser of the exports', () => {
  it('reads a day as its month, and nothing else', () => {
    expect([monthOfDay('05 / 09 / 2026'), monthOfDay('5/9/2026'), monthOfDay('26 / 11 / 2026 11:21')]).toEqual(['2026-09', '2026-09', '2026-11']);
    for (const bad of ['', '2026-09-05', '05 / 13 / 2026', '32 / 01 / 2026', '05 / 09 / 26']) expect(monthOfDay(bad)).toBeNull();
  });

  it('reads a rate with a point as whole cents, half up', () => {
    expect([centsOfPoint('12'), centsOfPoint('12.5'), centsOfPoint('12.50'), centsOfPoint('0.005'), centsOfPoint('0.004')]).toEqual([1200n, 1250n, 1250n, 1n, 0n]);
    for (const bad of ['', '-1', '1,5', 'abc', '1.2.3']) expect(centsOfPoint(bad)).toBeNull();
  });

  it('reads both shapes of a USD value: Coda with a comma, the bot with a point', () => {
    expect([centsOfUsdValue('$90,00'), centsOfUsdValue('$1.041,90'), centsOfUsdValue('$5'), centsOfUsdValue('120'), centsOfUsdValue('12.5')]).toEqual([9000n, 104190n, 500n, 12000n, 1250n]);
    for (const bad of ['', '$1,041.90', '$-5', 'USD 5']) expect(centsOfUsdValue(bad)).toBeNull();
  });

  it('names the tenant: «-» and empty are 0to8', () => {
    expect([tenantOf('-'), tenantOf(''), tenantOf(' 0to8 '), tenantOf('Echo8')]).toEqual(['0to8', '0to8', '0to8', 'Echo8']);
  });

  it('keeps of a row its id, money, month, ISRC and flags', () => {
    const p = promoOf({ ID: ' 7 ', Rate: '10.00', Currency: 'USD', 'Promo date': '01 / 02 / 2026', ISRC: 'qz-tst-26-00001', Duplicate: 'false', Unavailable: 'TRUE', 'Original sound': '', Label: '-', Manager: 'm', 'Profile ID': 'p' });
    expect(p).toEqual({ id: '7', rateCents: 1000n, rateUnreadable: false, currency: 'USD', month: '2026-02', isrc: 'QZTST2600001', duplicate: false, unavailable: true, originalSound: false, tenant: '0to8', manager: 'm', profileId: 'p' });
    const q = paymentOf({ ID: '9', Status: 'Paid', 'USD value': '$1.041,90', 'Payment date': '', 'Request date': '03 / 04 / 2026 10:00', Label: 'Echo8', 'Profile ID': '', 'Promotional quantities': '10' });
    expect(q).toEqual({ id: '9', status: 'Paid', usdCents: 104190n, month: '2026-04', tenant: 'Echo8', profileId: '', quantity: 10 });
  });
});

const L = 'zl-0to8';
const OPTS: PromoOptions = { ...DEFAULT_PROMO_OPTIONS, tenantLabelId: L, replaceFrom: '2026-01', replaceTo: '2026-02', loadFrom: '2026-01', loadTo: '2026-03' };
const ISRC_A = 'QZTST2600001'; // a track of the label: split 60 / 40 between zp-1 and zp-2 from 2026-01
const ISRC_B = 'QZTST2600002'; // a track without a split
const ISRC_S = 'QZTST2600003'; // a track of a sublabel: split 100 to zp-3
const ISRC_X = 'QZTST2600009'; // not a track of the label
const history: History = {
  versions: [
    { id: 's-a', trackId: 't-a', labelId: L, isrc: ISRC_A, version: 1, validFrom: '2026-01-01', validTo: null, rows: [{ participantId: 'zp-1', hundredths: 6000n }, { participantId: 'zp-2', hundredths: 4000n }] },
    { id: 's-s', trackId: 't-s', labelId: L, isrc: ISRC_S, version: 1, validFrom: '2025-01-01', validTo: null, rows: [{ participantId: 'zp-3', hundredths: 10000n }] },
  ],
  checks: [],
};
const tracks = new Set([ISRC_A, ISRC_B, ISRC_S]);
const isTrack = (labelId: string, isrc: string) => labelId === L && tracks.has(isrc);
const labelStringOf = (isrc: string) => ({ [ISRC_A]: '0to8', [ISRC_S]: 'Ahh Music' })[isrc];
const promo = (id: string, more: Partial<PromoRow> = {}): PromoRow => ({ id, rateCents: 10000n, rateUnreadable: false, currency: 'USD', month: '2026-01', isrc: ISRC_A, duplicate: false, unavailable: false, originalSound: false, tenant: '0to8', manager: '', profileId: '', ...more });
const erpRow = (id: string, participant: string, cents: string, percent = '100.000000'): Row => ({ id, label_id: L, isrc: null, month: '2026-03-01', amount_cents: cents, recovery_percent: percent, scope: 'any', participant_id: participant, source_object_id: `rec-${id}` });

describe('the plan of the promo rows', () => {
  it('gives every row one outcome, and Σ of the outcomes is Σ of the export', () => {
    const rows = [
      promo('a1'),
      promo('a2', { rateCents: 5050n }),
      promo('b', { isrc: ISRC_B }),
      promo('s', { isrc: ISRC_S }),
      promo('x', { isrc: ISRC_X }),
      promo('n', { isrc: '' }),
      promo('d', { duplicate: true }),
      promo('r', { rateCents: null }),
      promo('z', { rateCents: 0n }),
      promo('u', { rateCents: null, rateUnreadable: true }),
      promo('e', { currency: 'EUR' }),
      promo('t', { month: null }),
      promo('o', { month: '2025-11' }),
      promo('c', { tenant: 'Echo8' }),
    ];
    const plan = planPromo(rows, [], () => undefined, isTrack, labelStringOf, history, OPTS);
    expect(plan.outcomes.map((o) => `${o.id}:${o.reason}`)).toEqual(['a1:isrc_track', 'a2:isrc_track', 'b:isrc_track', 's:isrc_sublabel', 'x:isrc_not_track', 'n:no_isrc', 'd:duplicate', 'r:no_rate', 'z:no_rate', 'u:bad_rate', 'e:not_usd', 't:no_date', 'o:outside_window', 'c:other_tenant']);
    const byReason = centsByReason(plan.outcomes);
    expect(Object.keys(byReason)).toEqual([...PROMO_REASONS]);
    expect(Object.values(byReason).reduce((a, b) => a + b, 0n)).toBe(rows.reduce((a, r) => a + (r.rateCents ?? 0n), 0n));
  });

  it('one row per ISRC × month of the video; a sublabel track at 0 %, the others at 100 %; ids are stable', () => {
    const rows = [promo('a1'), promo('a2', { rateCents: 5050n }), promo('a3', { month: '2026-02' }), promo('s', { isrc: ISRC_S }), promo('x', { isrc: ISRC_X })];
    const plan = planPromo(rows, [], () => undefined, isTrack, labelStringOf, history, OPTS);
    expect(plan.rows.map((r) => `${r.isrc}|${r.month}|${r.amount_cents}|${r.recovery_percent}|${r.participant_id}|${r.scope}`)).toEqual([
      `${ISRC_A}|2026-01-01|15050|100.000000|null|any`,
      `${ISRC_A}|2026-02-01|10000|100.000000|null|any`,
      `${ISRC_S}|2026-01-01|10000|0.000000|null|any`,
      `${ISRC_X}|2026-01-01|10000|100.000000|null|any`,
    ]);
    expect(plan.rows[0]?.id).toBe(promoRowId(L, `isrc|${ISRC_A}|2026-01`));
    expect(planPromo([...rows].reverse(), [], () => undefined, isTrack, labelStringOf, history, OPTS).rows).toEqual(plan.rows);
    // the core allocates: A by its split, S by its split (recovered 0), X has no split
    expect(plan.allocation).toEqual({ allocated: 3, no_split: 1 });
  });

  it('replaces the ERP rows of the window and leaves the remainder on the pseudonym, split by the Main flag', () => {
    const spend: Record<string, string> = { 'rec-e1': '2026-01', 'rec-e2': '2026-01', 'rec-e3': '2026-01', 'rec-e4': '2025-12', 'rec-e5': '2026-02' };
    const erp = [erpRow('e1', 'zp-1', '20000'), erpRow('e2', 'zp-1', '10000', '0.000000'), erpRow('e3', 'zp-2', '1000'), erpRow('e4', 'zp-1', '7000'), erpRow('e5', 'zp-3', '500'), erpRow('e6', 'zp-1', '300')];
    // January: A costs 100.00 → zp-1 60.00, zp-2 40.00; S (sublabel, 0 %) costs 100.00 → zp-3 is charged 0
    const plan = planPromo([promo('a1'), promo('s', { isrc: ISRC_S })], erp, (id) => spend[id], isTrack, labelStringOf, history, OPTS);
    expect(plan.replaced).toEqual(['e1', 'e2', 'e3', 'e5']);
    const rem = Object.fromEntries(plan.remainders.map((r) => [`${r.participantId}|${r.month}`, `${r.erpCents}|${r.erpCentsNotRecovered}|${r.fromIsrc.toFixed(2)}|${r.remainderCents}`]));
    expect(rem).toEqual({ 'zp-1|2026-01': '30000|10000|60.00|24000', 'zp-2|2026-01': '1000|0|40.00|-3000', 'zp-3|2026-01': '0|0|0.00|0', 'zp-3|2026-02': '500|0|0.00|500' });
    const rest = plan.rows.filter((r) => r.isrc === null).map((r) => `${r.participant_id}|${r.month}|${r.amount_cents}|${r.recovery_percent}`);
    // zp-1: 240.00 left, a third of Main's 300.00 was flagged → 80.00 at 0 %, 160.00 at 100 %; zp-2 below zero: no row
    expect(rest).toEqual(['zp-1|2026-01-01|16000|100.000000', 'zp-1|2026-01-01|8000|0.000000', 'zp-3|2026-02-01|500|100.000000']);
  });

  it('replaces only the rows of the tenant\'s book: a row of another label stays as it is', () => {
    const other = { ...erpRow('o1', 'zp-1', '20000'), label_id: 'zl-echo8' };
    const plan = planPromo([promo('a1')], [erpRow('e1', 'zp-1', '20000'), other], () => '2026-01', isTrack, labelStringOf, history, OPTS);
    expect(plan.replaced).toEqual(['e1']);
    expect(plan.remainders.some((r) => r.labelId === 'zl-echo8')).toBe(false);
  });

  it('a pseudonym the ISRC rows charge without any Main row gets no remainder row, only a list line', () => {
    const plan = planPromo([promo('a1')], [], () => undefined, isTrack, labelStringOf, history, OPTS);
    expect(plan.remainders.map((r) => `${r.participantId}|${r.remainderCents}`)).toEqual(['zp-1|-6000', 'zp-2|-4000']);
    expect(plan.rows.filter((r) => r.isrc === null)).toEqual([]);
  });

  it('the split of a month is the first version that covers its first day', () => {
    const h: History = { versions: [
      { id: 'v2', trackId: 't', labelId: L, isrc: ISRC_A, version: 2, validFrom: '2026-03-01', validTo: null, rows: [{ participantId: 'zp-9', hundredths: 10000n }] },
      { id: 'v1', trackId: 't', labelId: L, isrc: ISRC_A, version: 1, validFrom: '2026-01-01', validTo: '2026-03-01', rows: [{ participantId: 'zp-1', hundredths: 10000n }] },
    ], checks: [] };
    const at = splitLookup(h);
    expect([at(L, ISRC_A, '2026-02')?.[0]?.participantId, at(L, ISRC_A, '2026-03')?.[0]?.participantId, at(L, ISRC_A, '2025-12'), at('other', ISRC_A, '2026-02')]).toEqual(['zp-1', 'zp-9', undefined, undefined]);
  });

  it('finds the month of spending of an ERP record by its external reference', () => {
    const m = spendMonths({ records: [{ source: 'income_expense', row: 35, spendMonth: '2026-06' }, { source: 'echo8', row: 2, spendMonth: null }] }, new Map([['r1', 'mvp:main:ads:income_expense:35'], ['r2', 'mvp:main:ads:echo8:2'], ['r3', null], ['r4', 'other']]));
    expect([...m]).toEqual([['r1', '2026-06']]);
  });
});
