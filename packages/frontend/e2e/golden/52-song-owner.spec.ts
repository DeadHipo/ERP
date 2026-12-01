import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { openAs, pick, sc, settled, toastOk } from '../helpers';

// S18 (D-287, D-317): the manual split of a song, set in the panel of the song on P32 «Треки». T-A-181 of the
// songwriter W1 is given whole to the pseudonym W2-181 from 2020: the owner of W2 earns it at W2's 90 % on that
// pseudonym; then the source goes back to the author and W1's link decides again. The spec restores what it changes.

test.describe.configure({ mode: 'serial' });

const row = (page: Page) => page.locator('[row-id]').filter({ hasText: 'T-A-181' });
const source = (page: Page) => row(page).locator('[data-testid^="song-source-"]');
async function openSong(page: Page) {
  await openAs(page, '/publishing-v2?tab=tracks&label=');
  await page.getByTestId('field-song-search').fill('T-A-181');
  await expect(row(page)).toHaveCount(1);
  await row(page).getByRole('gridcell', { name: 'T-A-181', exact: true }).click();
  await expect(page.getByTestId('preview-panel').getByTestId('song-panel-title')).toHaveText('T-A-181');
}

test('S18 the source of a song: a manual split set in the panel, the money lands on the pseudonym, then back to the author', async ({ page }) => {
  await openSong(page);
  // an author's song: the author is chosen, a track is not offered
  await expect(page.getByTestId('song-panel-source')).toHaveAttribute('data-kind', 'author');
  await expect(page.getByTestId('source-kind-default')).toBeChecked();
  await expect(page.getByTestId('source-kind-track')).toHaveCount(0);
  await expect(page.getByTestId('song-split-versions')).toHaveCount(0);

  // only the fields of the chosen source are shown; without a month and rows nothing is sent
  await page.getByTestId('source-kind-manual').check();
  await expect(page.getByTestId('action-song-source-submit')).toBeDisabled();
  await page.getByTestId('field-song-split-month').fill('2020-01');
  await page.getByTestId('action-song-split-add').click();
  await pick(page, 'song-split-artist-0', 'W2-181');
  // more than the whole song is refused by the backend, nothing is written
  await page.getByTestId('field-song-split-share-0').fill('120');
  await page.getByTestId('action-song-source-submit').click();
  await expect(page.getByTestId('preview-panel')).toBeVisible();
  await page.getByTestId('field-song-split-share-0').fill('100');
  await page.getByTestId('action-song-source-submit').click();
  await toastOk(page, '«T-A-181»: источник — Ручной сплит');
  await expect(source(page)).toHaveAttribute('data-kind', 'manual');
  await expect(source(page)).toContainText('W2-181 100 %');

  // the owner of W2 earns T-A-181 (100 at its 90 %) beside its own T-B-181 (90)
  await openAs(page, `/owners/${sc(18).owners.W2 ?? ''}?tab=balance&label=`);
  await settled(page);
  await expect(page.getByTestId('balance-earned').getByTestId('money')).toHaveAttribute('title', '180');
  // D-289: the page of the pseudonym names its publishing: the song of the split (90), not the owner's own T-B-181
  await openAs(page, `/artists/${sc(18).artists.W2 ?? ''}?tab=publishing&label=`);
  await settled(page);
  await expect(page.getByTestId('publishing-earned').getByTestId('money')).toHaveAttribute('title', '90');
  await expect(page.getByTestId('publishing-line')).toHaveCount(1);
  await expect(page.getByTestId('publishing-line')).toContainText('T-A-181');

  // back to the author: the panel names the version it had, the songwriter's link decides again
  await openSong(page);
  await expect(page.getByTestId('song-panel-source')).toHaveAttribute('data-kind', 'manual');
  await expect(page.getByTestId('song-split-version-2020-01-01')).toContainText('W2-181 100 %');
  await page.getByTestId('source-kind-default').check();
  await page.getByTestId('action-song-source-submit').click();
  await toastOk(page, '«T-A-181»: источник — Автор');
  await expect(source(page)).toHaveAttribute('data-kind', 'author');
  await openAs(page, `/owners/${sc(18).owners.W2 ?? ''}?tab=balance&label=`);
  await settled(page);
  await expect(page.getByTestId('balance-earned').getByTestId('money')).toHaveAttribute('title', '90');
});
