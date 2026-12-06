import { expect, test, type Page } from '@playwright/test';
import { expectMoneyCalls, openAs, sc, settled } from '../helpers';

// P11 «Псевдонимы» as the catalogs of the tracks and the releases (D-336, D-337): the rows are one page of
// `GET /artists/catalog` (the pseudonym with its owner, the tracks, the sum), the money of the rows on the screen is one
// `POST /money/master/query` (scope artists, grain artist: the pseudonym's own master B + C for the period and the
// sublabel of the page); the panel of a row breaks it down by track (grain artist,isrc). Read on S24/1 (A-241: a split
// of 50, the owner's migration payout carries no pseudonym: the list shows royalty, not the balance). Reads only.

const cell = (row: ReturnType<Page['getByTestId']>, col: string) => row.locator(`[data-col="${col}"]`);
async function expectMoney(row: ReturnType<Page['getByTestId']>, values: Record<string, string>) {
  for (const [col, value] of Object.entries(values)) await expect(cell(row, col).getByTestId('money'), col).toHaveAttribute('title', value);
}

test('S24/1 A-241: the row names the owner, its tracks and the sum; the money of the visible rows arrives in one call', async ({ page }) => {
  const k = sc(24, 1);
  await openAs(page, '/artists?q=A-241');
  await expect(page.getByTestId('artists-grid')).toBeVisible();
  const row = page.getByTestId(`artist-${k.artists.A}`);
  await expect(row).toBeVisible();
  await expect(page.getByTestId('artists-count')).toContainText('1');
  await expect(page.getByTestId(`artist-pseudonym-${k.artists.A}`).getByRole('link')).toHaveAttribute('href', `/artists/${k.artists.A}`);
  const owner = page.getByTestId(`artist-owner-${k.artists.A}`);
  await expect(owner).toHaveAttribute('data-owner', k.owners.A as string);
  await expect(owner).toContainText('Owner A-241');
  await expect(cell(row, 'tracks')).toHaveText('1');
  await settled(page);
  await expect(row.getByTestId('money-pending')).toHaveCount(0);
  await expectMoney(row, { total: '50' });
  await expect(page.getByTestId('artists-period')).toHaveText('Мастер за всё время');
  expectMoneyCalls(page, 1);
});

// D-232: S23 NG-231 removed with the sublabel rule
test('the link opens the pseudonym (P12), the panel breaks the sum down by track; a period without income reads «—»; the export saves a csv of the rows', async ({ page }) => {
  const k = sc(24, 1);
  await openAs(page, '/artists?q=A-241');
  await page.getByTestId(`artist-pseudonym-${k.artists.A}`).getByRole('link').click();
  await expect(page).toHaveURL(new RegExp(`/artists/${k.artists.A}`));
  await expect(page.getByTestId('artist-page-title')).toHaveText('A-241');
  await page.goBack();
  await expect(page.getByTestId(`artist-${k.artists.A}`)).toBeVisible();
  await page.getByTestId(`row-open-${k.artists.A}`).click();
  const panel = page.getByTestId('preview-panel');
  await expect(panel.getByTestId('preview-title')).toHaveText('A-241');
  await expect(panel.getByTestId('preview-totals').locator('[data-col="net"]').getByTestId('money')).toHaveAttribute('title', '50');
  const tracks = panel.getByTestId('preview-tracks').locator('tbody tr');
  await expect(tracks).toHaveCount(1);
  await expect(tracks.first().locator('[data-col="net"]').getByTestId('money')).toHaveAttribute('title', '50');
  await expect(page).toHaveURL(new RegExp(`open=${k.artists.A}`));
  await openAs(page, '/artists?q=A-241&from=2019-01&to=2019-01');
  await expect(page.getByTestId('artists-period')).toHaveText('Мастер за 2019-01 — 2019-01');
  const row = page.getByTestId(`artist-${k.artists.A}`);
  await settled(page);
  await expect(cell(row, 'total')).toHaveAttribute('data-no-money', 'true');
  expectMoneyCalls(page, 1);
  await openAs(page, '/artists?q=A-241');
  await expect(page.getByTestId(`artist-${k.artists.A}`)).toBeVisible();
  const download = page.waitForEvent('download');
  await page.getByTestId('action-artists-export').click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/^псевдонимы_мастер_.*\.csv$/);
});
