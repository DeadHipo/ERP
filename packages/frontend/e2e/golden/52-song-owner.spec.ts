import { expect, test } from '@playwright/test';
import { openAs, ownerName, pick, sc, settled, toastOk } from '../helpers';

// S18 (D-279): the owner of one song. The song T-A-181 of the songwriter W1 is given to the owner W2 on P32 «Треки»
// (the song's own link takes the place of W1's for this song only), the owner of W2 earns it at W2's 90 %; then the
// link is taken away and W1 earns it again. The spec restores what it changes.

test.describe.configure({ mode: 'serial' });

const W2 = ownerName('W2', 18, 1);

test('S18 the owner of a song: set on «Треки», the money follows, then taken away', async ({ page }) => {
  // the row of the song (its centre part holds the title); the actions sit in the part pinned right, same row-id
  const row = () => page.locator('[row-id]').filter({ hasText: 'T-A-181' });
  const ownerButton = async () => page.locator(`[row-id="${await row().getAttribute('row-id')}"]`).getByTestId('action-song-owner');
  await openAs(page, '/publishing-v2?tab=tracks&label=');
  await page.getByTestId('field-song-search').fill('T-A-181');
  await expect(row()).toHaveCount(1);
  await expect(row().locator('[data-testid^="song-owner-"]').first()).toHaveAttribute('data-via', 'songwriter');

  await (await ownerButton()).click();
  await expect(page.getByTestId('song-owner-dialog')).toHaveAttribute('data-via', 'songwriter');
  await expect(page.getByTestId('song-owner-basis')).toHaveAttribute('data-basis', 'title');
  await expect(page.getByTestId('action-song-owner-submit')).toBeDisabled();
  await pick(page, 'song-owner-other', W2);
  await page.getByTestId('action-song-owner-submit').click();
  await toastOk(page, `«T-A-181»: владелец ${W2}`);
  await expect(row().locator('[data-testid^="song-owner-"]').first()).toHaveAttribute('data-via', 'song');
  await expect(row()).toContainText(W2);
  // D-280: no confirmed ISRC → the money stays on the owner's own position
  await expect(row().locator('[data-testid^="song-artist-"]')).toHaveAttribute('data-state', 'none');

  // the owner of W2 now earns T-A-181 (100 at its 90 %) beside its own T-B-181 (90)
  await openAs(page, `/owners/${sc(18).owners.W2 ?? ''}?tab=balance&label=`);
  await settled(page);
  await expect(page.getByTestId('balance-earned').getByTestId('money')).toHaveAttribute('title', '180');

  // taken away: the songwriter's link decides again
  await openAs(page, '/publishing-v2?tab=tracks&label=');
  await page.getByTestId('field-song-search').fill('T-A-181');
  await (await ownerButton()).click();
  await expect(page.getByTestId('song-owner-current')).toContainText(W2);
  await page.getByTestId('action-song-owner-clear').click();
  await toastOk(page, '«T-A-181»: снова по связи автора');
  await expect(row().locator('[data-testid^="song-owner-"]').first()).toHaveAttribute('data-via', 'songwriter');
  await openAs(page, `/owners/${sc(18).owners.W2 ?? ''}?tab=balance&label=`);
  await settled(page);
  await expect(page.getByTestId('balance-earned').getByTestId('money')).toHaveAttribute('title', '90');
});
