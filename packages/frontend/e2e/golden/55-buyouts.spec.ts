import { expect, test } from '@playwright/test';
import { apiPost, choose, confirm, labelOf, openAs, pick, toastOk } from '../helpers';

// S63 (D-321, D-322): the buyout registry P38 / P39 with a synthetic owner, pseudonym and track of its own. A deal is
// created on «Выкупы» (no document: «ждёт договора»), an item of 10 points of the seller's 40 is added on the card,
// the document of kind «выкуп» is attached (the deal acts); the Rules tab of the track shows the effective 30 % beside
// the signed 40 % with «выкуплено с ДД.ММ.ГГГГ» linking to the deal and the «выкуплен» badge; the cancel of the deal
// takes the mark away; the tab «Закрытие» sets and changes the closing of the seller, the cancel removes it (D-335).
// Nothing seeded changes.

test.describe.configure({ mode: 'serial' });

const I = 'QZTST2600063';
const SELLER = 'S63 Seller e2e';
let artistId = '';
let dealId = '';

test('S63 a deal: created without a document, an item added, the document attached', async ({ page, request }) => {
  const owner = await apiPost(request, '/owners', { name: 'Owner S63 e2e', kind: 'person', force: true });
  expect(owner.status).toBe(201);
  const ownerId = (owner.body as { id: string }).id;
  const artist = await apiPost(request, '/artists', { pseudonym: SELLER, ownerId, force: true });
  expect(artist.status).toBe(201);
  artistId = (artist.body as { id: string }).id;
  expect((await apiPost(request, '/tracks', { title: 'S63 Song', isrc: I })).status).toBe(201);
  expect((await apiPost(request, '/splits', { isrc: I, validFrom: '2020-01-01', shares: [{ artistId, percent: '40' }] })).status).toBe(201);
  const doc = await apiPost(request, '/documents', { kind: 'buyout', title: 'S63 buyout', ownerId, fileRef: 'dummy://s63.pdf', requiresApproval: false, labelId: labelOf('0to8') });
  expect(doc.status).toBe(201);

  await openAs(page, '/buyouts');
  await expect(page.getByTestId('buyouts-page')).toBeVisible();
  await page.getByTestId('action-create-buyout').click();
  await pick(page, 'buyout-owner', 'Owner S63 e2e');
  await page.getByTestId('action-buyout-create-submit').click();
  await toastOk(page, 'Сделка создана');
  await expect(page).toHaveURL(/\/buyouts\/[^/]+$/);
  dealId = decodeURIComponent(new URL(page.url()).pathname.split('/').pop() ?? '');
  await expect(page.getByTestId('buyout-deal')).toHaveAttribute('data-state', 'waiting_document');
  await expect(page.getByTestId('buyout-no-items')).toBeVisible();

  await page.getByTestId('action-add-buyout-items').click();
  const dialog = page.getByTestId('form-dialog');
  await pick(page, 'buyout-isrc-0', `${I} · S63 Song`, I);
  await choose(page, 'buyout-seller-0', SELLER);
  await dialog.getByTestId('field-buyout-points-0').fill('10');
  await dialog.getByTestId('field-buyout-date').fill('2026-04-20');
  await dialog.getByTestId('action-buyout-items-submit').click();
  await toastOk(page, 'Добавлено позиций: 1');
  const item = page.locator(`[data-testid^="buyout-item-"][data-isrc="${I}"]`);
  await expect(item).toHaveAttribute('data-state', 'waiting_document');
  await expect(item.locator('[data-col="split"]')).toHaveText('40 %');
  await expect(item.locator('[data-col="points"]')).toHaveText('10');
  await expect(item.locator('[data-col="buyoutDate"]')).toHaveText('20.04.2026');

  await page.getByTestId('action-edit-buyout').click();
  await pick(page, 'buyout-document', 'S63 buyout');
  await page.getByTestId('action-buyout-edit-submit').click();
  await toastOk(page, 'Сделка сохранена');
  await expect(page.getByTestId('buyout-deal')).toHaveAttribute('data-state', 'active');
  await expect(item).toHaveAttribute('data-state', 'active');

  // the registry lists it
  await openAs(page, '/buyouts');
  await expect(page.getByTestId(`buyout-deal-${dealId}`)).toHaveAttribute('data-state', 'active');
});

test('S63 the mark on the split: effective 30 %, signed 40 %, the link to the deal, the badge', async ({ page }) => {
  await openAs(page, `/tracks/${I}?tab=rules`);
  const share = page.getByTestId(`share-${artistId}`).last();
  await expect(share).toContainText('30 %');
  const mark = page.getByTestId(`share-buyout-${artistId}`).last();
  await expect(mark).toHaveAttribute('data-state', 'active');
  await expect(mark).toContainText('по сплиту 40 %');
  await expect(mark).toContainText('выкуплено с 20.04.2026');
  await expect(page.getByTestId('track-bought')).toBeVisible();
  // the change form keeps the signed share
  await page.getByTestId('action-change-split').click();
  await expect(page.getByTestId('form-dialog').getByTestId('field-split-percent-0')).toHaveValue('40');
  await page.keyboard.press('Escape');
  await page.getByTestId(`share-buyout-link-${artistId}`).last().click();
  await expect(page).toHaveURL(new RegExp(`/buyouts/${dealId}$`));
});

test('S63 the closing (D-335): nothing earned, 0.00 recommended; 5.00 closed, changed, then removed by the cancel', async ({ page }) => {
  await openAs(page, `/buyouts/${dealId}?tab=closing`);
  const row = page.getByTestId(`buyout-closing-${artistId}-${labelOf('0to8')}`);
  await expect(row).toHaveAttribute('data-recommended', '0.00');
  await expect(row).toHaveAttribute('data-closing', '');
  await page.getByTestId(`action-buyout-close-${artistId}-${labelOf('0to8')}`).click();
  const dialog = page.getByTestId('form-dialog');
  await dialog.getByTestId('field-closing-amount').fill('5');
  await dialog.getByTestId('action-buyout-closing-submit').click();
  await toastOk(page, 'Закрытие сохранено');
  await expect(row).toHaveAttribute('data-closing', '5.00');
  await page.getByTestId(`action-buyout-close-${artistId}-${labelOf('0to8')}`).click();
  await dialog.getByTestId('field-closing-amount').fill('7.50');
  await dialog.getByTestId('action-buyout-closing-submit').click();
  await toastOk(page, 'Закрытие сохранено');
  await expect(row).toHaveAttribute('data-closing', '7.50');
});

test('S63 the cancel: a reason is required, the deal stays in the registry, the mark is gone', async ({ page }) => {
  await openAs(page, `/buyouts/${dealId}`);
  await page.getByTestId('action-cancel-buyout').click();
  await expect(page.getByTestId('confirm-dialog-ok')).toBeDisabled();
  await page.getByTestId('field-cancel-reason').fill('S63 e2e: cancelled');
  await confirm(page);
  await toastOk(page, 'Сделка отменена');
  await expect(page.getByTestId('buyout-deal')).toHaveAttribute('data-state', 'cancelled');
  await expect(page.getByTestId('buyout-cancelled')).toContainText('S63 e2e: cancelled');
  // the closing left with the deal (D-335)
  await page.getByTestId('tab-closing').click();
  await expect(page.getByTestId('buyout-closing')).toBeVisible();
  await expect(page.locator('[data-testid^="buyout-closing-"][data-closing="7.50"]')).toHaveCount(0);
  await openAs(page, `/tracks/${I}?tab=rules`);
  await expect(page.getByTestId(`share-${artistId}`).last()).toContainText('40 %');
  await expect(page.getByTestId(`share-buyout-${artistId}`)).toHaveCount(0);
  await expect(page.getByTestId('track-bought')).toHaveCount(0);
});
