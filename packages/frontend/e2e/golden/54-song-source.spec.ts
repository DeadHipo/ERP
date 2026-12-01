import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { isrc, openAs, pseudonym, sc, settled, toastOk } from '../helpers';

// S62 (D-313, D-314): the source of the shares of a song on P32. The songwriter W1 of S18 is marked a registrar on
// «Связи»: its song T-A-181 becomes the label's and W1 earns nothing; then the song gets its track (the ISRC of S11,
// split A 50): the source is the track and the whole song goes to the pseudonym of that split. The spec restores what
// it changes (the track taken away, the mark removed).

test.describe.configure({ mode: 'serial' });

const WRITER = pseudonym('W1', 18, 1);
const TRACK = isrc(11, 1, 1);
const ARTIST = pseudonym('A', 11, 1);

const songRow = (page: Page) => page.locator('[row-id]').filter({ hasText: 'T-A-181' });
const source = (page: Page) => songRow(page).locator('[data-testid^="song-source-"]');
async function openSongs(page: Page) {
  await openAs(page, '/publishing-v2?tab=tracks&label=');
  await page.getByTestId('field-song-search').fill('T-A-181');
  await expect(songRow(page).first()).toBeVisible();
}
async function setRegistrar(page: Page, on: boolean) {
  await openAs(page, '/publishing-v2?tab=links&label=');
  const row = page.locator('[row-id]').filter({ has: page.getByRole('link', { name: WRITER, exact: true }) });
  await row.getByTestId('action-choose-owner').click();
  const box = page.getByTestId('field-link-registrar');
  await expect(box).toBeChecked({ checked: !on });
  await box.setChecked(on);
  await page.getByTestId('form-dialog').getByTestId('action-link-submit').click();
  await toastOk(page);
  await expect(row.locator('[data-testid^="link-owner-"]')).toHaveAttribute('data-registrar', String(on));
}
async function trackButton(page: Page) {
  const id = await songRow(page).first().getAttribute('row-id');
  return page.locator(`[row-id="${id}"]`).getByTestId('action-set-isrcs');
}
async function earned(page: Page, owner: string, value: string) {
  await openAs(page, `/owners/${owner}?tab=balance&label=`);
  await settled(page);
  await expect(page.getByTestId('balance-earned').getByTestId('money')).toHaveAttribute('title', value);
}

test('S62 a registrar\'s song: the label\'s without a track, its artists\' by the track; restored', async ({ page }) => {
  await openSongs(page);
  await expect(source(page)).toHaveAttribute('data-kind', 'author');
  await earned(page, sc(18).owners.W1 ?? '', '50');

  // the registrar mark: the song is the label's, W1 earns nothing
  await setRegistrar(page, true);
  await openSongs(page);
  await expect(source(page)).toHaveAttribute('data-kind', 'label');
  await expect(source(page)).toHaveAttribute('data-registrar', 'true');
  await earned(page, sc(18).owners.W1 ?? '', '0');

  // the filter by the source keeps the song under «Лейбл» and hides it under «Трек»
  await openSongs(page);
  await page.getByTestId('field-song-source').click();
  await page.getByRole('option', { name: 'Трек', exact: true }).click();
  await expect(songRow(page)).toHaveCount(0);
  await page.getByTestId('field-song-source').click();
  await page.getByRole('option', { name: 'Все источники', exact: true }).click();

  // one track: found in the catalog by its ISRC, chosen, saved
  await (await trackButton(page)).click();
  await expect(page.getByTestId('track-none')).toBeChecked();
  await page.getByTestId('field-isrc-add').fill(TRACK);
  await page.getByTestId('picker-list-isrc-add').getByRole('option', { name: new RegExp(TRACK) }).first().click();
  await expect(page.getByTestId(`track-${TRACK}`)).toBeChecked();
  await page.getByTestId('action-isrcs-submit').click();
  await toastOk(page, `T-A-181: трек ${TRACK}`);
  await expect(source(page)).toHaveAttribute('data-kind', 'track');
  await expect(source(page)).toHaveAttribute('data-isrc', TRACK);
  await expect(source(page)).toContainText(`${ARTIST} 100 %`);
  // the artist of the track gets the song at its own percent (no term: the default 50 waits)
  await openAs(page, `/owners/${sc(11).owners.A ?? ''}?tab=balance&label=`);
  await settled(page);
  await expect(page.getByTestId('waiting-publishing_terms_unconfirmed')).toBeVisible();

  // restore: the track taken away, the mark removed
  await openSongs(page);
  await (await trackButton(page)).click();
  await expect(page.getByTestId(`track-${TRACK}`)).toBeChecked();
  await page.getByTestId('track-none').check();
  await page.getByTestId('action-isrcs-submit').click();
  await toastOk(page, 'T-A-181: трек убран');
  await expect(source(page)).toHaveAttribute('data-kind', 'label');
  await setRegistrar(page, false);
  await openSongs(page);
  await expect(source(page)).toHaveAttribute('data-kind', 'author');
  await earned(page, sc(18).owners.W1 ?? '', '50');
});
