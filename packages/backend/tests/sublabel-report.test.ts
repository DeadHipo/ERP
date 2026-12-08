import { describe, expect, it } from 'vitest';
import { approvedAppendix, confirmedOwner, newFacade, writeBelieve } from './helpers/fixtures';

// The report of a sublabel by its terms (D-219): a read of the calculation, which does not read the terms. D-232: the
// sublabel is the register row only; its Believe string is an alias of the own label 0to8, so the units stay ours.
// Synthetic names, ISRCs and amounts only.

const T1 = 'QZTST2600101';
const T2 = 'QZTST2600102';
const UPC = '1111111111101';

async function world() {
  const f = await newFacade();
  const l = f.modules.labels;
  const o = f.modules.owners;
  const a = await confirmedOwner(f, 'Report Owner', ['Report Artist']);
  const artist = a.artists[0]!;
  // T1 by one pseudonym (its split row); T2 has no split, so no pseudonym (D-233: no stored link): two groups «by artist»
  await o.createTrack({ title: 'Song 1', isrc: T1, upc: UPC });
  await o.createTrack({ title: 'Song 2', isrc: T2, upc: UPC });
  const appendix = (await approvedAppendix(f)).id;
  // T1: the artist 50 % (confirmed) -> the label share is half the net; T2 has no split
  await f.createSplit({ isrc: T1, validFrom: '2020-01-01', shares: [{ artistId: artist.id, percent: '50' }], documentId: appendix });
  // D-232: the sublabel rule model removed (a label of kind sublabel with a rule, its id copied into the register)
  const sub = await f.createSublabel('Sub R');
  await l.addAlias(f.testLabels['0to8'], 'Sub R Records');
  await f.ingestBelieve(
    writeBelieve('2026-07', [
      { isrc: T1, upc: UPC, net: '100', labelName: 'Sub R Records' },
      { isrc: T2, upc: UPC, net: '40', labelName: 'Sub R Records' },
    ]),
    f.testLabels['0to8'],
  );
  await f.ingestBelieve(writeBelieve('2026-08', [{ isrc: T1, upc: UPC, net: '10', labelName: 'Sub R Records' }]), f.testLabels['0to8']);
  return { f, sub: sub.id, appendix, artist };
}

describe('the report of a sublabel by its terms (D-219)', () => {
  it('gives its part per track and month of the label share; the money does not move', async () => {
    const { f, sub, appendix, artist } = await world();
    const before = JSON.stringify(await f.trackMoney(T1));
    expect((await f.sublabelReport(sub)).rows).toEqual([]);
    await f.addSublabelTerms(sub, { percent: '50', validFrom: '2026-07', documentId: appendix, items: [{ isrc: T1 }] }, { dryRun: false }, 'tester');
    await f.addSublabelTerms(sub, { percent: '50', validFrom: '2026-07', items: [{ isrc: T2 }] }, { dryRun: false }, 'tester');
    // a buyout of half of the sublabel's share on T1 from August, without a document yet
    await f.addSublabelTerms(sub, { percent: '25', validFrom: '2026-08', items: [{ isrc: T1 }] }, { dryRun: false }, 'tester');
    expect(JSON.stringify(await f.trackMoney(T1))).toBe(before);

    const r = await f.sublabelReport(sub);
    expect(r.rows.map((x) => [x.month, x.isrc, x.title, x.labelShare, x.percent, x.amount, x.status, x.reason])).toEqual([
      ['2026-07', T1, 'Song 1', '50', '50', '25', 'confirmed', null],
      ['2026-07', T2, 'Song 2', '0', '50', '0', 'waiting', 'no_split'],
      ['2026-08', T1, 'Song 1', '5', '25', '1.25', 'waiting', 'no_document'],
    ]);
    // D-232: no current amount (the carve of the rule) in rows, months, tracks and total
    expect(r.months).toEqual([
      { month: '2026-07', labelShare: '50', amount: '25', confirmed: '25', waiting: '0' },
      { month: '2026-08', labelShare: '5', amount: '1.25', confirmed: '0', waiting: '1.25' },
    ]);
    expect(r.total).toEqual({ labelShare: '55', amount: '26.25', confirmed: '25', waiting: '1.25' });
    // the period per track (the largest part first) and per set of pseudonyms: both add up to the total
    const A = { id: artist.id, pseudonym: 'Report Artist' };
    expect(r.rows.map((x) => x.artists)).toEqual([[A], [], [A]]);
    expect(r.tracks.map((x) => [x.isrc, x.months, x.labelShare, x.amount, x.confirmed, x.waiting])).toEqual([
      [T1, 2, '55', '26.25', '25', '1.25'],
      [T2, 1, '0', '0', '0', '0'],
    ]);
    expect(r.artists.map((x) => [x.artists.map((y) => y.pseudonym), x.tracks, x.isrcs, x.amount])).toEqual([
      [['Report Artist'], 1, [T1], '26.25'],
      [[], 1, [T2], '0'],
    ]);
    // a period
    expect((await f.sublabelReport(sub, { from: '2026-08', to: '2026-08' })).rows.map((x) => x.month)).toEqual(['2026-08']);
    // the csv of the same rows
    const csv = await f.sublabelReportCsv(sub, { from: '2026-07', to: '2026-07' });
    expect(csv.fileName).toBe('sublabel_Sub R_2026-07_2026-07.csv');
    expect(csv.text.split('\r\n').slice(0, 2)).toEqual([
      '﻿"month";"isrc";"title";"artists";"label_share";"percent";"amount";"status";"reason"',
      `"2026-07";"${T1}";"Song 1";"Report Artist";"50";"50";"25";"confirmed";""`,
    ]);
    // no advertising on its tracks: nothing borne (D-341: `ad-bearer.ts`, the next case)
    expect([r.ads, r.adsTotal, r.amountAfterAds]).toEqual([[], '0', '26.25']);

    await expect(f.sublabelReport('nope')).rejects.toMatchObject({ code: 'not_found' });
  });

  it('D-341: bears the pieces of the unrecovered part on its ISRCs and those of the rules naming it, never the recovered part', async () => {
    const { f, sub, appendix, artist } = await world();
    const zero = f.testLabels['0to8'];
    const other = (await f.createSublabel('Sub Q')).id;
    await f.addSublabelTerms(sub, { percent: '50', validFrom: '2026-07', documentId: appendix, items: [{ isrc: T1 }, { isrc: T2 }] }, { dryRun: false }, 'tester');
    const { created } = await f.createAds([
      { isrc: T1, month: '2026-07', amount: '40', labelId: zero },
      { isrc: T2, month: '2026-07', amount: '10', labelId: zero },
      { isrc: T1, month: '2026-08', amount: '6', labelId: zero },
    ]);
    // by default the artist returns all of T1 (one bearing row): only T2's (no split) is unrecovered, on the ISRC's sublabel
    let r = await f.sublabelReport(sub);
    expect(r.ads.map((a) => [a.isrc, a.month, a.amount, a.unrecovered])).toEqual([[T2, '2026-07', '10', '10']]);
    // a rule of 0 % on T1 from July: its piece is the sublabel's of the ISRC; from August a rule naming Sub Q replaces it
    const m = f.modules.ads;
    const terms = async (actions: Parameters<typeof m.classifyTerms>[0]) =>
      f.db.transaction(async () => m.writeTerms(await m.classifyTerms(actions), 'tester'));
    await terms([{ action: 'set', artistId: artist.id, isrc: T1, recoveryPercent: '0', from: '2026-07' }]);
    await terms([{ action: 'set', artistId: artist.id, isrc: T1, recoveryPercent: '50', from: '2026-08', bearerSublabelId: other }]);
    r = await f.sublabelReport(sub);
    expect(r.ads.map((a) => [a.isrc, a.month, a.amount, a.unrecovered])).toEqual([
      [T1, '2026-07', '40', '40'],
      [T2, '2026-07', '10', '10'],
    ]);
    expect([r.adsTotal, r.total.amount, r.amountAfterAds]).toEqual(['50', '27.5', '-22.5']);
    // Sub Q has no term on T1, its rule brings the ISRC into its report: half of August's 6 is not returned
    const q = await f.sublabelReport(other);
    expect([q.rows, q.ads.map((a) => [a.isrc, a.month, a.amount, a.unrecovered]), q.adsTotal]).toEqual([[], [[T1, '2026-08', '6', '3']], '3']);
    // the expense card names the pieces and their bearers; Σ pieces = unrecovered
    const card = await f.getAd(created[2]!.id);
    expect(card.allocation?.pieces.map((x) => [x.cause, x.bearer.kind, x.bearer.name, x.amount.toFixed()])).toEqual([['term', 'sublabel', 'Sub Q', '3']]);
    expect(card.allocation?.unrecovered.toFixed()).toBe('3');
    const noSplit = await f.getAd(created[1]!.id);
    expect(noSplit.allocation?.pieces.map((x) => [x.cause, x.bearer.kind, x.bearer.name, x.amount.toFixed()])).toEqual([['no_split', 'sublabel', 'Sub R', '10']]);
    // the money never reads the bearer: the artist is charged the same whoever bears the rest
    expect((await f.ownerBalance(artist.ownerId!)).total.adsCharged.toFixed()).toBe('3');
  });

  it('hints the tracks under the strings learned from the sublabel\'s own tracks, in months no term covers', async () => {
    const { f, sub, appendix } = await world();
    const item = (isrc: string, title: string, from: string, to: string, months: number, net: string) => ({
      isrc,
      title,
      labelStrings: [{ labelString: 'Sub R Records', from, to }],
      from,
      to,
      months,
      net,
    });
    // no term yet: the sublabel knows no string, so no hint (we never match a sublabel by its name)
    expect(await f.sublabelSuggestions()).toEqual({ month: null, groups: [] });
    // a term on T1 from 2026-08 teaches the string: T1's July and T2 are hints
    await f.addSublabelTerms(sub, { percent: '50', validFrom: '2026-08', documentId: appendix, items: [{ isrc: T1 }] }, { dryRun: false }, 'tester');
    expect(await f.sublabelSuggestions()).toEqual({
      month: null,
      groups: [
        {
          sublabelId: sub,
          sublabelName: 'Sub R',
          net: '140',
          items: [item(T1, 'Song 1', '2026-07', '2026-07', 1, '100'), item(T2, 'Song 2', '2026-07', '2026-07', 1, '40')],
        },
      ],
    });
    // one month
    expect((await f.sublabelSuggestions('2026-08')).groups).toEqual([]);
    expect((await f.sublabelSuggestions('2026-07')).groups[0]?.items.map((x) => [x.isrc, x.net])).toEqual([
      [T1, '100'],
      [T2, '40'],
    ]);
    await f.addSublabelTerms(sub, { percent: '50', validFrom: '2026-07', items: [{ isrc: T2 }] }, { dryRun: false }, 'tester');
    expect((await f.sublabelSuggestions()).groups[0]?.items.map((x) => x.isrc)).toEqual([T1]);
  });


});
