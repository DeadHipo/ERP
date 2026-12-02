import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Case, I } from './helpers/golden-case';
import { approvedDoc } from './helpers/fixtures';
import { testStack } from './helpers/test-sources';
import { TMP } from './helpers/tmp-root';
import { calculate, type Calculation } from '../src/facade/calculation';
import { openFacade } from '../src/facade';
import { openModules } from '../src/facade/modules';
import { orgScope } from '../src/shared/org-scope';
import { ZERO_SPLITS_DOCUMENT_TITLE } from '../src/facade/zero-splits-source';
import { BUYOUT_FROM_START, type BuyoutItemInput } from '../src/modules/buyouts';
import { pubV2Source } from '../src/facade/publishing-source';
import { tmpPath } from './helpers/fixtures';
import ExcelJS from 'exceljs';
import { Decimal } from '../src/shared/money';

// D-321: the buyout registry and the money (SPEC B3, rewritten for section C: the buyout is the master layer
// `layers/buyout.ts` after the carves, the splits are read as signed everywhere). The money of the seller's share goes
// to the label from the month of the start date; the split in the database stays as it was signed. Hand-computed,
// synthetic names and ISRCs only.

const text = (x: unknown) => JSON.stringify(x, (k, v: unknown) => (k === 'calculatedAt' ? undefined : v));
const MONTHS = ['2026-02', '2026-03', '2026-04'];

/** A 25 / B 25 / label 50 on I(1) from 2025-01; one Believe file of 100 per month February to April 2026. */
async function world(extra: (c: Case) => Promise<void> = async () => undefined, isrcs = [I(1)]) {
  const c = await Case.start();
  await c.person('A', 'B');
  await c.track(I(1));
  await extra(c);
  for (const m of MONTHS) await c.load(m, isrcs.map((isrc) => ({ isrc, net: '100' })));
  return c;
}

async function buy(c: Case, seller: string, items: Omit<BuyoutItemInput, 'artistId'>[], o: { documentId?: string | null; owner?: string } = {}) {
  const b = c.f.modules.buyouts;
  const deal = await b.createDeal({ ownerId: c.owners.get(o.owner ?? seller) as string, documentId: o.documentId ?? null, createdBy: 'tester' });
  const added = await b.addItems(deal.id, items.map((i) => ({ ...i, artistId: c.id(seller) })), 'tester');
  return { deal, items: added };
}

/** The amount per pseudonym of every month of I(1). */
async function perMonth(c: Case, isrc = I(1)) {
  const out: Record<string, Record<string, string>> = {};
  for (const m of MONTHS) out[m] = (await c.amounts(isrc, m)).amounts;
  return out;
}

describe('the buyout registry in the money (D-321, the layer of section C)', () => {
  it('case 1: A bought whole from 2026-03: before March A gets 25, from March A 0, B 25, the label 75; the split in the database unchanged', async () => {
    const c = await world(async (c) => {
      await c.split(I(1), [['A', '25'], ['B', '25']], { from: '2025-01-01' });
    });
    const before = await c.f.modules.splits.listSplits({ isrc: I(1) });
    await buy(c, 'A', [{ isrc: I(1), buyoutDate: '2026-03-01' }]);
    expect(await perMonth(c)).toEqual({
      '2026-02': { A: '25', B: '25' },
      '2026-03': { B: '25' },
      '2026-04': { B: '25' },
    });
    expect((await c.row('2026-02')).ours).toBe('50');
    expect((await c.row('2026-03')).ours).toBe('75');
    expect((await c.row('2026-04')).ours).toBe('75');
    // the signed split is untouched and read as it is (section C: no version is cut); the screen read marks A's row
    expect(await c.f.modules.splits.listSplits({ isrc: I(1) })).toEqual(before);
    const id = before[0]?.id as string;
    const shown = (await c.f.listSplits({ isrc: I(1) })).items;
    expect(shown.map((s) => [s.id, s.validFrom, s.validTo, s.shares.map((x) => [c.names.get(x.artistId), x.percent, x.buyout?.signedPercent ?? null])])).toEqual([
      [id, '2025-01-01', null, [['A', '0', '25'], ['B', '25', null]]],
    ]);
    await c.verify();
  });

  it('case 2: from the start: A 0 in every month; what A was already paid becomes a negative position, no error', async () => {
    const c = await world(async (c) => {
      await c.split(I(1), [['A', '25'], ['B', '25']], { from: '2025-01-01' });
    });
    const owner = c.owners.get('A') as string;
    const op = await c.f.createPayout(owner, { labelId: c.f.testLabels['0to8'] });
    expect(op.amountCents).toBe(7500);
    await c.f.attachPaymentProof(op.id, { fileRef: 'dummy://proof.pdf' });
    await buy(c, 'A', [{ isrc: I(1), buyoutDate: '2026-03-01', startDate: BUYOUT_FROM_START }]);
    expect(await perMonth(c)).toEqual({
      '2026-02': { B: '25' },
      '2026-03': { B: '25' },
      '2026-04': { B: '25' },
    });
    const b = await c.f.ownerBalance(owner);
    expect(b.total.earned.toFixed()).toBe('0');
    expect(b.total.paid.toFixed()).toBe('75');
    expect(b.artists.find((a) => a.pseudonym === 'A')?.position.toFixed()).toBe('-75');
    expect(b.total.payableShown.toFixed()).toBe('0');
    await c.verify();
  });

  it('case 3: a part: 25 bought 12 → 13; a later version 30 → 18; an item of a pseudonym not in the split does nothing', async () => {
    const c = await world(async (c) => {
      await c.person('C');
      await c.split(I(1), [['A', '25'], ['B', '25']], { from: '2025-01-01' });
      await c.f.changeSplit({ isrc: I(1), from: '2026-04-01', shares: [{ artistId: c.id('A'), percent: '30' }, { artistId: c.id('B'), percent: '10' }], documentId: c.appendix });
    });
    await buy(c, 'A', [{ isrc: I(1), buyoutDate: '2025-06-10', startDate: '2025-01-01', boughtPoints: '12' }]);
    await buy(c, 'C', [{ isrc: I(1), buyoutDate: '2025-06-10', startDate: BUYOUT_FROM_START }]);
    expect(await perMonth(c)).toEqual({
      '2026-02': { A: '13', B: '25' },
      '2026-03': { A: '13', B: '25' },
      '2026-04': { A: '18', B: '10' },
    });
    expect((await c.row('2026-02')).ours).toBe('62');
    expect((await c.row('2026-04')).ours).toBe('72');
    await c.verify();
  });

  it('case 4: a version from before the start month is not cut (section C): the index and the lists know the one version; a change after the bound writes as signed', async () => {
    const c = await world(async (c) => {
      await c.split(I(1), [['A', '25'], ['B', '25']], { from: '2025-01-01' });
    });
    await buy(c, 'A', [{ isrc: I(1), buyoutDate: '2026-03-20' }]);
    const [first] = await c.f.modules.splits.listSplits({ isrc: I(1) });
    const id = first?.id as string;
    expect([first?.validFrom, first?.validTo]).toEqual(['2025-01-01', null]);
    expect((await c.f.modules.splits.index()).at(I(1), '2026-04-01')?.splitId).toBe(id);
    expect((await c.f.modules.splits.listSplits({ artistId: c.id('A') })).map((x) => x.id)).toEqual([id]);
    expect(await perMonth(c)).toEqual({ '2026-02': { A: '25', B: '25' }, '2026-03': { B: '25' }, '2026-04': { B: '25' } });
    // the version takes every write as before (no piece id exists)
    const confirmed = await c.f.confirmSplit(id, c.appendix);
    expect(confirmed.id).toBe(id);
    await c.f.changeSplit({ isrc: I(1), from: '2026-04-01', shares: [{ artistId: c.id('A'), percent: '25' }, { artistId: c.id('B'), percent: '30' }], documentId: c.appendix });
    expect(await perMonth(c)).toEqual({ '2026-02': { A: '25', B: '25' }, '2026-03': { B: '25' }, '2026-04': { B: '30' } });
    await c.verify();
  });

  it('case 5: the MC row and B keep their money; a participation artist_share from A keeps its part (section C: the carves run on the signed split, the buyout after them)', async () => {
    const c = await world(async (c) => {
      await c.person('M', 'P');
      await c.f.createSplit({
        isrc: I(1),
        validFrom: '2025-01-01',
        shares: [
          { artistId: c.id('A'), percent: '25' },
          { artistId: c.id('B'), percent: '25' },
          { artistId: c.id('M'), percent: '10', isMc: true },
        ],
        documentId: c.appendix,
      });
      await c.part(I(1), 'P', '20', 'bucket', 'artist_share', { from: 'A', validFrom: '2025-01-01' });
    });
    expect((await c.amounts(I(1), '2026-02')).amounts).toEqual({ A: '20', B: '25', M: '10', P: '5' });
    await buy(c, 'A', [{ isrc: I(1), buyoutDate: '2026-03-01', startDate: BUYOUT_FROM_START }]);
    // before section C the overlay zeroed A first and P got 0 (ours 65); now P keeps its 5 and A's 20 goes to the label
    expect((await c.amounts(I(1), '2026-02')).amounts).toEqual({ B: '25', M: '10', P: '5' });
    expect((await c.row('2026-02')).ours).toBe('60');
    await c.verify();
  });

  it('case 6: a row under an id merged into the seller is bought too', async () => {
    const c = await world(async (c) => {
      await c.second('A2', 'A');
      await c.split(I(1), [['A2', '25'], ['B', '25']], { from: '2025-01-01' });
      await c.f.modules.owners.mergeArtists(c.id('A2'), c.id('A'), 'same person');
    });
    expect((await c.amounts(I(1), '2026-02')).amounts).toEqual({ A: '25', B: '25' });
    await buy(c, 'A', [{ isrc: I(1), buyoutDate: '2026-03-01' }]);
    expect(await perMonth(c)).toEqual({
      '2026-02': { A: '25', B: '25' },
      '2026-03': { B: '25' },
      '2026-04': { B: '25' },
    });
    // the item named by the merged id acts the same
    const c2 = await world(async (c2) => {
      await c2.second('A2', 'A');
      await c2.split(I(1), [['A2', '25'], ['B', '25']], { from: '2025-01-01' });
      await c2.f.modules.owners.mergeArtists(c2.id('A2'), c2.id('A'), 'same person');
    });
    const deal = await c2.f.modules.buyouts.createDeal({ ownerId: c2.owners.get('A') as string, createdBy: 'tester' });
    await c2.f.modules.buyouts.addItems(deal.id, [{ isrc: I(1), artistId: c2.id('A2'), buyoutDate: '2026-04-01' }], 'tester');
    expect(await perMonth(c2)).toEqual({
      '2026-02': { A: '25', B: '25' },
      '2026-03': { A: '25', B: '25' },
      '2026-04': { B: '25' },
    });
  });

  it('case 7: start 15.03, buyout 20.04: A 0 from the March report; cancelling the item gives A its share back in every month', async () => {
    const c = await world(async (c) => {
      await c.split(I(1), [['A', '25'], ['B', '25']], { from: '2025-01-01' });
    });
    const { items } = await buy(c, 'A', [{ isrc: I(1), buyoutDate: '2026-04-20', startDate: '2026-03-15' }]);
    expect(await perMonth(c)).toEqual({
      '2026-02': { A: '25', B: '25' },
      '2026-03': { B: '25' },
      '2026-04': { B: '25' },
    });
    await c.f.modules.buyouts.cancelItem(items[0]?.id as string, { by: 'tester', reason: 'wrong pair' });
    expect(await perMonth(c)).toEqual({
      '2026-02': { A: '25', B: '25' },
      '2026-03': { A: '25', B: '25' },
      '2026-04': { A: '25', B: '25' },
    });
  });

  it('case 8: a deal with a document not approved does not act; approved it acts; a deal without a document acts', async () => {
    const c = await world(async (c) => {
      await c.split(I(1), [['A', '25'], ['B', '25']], { from: '2025-01-01' });
    });
    const o = c.f.modules.owners;
    const doc = await o.createDocument({ kind: 'buyout', title: 'Buyout A', fileRef: 'dummy://buyout.pdf', ownerId: c.owners.get('A') as string, requiresApproval: true });
    await buy(c, 'A', [{ isrc: I(1), buyoutDate: '2026-03-01' }], { documentId: doc.id });
    expect((await c.amounts(I(1), '2026-03')).amounts).toEqual({ A: '25', B: '25' });
    await o.approveDocument(doc.id, 'manager');
    expect((await c.amounts(I(1), '2026-03')).amounts).toEqual({ B: '25' });
    // a new file takes the approval off (owners.attachFile): the item stops acting, until approved again
    await o.attachFile(doc.id, 'dummy://buyout-v2.pdf');
    expect((await c.amounts(I(1), '2026-03')).amounts).toEqual({ A: '25', B: '25' });
    await o.approveDocument(doc.id, 'manager');
    expect((await c.amounts(I(1), '2026-03')).amounts).toEqual({ B: '25' });
    // B without a document: «waiting for the contract» acts
    await buy(c, 'B', [{ isrc: I(1), buyoutDate: '2026-04-01' }]);
    expect((await c.amounts(I(1), '2026-04')).amounts).toEqual({});
  });

  it('case 9: without acting items calculate() is byte for byte the one before (a deal without items, a cancelled item, a deal of a not approved document)', async () => {
    const c = await world(async (c) => {
      await c.person('C');
      await c.split(I(1), [['A', '25'], ['B', '25']], { from: '2025-01-01' });
      await c.f.changeSplit({ isrc: I(1), from: '2026-03-01', shares: [{ artistId: c.id('A'), percent: '30' }, { artistId: c.id('C'), percent: '5', isMc: true }], documentId: c.appendix });
      await c.track(I(2));
      await c.split(I(2), [['A', '10'], ['B', '20']], { from: '2025-01-01' });
    }, [I(1), I(2)]);
    const calc = async () => text(await calculate({ ...c.f.modules, db: c.f.db }));
    const before = await calc();
    const overview = text({ ...(await c.f.overview()), signals: undefined });
    const b = c.f.modules.buyouts;
    await b.createDeal({ ownerId: c.owners.get('A') as string, createdBy: 'tester' });
    const { items } = await buy(c, 'A', [{ isrc: I(1), buyoutDate: '2026-03-01' }]);
    await b.cancelItem(items[0]?.id as string, { by: 'tester', reason: 'test' });
    const doc = await c.f.modules.owners.createDocument({ kind: 'buyout', title: 'Not approved', fileRef: 'dummy://x.pdf', ownerId: null, requiresApproval: true });
    await buy(c, 'B', [{ isrc: I(1), buyoutDate: '2026-03-01' }], { documentId: doc.id });
    const cancelled = await buy(c, 'C', [{ isrc: I(1), buyoutDate: '2026-03-01' }]);
    await b.cancelDeal(cancelled.deal.id, { by: 'tester', reason: 'test' });
    expect(await calc()).toBe(before);
    expect(text({ ...(await c.f.overview()), signals: undefined })).toBe(overview);
    // an acting item on another ISRC: the units of I(1) stay byte for byte, I(2) changes
    const unitsOf = async (isrc: string) => text((await calculate({ ...c.f.modules, db: c.f.db })).units.filter((u) => u.isrc === isrc));
    const i1 = await unitsOf(I(1));
    const i2 = await unitsOf(I(2));
    await buy(c, 'B', [{ isrc: I(2), buyoutDate: '2026-02-01', startDate: BUYOUT_FROM_START }]);
    expect(await unitsOf(I(1))).toBe(i1);
    expect(await unitsOf(I(2))).not.toBe(i2);
    expect((await c.amounts(I(2), '2026-03')).amounts).toEqual({ A: '10' });
  });

  it('case 12: the items of a dry run (`modules.buyoutItems`, D-323) reach calculate() in memory: nothing written, the money as with the stored item', async () => {
    const c = await world(async (c) => {
      await c.split(I(1), [['A', '25'], ['B', '25']], { from: '2025-01-01' });
    });
    const stack = await testStack();
    const item = { itemId: 'mem-1', dealId: 'mem-deal', isrc: I(1), artistId: c.id('A'), boughtPoints: '5', buyoutDate: '2026-03-01', startDate: '2026-03-01', ownerId: c.owners.get('A') as string, labelId: null, documentId: null };
    const dry = openFacade({ db: stack.db, orgId: stack.orgId, dataDir: '/nonexistent', payoutThresholdCents: 0, sources: c.f.modules.sources, modules: { buyoutItems: () => Promise.resolve([item]) } });
    const amounts = async (f: { modules: typeof dry.modules; db: typeof dry.db }) =>
      (await calculate({ ...f.modules, db: f.db })).units.map((u) => [u.reportingMonth, u.allocations.map((a) => `${c.names.get(a.artistId) ?? '?'} ${a.amount.toFixed()}`).join(', '), u.ours.toFixed()]);
    expect(await amounts(dry)).toEqual([
      ['2026-02', 'A 25, B 25', '50'],
      ['2026-03', 'A 20, B 25', '55'],
      ['2026-04', 'A 20, B 25', '55'],
    ]);
    expect(await c.f.modules.buyouts.listDeals()).toEqual([]);
    // the same item stored acts the same
    await buy(c, 'A', [{ isrc: I(1), buyoutDate: '2026-03-01', boughtPoints: '5' }]);
    expect(await amounts(c.f)).toEqual(await amounts(dry));
  });

  it('case 11: the edit form sees the signed shares (the module reads them as signed); changeSplit after a buyout writes the signed shares, not 0', async () => {
    const c = await world(async (c) => {
      await c.split(I(1), [['A', '25'], ['B', '25']], { from: '2025-01-01' });
    });
    await buy(c, 'A', [{ isrc: I(1), buyoutDate: '2026-02-01' }]);
    const form = await c.f.modules.splits.listSplits({ isrc: I(1) });
    expect(form.map((s) => s.shares.map((x) => [c.names.get(x.artistId), x.percent]))).toEqual([[['A', '25'], ['B', '25']]]);
    // the operator changes B from April with the shares of the form
    const shares = (form[0]?.shares ?? []).map((x) => ({ artistId: x.artistId, percent: x.artistId === c.id('B') ? '20' : x.percent }));
    await c.f.changeSplit({ isrc: I(1), from: '2026-04-01', shares, documentId: c.appendix });
    const raw = await c.f.modules.splits.listSplits({ isrc: I(1) });
    expect(raw.map((s) => [s.validFrom, s.shares.map((x) => [c.names.get(x.artistId), x.percent])])).toEqual([
      ['2025-01-01', [['A', '25'], ['B', '25']]],
      ['2026-04-01', [['A', '25'], ['B', '20']]],
    ]);
    expect((await c.amounts(I(1), '2026-04')).amounts).toEqual({ B: '20' });
  });
});

describe('case 10: the registry «whole share, from the start» = the buyout list of D-320 in money, except where a carve took from the seller', () => {
  afterEach(() => {
    process.env.ZERO_SPLITS_FILE = '';
    process.env.ZERO_BUYOUTS_FILE = '';
  });

  const version = (id: string, n: number, from: string, people: [string | null, string, boolean?][]) => ({
    id,
    version: n,
    status: 'current',
    effectiveFrom: from,
    effectiveTo: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    participants: people.map(([participantId, sharePercent, isLabelShare]) => ({ participantId, sharePercent, isLabelShare: isLabelShare ?? false })),
  });

  /** B / C / ours per unit, and the C reasons. */
  const money = (calc: Calculation) =>
    calc.units
      .map((u) => {
        const sum = (cat: 'B' | 'C') => u.allocations.filter((a) => a.category === cat).reduce((s, a) => s.add(a.amount), u.net.sub(u.net)).toFixed();
        return `${u.account}|${u.isrc}|${u.reportingMonth}|${u.salesMonth}|${u.labelName} B=${sum('B')} C=${sum('C')} ours=${u.ours.toFixed()} label=${u.labelShare.toFixed()}/${u.labelShareCategory}`;
      })
      .sort();
  /** The money of every pseudonym per unit (a row with 0 counts like an absent one). */
  const perArtist = (calc: Calculation) => {
    const out = new Map<string, string>();
    for (const u of calc.units)
      for (const a of u.allocations) {
        const k = `${u.isrc}|${u.reportingMonth}|${a.artistId}|${a.category}|${a.reason ?? ''}`;
        out.set(k, (out.has(k) ? a.amount.add(out.get(k) as string) : a.amount).toFixed());
      }
    return [...out].filter(([, v]) => v !== '0').sort();
  };

  it('a world with ZERO_SPLITS_FILE + ZERO_BUYOUTS_FILE and the same world with registry items instead of the file: equal B / C / ours per unit and owner balances on the ISRCs without a carve from the seller; on the ISRC with a pool the difference is exactly the fix of section C', async () => {
    const c = await Case.start();
    await c.person('A', 'B', 'C', 'P');
    await c.second('A2', 'A');
    for (const i of [I(1), I(2)]) await c.track(i);
    // the module's own split of I(3) (outside the download): the registry acts there too, the file does not
    await c.track(I(3));
    await c.split(I(3), [['B', '40']], { from: '2025-01-01' });
    // a pool of 7 % of net on I(2) (the module's participation): the file drops C's row, so A bears it all; the registry
    // keeps C's signed row through the carves, so C bears its part pro rata before the buyout moves C's rest
    await c.part(I(2), 'P', '7', 'net', 'artist_pool', { validFrom: '2025-01-01' });
    const f0 = c.f;
    await f0.setZeroParticipants(
      [
        { zeroParticipantId: 'zA', zeroName: 'A', artistId: c.id('A'), source: 'manual' },
        { zeroParticipantId: 'zA2', zeroName: 'A2', artistId: c.id('A2'), source: 'manual' },
        { zeroParticipantId: 'zB', zeroName: 'B', artistId: c.id('B'), source: 'manual' },
        { zeroParticipantId: 'zC', zeroName: 'C', artistId: c.id('C'), source: 'manual' },
      ],
      'tester',
    );
    const d = await f0.modules.owners.createDocument({ kind: 'label_decision', title: ZERO_SPLITS_DOCUMENT_TITLE, fileRef: 'dummy://zero.pdf', ownerId: null, requiresApproval: false });
    expect(d.status).toBe('approved');
    await f0.modules.owners.mergeArtists(c.id('A2'), c.id('A'), 'same person');
    for (const m of MONTHS) await c.load(m, [{ isrc: I(1), net: '100' }, { isrc: I(2), net: '60' }, { isrc: I(3), net: '10' }]);

    const dir = join(TMP, 'buyouts-d320');
    mkdirSync(dir, { recursive: true });
    const stamp = Date.now();
    const splitsFile = join(dir, `history-${stamp}.jsonl`);
    writeFileSync(
      splitsFile,
      [
        { trackId: 't1', isrc: I(1), splits: [version('v1', 1, '1970-01-01T00:00:00.000Z', [[null, '50', true], ['zA', '25'], ['zB', '25']]), version('v2', 2, '2026-03-05T00:00:00.000Z', [[null, '30', true], ['zA2', '30'], ['zB', '30'], ['zC', '10']])] },
        { trackId: 't2', isrc: I(2), splits: [version('w1', 1, '1970-01-01T00:00:00.000Z', [['zA', '50'], ['zC', '20']])] },
      ]
        .map((l) => JSON.stringify(l))
        .join('\n') + '\n',
    );
    const buyoutsFile = join(dir, `buyouts-${stamp}.csv`);
    writeFileSync(buyoutsFile, `isrc;artist_id;pseudonym\n${I(1)};${c.id('A')};A\n${I(2)};${c.id('C')};C\n`);

    const stack = await testStack();
    const open = () => openFacade({ db: stack.db, orgId: stack.orgId, dataDir: dir, payoutThresholdCents: 0, sources: c.f.modules.sources }); // the sources of the world (a new testSources() would reset the loaded files)
    const names = ['A', 'B', 'C', 'P'];
    const snapshot = async (f: ReturnType<typeof open>) => {
      const calc = await calculate({ ...f.modules, db: f.db });
      const balances: Record<string, string> = {};
      const earned: Record<string, string> = {};
      for (const n of names) {
        const b = await f.ownerBalance(c.owners.get(n) as string);
        balances[n] = text(b);
        earned[n] = b.total.earned.toFixed();
      }
      return { money: money(calc), artists: perArtist(calc), balances, earned };
    };
    const off = (xs: string[], isrc: string) => xs.filter((x) => !x.includes(`|${isrc}|`));
    const on = (xs: string[], isrc: string) => xs.filter((x) => x.includes(`|${isrc}|`));
    const offA = (xs: [string, string][], isrc: string) => xs.filter(([k]) => !k.startsWith(`${isrc}|`));
    const onA = (xs: [string, string][], isrc: string) => xs.filter(([k]) => k.startsWith(`${isrc}|`));

    // world 1: the buyout list of the report processor (D-320)
    process.env.ZERO_SPLITS_FILE = splitsFile;
    process.env.ZERO_BUYOUTS_FILE = buyoutsFile;
    const listWorld = await snapshot(open());
    // the list really takes something: A and C get nothing on their listed ISRC
    expect(listWorld.artists.filter(([k]) => k.startsWith(`${I(1)}|`) && k.includes(`|${c.id('A')}|`))).toEqual([]);

    // world 2: the same splits, no list, registry items «whole share, from the start» on the same pairs
    const b = f0.modules.buyouts;
    const dealA = await b.createDeal({ ownerId: c.owners.get('A') as string, createdBy: 'tester' });
    await b.addItems(dealA.id, [{ isrc: I(1), artistId: c.id('A'), buyoutDate: '2026-01-01', startDate: BUYOUT_FROM_START }], 'tester');
    const dealC = await b.createDeal({ ownerId: c.owners.get('C') as string, createdBy: 'tester' });
    await b.addItems(dealC.id, [{ isrc: I(2), artistId: c.id('C'), buyoutDate: '2026-01-01', startDate: BUYOUT_FROM_START }], 'tester');
    process.env.ZERO_BUYOUTS_FILE = '';
    const registryWorld = await snapshot(open());

    // no carve from the seller (I(1), I(3)): byte for byte the list
    expect(off(registryWorld.money, I(2))).toEqual(off(listWorld.money, I(2)));
    expect(offA(registryWorld.artists, I(2))).toEqual(offA(listWorld.artists, I(2)));
    for (const n of ['B', 'C']) expect(registryWorld.balances[n], n).toEqual(listWorld.balances[n]);
    // P (the pool, a participation of I(2)) earns the same; only the period figures of its ISRC (others, ours) move by the fix
    expect(registryWorld.earned.P).toBe(listWorld.earned.P);
    // the pool on I(2), net 60 a month: the list: A 30 bears the pool 4.2 alone → A 25.8, ours 30; the registry: rows
    // A 30 / C 12 bear it pro rata (A 3, C 1.2) → A 27, C's 10.8 to the label → ours 28.8: A +1.2 a month, ours −1.2
    const units = (w: typeof listWorld) => on(w.money, I(2)).map((x) => x.replace(/^[^|]+\|/, ''));
    expect(units(listWorld)).toEqual(MONTHS.map((m) => `${I(2)}|${m}|${m}|Test Label B=30 C=0 ours=30 label=30/ours`));
    expect(units(registryWorld)).toEqual(MONTHS.map((m) => `${I(2)}|${m}|${m}|Test Label B=31.2 C=0 ours=28.8 label=28.8/ours`));
    const amountOf = (w: typeof listWorld, who: string) => onA(w.artists, I(2)).filter(([k]) => k.includes(`|${c.id(who)}|`)).map(([, v]) => v);
    expect(amountOf(listWorld, 'A')).toEqual(['25.8', '25.8', '25.8']);
    expect(amountOf(registryWorld, 'A')).toEqual(['27', '27', '27']);
    expect([amountOf(listWorld, 'P'), amountOf(registryWorld, 'P')]).toEqual([['4.2', '4.2', '4.2'], ['4.2', '4.2', '4.2']]);
    expect(new Decimal(registryWorld.earned.A as string).sub(listWorld.earned.A as string).toFixed()).toBe('3.6');

    // and the registry over the list changes nothing (both at once: the list already took the seller's row)
    process.env.ZERO_BUYOUTS_FILE = buyoutsFile;
    const both = await snapshot(open());
    expect(both).toEqual(listWorld);
  });
});

describe('the buyouts module (D-321)', () => {
  it('CRUD: a deal with items, the document, the note; cancelling a deal cancels its items; lists by owner, pseudonym, ISRC and state', async () => {
    const c = await Case.start();
    await c.person('A', 'B');
    const b = c.f.modules.buyouts;
    const owner = c.owners.get('A') as string;
    const deal = await b.createDeal({ ownerId: owner, note: '  first ', createdBy: 'tester' });
    expect(deal).toMatchObject({ ownerId: owner, documentId: null, note: 'first', active: true, items: [] });
    const items = await b.addItems(
      deal.id,
      [
        { isrc: 'qztst2600001', artistId: c.id('A'), buyoutDate: '2026-03-20' },
        { isrc: I(2), artistId: c.id('A'), buyoutDate: '2026-03-20', startDate: BUYOUT_FROM_START, boughtPoints: '12.500000', source: 'migration' },
      ],
      'tester',
    );
    expect(items.map((i) => [i.isrc, i.startDate, i.boughtPoints, i.source])).toEqual([
      [I(1), '2026-03-20', null, 'manual'],
      [I(2), '1970-01-01', '12.5', 'migration'],
    ]);
    const doc = await approvedDoc(c.f, 'buyout', owner);
    const updated = await b.updateDeal(deal.id, { documentId: doc.id, note: null, labelId: c.f.testLabels['0to8'] });
    expect(updated).toMatchObject({ documentId: doc.id, note: null, labelId: c.f.testLabels['0to8'] });
    expect(updated.items.map((i) => i.boughtPoints)).toEqual([null, '12.5']);
    expect((await b.activeItems()).map((i) => [i.isrc, i.documentId, i.ownerId])).toEqual([
      [I(1), doc.id, owner],
      [I(2), doc.id, owner],
    ]);
    // one deal per document
    await expect(b.createDeal({ ownerId: owner, documentId: doc.id, createdBy: 'tester' })).rejects.toMatchObject({ code: 'buyout_document_used', statusCode: 409 });
    const other = await b.createDeal({ ownerId: c.owners.get('B') as string, createdBy: 'tester' });
    await b.addItems(other.id, [{ isrc: I(3), artistId: c.id('B'), buyoutDate: '2026-01-01' }], 'tester');
    expect((await b.listDeals({ ownerId: owner })).map((d) => d.id)).toEqual([deal.id]);
    expect((await b.listDeals({ artistId: c.id('B') })).map((d) => d.id)).toEqual([other.id]);
    expect((await b.listDeals({ isrc: I(2) })).map((d) => d.id)).toEqual([deal.id]);
    // cancel: the reason is required; the items go with the deal; a cancelled deal takes no change
    await expect(b.cancelDeal(deal.id, { by: 'tester', reason: ' ' })).rejects.toMatchObject({ code: 'reason_required' });
    const cancelled = await b.cancelDeal(deal.id, { by: 'tester', reason: 'wrong deal' });
    expect(cancelled).toMatchObject({ active: false, cancelledBy: 'tester', cancelReason: 'wrong deal' });
    expect(cancelled.items.map((i) => [i.active, i.cancelReason])).toEqual([
      [false, 'wrong deal'],
      [false, 'wrong deal'],
    ]);
    expect((await b.activeItems()).map((i) => i.isrc)).toEqual([I(3)]);
    expect((await b.listDeals({ state: 'active' })).map((d) => d.id)).toEqual([other.id]);
    expect((await b.listDeals({ state: 'cancelled' })).map((d) => d.id)).toEqual([deal.id]);
    await expect(b.addItems(deal.id, [{ isrc: I(4), artistId: c.id('A'), buyoutDate: '2026-01-01' }], 'tester')).rejects.toMatchObject({ code: 'buyout_cancelled' });
    await expect(b.updateDeal(deal.id, { note: 'x' })).rejects.toMatchObject({ code: 'buyout_cancelled' });
    await expect(b.getDeal('nope')).rejects.toMatchObject({ code: 'not_found' });
  });

  it('the key (ISRC, pseudonym, buyout date) is unique among the live items; a cancelled one frees it; the checks of an item', async () => {
    const c = await Case.start();
    await c.person('A');
    const b = c.f.modules.buyouts;
    const deal = await b.createDeal({ ownerId: c.owners.get('A') as string, createdBy: 'tester' });
    const item = { isrc: I(1), artistId: c.id('A'), buyoutDate: '2026-03-01' };
    const [first] = await b.addItems(deal.id, [item], 'tester');
    await expect(b.addItems(deal.id, [item], 'tester')).rejects.toMatchObject({ code: 'buyout_item_exists', statusCode: 409 });
    await expect(b.addItems(deal.id, [{ ...item, buyoutDate: '2026-04-01' }, { ...item, buyoutDate: '2026-04-01' }], 'tester')).rejects.toMatchObject({ code: 'buyout_item_exists' });
    // a second tranche (another buyout date) is another item
    await b.addItems(deal.id, [{ ...item, buyoutDate: '2026-05-01', boughtPoints: '5' }], 'tester');
    await b.cancelItem(first?.id as string, { by: 'tester', reason: 'again' });
    await expect(b.cancelItem(first?.id as string, { by: 'tester', reason: 'again' })).rejects.toMatchObject({ code: 'buyout_cancelled' });
    expect((await b.addItems(deal.id, [item], 'tester')).length).toBe(1);
    // the database keeps the key too (a raw insert of a duplicate live item)
    const { pg } = await testStack();
    await expect(
      pg.pool.query(
        `INSERT INTO buyouts.items (org_id, id, deal_id, isrc, artist_id, buyout_date, start_date, source, created_by) VALUES ($1, 'dup', $2, $3, $4, '2026-03-01', '2026-03-01', 'manual', 't')`,
        [c.f.orgId, deal.id, I(1), c.id('A')],
      ),
    ).rejects.toMatchObject({ code: '23505' });
    // the start never after the buyout date (the service and the CHECK of the table)
    await expect(b.addItems(deal.id, [{ ...item, buyoutDate: '2026-03-01', startDate: '2026-03-02' }], 'tester')).rejects.toMatchObject({ code: 'start_after_buyout' });
    await expect(
      pg.pool.query(
        `INSERT INTO buyouts.items (org_id, id, deal_id, isrc, artist_id, buyout_date, start_date, source, created_by) VALUES ($1, 'late', $2, $3, $4, '2026-03-01', '2026-03-02', 'manual', 't')`,
        [c.f.orgId, deal.id, I(2), c.id('A')],
      ),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(b.addItems(deal.id, [{ ...item, isrc: I(6), boughtPoints: '0' }], 'tester')).rejects.toMatchObject({ code: 'invalid_points' });
    await expect(b.addItems(deal.id, [{ ...item, isrc: I(6), boughtPoints: '100.5' }], 'tester')).rejects.toMatchObject({ code: 'invalid_points' });
    await expect(b.addItems(deal.id, [{ ...item, isrc: I(6), source: 'other' as never }], 'tester')).rejects.toMatchObject({ code: 'invalid_source', statusCode: 400 });
    await expect(b.addItems(deal.id, [{ ...item, isrc: 'bad' }], 'tester')).rejects.toMatchObject({ statusCode: 400 });
    await expect(b.addItems(deal.id, [], 'tester')).rejects.toMatchObject({ code: 'items_required' });
  });

  it('two organizations: a deal of one is unknown to the other, and its items never act there', async () => {
    const c = await Case.start();
    await c.person('A');
    const stack = await testStack();
    const { createOrgsService } = await import('../src/orgs/service');
    const orgB = await createOrgsService(stack.db).createOrganization({ name: `Org B buyouts ${Date.now()}`, createdBy: 'tests' });
    const fb = { modules: openModules(stack.db, orgScope(orgB.id), { publishingDir: join(TMP, 'org-b-buyouts') }) };
    const deal = await c.f.modules.buyouts.createDeal({ ownerId: c.owners.get('A') as string, createdBy: 'tester' });
    await c.f.modules.buyouts.addItems(deal.id, [{ isrc: I(1), artistId: c.id('A'), buyoutDate: '2026-01-01' }], 'tester');
    await expect(fb.modules.buyouts.getDeal(deal.id)).rejects.toMatchObject({ code: 'not_found' });
    expect(await fb.modules.buyouts.listDeals()).toEqual([]);
    expect(await fb.modules.buyouts.activeItems()).toEqual([]);
    await expect(fb.modules.buyouts.addItems(deal.id, [{ isrc: I(2), artistId: c.id('A'), buyoutDate: '2026-01-01' }], 'tester')).rejects.toMatchObject({ code: 'not_found' });
    expect((await c.f.modules.buyouts.listDeals()).map((d) => d.id)).toEqual([deal.id]);
  });
});

describe('the owner\'s answers 7 and 8 of the buyouts', () => {
  it('answer 7: a registrar\'s song whose source is its track keeps its publishing byte for byte when the seller is bought on the track; the master money changes', async () => {
    const c = await world(async (c) => {
      await c.person('Registrar');
      await c.split(I(1), [['A', '25'], ['B', '25']], { from: '2025-01-01' });
    });
    // a B17 summary of Q2 2026: the registrar holds «Song A», whose source is its track I(1)
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Songwriter Breakdown');
    for (const r of [['SONG', 'GROSS', 'WITHHOLDING', 'TOTAL PAYABLE'], ['SONGWRITER: Owner Registrar', 100, 0, 100], ['  Song A', 100, 0, 100]]) ws.addRow(r);
    const path = tmpPath('buyouts-answer-7.xlsx');
    await wb.xlsx.writeFile(path);
    await c.f.modules.pubv2.ingest({ path, fileName: '0to8_Q22026_Publishing_Statement.xlsx', labelId: c.f.testLabels['0to8'] });
    const writer = (await c.f.pubV2Links()).find((l) => l.name === 'Owner Registrar') as { songwriterId: string };
    await c.f.linkSongwriter({ songwriterId: writer.songwriterId, ownerId: c.owners.get('Registrar') as string, registrar: true }, 'tester');
    const song = (await c.f.pubV2Songs()).find((x) => x.title === 'Song A') as { songId: string };
    await c.f.setPubV2SongIsrcs(song.songId, [I(1)], 'tester');

    const m = c.f.modules;
    // the publishing of the facade (`m.publishing`, over the signed splits)
    const publishing = async () => (await calculate({ ...m, db: c.f.db })).publishing;
    const parts = (p: Calculation['publishing']) => p.map((x) => [x.artistId ? c.names.get(x.artistId) : null, x.payable.toFixed()]).sort();
    const before = await publishing();
    expect(parts(before)).toEqual([['A', '50'], ['B', '50']]);
    expect((await c.amounts(I(1), '2026-02')).amounts).toEqual({ A: '25', B: '25' });

    await buy(c, 'A', [{ isrc: I(1), buyoutDate: '2026-03-01', startDate: BUYOUT_FROM_START }]);
    // the master money: A 0 in every month, the label takes A's 25
    expect(await perMonth(c)).toEqual({ '2026-02': { B: '25' }, '2026-03': { B: '25' }, '2026-04': { B: '25' } });
    expect((await c.row('2026-02')).ours).toBe('75');
    // the publishing of the song: byte for byte the one before the buyout (the source reads the signed split)
    const after = await publishing();
    expect(text(after)).toBe(text(before));
    expect((await c.f.pubV2Songs()).find((x) => x.songId === song.songId)?.source.rows.map((r) => `${r.pseudonym} ${r.share}`).sort()).toEqual(['A 50', 'B 50']);
    // the facade's publishing is the source over the module's splits, which are the signed ones (section C)
    expect(text((await calculate({ ...m, db: c.f.db, publishing: pubV2Source(c.f.db, { ...m, splits: m.splits }) })).publishing)).toBe(text(before));
    await c.verify();
  });

  it('answer 8: A bought whole, A 25 / B 25; a later version A 20 / B 20 / MC 10: A 0, B 20, MC 10, the label its 50 and A\'s 20', async () => {
    const c = await world(async (c) => {
      await c.person('M');
      await c.split(I(1), [['A', '25'], ['B', '25']], { from: '2025-01-01' });
    });
    await buy(c, 'A', [{ isrc: I(1), buyoutDate: '2025-06-01', startDate: '2025-06-01' }]);
    await c.f.changeSplit({
      isrc: I(1),
      from: '2026-04-01',
      shares: [
        { artistId: c.id('A'), percent: '20' },
        { artistId: c.id('B'), percent: '20' },
        { artistId: c.id('M'), percent: '10', isMc: true },
      ],
      documentId: c.appendix,
    });
    expect(await perMonth(c)).toEqual({
      '2026-02': { B: '25' },
      '2026-03': { B: '25' },
      '2026-04': { B: '20', M: '10' },
    });
    // the label's own 50 of the version and the 20 of A bought
    expect((await c.row('2026-04')).ours).toBe('70');
    // the signed version keeps A 20 (a buyout never writes a split)
    const raw = await c.f.modules.splits.listSplits({ isrc: I(1) });
    expect(raw.map((s) => [s.validFrom, s.shares.map((x) => [c.names.get(x.artistId), x.percent])])).toEqual([
      ['2025-01-01', [['A', '25'], ['B', '25']]],
      ['2026-04-01', [['A', '20'], ['B', '20'], ['M', '10']]],
    ]);
    await c.verify();
    // the same with the item from the start (a new world: the stack is reset)
    const c2 = await world(async (c) => {
      await c.person('M');
      await c.split(I(1), [['A', '25'], ['B', '25']], { from: '2025-01-01' });
      await c.f.changeSplit({
        isrc: I(1),
        from: '2026-04-01',
        shares: [
          { artistId: c.id('A'), percent: '20' },
          { artistId: c.id('B'), percent: '20' },
          { artistId: c.id('M'), percent: '10', isMc: true },
        ],
        documentId: c.appendix,
      });
    });
    await buy(c2, 'A', [{ isrc: I(1), buyoutDate: '2025-06-01', startDate: BUYOUT_FROM_START }]);
    expect((await c2.amounts(I(1), '2026-04')).amounts).toEqual({ B: '20', M: '10' });
    expect((await c2.row('2026-04')).ours).toBe('70');
    await c2.verify();
  });
});
