import { expect, test, type Locator, type Page } from '@playwright/test';
import { apiPost, labelOf, openAs, settled, toastOk } from '../helpers';

// S64 (D-340…D-342, R5): the advertising screens with a synthetic owner, two pseudonyms and two tracks of their own.
// Track 1: A 25 / B 25 (the label 50); track 2: A 40 / B 20. An expense of 200 on track 1 in 2026-03 is written by hand
// after its preview (A 100, B 100 charged); a rule of 0 % for A from 2026-03 is set from the percent of the track table
// (preview → save): A 0, B 100, 100 unrecovered, borne by the payer (no sublabel on the track); «Треки» shows charged
// and unrecovered and opens the row by artist; the card of the expense shows A at 0 % and the bearer. Two expenses of
// 100 in 2026-05 / 2026-06: a rule of 50 % from 2026-05 replaces the open one in one save; its close after 2026-05
// (preview) brings 2026-06 back to 100 %. On the card of B «Добавить правила» on both tracks. Nothing seeded changes.

test.describe.configure({ mode: 'serial' });

const T1 = 'QZTST2600064';
const T2 = 'QZTST2600065';
let A = '';
let B = '';

const money = (cell: Locator) => cell.getByTestId('money');
const amount = (v: string) => new RegExp(`^${v}(\\.0+)?$`);
const trackRow = (page: Page, artistId: string, month: string) => page.getByTestId(`track-ads-table-row-${artistId}-${month}`);

test('S64 the world: an owner, two pseudonyms, two tracks with their splits', async ({ request }) => {
  const owner = await apiPost(request, '/owners', { name: 'Owner S64 e2e', kind: 'person', force: true });
  expect(owner.status).toBe(201);
  const ownerId = (owner.body as { id: string }).id;
  const artist = async (pseudonym: string) => {
    const res = await apiPost(request, '/artists', { pseudonym, ownerId, force: true });
    expect(res.status).toBe(201);
    return (res.body as { id: string }).id;
  };
  A = await artist('S64 Alpha e2e');
  B = await artist('S64 Beta e2e');
  expect((await apiPost(request, '/tracks', { title: 'S64 Song One', isrc: T1 })).status).toBe(201);
  expect((await apiPost(request, '/tracks', { title: 'S64 Song Two', isrc: T2 })).status).toBe(201);
  const split = (isrc: string, a: string, b: string) =>
    apiPost(request, '/splits', { isrc, validFrom: '2020-01-01', shares: [{ artistId: A, percent: a }, { artistId: B, percent: b }] });
  expect((await split(T1, '25', '25')).status).toBe(201);
  expect((await split(T2, '40', '20')).status).toBe(201);
});

test('S64 an expense by hand: the preview says who is charged, the save writes it', async ({ page }) => {
  await openAs(page, `/ads?label=${labelOf('0to8')}`);
  await settled(page);
  await page.getByTestId('action-create-ad').click();
  const dialog = page.getByTestId('form-dialog');
  await dialog.getByTestId('field-ad-isrc').fill(T1);
  await dialog.getByTestId('field-ad-month').fill('2026-03');
  await dialog.getByTestId('field-ad-amount').fill('200');
  await dialog.getByTestId('field-ad-comment').fill('S64 promo');
  await dialog.getByTestId('action-ad-preview').click();
  const preview = dialog.getByTestId('ad-preview');
  await expect(preview).toHaveAttribute('data-class', 'new');
  await expect(money(preview.locator('[data-col="charged"]'))).toHaveAttribute('title', amount('200'));
  await expect(money(preview.locator('[data-col="unrecovered"]'))).toHaveAttribute('title', amount('0'));
  // a changed amount needs a new preview
  await dialog.getByTestId('field-ad-amount').fill('201');
  await expect(dialog.getByTestId('action-ad-create-submit')).toBeDisabled();
  await dialog.getByTestId('field-ad-amount').fill('200');
  await dialog.getByTestId('action-ad-preview').click();
  await dialog.getByTestId('action-ad-create-submit').click();
  await toastOk(page, /Записан расход/);
});

test('S64 a rule of 0 % from the percent of the track table: the preview, then «0 %» in the table', async ({ page }) => {
  await openAs(page, `/tracks/${T1}?tab=ads`);
  await settled(page);
  const rowA = trackRow(page, A, '2026-03');
  await expect(rowA).toHaveAttribute('data-source', 'default');
  await expect(rowA.locator('[data-col="recoup"]')).toContainText('100 %');
  await expect(money(rowA.locator('[data-col="charged"]'))).toHaveAttribute('title', amount('100'));
  await rowA.getByTestId('action-recoup-cell').click();
  const dialog = page.getByTestId('form-dialog');
  await expect(dialog.getByTestId('recoup-rule-target')).toContainText('S64 Alpha e2e');
  await expect(dialog.getByTestId('field-recoup-percent')).toHaveValue('0');
  await expect(dialog.getByTestId('field-recoup-from')).toHaveValue('2026-03');
  await dialog.getByTestId('field-recoup-comment').fill('S64 deal');
  await expect(dialog.getByTestId('action-recoup-submit')).toBeDisabled();
  await dialog.getByTestId('action-recoup-preview').click();
  await expect(dialog.getByTestId('recoup-preview-row-0')).toHaveAttribute('data-class', 'new');
  const change = dialog.getByTestId(`recoup-change-${A}-${T1}-2026-03`);
  await expect(money(change.locator('[data-col="before"]'))).toHaveAttribute('title', amount('100'));
  await expect(money(change.locator('[data-col="after"]'))).toHaveAttribute('title', amount('0'));
  await dialog.getByTestId('action-recoup-submit').click();
  await toastOk(page, 'Правила: новых 1, закрыто 0, отменено 0');
  await expect(rowA).toHaveAttribute('data-source', 'term');
  await expect(rowA.locator('[data-col="recoup"]')).toContainText('0 %');
  await expect(rowA.locator('[data-col="comment"]')).toHaveText('S64 deal');
  await expect(money(rowA.locator('[data-col="charged"]'))).toHaveAttribute('title', amount('0'));
  await expect(money(rowA.locator('[data-col="unrecovered"]'))).toHaveAttribute('title', amount('100'));
  await expect(money(trackRow(page, B, '2026-03').locator('[data-col="charged"]'))).toHaveAttribute('title', amount('100'));
  await expect(page.getByTestId('track-terms-table').locator(`[data-testid^="recoup-term-"]`)).toHaveCount(1);
});

test('S64 the tab «Треки»: charged and unrecovered of the track, the row opened by artist', async ({ page }) => {
  await openAs(page, `/ads?tab=tracks&label=${labelOf('0to8')}`);
  await settled(page);
  await page.getByTestId('field-ads-q').fill(T1);
  const row = page.getByTestId(`ads-track-${T1}`);
  await expect(money(row.locator('[data-col="spend"]'))).toHaveAttribute('title', amount('200'));
  await expect(money(row.locator('[data-col="charged"]'))).toHaveAttribute('title', amount('100'));
  await expect(money(row.locator('[data-col="unrecovered"]'))).toHaveAttribute('title', amount('100'));
  await expect(row.locator('[data-col="terms"]')).toHaveText('1');
  await row.getByTestId('action-ads-track-expand').click();
  const parts = page.getByTestId(`ads-track-parts-${T1}`);
  await expect(money(parts.getByTestId(`ads-track-parts-${T1}-row-${A}-2026-03`).locator('[data-col="charged"]'))).toHaveAttribute('title', amount('0'));
  await expect(money(parts.getByTestId(`ads-track-parts-${T1}-row-${B}-2026-03`).locator('[data-col="charged"]'))).toHaveAttribute('title', amount('100'));
  await expect(money(parts.getByTestId(`ads-track-parts-${T1}-total`).locator('[data-col="unrecovered"]'))).toHaveAttribute('title', amount('100'));
});

test('S64 the expense: A at 0 % by the rule, B charged; the unrecovered piece is borne by the payer', async ({ page }) => {
  await openAs(page, `/tracks/${T1}?tab=ads`);
  await settled(page);
  await page.getByTestId('entity-ads-table').getByRole('link', { name: '2026-03' }).click();
  await expect(page.getByTestId('ad-page')).toBeVisible();
  const a = page.getByTestId(`ad-part-${A}`);
  await expect(a.locator('[data-col="percent"]')).toHaveText('0 %');
  await expect(a.getByTestId('ad-part-reason-term')).toHaveText('no-recoup 0 %');
  await expect(money(a.locator('[data-col="recovered"]'))).toHaveAttribute('title', amount('0'));
  const b = page.getByTestId(`ad-part-${B}`);
  await expect(b.getByTestId('ad-part-reason-charged')).toBeVisible();
  await expect(money(b.locator('[data-col="recovered"]'))).toHaveAttribute('title', amount('100'));
  const piece = page.getByTestId('ad-pieces').locator('[data-testid^="ad-piece-"]');
  await expect(piece).toHaveCount(1);
  await expect(piece).toHaveAttribute('data-cause', 'term');
  await expect(piece).toHaveAttribute('data-artist-id', A);
  await expect(piece).toHaveAttribute('data-bearer-kind', 'label');
  await expect(piece).toHaveAttribute('data-bearer-id', labelOf('0to8'));
  await expect(money(piece.locator('[data-col="amount"]'))).toHaveAttribute('title', amount('100'));
});

test('S64 a replacement from a month in one save: 50 % from 2026-05 closes the 0 % rule at its start', async ({ page }) => {
  const made = await apiPost(page.request, '/ads/apply', {
    items: [
      { isrc: T1, month: '2026-05', amount: '100', labelId: labelOf('0to8') },
      { isrc: T1, month: '2026-06', amount: '100', labelId: labelOf('0to8') },
    ],
  });
  expect(made.status).toBe(201);
  await openAs(page, `/tracks/${T1}?tab=ads`);
  await settled(page);
  await page.getByTestId('field-track-ads-month').selectOption('2026-05');
  const rowA = trackRow(page, A, '2026-05');
  await expect(rowA).toHaveAttribute('data-source', 'term');
  await expect(trackRow(page, A, '2026-03')).toHaveCount(0);
  await rowA.getByTestId('action-recoup-cell').click();
  const dialog = page.getByTestId('form-dialog');
  await dialog.getByTestId('field-recoup-percent').fill('50');
  await expect(dialog.getByTestId('field-recoup-from')).toHaveValue('2026-05');
  await dialog.getByTestId('action-recoup-preview').click();
  await expect(dialog.getByTestId('recoup-preview-row-0')).toHaveAttribute('data-class', 'replaces');
  await expect(money(dialog.getByTestId(`recoup-change-${A}-${T1}-2026-05`).locator('[data-col="after"]'))).toHaveAttribute('title', amount('25'));
  await expect(money(dialog.getByTestId(`recoup-change-${A}-${T1}-2026-06`).locator('[data-col="after"]'))).toHaveAttribute('title', amount('25'));
  await expect(dialog.getByTestId(`recoup-change-${A}-${T1}-2026-03`)).toHaveCount(0);
  await dialog.getByTestId('action-recoup-submit').click();
  await toastOk(page, 'Правила: новых 1, закрыто 1, отменено 0');
  await expect(rowA.locator('[data-col="recoup"]')).toContainText('50 %');
  await page.getByTestId('field-track-ads-month').selectOption('');
  await expect(trackRow(page, A, '2026-03').locator('[data-col="recoup"]')).toContainText('0 %');
  const terms = page.getByTestId('track-terms-table');
  await expect(terms.locator('[data-testid^="recoup-term-"][data-state="closed"]')).toContainText('2026-03 — 2026-04');
  await expect(terms.locator('[data-testid^="recoup-term-"][data-state="open"]')).toContainText('50 %');
});

test('S64 the close through the preview: the 50 % rule ends after 2026-05, 2026-06 is charged in full again', async ({ page }) => {
  await openAs(page, `/tracks/${T1}?tab=ads`);
  await settled(page);
  const open = page.getByTestId('track-terms-table').locator('[data-testid^="recoup-term-"][data-state="open"]');
  await open.getByTestId('action-recoup-term-close').click();
  const dialog = page.getByTestId('form-dialog');
  await dialog.getByTestId('field-recoup-close-month').fill('2026-05');
  await dialog.getByTestId('action-recoup-preview').click();
  await expect(dialog.getByTestId('recoup-preview-row-0')).toHaveAttribute('data-class', 'closes');
  const change = dialog.getByTestId(`recoup-change-${A}-${T1}-2026-06`);
  await expect(money(change.locator('[data-col="before"]'))).toHaveAttribute('title', amount('25'));
  await expect(money(change.locator('[data-col="after"]'))).toHaveAttribute('title', amount('50'));
  await dialog.getByTestId('action-recoup-submit').click();
  await toastOk(page, 'Правила: новых 0, закрыто 1, отменено 0');
  await expect(trackRow(page, A, '2026-06')).toHaveAttribute('data-source', 'default');
  await expect(trackRow(page, A, '2026-05')).toHaveAttribute('data-source', 'term');
  await expect(page.getByTestId('track-terms-table').locator('[data-testid^="recoup-term-"][data-state="open"]')).toHaveCount(0);
});

test('S64 the card of B: the total equals the balance; «Добавить правила» on its two tracks', async ({ page }) => {
  await openAs(page, `/artists/${B}?tab=ads&label=`);
  await settled(page);
  await expect(page.getByTestId(`artist-ads-track-${T1}`)).toBeVisible();
  // B: 100 (2026-03) + 50 + 50 on track 1; the total of the money answer is the adsCharged of the balance
  await expect(money(page.getByTestId('artist-ads-total'))).toHaveAttribute('title', amount('200'));
  await expect(money(page.getByTestId('artist-ads-balance'))).toHaveAttribute('title', amount('200'));
  await page.getByTestId('action-add-recoup-terms').click();
  const dialog = page.getByTestId('form-dialog');
  await expect(dialog.getByTestId('recoup-candidates')).toHaveAttribute('data-count', '2');
  await dialog.getByTestId(`field-recoup-candidate-${T1}`).check();
  await dialog.getByTestId(`field-recoup-candidate-${T2}`).check();
  await dialog.getByTestId('field-recoup-from').fill('2026-01');
  await dialog.getByTestId('action-recoup-preview').click();
  await expect(dialog.getByTestId('recoup-preview-totals')).toHaveAttribute('data-new', '2');
  await expect(dialog.getByTestId('recoup-pick-0')).toBeChecked();
  await expect(dialog.getByTestId('recoup-pick-1')).toBeChecked();
  await dialog.getByTestId('action-recoup-submit').click();
  await toastOk(page, 'Правила: новых 2, закрыто 0, отменено 0');
  await expect(page.getByTestId('artist-terms-table').locator('[data-testid^="recoup-term-"][data-state="open"]')).toHaveCount(2);
  await expect(money(page.getByTestId('artist-ads-total'))).toHaveAttribute('title', amount('0'));
  await expect(money(page.getByTestId('artist-ads-balance'))).toHaveAttribute('title', amount('0'));
});
