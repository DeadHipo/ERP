import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import ExcelJS from 'exceljs';
import { apiPost, isrc, labelOf, openAs, pseudonym, sc, settled, toastOk } from '../helpers';

// S62 (D-313, D-314, D-317): the source of the shares of a song on P32, set in the panel of the song. The songwriter W1 of S18 is marked a registrar on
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
async function openPanel(page: Page) {
  await songRow(page).getByRole('gridcell', { name: 'T-A-181', exact: true }).click();
  await expect(page.getByTestId('preview-panel').getByTestId('song-panel-title')).toHaveText('T-A-181');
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

  // the panel of the song: a registrar's song may follow a track; found in the catalog by its ISRC, chosen, saved
  await openPanel(page);
  await expect(page.getByTestId('song-panel-source')).toHaveAttribute('data-kind', 'label');
  await expect(page.getByTestId('source-kind-default')).toBeChecked();
  await page.getByTestId('source-kind-track').check();
  await expect(page.getByTestId('action-song-source-submit')).toBeDisabled();
  await page.getByTestId('field-isrc-add').fill(TRACK);
  await page.getByTestId('picker-list-isrc-add').getByRole('option', { name: new RegExp(TRACK) }).first().click();
  await expect(page.getByTestId(`track-${TRACK}`)).toBeChecked();
  await page.getByTestId('action-song-source-submit').click();
  await toastOk(page, '«T-A-181»: источник — Трек');
  await expect(source(page)).toHaveAttribute('data-kind', 'track');
  await expect(source(page)).toHaveAttribute('data-isrc', TRACK);
  await expect(source(page)).toContainText(`${ARTIST} 50 %`);
  // the artist of the track gets the song at its own percent (no term: the default 50 waits)
  await openAs(page, `/owners/${sc(11).owners.A ?? ''}?tab=balance&label=`);
  await settled(page);
  await expect(page.getByTestId('waiting-publishing_terms_unconfirmed')).toBeVisible();

  // restore: no source of its own (the label's again, the track taken away), the mark removed
  await openSongs(page);
  await openPanel(page);
  await expect(page.getByTestId('source-kind-track')).toBeChecked();
  await expect(page.getByTestId(`track-rows-${TRACK}`)).toContainText(`${ARTIST} 50 %`);
  await page.getByTestId('source-kind-default').check();
  await page.getByTestId('action-song-source-submit').click();
  await toastOk(page, '«T-A-181»: источник — Лейбл');
  await expect(source(page)).toHaveAttribute('data-kind', 'label');
  await setRegistrar(page, false);
  await openSongs(page);
  await expect(source(page)).toHaveAttribute('data-kind', 'author');
  await earned(page, sc(18).owners.W1 ?? '', '50');
});

// S62b (D-386): one work spelt two ways in a statement is two songs of one registrar; both may follow the same track. A
// synthetic summary of a quarter no scenario uses (2031-Q3) with a new songwriter and two songs is loaded; the songwriter
// is linked as a registrar (to the owner W1 of S18) and the first song gets the track TRACK. Choosing the same track for the
// second song warns before the save, the save goes through and its toast repeats the warning, and the songs table marks
// both songs. The spec takes the tracks away and removes its file at the end.
const TWIN_FILE = '0to8_Q32031_Publishing_Statement.xlsx';
const TWIN_WRITER = 'Twin Writer 54';
const [FIRST, SECOND] = ['Twin 54 First', 'Twin 54 Second'];

async function twinReport() {
  const wb = new ExcelJS.Workbook();
  wb.addWorksheet('Songwriter Breakdown').addRows([
    ['SONG', 'GROSS', 'WITHHOLDING', 'TOTAL PAYABLE'],
    [`SONGWRITER: ${TWIN_WRITER}`, 2, 0, 2],
    [`  ${FIRST}`, 1, 0, 1],
    [`  ${SECOND}`, 1, 0, 1],
  ]);
  return { name: TWIN_FILE, mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: Buffer.from(await wb.xlsx.writeBuffer()) };
}
const twinRow = (page: Page, title: string) => page.locator('[row-id]').filter({ has: page.getByRole('gridcell', { name: new RegExp(`^${title}`) }) });

test('S62b the same track on two songs of one registrar: a warning before and after the save, both songs marked; restored', async ({ page }) => {
  const label = labelOf('0to8');
  // load the summary (check, then load), as P32 does
  await openAs(page, `/publishing-v2?label=${label}`);
  await page.getByTestId('field-upload-publishing-v2').setInputFiles(await twinReport());
  await page.getByTestId('action-upload-publishing-v2').click();
  await expect(page.getByTestId('pubv2-preview')).toHaveAttribute('data-file', TWIN_FILE);
  await page.getByTestId('action-pubv2-load').click();
  await toastOk(page, `Файл ${TWIN_FILE} загружен`);

  // the songwriter is a registrar; the first song follows the track
  const links = (await (await page.request.get(`/api/v1/publishing-v2/links?label=${label}`)).json()) as { songwriterId: string; name: string }[];
  const writer = links.find((l) => l.name === TWIN_WRITER)?.songwriterId ?? '';
  expect((await apiPost(page.request, '/publishing-v2/links', { songwriterId: writer, ownerId: sc(18).owners.W1 ?? '', registrar: true })).status).toBe(200);
  const songs = (await (await page.request.get(`/api/v1/publishing-v2/songs?label=${label}`)).json()) as { songId: string; title: string }[];
  const idOf = (title: string) => songs.find((x) => x.title === title)?.songId ?? '';
  const first = await apiPost(page.request, `/publishing-v2/songs/${idOf(FIRST)}/source`, { kind: 'track', isrc: TRACK });
  expect([first.status, (first.body as { sharedIsrc?: unknown[] } | undefined)?.sharedIsrc]).toEqual([200, []]);

  // the second song: the same track warns before the save, without blocking it
  await openAs(page, '/publishing-v2?tab=tracks&label=');
  await page.getByTestId('field-song-search').fill('Twin 54');
  await expect(twinRow(page, SECOND)).toHaveCount(1);
  await expect(page.getByTestId(`song-shared-isrc-${idOf(FIRST)}`)).toHaveCount(0);
  await twinRow(page, SECOND).getByRole('gridcell', { name: SECOND, exact: true }).click();
  await expect(page.getByTestId('preview-panel').getByTestId('song-panel-title')).toHaveText(SECOND);
  await page.getByTestId('source-kind-track').check();
  await page.getByTestId('field-isrc-add').fill(TRACK);
  await page.getByTestId('picker-list-isrc-add').getByRole('option', { name: new RegExp(TRACK) }).first().click();
  await expect(page.getByTestId(`track-${TRACK}`)).toBeChecked();
  const warning = page.getByTestId('song-shared-isrc-warning');
  await expect(warning).toHaveAttribute('data-isrc', TRACK);
  await expect(warning).toContainText(`«${FIRST}»`);
  await expect(page.getByTestId('action-song-source-submit')).toBeEnabled();
  await page.getByTestId('action-song-source-submit').click();
  await toastOk(page, `«${FIRST}»: обе считаются по одному треку`);

  // the table marks both songs, each naming the other
  await expect(page.getByTestId(`song-shared-isrc-${idOf(FIRST)}`)).toHaveAttribute('title', new RegExp(`${TRACK}.*«${SECOND}»`));
  await expect(page.getByTestId(`song-shared-isrc-${idOf(SECOND)}`)).toHaveAttribute('title', new RegExp(`${TRACK}.*«${FIRST}»`));
  for (const title of [FIRST, SECOND]) await expect(twinRow(page, title).locator('[data-testid^="song-source-"]')).toHaveAttribute('data-isrc', TRACK);

  // restore: the tracks taken away (a registrar's song without a source is the label's), the file removed
  for (const title of [FIRST, SECOND])
    expect((await apiPost(page.request, `/publishing-v2/songs/${idOf(title)}/source`, { kind: 'default' })).status).toBe(200);
  const files = (await (await page.request.get(`/api/v1/publishing-v2/files?label=${label}`)).json()) as { id: string; fileName: string }[];
  const file = files.find((f) => f.fileName === TWIN_FILE)?.id ?? '';
  expect((await apiPost(page.request, `/publishing-v2/files/${file}/remove`)).status).toBe(200);
  await openAs(page, '/publishing-v2?tab=tracks&label=');
  await page.getByTestId('field-song-search').fill('Twin 54');
  await expect(page.getByTestId(`song-shared-isrc-${idOf(SECOND)}`)).toHaveCount(0);
});
