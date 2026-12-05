import { expect, test, type Page } from '@playwright/test';
import { expectMoneyCalls, openAs, sc, settled } from '../helpers';

// P11 «Псевдонимы» as the catalogs of the tracks and the releases (D-336): the rows are one page of
// `GET /artists/catalog`, the money of the rows on the screen is one `POST /money/master/query` (scope artists, grain
// artist: the pseudonym's own master B and C for the period and the sublabel of the page). Read on S24/1 (A-241: a
// split of 50, the owner's migration payout carries no pseudonym: the list shows royalty, not the balance). Reads only.

const cell = (row: ReturnType<Page['getByTestId']>, col: string) => row.locator(`[data-col="${col}"]`);
async function expectMoney(row: ReturnType<Page['getByTestId']>, values: Record<string, string>) {
  for (const [col, value] of Object.entries(values)) await expect(cell(row, col).getByTestId('money'), col).toHaveAttribute('title', value);
}

test('S24/1 A-241: the row names the owner (a link), its tracks, rules and contracts; the money of the visible rows arrives in one call', async ({ page }) => {
  const k = sc(24, 1);
  await openAs(page, '/artists?q=A-241');
  await expect(page.getByTestId('artists-grid')).toBeVisible();
  const row = page.getByTestId(`artist-${k.artists.A}`);
  await expect(row).toBeVisible();
  await expect(page.getByTestId('artists-count')).toContainText('1');
  await expect(page.getByTestId(`artist-pseudonym-${k.artists.A}`).getByRole('link')).toHaveAttribute('href', `/artists/${k.artists.A}`);
  const owner = page.getByTestId(`artist-owner-${k.artists.A}`);
  await expect(owner.getByRole('link')).toHaveAttribute('href', `/owners/${k.owners.A}`);
  await expect(owner).toContainText('Owner A-241');
  await expect(row.getByTestId('chip-confirmed')).toBeVisible();
  await expect(cell(row, 'tracks')).toHaveText('1');
  await expect(cell(row, 'splitRows')).toHaveText('1');
  await expect(cell(row, 'participations')).toHaveText('0');
  await expect(cell(row, 'contracts')).toHaveText('1');
  await expect(cell(row, 'undocumented')).toHaveText('0');
  await settled(page);
  await expect(row.getByTestId('money-pending')).toHaveCount(0);
  await expectMoney(row, { earned: '50', waiting: '0', total: '50' });
  await expect(page.getByTestId('artists-period')).toHaveText('Мастер за всё время');
  expectMoneyCalls(page, 1);
});

// D-232: S23 NG-231 removed with the sublabel rule
test('the links open the pseudonym (P12) and the owner (P10); a period without income reads «—»; the export saves a csv of the rows', async ({ page }) => {
  const k = sc(24, 1);
  await openAs(page, '/artists?q=A-241');
  await page.getByTestId(`artist-pseudonym-${k.artists.A}`).getByRole('link').click();
  await expect(page).toHaveURL(new RegExp(`/artists/${k.artists.A}`));
  await expect(page.getByTestId('artist-page-title')).toHaveText('A-241');
  await page.goBack();
  await expect(page.getByTestId(`artist-${k.artists.A}`)).toBeVisible();
  await page.getByTestId(`artist-owner-${k.artists.A}`).getByRole('link').click();
  await expect(page).toHaveURL(new RegExp(`/owners/${k.owners.A}`));
  await expect(page.getByTestId('owner-page-title')).toHaveText('Owner A-241');
  await openAs(page, '/artists?q=A-241&from=2019-01&to=2019-01');
  await expect(page.getByTestId('artists-period')).toHaveText('Мастер за 2019-01 — 2019-01');
  const row = page.getByTestId(`artist-${k.artists.A}`);
  await settled(page);
  await expect(cell(row, 'earned')).toHaveAttribute('data-no-money', 'true');
  expectMoneyCalls(page, 1);
  await openAs(page, '/artists?q=A-241');
  await expect(page.getByTestId(`artist-${k.artists.A}`)).toBeVisible();
  const download = page.waitForEvent('download');
  await page.getByTestId('action-artists-export').click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/^псевдонимы_мастер_.*\.csv$/);
});
