import { expect, test } from '@playwright/test';
import { apiPost, openAs, toastOk, upc } from '../helpers';

// S60 (D-275): the metadata of a release on P8 «Мета». The S11/1 release gets its title (kept as given), type and track
// count; the cover of the release follows its meta; a platform entry is added, changed and removed; the same entry
// twice is 409 platform_taken. The money never reads it: nothing seeded changes.

test.describe.configure({ mode: 'serial' });

const U = upc(11, 1, 2);

test('S60 the release metadata: set from the tab; a bad track count closes «Сохранить»', async ({ page }) => {
  await openAs(page, `/releases/${U}?tab=meta`);
  await expect(page.getByTestId('release-meta')).toContainText('Мета ещё не заполнена');
  await page.getByTestId('action-edit-release-meta').click();
  await page.getByTestId('field-release-meta-title').fill('S60 Record (Slowed)');
  await page.getByTestId('field-release-meta-track-count').fill('2');
  await page.getByTestId('field-release-meta-cover-url').fill('https://example.com/s60.jpg');
  await page.getByTestId('action-release-meta-submit').click();
  await toastOk(page, 'Мета сохранена');
  await expect(page.getByTestId('release-meta-title')).toContainText('S60 Record (Slowed)');
  await expect(page.getByTestId('release-meta-trackCount')).toContainText('2');
  // the cover of the release is the one of its meta (D-267)
  await expect(page.getByTestId('release-cover')).toHaveAttribute('src', 'https://example.com/s60.jpg');
  await page.getByTestId('action-edit-release-meta').click();
  await page.getByTestId('field-release-meta-track-count').fill('abc');
  await expect(page.getByTestId('action-release-meta-submit')).toBeDisabled();
});

test('S60 a release platform entry: added, the same twice is 409, changed, removed', async ({ page }) => {
  await openAs(page, `/releases/${U}?tab=meta`);
  await page.getByTestId('action-add-release-platform').click();
  await page.getByTestId('field-release-platform-id').fill('s60-al');
  await page.getByTestId('field-release-platform-url').fill('https://open.spotify.com/album/s60');
  await page.getByTestId('field-release-platform-track-count').fill('2');
  await page.getByTestId('action-release-platform-submit').click();
  await toastOk(page, 'Площадка добавлена');
  const row = page.locator('[data-testid^="release-platform-"][data-platform="spotify"]');
  await expect(row).toHaveCount(1);
  await expect(row.locator('[data-col="trackCount"]')).toHaveText('2');
  const dup = await apiPost(page.request, `/releases/${U}/platforms`, { platform: 'spotify', platformId: 's60-al' });
  expect([dup.status, dup.code]).toEqual([409, 'platform_taken']);
  const id = ((await row.getAttribute('data-testid')) ?? '').replace('release-platform-', '');
  await page.getByTestId(`action-edit-release-platform-${id}`).click();
  await page.getByTestId('field-release-platform-title').fill('S60 Record');
  await page.getByTestId('action-release-platform-submit').click();
  await toastOk(page, 'Площадка сохранена');
  await expect(row.locator('[data-col="title"]')).toHaveText('S60 Record');
  await page.getByTestId(`action-remove-release-platform-${id}`).click();
  await page.getByTestId('confirm-dialog').getByTestId('confirm-dialog-ok').click();
  await toastOk(page, 'Запись площадки удалена');
  await expect(row).toHaveCount(0);
});
