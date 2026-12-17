import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import ExcelJS from 'exceljs';
import { labelOf, openAs, toastOk } from '../helpers';

// P32 (D-312): a B17 report is checked before it is loaded. A synthetic summary of a quarter no scenario uses (2031-Q4)
// with a new songwriter: «Проверить» writes nothing and shows the sums and the songwriter without an owner; «Загрузить»
// loads it; the same file again is named as a duplicate and the load stays closed. The spec removes its file at the end.

test.describe.configure({ mode: 'serial' });

const NAME = '0to8_Q42031_Publishing_Statement.xlsx';

// built once: the bytes of a workbook written again differ (the time inside the archive), and the duplicate is found by the bytes
let built: { name: string; mimeType: string; buffer: Buffer } | undefined;
async function report() {
  if (built) return built;
  const wb = new ExcelJS.Workbook();
  wb.addWorksheet('Songwriter Breakdown').addRows([
    ['SONG', 'GROSS', 'WITHHOLDING', 'TOTAL PAYABLE'],
    ['SONGWRITER: Preview Writer 53', 13, 1, 12.5],
    ['  Preview Song 53A', 10, 1, 9],
    ['  Preview Song 53B', 3, 0, 3.5],
  ]);
  built = { name: NAME, mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: Buffer.from(await wb.xlsx.writeBuffer()) };
  return built;
}

async function check(page: Page) {
  await page.getByTestId('field-upload-publishing-v2').setInputFiles(await report());
  const answered = page.waitForResponse((r) => r.url().includes('/api/v1/publishing-v2/files/preview'));
  await page.getByTestId('action-upload-publishing-v2').click();
  expect((await answered).status()).toBe(200);
  await expect(page.getByTestId('pubv2-preview')).toHaveAttribute('data-file', NAME);
}
const total = (page: Page, col: string) => page.getByTestId('pubv2-preview-totals').locator(`[data-col="${col}"] dd`);

test('S61 «Проверить» shows the file and writes nothing; «Загрузить» loads it; the same file again is a duplicate', async ({ page }) => {
  await openAs(page, `/publishing-v2?label=${labelOf('0to8')}`);
  const files = page.getByTestId('pubv2-preview'); // only to wait on below
  await check(page);
  await expect(total(page, 'periods')).toHaveAttribute('data-value', '2031-Q4');
  await expect(total(page, 'payable')).toHaveAttribute('data-value', '12.5');
  await expect(total(page, 'declared')).toHaveAttribute('data-value', '12.5');
  await expect(total(page, 'difference')).toHaveAttribute('data-value', '0');
  await expect(total(page, 'unlinked')).toHaveAttribute('data-value', '1');
  await expect(total(page, 'waiting')).toHaveAttribute('data-value', '12.5');
  const writer = page.getByTestId('pubv2-preview-writer-0');
  await expect(writer).toHaveAttribute('data-new', 'true');
  await expect(writer).toHaveAttribute('data-linked', 'false');
  await expect(page.getByTestId('pubv2-preview-replaces')).toHaveCount(0);
  // nothing is written by the check
  expect((await (await page.request.get(`/api/v1/publishing-v2/files?label=${labelOf('0to8')}`)).json()).some((f: { fileName: string }) => f.fileName === NAME)).toBe(false);

  // cancel, check again, load
  await page.getByTestId('pubv2-preview-cancel').click();
  await expect(files).toHaveCount(0);
  await check(page);
  await page.getByTestId('action-pubv2-load').click();
  await toastOk(page, `Файл ${NAME} загружен`);
  await expect(files).toHaveCount(0);
  const loaded = page.locator('[data-testid^="pub-file-"]').filter({ hasText: NAME });
  await expect(loaded).toHaveCount(1);

  // the same bytes: named as a duplicate, the load closed
  await check(page);
  await expect(page.getByTestId('pubv2-preview-duplicate')).toBeVisible();
  await expect(page.getByTestId('action-pubv2-load')).toBeDisabled();
  await expect(page.getByTestId('pubv2-preview-writer-0')).toHaveAttribute('data-new', 'false');
  await page.getByTestId('pubv2-preview-cancel').click();

  // restore: remove the file
  await loaded.getByTestId('action-remove-file').click();
  await page.getByTestId('confirm-dialog-ok').click();
  await toastOk(page, 'Файл удалён');
  await expect(loaded).toHaveCount(0);
});
