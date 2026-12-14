import { describe, expect, it } from 'vitest';
import { Case, I } from './helpers/golden-case';
import { approvedDoc, payOwner } from './helpers/fixtures';
import { BUYOUT_FROM_START } from '../src/modules/buyouts';
import { BUYOUT_CLOSING } from '@erp/shared/operation-kinds';

// D-335: the closing of a buyout deal on the example of «Петя» (the owner's answer of 2026-12-04: after a buyout
// nobody owes anybody anything for the bought tracks; every later recalculation of them is the label's).
// Петя has 50 % of Song 1 = I(1) and of Song 2 = I(2); his money per report month:
//   Song 1: 50 / 60 / 60 / 70, Song 2: 50 / 60 / 40 / 50 (January … April 2026).
// Song 1 is bought from the start with a buyout in April. Synthetic names and ISRCs only.

const MONTHS = ['2026-01', '2026-02', '2026-03', '2026-04'];
const SONG1 = ['100', '120', '120', '140'];
const SONG2 = ['100', '120', '80', '100'];

/** Петя and the two songs; the months loaded one by one, a payout of the whole payable after each month in `paidAfter`. */
async function world(paidAfter: string[]) {
  const c = await Case.start();
  await c.person('PETYA', 'MC');
  await c.track(I(1));
  await c.track(I(2));
  await c.split(I(1), [['PETYA', '50']], { from: '2025-01-01' });
  await c.split(I(2), [['PETYA', '50']], { from: '2025-01-01' });
  const owner = c.owners.get('PETYA') as string;
  const zero = c.f.testLabels['0to8'];
  for (const [k, m] of MONTHS.slice(0, 3).entries()) {
    await c.load(m, [
      { isrc: I(1), net: SONG1[k] as string },
      { isrc: I(2), net: SONG2[k] as string },
    ]);
    if (paidAfter.includes(m)) {
      const op = await payOwner(c.f, owner, { labelId: zero });
      await c.f.attachPaymentProof(op.id, { fileRef: 'dummy://proof.pdf' });
    }
  }
  // Song 1 bought from the start, the buyout in April
  const doc = await approvedDoc(c.f, 'buyout', owner);
  const deal = await c.f.createBuyout({ ownerId: owner, labelId: zero, documentId: doc.id, items: [{ isrc: I(1), artistId: c.id('PETYA'), buyoutDate: '2026-04-10', startDate: BUYOUT_FROM_START }] }, 'tester');
  await c.load('2026-04', [
    { isrc: I(1), net: SONG1[3] as string },
    { isrc: I(2), net: SONG2[3] as string },
  ]);
  const position = async () => (await c.f.artistBalance(c.id('PETYA'))).settlement.total.position.toFixed(2);
  return { c, owner, zero, deal, position };
}

describe('the closing of a buyout deal: Петя (D-335)', () => {
  it('paid every month: the recommendation is Song 1 before April (170); with it Петя has his April Song 2 (50); an MC on Song 1 changes nothing for him', async () => {
    const { c, zero, deal, position } = await world(['2026-01', '2026-02', '2026-03']);
    // without the closing: Song 2 only (200) − paid 320 = the false debt of the buyout
    expect(await position()).toBe('-120.00');
    const rec = await c.f.getBuyoutClosing(deal.id);
    expect(rec.sellers.map((s) => [s.pseudonym, s.buyoutDate, s.boundMonth, s.isrcCount, s.books.map((b) => [b.labelId, b.recommended, b.closing])])).toEqual([
      ['PETYA', '2026-04-10', '2026-04', 1, [[zero, '170.00', null]]],
    ]);
    const after = await c.f.setBuyoutClosing(deal.id, { artistId: c.id('PETYA'), labelId: zero, amount: '170' }, 'tester');
    expect(after.sellers[0]?.books[0]?.closing?.amount).toBe('170.00');
    expect(await position()).toBe('50.00');
    // the closing is an adjustment of the deal's contract, dated the buyout, origin buyout_closing
    const ops = (await c.f.modules.settlements.listOperations({ kind: 'adjustment' })).filter((o) => o.active);
    expect(ops.map((o) => [o.amountCents, o.date, o.externalRef, o.artistId])).toEqual([[-17000, '2026-04-10', BUYOUT_CLOSING + deal.id, c.id('PETYA')]]);
    // an MC comes later and takes 10 % of Song 1 off the top from the start: Song 1 is the label's, Петя keeps 50
    const oursBefore = (await c.row('2026-02')).ours;
    await c.part(I(1), 'MC', '10', 'net', 'top', { validFrom: '2025-01-01' });
    expect(await position()).toBe('50.00');
    expect((await c.row('2026-02')).ours).not.toBe(oursBefore);
    // the recommendation follows the recalculation, the frozen closing does not
    const rec2 = await c.f.getBuyoutClosing(deal.id);
    expect(rec2.sellers[0]?.books[0]?.recommended).toBe('153.00');
    expect(rec2.sellers[0]?.books[0]?.closing?.amount).toBe('170.00');
    await c.verify();
  });

  it('March not paid: the operator closes only what was paid for Song 1 (110): Петя gets March Song 2 and April Song 2 (90)', async () => {
    const { c, zero, deal, position } = await world(['2026-01', '2026-02']);
    expect(await position()).toBe('-20.00');
    expect((await c.f.getBuyoutClosing(deal.id)).sellers[0]?.books[0]?.recommended).toBe('170.00');
    await c.f.setBuyoutClosing(deal.id, { artistId: c.id('PETYA'), labelId: zero, amount: '110' }, 'tester');
    expect(await position()).toBe('90.00');
    // a second set replaces the first; 0 removes it
    await c.f.setBuyoutClosing(deal.id, { artistId: c.id('PETYA'), labelId: zero, amount: '0' }, 'tester');
    expect(await position()).toBe('-20.00');
    await c.verify();
  });

  it('the cancel of the deal deactivates its closing; a document change is refused while a closing exists; a deal without a contract cannot close', async () => {
    const { c, owner, zero, deal, position } = await world(['2026-01', '2026-02', '2026-03']);
    await c.f.setBuyoutClosing(deal.id, { artistId: c.id('PETYA'), labelId: zero, amount: '170' }, 'tester');
    const other = await approvedDoc(c.f, 'buyout', owner);
    await expect(c.f.updateBuyout(deal.id, { documentId: other.id })).rejects.toMatchObject({ code: 'buyout_closing_exists' });
    await c.f.cancelBuyout(deal.id, 'wrong deal', 'tester');
    // without the deal Song 1 is Петя's again: 240 + 200 − 320
    expect(await position()).toBe('120.00');
    expect((await c.f.modules.settlements.listOperations({ kind: 'adjustment' })).filter((o) => o.active)).toEqual([]);
    const waiting = await c.f.createBuyout({ ownerId: owner, labelId: zero, items: [{ isrc: I(1), artistId: c.id('PETYA'), buyoutDate: '2026-04-10', startDate: BUYOUT_FROM_START }] }, 'tester');
    await expect(c.f.setBuyoutClosing(waiting.id, { artistId: c.id('PETYA'), labelId: zero, amount: '1' }, 'tester')).rejects.toMatchObject({ code: 'buyout_closing_document' });
    await expect(c.f.setBuyoutClosing(waiting.id, { artistId: c.id('MC'), labelId: zero, amount: '1' }, 'tester')).rejects.toMatchObject({ code: 'buyout_closing_seller' });
    await c.verify();
  });
});
