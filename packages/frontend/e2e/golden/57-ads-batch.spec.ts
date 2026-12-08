import { expect, test } from '@playwright/test';
import { apiPost, labelOf, openAs, settled, toastOk } from '../helpers';

// S65 (D-343, R6): the pasted list of expenses with a synthetic owner, one pseudonym and one track of their own (A 50 %,
// the label 50). Three lines of three columns in three date forms and three amount forms, plus a line with a wrong month:
// the wrong line is shown and not sent, the three are previewed as new and written. The same three pasted again are
// each a repeat (`same_as`), unchecked by default: nothing to save until one is checked. Nothing seeded changes.

test.describe.configure({ mode: 'serial' });

const T = 'QZTST2600066';
const LINES = [`${T}\t2026-07\t$1 040,50`, `${T};15.08.2026;1,000.25`, `${T};2026-09-30;7`].join('\n');

test('S65 the world: an owner, a pseudonym, a track with its split', async ({ request }) => {
  const owner = await apiPost(request, '/owners', { name: 'Owner S65 e2e', kind: 'person', force: true });
  expect(owner.status).toBe(201);
  const ownerId = (owner.body as { id: string }).id;
  const artist = await apiPost(request, '/artists', { pseudonym: 'S65 Gamma e2e', ownerId, force: true });
  expect(artist.status).toBe(201);
  const artistId = (artist.body as { id: string }).id;
  expect((await apiPost(request, '/tracks', { title: 'S65 Song', isrc: T })).status).toBe(201);
  expect((await apiPost(request, '/splits', { isrc: T, validFrom: '2020-01-01', shares: [{ artistId, percent: '50' }] })).status).toBe(201);
});

test('S65 three columns in any date and amount form: a wrong line is shown and not sent, the three are written', async ({ page }) => {
  await openAs(page, `/ads?label=${labelOf('0to8')}`);
  await settled(page);
  await page.getByTestId('action-create-ads-batch').click();
  const dialog = page.getByTestId('form-dialog');
  await dialog.getByTestId('field-ad-batch').fill(`${LINES}\n${T};2026-13;5`);
  await expect(dialog.getByTestId('ad-batch-counts')).toContainText('Готово к проверке: 3');
  await expect(dialog.getByTestId('ad-batch-counts')).toContainText('С ошибкой: 1');
  await expect(dialog.getByTestId('ad-batch-row-4')).toContainText('неверный месяц');
  await expect(dialog.getByTestId('ad-batch-row-1')).toContainText('2026-07');
  await expect(dialog.getByTestId('ad-batch-row-1')).toContainText('1040.50');
  await expect(dialog.getByTestId('ad-batch-row-2')).toContainText('2026-08');
  await expect(dialog.getByTestId('ad-batch-row-2')).toContainText('1000.25');
  await expect(dialog.getByTestId('ad-batch-row-3')).toContainText('2026-09');
  await dialog.getByTestId('action-ad-preview').click();
  await expect(dialog.getByTestId('ad-batch-preview-totals')).toHaveAttribute('data-new', '3');
  for (const line of [1, 2, 3]) {
    await expect(dialog.getByTestId(`ad-batch-row-${line}`)).toHaveAttribute('data-class', 'new');
    await expect(dialog.getByTestId(`ad-batch-row-${line}`)).toHaveAttribute('data-picked', 'true');
  }
  await expect(dialog.getByTestId('ad-batch-row-4')).toHaveAttribute('data-picked', '');
  await dialog.getByTestId('action-ad-batch-submit').click();
  await toastOk(page, 'Записано: 3');
});

test('S65 the same list again: every line is a repeat, unchecked; nothing to save until one is checked', async ({ page }) => {
  await openAs(page, `/ads?label=${labelOf('0to8')}`);
  await settled(page);
  await page.getByTestId('action-create-ads-batch').click();
  const dialog = page.getByTestId('form-dialog');
  await dialog.getByTestId('field-ad-batch').fill(LINES);
  await dialog.getByTestId('action-ad-preview').click();
  await expect(dialog.getByTestId('ad-batch-preview-totals')).toHaveAttribute('data-warnings', '3');
  for (const line of [1, 2, 3]) {
    const row = dialog.getByTestId(`ad-batch-row-${line}`);
    await expect(row.getByTestId('ad-warning-same_as')).toBeVisible();
    await expect(row).toHaveAttribute('data-picked', 'false');
  }
  await expect(dialog.getByTestId('action-ad-batch-submit')).toBeDisabled();
  await dialog.getByTestId('ad-batch-pick-2').check();
  await expect(dialog.getByTestId('ad-batch-row-2')).toHaveAttribute('data-picked', 'true');
  await expect(dialog.getByTestId('action-ad-batch-submit')).toBeEnabled();
  await dialog.getByTestId('form-dialog-close').click();
});
