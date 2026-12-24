import { expect, test } from '@playwright/test';
import { apiPost, choose, confirm, openAs, settled, toastOk } from '../helpers';

// S58 (D-425…D-427): the books of a label. A label of its own with a synthetic owner: an old minus of 40 in the main
// book, then a second book with 25 earned in it. Nothing nets between the books: the pseudonym is paid 25 from the new
// book at once and the minus of the main book stays; under «Все книги» each book is shown apart with an informational
// total, and a money write asks for the book. Last file of the run: the label is its own, the seed's labels keep one book.

test.describe.configure({ mode: 'serial' });

const LABEL = 'S58 Books e2e';
const NEW_BOOK = 'S58 new';
const PSEUDONYM = 'S58 Vasya e2e';
let labelId = '';
let ownerId = '';
let artistId = '';
let basisId = '';
let newBookId = '';

const position = (page: import('@playwright/test').Page, book: string) => page.getByTestId(`by-label-${book}`).locator('[data-col="position"]').getByTestId('money');

test('S58 a label gets a second book with a cabinet on its page', async ({ page, request }) => {
  const label = await apiPost(request, '/labels', { name: LABEL });
  expect(label.status).toBe(201);
  labelId = (label.body as unknown as { id: string }).id;
  const owner = await apiPost(request, '/owners', { name: 'Owner S58 e2e', kind: 'person', force: true });
  ownerId = (owner.body as unknown as { id: string }).id;
  const artist = await apiPost(request, '/artists', { pseudonym: PSEUDONYM, ownerId, force: true });
  artistId = (artist.body as unknown as { id: string }).id;
  const doc = await apiPost(request, '/documents', { kind: 'contract', title: 'Contract S58 e2e', fileRef: 'dummy://s58.pdf', ownerId, requiresApproval: true });
  const docId = (doc.body as unknown as { id: string }).id;
  expect((await apiPost(request, `/documents/${docId}/approve`, {})).status).toBe(200);
  expect((await apiPost(request, '/contracts', { ownerId, documentId: docId, artistIds: [artistId] })).status).toBe(201);
  expect((await apiPost(request, '/settlements/payees', { ownerId, channel: 'tipalti', basis: 'e2e', validFrom: '2026-01-01' })).status).toBe(201);
  const basis = await apiPost(request, '/documents', { kind: 'adjustment_basis', title: 'S58 basis', ownerId, fileRef: 'dummy://s58-basis.pdf', requiresApproval: false, labelId });
  basisId = (basis.body as unknown as { id: string }).id;
  // the old world: the pseudonym owes 40 in the only book of the label (no book is named: the label has one)
  const minus = await apiPost(request, '/settlements/operations', { kind: 'adjustment', direction: 'in', amount: '40.00', artistId, date: '2026-07-01', documentId: basisId, comment: 'S58 old minus', labelId });
  expect(minus.status).toBe(201);

  await openAs(page, `/labels/${labelId}`);
  const books = page.getByTestId('label-books');
  await expect(books.getByTestId(`book-${LABEL}`)).toHaveAttribute('data-main', 'true');
  await expect(page.getByTestId('book-switch')).toHaveCount(0); // one book: no switch
  await books.getByTestId('action-add-book').click();
  await page.getByTestId('field-book-name').fill(NEW_BOOK);
  await page.getByTestId('field-book-cabinet').fill('2799058');
  await page.getByTestId('action-book-submit').click();
  await toastOk(page, `Книга создана: ${NEW_BOOK}`);
  const fresh = books.getByTestId(`book-${NEW_BOOK}`);
  await expect(fresh).toHaveAttribute('data-main', 'false');
  await expect(fresh.getByTestId(`cabinet-${NEW_BOOK}-2799058`)).toBeVisible();
  newBookId = (await fresh.getAttribute('data-book-id')) ?? '';
  expect(newBookId).not.toBe('');
});

test('S58 a write under a label of several books names its book; the new book starts at zero and is not set against the old minus', async ({ page, request }) => {
  const noBook = await apiPost(request, '/settlements/operations', { kind: 'adjustment', direction: 'in', amount: '-25.00', artistId, date: '2026-11-01', documentId: basisId, comment: 'S58 new book', labelId });
  expect([noBook.status, noBook.code]).toEqual([400, 'book_required']);
  const plus = await apiPost(request, '/settlements/operations', { kind: 'adjustment', direction: 'in', amount: '-25.00', artistId, date: '2026-11-01', documentId: basisId, comment: 'S58 new book', labelId, bookId: newBookId });
  expect(plus.status).toBe(201);
  expect((plus.body as unknown as { bookId: string }).bookId).toBe(newBookId);

  // «Все книги»: each book apart, the total as information, the payout closed until a book is chosen
  await openAs(page, `/artists/${artistId}?tab=balance&label=${labelId}`);
  await settled(page);
  await expect(page.getByTestId('book-switch')).toHaveAttribute('data-book', '');
  await expect(position(page, LABEL)).toHaveAttribute('title', '-40');
  await expect(position(page, NEW_BOOK)).toHaveAttribute('title', '25');
  await expect(page.getByTestId('by-label-total').locator('[data-col="position"]').getByTestId('money')).toHaveAttribute('title', '-15');
  await expect(page.getByTestId('books-total-help')).toBeVisible();
  await expect(page.getByTestId('artist-payout-amount').getByTestId('money')).toHaveAttribute('title', '25.00'); // Σ of the pluses, never −15
  await expect(page.getByTestId('action-pay-artist')).toBeDisabled();

  // the new book: 25 payable, paid by its own button
  await choose(page, 'book', NEW_BOOK);
  await settled(page);
  await expect(page).toHaveURL(new RegExp(`book=${newBookId}`));
  await expect(page.getByTestId(`by-label-${LABEL}`)).toHaveCount(0);
  await expect(page.getByTestId('artist-payout-gate').locator('[data-allowed]')).toHaveAttribute('data-allowed', 'true');
  await page.getByTestId('action-pay-artist').click();
  await expect(page.getByTestId('confirm-dialog')).toContainText(`Книга: ${NEW_BOOK}`);
  await confirm(page);
  await toastOk(page);
  await settled(page);
  // a payout without its proof is not counted yet and closes the next one: in its own book only
  await expect(page.getByTestId('artist-payout-gate').locator('[data-allowed]')).toHaveAttribute('data-reason', 'payout_blocked');

  // the main book did not move: still −40, nothing to pay (and not blocked by the payout of the other book)
  await choose(page, 'book', LABEL);
  await settled(page);
  await expect(position(page, LABEL)).toHaveAttribute('title', '-40');
  await expect(page.getByTestId(`by-label-${NEW_BOOK}`)).toHaveCount(0);
  await expect(page.getByTestId('artist-payout-gate').locator('[data-allowed]')).toHaveAttribute('data-reason', 'nothing_to_pay');

  // the operations list names the book of each record
  await openAs(page, `/operations?label=${labelId}&book=${newBookId}`);
  await settled(page);
  const cells = page.locator(`[data-col="label"][data-book-id="${newBookId}"]`);
  await expect(cells.first()).toHaveText(NEW_BOOK);
  await expect(page.locator(`[data-col="label"][data-label-id="${labelId}"]`)).toHaveCount(await cells.count());
});
