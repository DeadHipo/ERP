import { describe, expect, it } from 'vitest';
import { confirmedOwner, newFacade, writeBelieve } from './helpers/fixtures';

// The book of a label (D-425): an entity of its own that every money record names. Synthetic names and ISRCs only.

const I1 = 'QZTST2609001';
const UPC = '1234567890123';
const ACC = '1052428';

describe('the book of a label (D-425)', () => {
  it('a label is born with its main book; a second book has its own cabinets and a unique name', async () => {
    const f = await newFacade();
    const labels = f.modules.labels;
    const zero = f.testLabels['0to8'];
    const main = await labels.mainBook(zero);
    expect([main.name, main.isMain, main.labelId, main.cabinets]).toEqual(['0to8', true, zero, [ACC]]);
    const second = await labels.createBook({ labelId: zero, name: '0to8 new', cabinets: [ACC], createdBy: 'test' });
    expect([second.isMain, second.cabinets]).toEqual([false, [ACC]]);
    expect((await labels.getLabel(zero)).books.map((b) => b.name)).toEqual(['0to8', '0to8 new']);
    await expect(labels.createBook({ labelId: zero, name: '0to8 new', createdBy: 'test' })).rejects.toMatchObject({ code: 'book_name_taken' });
    // a cabinet of another label never enters a book
    await expect(labels.addBookCabinet(second.id, '1055956')).rejects.toMatchObject({ code: 'account_of_other_label' });
    expect((await labels.removeBookCabinet(second.id, ACC)).cabinets).toEqual([]);
    expect((await labels.renameBook(second.id, '0to8 after the sale')).name).toBe('0to8 after the sale');
  });

  it('a record of a label with one book takes it; with several the book is named (400 book_required)', async () => {
    const f = await newFacade();
    const zero = f.testLabels['0to8'];
    const mainId = f.testBooks['0to8'];
    const { owner, artists } = await confirmedOwner(f, 'Books Owner Synthetic', ['Books']);
    const artistId = artists[0]?.id as string;
    const doc = await f.modules.owners.createDocument({ kind: 'adjustment_basis', title: 'Basis', ownerId: owner.id, requiresApproval: false });
    const base = { kind: 'adjustment' as const, direction: 'in' as const, amount: '10', date: '2026-03-01', comment: 'synthetic', artistId, documentId: doc.id };
    const one = await f.createOperation({ ...base, labelId: zero });
    expect([one.labelId, one.bookId]).toEqual([zero, mainId]);

    const second = await f.modules.labels.createBook({ labelId: zero, name: '0to8 new', cabinets: [ACC], createdBy: 'test' });
    await expect(f.createOperation({ ...base, labelId: zero })).rejects.toMatchObject({ code: 'book_required' });
    const named = await f.createOperation({ ...base, labelId: zero, bookId: second.id });
    expect([named.labelId, named.bookId]).toEqual([zero, second.id]);
    // the book alone is enough: its label follows
    expect((await f.createOperation({ ...base, bookId: second.id })).labelId).toBe(zero);
    await expect(f.createOperation({ ...base, labelId: f.testLabels.Echo8, bookId: second.id })).rejects.toMatchObject({ code: 'book_not_of_label' });
    // a hold and an ad expense follow the same rule
    await expect(f.createHold({ ownerId: owner.id, artistId, labelId: zero, kind: 'question', reason: 'synthetic' })).rejects.toMatchObject({ code: 'book_required' });
    expect((await f.createHold({ ownerId: owner.id, artistId, bookId: second.id, kind: 'question', reason: 'synthetic' })).bookId).toBe(second.id);
    await expect(f.createAds([{ isrc: I1, month: '2026-03', amount: '5', labelId: zero }])).rejects.toMatchObject({ code: 'book_required' });
    expect((await f.createAds([{ isrc: I1, month: '2026-03', amount: '5', bookId: second.id }])).created[0]).toMatchObject({ labelId: zero, bookId: second.id });
    // the module itself never takes a label without a book
    await expect(
      f.modules.settlements.createOperation({ kind: 'adjustment', direction: 'in', amountCents: 100, ownerId: owner.id, artistId, documentId: doc.id, date: '2026-03-01', comment: 'synthetic', labelId: zero }),
    ).rejects.toMatchObject({ code: 'book_required' });
  });

  it('a report is loaded into the chosen book; the account must be a cabinet of it', async () => {
    const f = await newFacade();
    const zero = f.testLabels['0to8'];
    const second = await f.modules.labels.createBook({ labelId: zero, name: '0to8 new', createdBy: 'test' });
    const file = () => writeBelieve('2026-07', [{ isrc: I1, upc: UPC, net: '100' }]);
    await expect(f.ingestBelieve(file(), zero)).rejects.toMatchObject({ code: 'book_required' });
    await expect(f.ingestBelieve(file(), zero, second.id)).rejects.toMatchObject({ code: 'account_unregistered', details: { books: [{ name: '0to8' }] } });
    await f.modules.labels.addBookCabinet(second.id, ACC);
    const loaded = await f.ingestBelieve(file(), zero, second.id);
    expect([loaded.labelId, loaded.bookId]).toEqual([zero, second.id]);
    expect((await f.modules.sources.snapshot({ bookIds: [second.id] })).units.map((u) => u.bookId)).toEqual([second.id]);
    expect((await f.modules.sources.snapshot({ bookIds: [f.testBooks['0to8']] })).units).toEqual([]);
  });

  it('a return takes the book of its payout and a cut is a state of one book', async () => {
    const f = await newFacade();
    const zero = f.testLabels['0to8'];
    const second = await f.modules.labels.createBook({ labelId: zero, name: '0to8 new', createdBy: 'test' });
    await expect(f.createCut({ labelId: zero, name: 'Cut', cutDate: '2026-10-15' }, 'test')).rejects.toMatchObject({ code: 'book_required' });
    const a = await f.createCut({ bookId: second.id, name: 'Cut', cutDate: '2026-10-15' }, 'test');
    const b = await f.createCut({ bookId: f.testBooks['0to8'], name: 'Cut', cutDate: '2026-10-15' }, 'test'); // the same name in another book
    expect([a.bookId, b.bookId, a.labelId]).toEqual([second.id, f.testBooks['0to8'], zero]);
    await expect(f.createCut({ bookId: second.id, name: 'Cut', cutDate: '2026-11-15' }, 'test')).rejects.toMatchObject({ code: 'cut_name_taken' });
  });
});
