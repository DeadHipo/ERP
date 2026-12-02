import { describe, expect, it } from 'vitest';
import { Case, I } from './helpers/golden-case';
import { approvedDoc } from './helpers/fixtures';
import { labelsViewer } from '../src/facade/viewer';
import { BUYOUT_FROM_START } from '../src/modules/buyouts';

// D-322: the API of the buyout registry through the facade: the checks of an item, the states of the screen, the
// marks of the split reads (the effective share, the signed share, the stored version of a piece) and what an edit
// form must send. Synthetic names and ISRCs only.

/** A 25 / B 25 / label 50 on I(1) from 2025-01, one Believe file of 100 in March 2026. */
async function world(extra: (c: Case) => Promise<void> = async () => undefined) {
  const c = await Case.start();
  await c.person('A', 'B');
  await c.track(I(1));
  await c.split(I(1), [['A', '25'], ['B', '25']], { from: '2025-01-01' });
  await extra(c);
  await c.load('2026-03', [{ isrc: I(1), net: '100' }]);
  return c;
}

type Share = { artistId: string; percent: string; buyout?: { signedPercent: string; state: string; dealId: string; startDate: string } };
type Row = { id: string; baseSplitId: string; validFrom: string; shares: Share[] };

/** What the edit forms of the screens do (D-322): the signed share of a bought row, else the share as read. */
const formPercent = (s: Share) => s.buyout?.signedPercent ?? s.percent;

describe('the buyout registry through the facade (D-322)', () => {
  it('the checks of an item: the owner of the pseudonym, the document, the start, a funding participation; the warnings', async () => {
    const c = await world(async (c) => {
      await c.person('C');
      await c.track(I(2));
      await c.part(I(1), 'C', '10', 'bucket', 'artist_share', { from: 'B', validFrom: '2025-01-01', validTo: '2026-01-01' });
    });
    const f = c.f;
    const ownerA = c.owners.get('A') as string;
    const lone = await f.modules.owners.createArtist({ pseudonym: 'Lone' });
    const appendixDoc = await approvedDoc(f, 'appendix');
    const otherBuyout = await approvedDoc(f, 'buyout', c.owners.get('B') as string);
    const item = (o: Record<string, unknown> = {}) => ({ isrc: I(1), artistId: c.id('A'), buyoutDate: '2026-03-01', ...o });
    await expect(f.createBuyout({ ownerId: ownerA, items: [item({ artistId: lone.id })] }, 'tester')).rejects.toMatchObject({ statusCode: 422, code: 'artist_without_owner' });
    await expect(f.createBuyout({ ownerId: ownerA, items: [item({ artistId: c.id('B') })] }, 'tester')).rejects.toMatchObject({ statusCode: 422, code: 'artist_of_other_owner' });
    await expect(f.createBuyout({ ownerId: ownerA, documentId: appendixDoc.id }, 'tester')).rejects.toMatchObject({ statusCode: 422, code: 'buyout_document_kind' });
    await expect(f.createBuyout({ ownerId: ownerA, documentId: otherBuyout.id }, 'tester')).rejects.toMatchObject({ statusCode: 422, code: 'buyout_document_owner' });
    await expect(f.createBuyout({ ownerId: ownerA, items: [item({ startDate: '2026-04-01' })] }, 'tester')).rejects.toMatchObject({ statusCode: 400, code: 'start_after_buyout' });
    await expect(f.createBuyout({ ownerId: 'no-such-owner' }, 'tester')).rejects.toMatchObject({ statusCode: 404 });
    // a refused create writes nothing (all or nothing)
    expect((await f.listBuyouts()).items).toEqual([]);
    // B funds C's participation until 2026-01: an item of B from the start reaches it (422); from 2026-01 it does not
    const ownerB = c.owners.get('B') as string;
    await expect(f.createBuyout({ ownerId: ownerB, items: [item({ artistId: c.id('B'), startDate: BUYOUT_FROM_START })] }, 'tester')).rejects.toMatchObject({
      statusCode: 422,
      code: 'buyout_funds_participation',
    });
    const okB = await f.createBuyout({ ownerId: ownerB, items: [item({ artistId: c.id('B'), startDate: '2026-01-01' })] }, 'tester');
    expect(okB.warnings).toEqual([]);
    // no split on I(2): a warning, not a refusal; the item waits for a split
    const noSplit = await f.addBuyoutItems(okB.id, [{ isrc: I(2), artistId: c.id('B'), buyoutDate: '2026-03-01' }], 'tester');
    expect(noSplit.warnings).toEqual([{ code: 'no_split', isrc: I(2), artistId: c.id('B') }]);
    expect(noSplit.items.map((i) => [i.isrc, i.state, i.splitPercent])).toEqual([
      [I(1), 'waiting_document', '25'],
      [I(2), 'no_split', null],
    ]);
  });

  it('the states: waiting_document / active / inactive_document / seller_not_in_split / cancelled; the price operations of the document', async () => {
    const c = await world(async (c) => {
      await c.person('C');
    });
    const f = c.f;
    const ownerA = c.owners.get('A') as string;
    const waiting = await f.createBuyout({ ownerId: ownerA, items: [{ isrc: I(1), artistId: c.id('A'), buyoutDate: '2026-03-01' }] }, 'tester');
    expect([waiting.state, waiting.items[0]?.state]).toEqual(['waiting_document', 'waiting_document']);
    // a document that waits for approval: the deal does not act
    const pending = await f.modules.owners.createDocument({ kind: 'buyout', title: 'Buyout pending', fileRef: 'dummy://p.pdf', requiresApproval: true, ownerId: ownerA });
    const inactive = await f.updateBuyout(waiting.id, { documentId: pending.id });
    expect([inactive.state, inactive.documentStatus, inactive.items[0]?.state]).toEqual(['inactive_document', 'not_approved', 'inactive_document']);
    expect((await c.amounts(I(1), '2026-03')).amounts).toEqual({ A: '25', B: '25' });
    await f.modules.owners.approveDocument(pending.id, 'tester');
    const active = await f.getBuyout(waiting.id);
    expect([active.state, active.items[0]?.state]).toEqual(['active', 'active']);
    expect((await c.amounts(I(1), '2026-03')).amounts).toEqual({ B: '25' });
    // the price: an operation of kind buyout citing the document of the deal
    const op = await f.createOperation({ kind: 'buyout', direction: 'out', amount: '12.50', ownerId: ownerA, date: '2026-03-10', documentId: pending.id, comment: 'price', labelId: f.testLabels['0to8'] });
    const priced = await f.getBuyout(waiting.id);
    expect([priced.priceCents, priced.priceOperations.map((o) => o.id)]).toEqual([1250, [op.id]]);
    expect((await f.listBuyouts({ state: 'active' })).items.map((d) => [d.id, d.priceCents, d.activeItemCount, d.pseudonyms])).toEqual([[waiting.id, 1250, 1, ['A']]]);
    // a seller without a row on the ISRC: seller_not_in_split (a warning when added)
    const ownerC = c.owners.get('C') as string;
    const cDeal = await f.createBuyout({ ownerId: ownerC, items: [{ isrc: I(1), artistId: c.id('C'), buyoutDate: '2026-03-01' }] }, 'tester');
    expect([cDeal.warnings.map((w) => w.code), cDeal.items[0]?.state]).toEqual([['seller_not_in_split'], 'seller_not_in_split']);
    // cancel one item, then the whole deal
    const afterItem = await f.cancelBuyoutItem(active.items[0]?.id as string, 'wrong', 'tester');
    expect([afterItem.state, afterItem.items[0]?.state, afterItem.items[0]?.cancelReason]).toEqual(['active', 'cancelled', 'wrong']);
    expect((await c.amounts(I(1), '2026-03')).amounts).toEqual({ A: '25', B: '25' });
    const cancelled = await f.cancelBuyout(cDeal.id, 'no contract', 'tester');
    expect([cancelled.state, cancelled.items[0]?.state]).toEqual(['cancelled', 'cancelled']);
    expect((await f.listBuyouts({ state: 'cancelled' })).items.map((d) => d.id)).toEqual([cDeal.id]);
    expect((await f.listBuyouts({ isrc: I(1) })).items.map((d) => d.id).sort()).toEqual([waiting.id, cDeal.id].sort());
    expect((await f.listBuyouts({ artistId: c.id('C') })).items.map((d) => d.id)).toEqual([cDeal.id]);
  });

  it('the split reads: the effective share, the signed share and the deal on the row of the seller; the piece names its version', async () => {
    const c = await world();
    const f = c.f;
    const deal = await f.createBuyout(
      { ownerId: c.owners.get('A') as string, items: [{ isrc: I(1), artistId: c.id('A'), buyoutDate: '2026-02-20', boughtPoints: '12' }] },
      'tester',
    );
    const [version] = await f.modules.splitsRaw.listSplits({ isrc: I(1) });
    const vid = version?.id as string;
    const listed = (await f.listSplits({ isrc: I(1) })).items as unknown as Row[];
    expect(listed.map((s) => [s.id, s.baseSplitId, s.validFrom, s.shares.map((x) => [c.names.get(x.artistId), x.percent, x.buyout?.signedPercent ?? null])])).toEqual([
      [vid, vid, '2025-01-01', [['A', '25', null], ['B', '25', null]]],
      [`${vid}~2026-02`, vid, '2026-02-01', [['A', '13', '25'], ['B', '25', null]]],
    ]);
    expect(listed[1]?.shares[0]?.buyout).toMatchObject({ dealId: deal.id, itemId: deal.items[0]?.id, startDate: '2026-02-20', buyoutDate: '2026-02-20', boughtPoints: '12', state: 'waiting_document' });
    // the same marks on P15 (POST /splits/query) and on the rules tab of the track (GET /tracks/:isrc/money)
    const queried = (await f.splitsOf([I(1)])).items[0]?.splits as unknown as Row[];
    expect(queried).toEqual(listed.map((s) => expect.objectContaining({ id: s.id, baseSplitId: s.baseSplitId, shares: s.shares.map((x) => expect.objectContaining(x)) })));
    const money = (await f.trackMoney(I(1))).splits as unknown as Row[];
    expect(money.map((s) => s.shares.map((x) => x.buyout?.signedPercent ?? null))).toEqual([[null, null], ['25', null]]);
    // a viewer of the label of the files sees the marks; a viewer of another label does not see the ISRC at all
    const mine = (await f.listSplits({ isrc: I(1) }, labelsViewer([f.testLabels['0to8']]))).items as unknown as Row[];
    expect(mine[1]?.shares[0]?.buyout?.signedPercent).toBe('25');
    expect((await f.listSplits({ isrc: I(1) }, labelsViewer([f.testLabels.Echo8]))).items).toEqual([]);
    expect((await f.splitsOf([I(1)], labelsViewer([f.testLabels.Echo8]))).items).toEqual([]);
  });

  it('an edit form sends the signed share (a partial item): the stored split keeps 25 and the effective share stays 13 (the share as read, 13, would have been saved as signed)', async () => {
    const c = await world();
    const f = c.f;
    await f.createBuyout({ ownerId: c.owners.get('A') as string, items: [{ isrc: I(1), artistId: c.id('A'), buyoutDate: '2026-01-01', boughtPoints: '12' }] }, 'tester');
    const rows = (await f.listSplits({ isrc: I(1) })).items as unknown as Row[];
    const newest = rows[rows.length - 1] as Row;
    expect(newest.shares.map((x) => [c.names.get(x.artistId), x.percent, formPercent(x)])).toEqual([
      ['A', '13', '25'],
      ['B', '25', '25'],
    ]);
    // «Изменить сплит с месяца»: B from April to 20, A as the form pre-fills it
    await f.changeSplit({
      isrc: I(1),
      from: '2026-04-01',
      shares: newest.shares.map((x) => ({ artistId: x.artistId, percent: x.artistId === c.id('B') ? '20' : formPercent(x) })),
      documentId: c.appendix,
    });
    const raw = await f.modules.splitsRaw.listSplits({ isrc: I(1) });
    expect(raw.map((s) => [s.validFrom, s.shares.map((x) => [c.names.get(x.artistId), x.percent])])).toEqual([
      ['2025-01-01', [['A', '25'], ['B', '25']]],
      ['2026-04-01', [['A', '25'], ['B', '20']]],
    ]);
    const after = (await f.listSplits({ isrc: I(1) })).items as unknown as Row[];
    expect(after.map((s) => [s.validFrom, s.shares.map((x) => [c.names.get(x.artistId), x.percent, formPercent(x)])])).toEqual([
      ['2025-01-01', [['A', '25', '25'], ['B', '25', '25']]],
      ['2026-01-01', [['A', '13', '25'], ['B', '25', '25']]],
      ['2026-04-01', [['A', '13', '25'], ['B', '20', '20']]],
    ]);
  });

  it('a piece of a version: the actions name `baseSplitId` (confirm works on the version); the piece id itself is refused with 409 split_id_synthetic', async () => {
    const c = await world(async (c) => {
      await c.track(I(2));
      await c.split(I(2), [['A', '30']], { from: '2025-01-01', doc: null });
    });
    const f = c.f;
    await f.createBuyout({ ownerId: c.owners.get('A') as string, items: [{ isrc: I(2), artistId: c.id('A'), buyoutDate: '2026-02-01' }] }, 'tester');
    const unconfirmed = (await f.listSplits({ status: 'unconfirmed' })).items as unknown as Row[];
    expect(unconfirmed.map((s) => [s.validFrom, s.id === s.baseSplitId])).toEqual([
      ['2025-01-01', true],
      ['2026-02-01', false],
    ]);
    const piece = unconfirmed[1] as Row;
    await expect(f.confirmSplit(piece.id, c.appendix)).rejects.toMatchObject({ statusCode: 409, code: 'split_id_synthetic' });
    const confirmed = await f.confirmSplit(piece.baseSplitId, c.appendix);
    expect(confirmed.id).toBe(piece.baseSplitId);
    expect((await f.listSplits({ status: 'unconfirmed' })).items).toEqual([]);
    // the assumption by split ids takes the version too
    await expect(f.assumeSplits({ labelId: f.testLabels['0to8'], splitIds: [piece.id], reason: 'x' })).rejects.toMatchObject({ code: 'split_id_synthetic' });
  });

  it('a merged owner: the deal is stored under the survivor, items of either side pass, the owner filter and the ISRC filter find it', async () => {
    const c = await world();
    const f = c.f;
    const ownerA = c.owners.get('A') as string;
    // a stub owner of a second pseudonym of the same person, merged into A after its deal is created
    const stub = await f.modules.owners.createOwner({ name: 'Stub Seller', kind: 'person' });
    const alias = await f.modules.owners.createArtist({ pseudonym: 'Stub Alias', ownerId: stub.id });
    const stubDoc = await approvedDoc(f, 'buyout', stub.id);
    const early = await f.createBuyout({ ownerId: stub.id, items: [{ isrc: I(2), artistId: alias.id, buyoutDate: '2026-03-01' }] }, 'tester');
    expect(early.ownerId).toBe(stub.id);
    await f.mergeOwners(stub.id, ownerA, 'same person');
    // the deal stored under the old id: shown under the survivor, found by either id
    expect((await f.getBuyout(early.id)).ownerId).toBe(ownerA);
    for (const id of [ownerA, stub.id]) expect((await f.listBuyouts({ ownerId: id })).items.map((d) => d.id)).toContain(early.id);
    // items of the survivor's pseudonym and of the merged one's both pass (no artist_of_other_owner)
    const added = await f.addBuyoutItems(early.id, [{ isrc: I(1), artistId: c.id('A'), buyoutDate: '2026-03-01' }], 'tester');
    expect(added.items.filter((i) => i.state !== 'cancelled')).toHaveLength(2);
    // a new deal named by the merged id is stored under the survivor; the merged owner's document fits it
    const late = await f.createBuyout({ ownerId: stub.id, documentId: stubDoc.id, items: [{ isrc: I(1), artistId: alias.id, buyoutDate: '2026-02-01' }] }, 'tester');
    expect(late.ownerId).toBe(ownerA);
    // the ISRC filter is normalised (lower case in, the stored upper case found)
    expect((await f.listBuyouts({ isrc: I(1).toLowerCase() })).items.map((d) => d.id).sort()).toEqual([early.id, late.id].sort());
  });
});
