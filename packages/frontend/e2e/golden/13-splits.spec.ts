import { expect, test } from '@playwright/test';
import { isrc, openAs, sc } from '../helpers';

// P15 «Сплиты» / P16 «Участия» (17 §3, D-283, D-285): server paging in the grid's pager, the search and the status filters,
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

test('P16 the participations list: a row per participation, the search, the document filter, the panel', async ({ page }) => {
  const k = sc(32);
  const id = k.participations.P ?? '';
  // D-285: an old `?isrc=` reads as the search; the grid pager counts what the server found
  await openAs(page, `/participations?isrc=${isrc(32, 1, 1)}`);
  await expect(page.getByTestId('participations-page')).toBeVisible();
  const row = page.getByTestId(`participation-${id}`);
  await expect(row).toBeVisible();
  await expect(row).toContainText('P-321');
  await expect(row.locator('[data-col="terms"]')).toContainText('10 %');
  await expect(page.locator('.ag-paging-row-summary-panel')).toContainText('из 1');
  // D-254: the row is named by the track directory: the report title as the link, the ISRC once
  const name = row.getByTestId(`track-name-${isrc(32, 1, 1)}`);
  await expect(name.getByRole('link')).toHaveText('Synthetic Track');
  await expect(name.getByRole('link')).toHaveAttribute('href', `/tracks/${isrc(32, 1, 1)}`);
  // the search by the pseudonym finds the same row
  await openAs(page, '/participations?q=P-321');
  await expect(page.getByTestId(`participation-${id}`)).toBeVisible();
  // the document filter: the filter of its own status keeps the row, another one leaves nothing
  const listed = (await (await page.request.get(`/api/v1/participations?isrc=${isrc(32, 1, 1)}`)).json()) as {
    items: { documentStatus: string }[];
  };
  const status = listed.items[0]?.documentStatus ?? '';
  const own = status === 'approved' ? 'approved' : status === 'missing' ? 'none' : 'unconfirmed';
  const other = own === 'approved' ? 'none' : 'approved';
  await openAs(page, `/participations?q=P-321&document=${own}`);
  await expect(page.getByTestId(`participation-${id}`)).toBeVisible();
  await openAs(page, `/participations?q=P-321&document=${other}`);
  await expect(page.locator('.ag-paging-row-summary-panel')).toContainText('из 0');
  // a row opens the panel of its ISRC: the participation is closed from there
  await openAs(page, '/participations?q=P-321');
  await page.getByTestId(`participation-${id}`).locator('[col-id="period"]').click();
  const panel = page.getByTestId('preview-panel');
  await expect(panel.getByTestId(`history-participation-${id}`)).toBeVisible();
  await expect(panel.getByTestId(`action-close-participation-${id}`)).toBeVisible();
});
