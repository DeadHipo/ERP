import { expect, test, type Page } from '@playwright/test';
import { apiPost, expectMoneyCalls, isrc, labelOf, openAs, sc, settled } from '../helpers';

// P12 Псевдоним (D-165): the money of one pseudonym from its reach, read on S24/1 (A: split 50, the owner's migration
// payout carries no pseudonym) and S23 (NG: the sublabel recipient with an advance), then the advertising charged to a
// pseudonym on S24/2 (this spec is the actor of S24/2: an expense of 10 on its ISRC; 24-owner read its before state).

test.describe.configure({ mode: 'serial' });

const fact = (page: Page, name: string) => page.getByTestId(`balance-${name}`).getByTestId('money');
async function openArtist(page: Page, artistId: string, tab = 'balance') {
  await openAs(page, `/artists/${artistId}?tab=${tab}`);
  await settled(page);
  expectMoneyCalls(page, 1);
  await expect(page.getByTestId('artist-page-title')).toBeVisible();
}
async function expectTotals(page: Page, totals: Record<string, string>) {
  for (const [name, value] of Object.entries(totals)) await expect(fact(page, name), name).toHaveAttribute('title', value);
}

test('S24/1 A: earned 50 of net 100, nothing recouped or charged, the payout of 30 is the pseudonym’s; the owner is a link', async ({ page }) => {
  const k = sc(24, 1);
  await openArtist(page, k.artists.A ?? '');
  await expect(page.getByTestId('artist-page-title')).toHaveText('A-241');
  await expect(page.getByTestId('artist-owner').getByRole('link')).toHaveAttribute('href', `/owners/${k.owners.A}`);
  await expect(page.getByTestId('artist-headline').getByTestId('money')).toHaveAttribute('title', '50');
  await expectTotals(page, { earned: '50', waiting: '0', recouped: '0', unrecouped: '0', adsCharged: '0', paid: '30', received: '100', periodEarned: '50' });
  await expect(page.getByTestId('waiting-by-reason')).toContainText('ничего не ждёт');
  await expect(page.getByTestId('by-label-0to8').locator('[data-col="earned"]').getByTestId('money')).toHaveAttribute('title', '50');
  const track = page.getByTestId(`balance-track-${isrc(24, 1, 1)}`);
  await expect(track.locator('[data-col="net"]').getByTestId('money')).toHaveAttribute('title', '100');
  await expect(track.locator('[data-col="earned"]').getByTestId('money')).toHaveAttribute('title', '50');
  await expect(track.getByRole('link')).toHaveAttribute('href', `/tracks/${isrc(24, 1, 1)}`);
  await expect(page.getByTestId('positions')).toContainText('нет');
  await expect(page.getByTestId('balance-ads')).toContainText('рекламы нет');
  // D-289, D-290: no publishing on this pseudonym; the settlement adds up to the position
  await expect(page.getByTestId('balance-publishingEarned').getByTestId('money')).toHaveAttribute('title', '0');
  const part = (name: string, col: string) => page.getByTestId(`settlement-${name}`).locator(`[data-col="${col}"]`).getByTestId('money');
  await expect(part('earned', 'master')).toHaveAttribute('title', '50');
  // D-362: every payout names its pseudonym: the payout of 30 is «paid by the pseudonym», nothing is shared from the owner
  await expect(part('paid', 'total')).toHaveAttribute('title', '30');
  await expect(part('position', 'total')).toHaveAttribute('title', '20');
  // D-291: the payout of the pseudonym: the gate lets its position of 20 through; under «Все» the button asks for a label
  await expect(page.getByTestId('artist-payout-gate').locator('[data-allowed]')).toHaveAttribute('data-allowed', 'true');
  await expect(page.getByTestId('artist-payout-amount').getByTestId('money')).toHaveAttribute('title', '20.00');
  await expect(page.getByTestId('action-pay-artist')).toBeDisabled();
  await page.getByRole('tab', { name: 'Выплаты' }).click();
  await expect(page.getByTestId('payouts-total').getByTestId('money')).toHaveAttribute('title', '30');
});

test('S24/1 A: the tabs — the split row with its document, the contract, operations, history; the period narrows the per-period fields', async ({ page }) => {
  const k = sc(24, 1);
  await openArtist(page, k.artists.A ?? '', 'rules');
  // D-281: one row per ISRC with the share of the pseudonym in the split in force; the panel holds the split history
  const splitId = k.splits[isrc(24, 1, 1)]?.[0] ?? '';
  const row = page.getByTestId(`artist-track-${isrc(24, 1, 1)}`);
  await expect(row).toHaveAttribute('data-kind', 'split');
  await expect(row).toHaveAttribute('data-split-id', splitId);
  await expect(row.locator('[data-col="share"]')).toContainText('50 %');
  await expect(row.locator('[data-col="coauthors"]')).toHaveText('—');
  await expect(row.locator('[data-col="document"]').getByTestId('chip-approved')).toBeVisible();
  await expect(row.getByTestId(`track-name-${isrc(24, 1, 1)}`)).toBeVisible();
  await row.getByTestId(`artist-track-history-${isrc(24, 1, 1)}`).click();
  await expect(page).toHaveURL(new RegExp(`open=${isrc(24, 1, 1)}`));
  const panel = page.getByTestId('preview-panel');
  await expect(panel.locator(`[data-preview="track:${isrc(24, 1, 1)}"]`)).toBeVisible();
  const split = panel.getByTestId(`history-split-${splitId}`);
  await expect(split).toHaveAttribute('data-mine', 'true');
  await expect(split.getByTestId(`history-share-${splitId}-${k.artists.A}`)).toContainText('A-241');
  await expect(split.getByTestId(`history-share-${splitId}-${k.artists.A}`)).toContainText('50 %');
  await expect(split.getByTestId('chip-approved')).toBeVisible();
  await expect(panel.getByTestId('split-participations')).toContainText('Участий нет');
  await panel.getByTestId('preview-close').click();
  await expect(page).not.toHaveURL(/open=/);
  await page.getByTestId('tab-documents').click();
  await expect(page).toHaveURL(/tab=documents/);
  await expect(page.getByTestId(`document-${k.documents['contract:A']}`)).toContainText('утверждён');
  await expect(page.getByTestId('documents-tab').locator('tr[data-testid^="contract-"]')).toHaveCount(1);
  await page.getByTestId('tab-operations').click();
  // D-362: the migrated payout of 30 names this pseudonym, so it is listed here; D-364: an operation is recorded from
  // this tab with the pseudonym fixed (closed under «Все», open under a label)
  await expect(page.getByTestId('operations-tab').locator('[data-testid^="operation-"][row-id]')).toHaveCount(1);
  await expect(page.getByTestId('action-create-operation')).toBeDisabled();
  await openAs(page, `/artists/${k.artists.A}?tab=operations&label=${labelOf('0to8')}`);
  await page.getByTestId('action-create-operation').click();
  await expect(page.getByTestId('form-dialog').getByTestId('field-op-artist')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('form-dialog')).toBeHidden();
  await page.getByTestId('tab-history').click();
  await expect(page.getByTestId('history-tab')).toBeVisible();
  // the period: April has no unit of this ISRC, so the per-period fields are 0 and the totals stay
  await openAs(page, `/artists/${k.artists.A}?tab=balance&from=2026-04&to=2026-04`);
  await settled(page);
  expectMoneyCalls(page, 1);
  await expectTotals(page, { earned: '50', periodEarned: '0', received: '0' });
  await expect(page.getByTestId('balance-tracks')).toContainText('нет');
});

// D-232: S23 NG (the sublabel recipient and its rule) removed with the sublabel rule
test('the owner page links to the pseudonym; the splits list and the document card link pseudonyms', async ({ page }) => {
  const k = sc(24, 1);
  await openAs(page, `/owners/${k.owners.A}?tab=balance`);
  await settled(page);
  await page.getByTestId(`balance-artist-${k.artists.A}`).getByRole('link').click();
  await expect(page).toHaveURL(new RegExp(`/artists/${k.artists.A}`));
  await expect(page.getByTestId('artist-page-title')).toHaveText('A-241');
  await openAs(page, `/documents/${k.documents.appendix}`);
  await settled(page);
  await expect(page.getByTestId(`split-${k.splits[isrc(24, 1, 1)]?.[0]}`).getByRole('link', { name: 'A-241' })).toHaveAttribute('href', `/artists/${k.artists.A}`);
});

test('S24/2 A (actor): an expense of 10 on its ISRC is charged to the pseudonym at once and shows on both cards', async ({ page, request }) => {
  const k = sc(24, 2);
  const created = await apiPost(request, '/ads/apply', { items: [{ isrc: isrc(24, 2, 1), month: '2026-03', amount: '10', comment: 'e2e artist ad', labelId: labelOf('0to8') }] });
  expect(created.status).toBe(201);
  const adId = (created.body as { created: { id: string }[] }).created[0]?.id ?? '';
  await openArtist(page, k.artists.A ?? '');
  await expectTotals(page, { earned: '50', adsCharged: '10' });
  const charge = page.getByTestId(`ad-position-${adId}-artist`);
  await expect(charge.locator('[data-col="amount"]').getByTestId('money')).toHaveAttribute('title', '10');
  await expect(charge.getByRole('link').first()).toHaveAttribute('href', `/ads/${adId}`);
  // D-342: the tab «Реклама» — the track with advertising, the money of the pseudonym and its total = adsCharged of the balance
  await page.getByTestId('tab-ads').click();
  await expect(page.getByTestId(`artist-ads-track-${isrc(24, 2, 1)}`)).toBeVisible();
  const money = page.getByTestId(`artist-ads-money-${isrc(24, 2, 1)}`);
  await expect(money.locator('[data-col="charged"]').getByTestId('money')).toHaveAttribute('title', /^10(\.0+)?$/);
  await expect(page.getByTestId('artist-ads-total').getByTestId('money')).toHaveAttribute('title', /^10(\.0+)?$/);
  await expect(page.getByTestId('artist-ads-balance').getByTestId('money')).toHaveAttribute('title', '10');
  // the owner: earned 50 − paid 70 − advertising 10 = −30 (shown 0)
  await openAs(page, `/owners/${k.owners.A}?tab=balance`);
  await settled(page);
  await expect(fact(page, 'adsCharged')).toHaveAttribute('title', '10');
  await expect(fact(page, 'payable')).toHaveAttribute('title', '-30');
});
