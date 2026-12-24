import { describe, expect, it } from 'vitest';
import { approvedAppendix, approvedDoc, confirmedOwner, newFacade, writeBelieve } from './helpers/fixtures';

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

  it('a script names its default book (D-428): `main` or a book name; the API has none and asks for the book', async () => {
    const base = { kind: 'adjustment' as const, direction: 'in' as const, amount: '10', date: '2026-03-01', comment: 'synthetic' };
    for (const [defaultBook, expected] of [['main', '0to8'], ['0to8 new', '0to8 new'], ['no such book', null]] as const) {
      const f = await newFacade(0, { defaultBook });
      const zero = f.testLabels['0to8'];
      const { owner, artists } = await confirmedOwner(f, 'Script Owner Synthetic', ['Script']);
      const doc = await f.modules.owners.createDocument({ kind: 'adjustment_basis', title: 'Basis', ownerId: owner.id, requiresApproval: false });
      await f.modules.labels.createBook({ labelId: zero, name: '0to8 new', createdBy: 'test' });
      const write = f.createOperation({ ...base, artistId: artists[0]?.id as string, documentId: doc.id, labelId: zero });
      if (expected === null) await expect(write).rejects.toMatchObject({ code: 'book_required' });
      else expect((await f.modules.labels.getBook((await write).bookId as string)).name).toBe(expected);
    }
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

// The owner's case (24.12.2026): the catalog was sold; the reports after the sale go into a second book and are paid
// at once, never set against the old minus of the main book.
describe('the money of two books of one label (D-425)', () => {
  const I = 'QZTST2609101';

  async function vasya() {
    const f = await newFacade();
    const zero = f.testLabels['0to8'];
    const main = f.testBooks['0to8'];
    const { owner, artists } = await confirmedOwner(f, 'Vasya Owner Synthetic', ['Vasya']);
    const artistId = artists[0]?.id as string;
    const appendix = await approvedAppendix(f, owner.id);
    await f.modules.owners.createTrack({ title: 'Vasya track', isrc: I, upc: UPC });
    await f.createSplit({ isrc: I, validFrom: '2025-01-01', shares: [{ artistId, percent: '50', documentId: appendix.id }] });
    const basis = (await approvedDoc(f, 'advance_basis', owner.id)).id;
    // the old world: 200 earned in the main book against an advance of 1 000 → 800 still owed
    await f.ingestBelieve(writeBelieve('2026-07', [{ isrc: I, upc: UPC, net: '400' }]), zero);
    const advance = await f.createOperation({ kind: 'advance', direction: 'out', amount: '1000', artistId, date: '2026-01-10', scope: { kind: 'any' }, documentId: basis, comment: 'synthetic', labelId: zero, migration: true });
    // the sale: a second book with the same cabinet; the November report goes into it
    const fresh = await f.modules.labels.createBook({ labelId: zero, name: '0to8 new', cabinets: [ACC], createdBy: 'test' });
    await f.ingestBelieve(writeBelieve('2026-11', [{ isrc: I, upc: UPC, net: '2000' }]), zero, fresh.id);
    return { f, zero, main, fresh: fresh.id, owner, artistId, advance, basis };
  }
  const money = (b: { earned: { toFixed(): string }; recouped: { toFixed(): string }; payableShown: { toFixed(): string } }) => [b.earned.toFixed(), b.recouped.toFixed(), b.payableShown.toFixed()];

  it('a new book starts at zero: its income is paid at once and never recoups the advance of the main book', async () => {
    const { f, zero, main, fresh, owner, artistId, advance } = await vasya();
    const all = await f.ownerBalance(owner.id, {}, zero);
    expect(Object.keys(all.byLabel)).toEqual(['0to8', '0to8 new']);
    expect(money(all.byLabel['0to8'] as never)).toEqual(['200', '200', '0']); // the advance took the whole old income
    expect(money(all.byLabel['0to8 new'] as never)).toEqual(['1000', '0', '1000']); // nothing of it went to the old minus
    expect([all.byLabel['0to8']?.bookId, all.byLabel['0to8 new']?.bookId, all.byLabel['0to8 new']?.labelId]).toEqual([main, fresh, zero]);
    expect(all.positions).toMatchObject([{ operationId: advance.id, bookId: main }]);
    expect(all.positions[0]?.remaining.toFixed()).toBe('800');
    // the label as a whole: what is payable is Σ of the positive books, the minus of the old one is not subtracted
    expect(all.total.payableShown.toFixed()).toBe('1000');
    // each book alone
    const oldBook = await f.ownerBalance(owner.id, { book: main });
    const newBook = await f.ownerBalance(owner.id, { book: fresh });
    expect([Object.keys(oldBook.byLabel), oldBook.total.payableShown.toFixed(), oldBook.payout.reason]).toEqual([['0to8'], '0', 'nothing_to_pay']);
    expect([Object.keys(newBook.byLabel), newBook.total.payableShown.toFixed(), newBook.payout]).toEqual([['0to8 new'], '1000', { allowed: true, reason: null, amountCents: 100000 }]);
    expect(newBook.positions).toEqual([]); // the advance is not a position of the new book

    // Vasya is paid 1 000 in the new book; the next report brings 1 000 more: 2 000 − 1 000 paid = 1 000 to pay again
    await expect(f.createPayout(owner.id, { labelId: zero, artistId })).rejects.toMatchObject({ code: 'book_required' });
    const paid = await f.createPayout(owner.id, { bookId: fresh, artistId });
    expect([paid.bookId, paid.labelId, paid.amountCents]).toEqual([fresh, zero, 100000]);
    await f.attachPaymentProof(paid.id, { fileRef: 'dummy://proof.pdf' });
    await f.ingestBelieve(writeBelieve('2026-12', [{ isrc: I, upc: UPC, net: '2000' }]), zero, fresh);
    const after = await f.ownerBalance(owner.id, { book: fresh });
    expect([after.total.earned.toFixed(), after.total.paid.toFixed(), after.total.payableShown.toFixed()]).toEqual(['2000', '1000', '1000']);
    // the main book did not move
    const still = await f.ownerBalance(owner.id, { book: main });
    expect([still.total.earned.toFixed(), still.total.recouped.toFixed(), still.positions[0]?.remaining.toFixed()]).toEqual(['200', '200', '800']);
  });

  it('the gate of a pseudonym over both books answers the plus of the new book, never the net with the old minus (D-427)', async () => {
    const { f, zero, main, fresh, owner, artistId } = await vasya();
    const doc = await approvedDoc(f, 'adjustment_basis', owner.id);
    // an old overpayment of 600 in the main book: its position is −600, the new book's +1 000
    await f.createOperation({ kind: 'adjustment', direction: 'in', amount: '600', date: '2026-08-01', comment: 'synthetic', artistId, documentId: doc.id, bookId: main });
    const both = await f.artistBalance(artistId, {}, zero);
    expect([both.byLabel['0to8']?.position.toFixed(), both.byLabel['0to8 new']?.position.toFixed(), both.total.position.toFixed()]).toEqual(['-600', '1000', '400']);
    expect(both.payout).toEqual({ allowed: true, reason: null, amountCents: 100000 });
    expect((await f.artistBalance(artistId, { book: fresh })).payout.amountCents).toBe(100000);
    expect((await f.artistBalance(artistId, { book: main })).payout).toMatchObject({ allowed: false, reason: 'nothing_to_pay' });
  });

  it('an unproved payout and a hold close their own book only; a return and a forgiveness stay in the book of their operation', async () => {
    const { f, zero, main, fresh, owner, artistId, advance, basis } = await vasya();
    const gate = async (bookId: string) => (await f.artistBalance(artistId, { book: bookId })).payout;
    // forgive the old advance: the main book frees later income, the new book is untouched
    const forgive = (await approvedDoc(f, 'adjustment_basis', owner.id)).id;
    const forgiveness = await f.forgiveAdvance(advance.id, { amount: '800', date: '2026-08-01', documentId: forgive, comment: 'synthetic' });
    expect(forgiveness.bookId).toBe(main);
    await f.ingestBelieve(writeBelieve('2026-08', [{ isrc: I, upc: UPC, net: '100' }]), zero, main);
    expect(await gate(main)).toEqual({ allowed: true, reason: null, amountCents: 5000 });
    expect((await gate(fresh)).amountCents).toBe(100000);
    // a payout of the new book without a proof: the new book waits, the main book pays
    const paid = await f.createPayout(owner.id, { bookId: fresh, artistId });
    expect((await gate(fresh)).reason).toBe('payout_blocked');
    expect((await gate(main)).allowed).toBe(true);
    await f.attachPaymentProof(paid.id, { fileRef: 'dummy://proof.pdf' });
    expect((await gate(fresh)).reason).toBe('nothing_to_pay');
    // a return of that payout goes back to the new book whatever is asked
    const back = await f.returnPayout(paid.id, { fileRef: 'dummy://return.pdf', date: '2099-01-01', comment: 'synthetic' });
    expect([back.bookId, back.labelId]).toEqual([fresh, zero]);
    // a hold on the main book closes the main book only
    await f.createHold({ ownerId: owner.id, artistId, bookId: main, kind: 'question', reason: 'synthetic' });
    expect((await gate(main)).reason).toBe('hold');
    expect((await gate(fresh)).allowed).toBe(true);
    // an advance of the new book is recouped there, not from the main book
    await f.createOperation({ kind: 'advance', direction: 'out', amount: '30', artistId, date: '2026-12-01', scope: { kind: 'any' }, documentId: basis, comment: 'synthetic', bookId: fresh, migration: true });
    const b = await f.ownerBalance(owner.id, {}, zero);
    expect([b.byLabel['0to8']?.recouped.toFixed(), b.byLabel['0to8 new']?.recouped.toFixed()]).toEqual(['200', '30']);
  });
});
