import { expect, test } from '@playwright/test';
import { isrc, openAs, sc } from '../helpers';

// P15 «Сплиты» / P16 «Участия» (17 §3): server paging in the URL with `total`, the isrc / artist / status filters,
// the rows with their document status. Reads only: every scenario's actions belong to the queue / rules specs; this
// file runs before 20-queue (19 §6), so the S12 split is still unconfirmed here.

test('P15 the S01 row: the ISRC named by the directory, the split in force, its document, our share; the panel (D-283)', async ({ page }) => {
  const k = sc(1);
  const id = k.splits[isrc(1, 1, 1)]?.[0] ?? '';
  await openAs(page, `/splits?q=${isrc(1, 1, 1)}`);
  await expect(page.getByTestId('splits-page')).toBeVisible();
  const row = page.getByTestId(`split-row-${isrc(1, 1, 1)}`);
  await expect(row.locator('[col-id="shares"] [data-split-id]')).toHaveAttribute('data-split-id', id);
  await expect(row.getByTestId(`split-share-${k.artists.A}`)).toHaveText('A-011 50 %');
  await expect(row.locator('[col-id="document"]').getByTestId('chip-approved')).toBeVisible();
  await expect(row.locator('[data-col="ourShare"]')).toHaveText('50 %');
  await expect(row.locator('[data-col="history"]')).toHaveAttribute('data-count', '1');
  await expect(page.locator('.ag-paging-row-summary-panel')).toContainText('из 1');
  // D-254: the row is named by the track directory. The seed's catalog title is the ISRC itself, which is no
  // title, so the link reads the report title and the ISRC is written once, under it.
  const name = row.getByTestId(`track-name-${isrc(1, 1, 1)}`);
  await expect(name.getByRole('link')).toHaveText('Synthetic Track');
  await expect(name.getByRole('link')).toHaveAttribute('href', `/tracks/${isrc(1, 1, 1)}`);
  // D-282: a row click opens the panel of its ISRC: the split history with the rule actions, the participations
  await row.locator('[col-id="history"]').click();
  await expect(page).toHaveURL(new RegExp(`open=${isrc(1, 1, 1)}`));
  const panel = page.getByTestId('preview-panel');
  await expect(panel.locator(`[data-preview="track:${isrc(1, 1, 1)}"]`)).toBeVisible();
  await expect(panel.getByTestId(`history-split-${id}`)).toHaveAttribute('data-current', 'true');
  await expect(panel.getByTestId(`history-share-${id}-${k.artists.A}`)).toContainText('50 %');
  await expect(panel.getByTestId('split-panel-actions').getByTestId('action-change-split')).toBeVisible();
  await expect(panel.getByTestId('split-participations')).toContainText('Участий нет');
  await panel.getByTestId('preview-close').click();
  await expect(page).not.toHaveURL(/open=/);
});

test('P15 an old link `?isrc=` is the search; the search finds a pseudonym of a split row (D-284: no artist filter)', async ({ page }) => {
  await openAs(page, `/splits?isrc=${isrc(1, 1, 1)}`);
  await expect(page.getByTestId(`split-row-${isrc(1, 1, 1)}`)).toBeVisible();
  await expect(page.getByTestId('field-splits-q')).toHaveValue(isrc(1, 1, 1));
  await openAs(page, '/splits?q=A-011');
  await expect(page.getByTestId(`split-row-${isrc(1, 1, 1)}`)).toBeVisible();
  await expect(page.getByTestId('field-splits-artist')).toHaveCount(0);
});

test('P15 the grid pages the catalog of the server: the total is the answer of GET /splits/catalog', async ({ page, request }) => {
  const all = (await (await request.get('/api/v1/splits/catalog?state=split&limit=1')).json()) as { total: number };
  expect(all.total).toBeGreaterThan(5);
  await openAs(page, '/splits?status=split');
  await expect(page.locator('.ag-paging-row-summary-panel')).toContainText(`из ${all.total}`);
  await expect(page.locator('[data-testid^="split-row-"]').first()).toBeVisible();
});

test('P15 the unconfirmed filter lists the ISRCs with a split without an approved document (S12 is listed: 20-queue confirms it later)', async ({ page, request }) => {
  const un = (await (await request.get('/api/v1/splits/catalog?state=unconfirmed&limit=500')).json()) as { total: number; isrcs: string[] };
  expect(un.total).toBeGreaterThan(0);
  expect(un.isrcs).toContain(isrc(12, 1, 1));
  expect(un.isrcs).not.toContain(isrc(1, 1, 1));
  await openAs(page, `/splits?status=unconfirmed&q=${isrc(12, 1, 1)}`);
  await expect(page.getByTestId(`split-row-${isrc(12, 1, 1)}`)).toBeVisible();
  await openAs(page, `/splits?status=unconfirmed&q=${isrc(1, 1, 1)}`);
  await expect(page.locator('.ag-paging-row-summary-panel')).toContainText('из 0');
});

test('P16 the participations list: base, funding, period, document status', async ({ page }) => {
  const k = sc(32);
  await openAs(page, `/participations?isrc=${isrc(32, 1, 1)}`);
  await expect(page.getByTestId('participations-page')).toBeVisible();
  const row = page.getByTestId(`participation-${k.participations.P}`);
  await expect(row).toBeVisible();
  await expect(row).toContainText('P-321');
  await expect(row).toContainText('10');
  await expect(page.getByTestId('participations-total')).toContainText('Всего участий: 1');
  await expect(row.getByTestId('action-close-participation')).toBeVisible();
  // D-254: the row is named by the track directory, as on P15: the report title as the link, the ISRC once.
  const name = row.getByTestId(`track-name-${isrc(32, 1, 1)}`);
  await expect(name.getByRole('link')).toHaveText('Synthetic Track');
  await expect(name.getByRole('link')).toHaveAttribute('href', `/tracks/${isrc(32, 1, 1)}`);
  await expect(name).toHaveText(`Synthetic Track${isrc(32, 1, 1)}`);
});
