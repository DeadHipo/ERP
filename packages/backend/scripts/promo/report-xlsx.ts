/**
 * One workbook of the promo expenses of a pseudonym, from the files of `artist_promo.py` and `promo_split.py`
 * (read-only: only reads those csv files and writes one xlsx beside them; no database, no network).
 *
 *   npx tsx packages/backend/scripts/promo/report-xlsx.ts data/promo/<pseudonym>/<date> [--artist <pseudonym>] [--split split_all]
 *
 * Sheets: «Сводка» (how found × month, tenant × month, all vs the pseudonym's part, pseudonyms × month), «Треки»
 * (ISRC × month: all and the pseudonym's part), «Треки по месяцам» (the same as a list), «Ролики» (every promo row with
 * its ISRC and the pseudonym's part), «Не раскидано», «На проверку». Duplicates (`duplicate` = true) are left out of sums
 * and listed in «Ролики» with the mark. Money is summed in integer cents from the csv texts.
 */
import { readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import ExcelJS from 'exceljs';

const dir = process.argv[2];
if (!dir || dir.startsWith('--')) {
  console.error('usage: report-xlsx.ts <dir of artist_promo.py> [--artist <pseudonym>] [--split split_all]');
  process.exit(1);
}
const argOf = (n: string): string | undefined => {
  const i = process.argv.indexOf(`--${n}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const artist = argOf('artist') ?? basename(join(dir, '..'));
const splitDir = join(dir, argOf('split') ?? 'split_all');

type Row = Record<string, string>;
function readCsv(path: string): Row[] {
  const text = readFileSync(path, 'utf8').replace(/^\uFEFF/, '');
  const out: string[][] = [];
  let cur: string[] = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') q = false;
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === ';') { cur.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      cur.push(cell); out.push(cur); cur = []; cell = '';
    } else cell += c;
  }
  if (cell || cur.length) { cur.push(cell); out.push(cur); }
  const [head, ...body] = out;
  return body.filter((r) => r.length > 1).map((r) => Object.fromEntries(head!.map((h, i) => [h, r[i] ?? ''])));
}

/** «12.34» → 1234 cents (exact on the texts of the csv files). */
function cents(v: string | undefined): number {
  const m = /^(-?)(\d*)(?:\.(\d{0,2}))?/.exec((v ?? '').trim());
  if (!m || (!m[2] && !m[3])) return 0;
  const c = parseInt(m[2] || '0', 10) * 100 + parseInt(((m[3] ?? '') + '00').slice(0, 2), 10);
  return m[1] ? -c : c;
}
const usd = (c: number): number => c / 100;

const METHOD: Record<string, string> = {
  isrc: 'по ISRC (надёжно)',
  title: 'по названию, артист указан',
  title_ambiguous: 'по названию, у названия несколько ISRC',
  title_no_artist: 'по названию, артист не указан',
  title_ambiguous_no_artist: 'по названию, артист не указан',
  title_sound_author: 'по названию, вместо артиста автор звука',
  title_ambiguous_sound_author: 'по названию, вместо артиста автор звука',
  title_isrc_foreign: 'ISRC в промо чужой, название совпало',
  isrc_foreign: 'ISRC в промо не из каталога ERP',
  unmatched: 'трек не найден',
};
const METHOD_ORDER = [...new Set(Object.values(METHOD))];
const tenantOf = (t: string): string => (t.startsWith('0to8') ? '0to8' : t.startsWith('Echo8') ? 'Echo8' : t.startsWith('?') ? 'не ясно (новее экспорта)' : t || '—');

const rows = readCsv(join(dir, 'rows.csv'));
const split = readCsv(join(splitDir, 'rows_split.csv'));
const notSplit = readCsv(join(splitDir, 'not_split.csv'));
const review = readCsv(join(dir, 'review.csv'));
const summary = new Map(readCsv(join(dir, 'isrc_summary.csv')).map((r) => [r.ISRC!, r]));

const isDup = (r: Row): boolean => (r.duplicate ?? '').toLowerCase() === 'true';
const live = rows.filter((r) => !isDup(r));
const monthOf = (r: Row): string => (r.promo_date ?? '').slice(0, 7);
const months = [...new Set(live.map(monthOf))].sort();

// the pseudonym's part and the others' parts per promo row
const partOf = new Map<string, number>();
const othersOf = new Map<string, string[]>();
const bearers = new Map<string, Map<string, number>>(); // pseudonym → month → cents
for (const s of split) {
  const c = cents(s['Часть']);
  if (s['Псевдоним'] === artist) partOf.set(s.id!, (partOf.get(s.id!) ?? 0) + c);
  else othersOf.set(s.id!, [...(othersOf.get(s.id!) ?? []), `${s['Псевдоним']} ${s['Доля']}% = ${usd(c).toFixed(2)}`]);
  const m = bearers.get(s['Псевдоним']!) ?? new Map<string, number>();
  m.set(s['Месяц']!, (m.get(s['Месяц']!) ?? 0) + c);
  bearers.set(s['Псевдоним']!, m);
}
const notSplitWhy = new Map(notSplit.map((r) => [r.id!, r['Причина'] ?? '']));

const wb = new ExcelJS.Workbook();
const money = '#,##0.00';
const bold = { bold: true };
const fill = { type: 'pattern' as const, pattern: 'solid' as const, fgColor: { argb: 'FFEFEFEF' } };

function table(ws: ExcelJS.Worksheet, title: string, head: string[], body: (string | number | null)[][], moneyFrom: number, totalRow = true): void {
  if (ws.rowCount > 0) ws.addRow([]);
  ws.addRow([title]).font = { bold: true, size: 12 };
  const h = ws.addRow(head);
  h.font = bold;
  h.eachCell((c) => { c.fill = fill; });
  for (const b of body) {
    const r = ws.addRow(b);
    r.eachCell((c, i) => { if (i > moneyFrom && typeof c.value === 'number') c.numFmt = money; });
    if (totalRow && b === body[body.length - 1]) r.font = bold;
  }
}
const sumBy = <T>(xs: T[], key: (x: T) => string, val: (x: T) => number): Map<string, number> => {
  const m = new Map<string, number>();
  for (const x of xs) m.set(key(x), (m.get(key(x)) ?? 0) + val(x));
  return m;
};
const cell = (c: number | undefined): number | null => (c ? usd(c) : null);

// ---- Сводка
{
  const ws = wb.addWorksheet('Сводка');
  ws.getColumn(1).width = 44;
  for (let i = 2; i <= months.length + 3; i++) ws.getColumn(i).width = 12;
  const total = live.reduce((a, r) => a + cents(r.rate), 0);
  const mine = [...partOf.values()].reduce((a, b) => a + b, 0);
  ws.addRow([`Реклама треков ${artist}: дамп API zero-erp, ${basename(dir)}, без дублей`]).font = { bold: true, size: 14 };
  ws.addRow(['Всего, $', usd(total)]).getCell(2).numFmt = money;
  ws.addRow([`На ${artist} по сплитам ERP, $`, usd(mine)]).getCell(2).numFmt = money;
  ws.addRow(['Роликов', live.length]);
  ws.addRow(['Правило: ролик делится между строками сплита ERP на месяц промо по долям; MC и лейблы не несут; возмещение 100 %, выкупы не применены.']);

  const byMethod = (rs: Row[], f: (r: Row) => number) => sumBy(rs, (r) => `${METHOD[r['Как найдено']!] ?? r['Как найдено']}\t${monthOf(r)}`, f);
  const all = byMethod(live, (r) => cents(r.rate));
  const part = byMethod(live, (r) => partOf.get(r.id!) ?? 0);
  const cnt = sumBy(live, (r) => METHOD[r['Как найдено']!] ?? r['Как найдено']!, () => 1);
  const meth = METHOD_ORDER.filter((m) => cnt.has(m));
  const grid = (src: Map<string, number>) => [
    ...meth.map((m) => [m, cnt.get(m) ?? 0, ...months.map((mo) => cell(src.get(`${m}\t${mo}`))), usd(months.reduce((a, mo) => a + (src.get(`${m}\t${mo}`) ?? 0), 0))]),
    ['Итого', live.length, ...months.map((mo) => usd(meth.reduce((a, m) => a + (src.get(`${m}\t${mo}`) ?? 0), 0))), usd([...src.values()].reduce((a, b) => a + b, 0))],
  ];
  table(ws, 'Всего по способу и месяцу, $', ['Как найдено', 'Роликов', ...months, 'Итого'], grid(all), 2);
  table(ws, `Из них на ${artist}, $`, ['Как найдено', 'Роликов', ...months, 'Итого'], grid(part), 2);

  const tAll = sumBy(live, (r) => `${tenantOf(r['Тенант']!)}\t${monthOf(r)}`, (r) => cents(r.rate));
  const tPart = sumBy(live, (r) => `${tenantOf(r['Тенант']!)}\t${monthOf(r)}`, (r) => partOf.get(r.id!) ?? 0);
  const tenants = [...new Set(live.map((r) => tenantOf(r['Тенант']!)))].sort();
  const tBody: (string | number | null)[][] = [];
  for (const t of tenants) {
    tBody.push([t, 'всего', ...months.map((mo) => cell(tAll.get(`${t}\t${mo}`))), usd(months.reduce((a, mo) => a + (tAll.get(`${t}\t${mo}`) ?? 0), 0))]);
    tBody.push([t, `на ${artist}`, ...months.map((mo) => cell(tPart.get(`${t}\t${mo}`))), usd(months.reduce((a, mo) => a + (tPart.get(`${t}\t${mo}`) ?? 0), 0))]);
  }
  tBody.push(['Итого', 'всего', ...months.map((mo) => usd(tenants.reduce((a, t) => a + (tAll.get(`${t}\t${mo}`) ?? 0), 0))), usd(total)]);
  table(ws, 'По тенанту (0to8 / Echo8), $', ['Тенант', '', ...months, 'Итого'], tBody, 2);

  const people = [...bearers.entries()].sort((a, b) => [...b[1].values()].reduce((x, y) => x + y, 0) - [...a[1].values()].reduce((x, y) => x + y, 0));
  const ns = sumBy(notSplit, (r) => r['Месяц']!, (r) => cents(r['Ставка']));
  table(ws, 'Кто несёт расход (по сплитам ERP), $', ['Псевдоним', '', ...months, 'Итого'], [
    ...people.map(([p, m]) => [p, '', ...months.map((mo) => cell(m.get(mo))), usd([...m.values()].reduce((a, b) => a + b, 0))]),
    ['(не раскидано: нет сплита / ISRC)', '', ...months.map((mo) => cell(ns.get(mo))), usd([...ns.values()].reduce((a, b) => a + b, 0))],
    ['Итого', '', ...months.map((mo) => usd(live.filter((r) => monthOf(r) === mo).reduce((a, r) => a + cents(r.rate), 0))), usd(total)],
  ], 2);
  ws.views = [{ state: 'frozen', xSplit: 1 }];
}

// ---- Треки (wide) and Треки по месяцам (long)
{
  const key = (r: Row) => r['ISRC (куда)'] || '(не найден)';
  const isrcs = [...new Set(live.map(key))];
  const tot = sumBy(live, key, (r) => cents(r.rate));
  isrcs.sort((a, b) => (tot.get(b) ?? 0) - (tot.get(a) ?? 0));
  const all = sumBy(live, (r) => `${key(r)}\t${monthOf(r)}`, (r) => cents(r.rate));
  const part = sumBy(live, (r) => `${key(r)}\t${monthOf(r)}`, (r) => partOf.get(r.id!) ?? 0);
  const n = sumBy(live, key, () => 1);
  const how = new Map<string, Map<string, number>>();
  const titles = new Map<string, Set<string>>();
  for (const r of live) {
    const m = how.get(key(r)) ?? new Map<string, number>();
    const label = METHOD[r['Как найдено']!] ?? r['Как найдено']!;
    m.set(label, (m.get(label) ?? 0) + 1);
    how.set(key(r), m);
    titles.set(key(r), (titles.get(key(r)) ?? new Set()).add(r.track_title_canonical || r.raw_track_title || ''));
  }
  const info = (i: string) => {
    const s = summary.get(i);
    const title = s?.['Название (каталог)'] || [...(titles.get(i) ?? [])].slice(0, 2).join(' | ');
    return [i, title, s?.['Лейбл'] ?? '', s?.[`Доля ${artist}`] ?? '', s?.['Другие в сплите'] ?? '',
      [...(how.get(i) ?? new Map()).entries()].map(([k, v]) => `${k}: ${v}`).join('; '), n.get(i) ?? 0];
  };
  const head = ['ISRC', 'Трек (каталог ERP)', 'Лейбл', `Доля ${artist}`, 'Другие в сплите', 'Как найдено', 'Роликов'];
  const ws = wb.addWorksheet('Треки');
  const sumAll = (i: string) => months.reduce((a, mo) => a + (all.get(`${i}\t${mo}`) ?? 0), 0);
  const sumPart = (i: string) => months.reduce((a, mo) => a + (part.get(`${i}\t${mo}`) ?? 0), 0);
  const h = ws.addRow([...head, ...months.map((m) => `${m} всего`), 'Итого всего', ...months.map((m) => `${m} ${artist}`), `Итого ${artist}`]);
  h.font = bold;
  h.eachCell((c) => { c.fill = fill; });
  for (const i of isrcs) {
    const r = ws.addRow([...info(i), ...months.map((mo) => cell(all.get(`${i}\t${mo}`))), usd(sumAll(i)),
      ...months.map((mo) => cell(part.get(`${i}\t${mo}`))), usd(sumPart(i))]);
    r.eachCell((c, k) => { if (k > head.length) c.numFmt = money; });
    r.getCell(head.length + months.length + 1).font = bold;
    r.getCell(head.length + 2 * months.length + 2).font = bold;
  }
  const t = ws.addRow(['Итого', '', '', '', '', '', live.length,
    ...months.map((mo) => usd(isrcs.reduce((a, i) => a + (all.get(`${i}\t${mo}`) ?? 0), 0))), usd(isrcs.reduce((a, i) => a + sumAll(i), 0)),
    ...months.map((mo) => usd(isrcs.reduce((a, i) => a + (part.get(`${i}\t${mo}`) ?? 0), 0))), usd(isrcs.reduce((a, i) => a + sumPart(i), 0))]);
  t.font = bold;
  t.eachCell((c, k) => { if (k > head.length) c.numFmt = money; });
  [16, 34, 8, 10, 30, 40, 8].forEach((w, k) => { ws.getColumn(k + 1).width = w; });
  for (let k = head.length + 1; k <= head.length + 2 * months.length + 2; k++) ws.getColumn(k).width = 12;
  ws.views = [{ state: 'frozen', xSplit: 2, ySplit: 1 }];
  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: head.length + 2 * months.length + 2 } };

  const wl = wb.addWorksheet('Треки по месяцам');
  const lh = wl.addRow(['ISRC', 'Трек (каталог ERP)', 'Лейбл', `Доля ${artist}`, 'Месяц', 'Роликов', 'Всего, $', `На ${artist}, $`, 'На остальных, $']);
  lh.font = bold;
  lh.eachCell((c) => { c.fill = fill; });
  const cntM = sumBy(live, (r) => `${key(r)}\t${monthOf(r)}`, () => 1);
  for (const i of isrcs) for (const mo of months) {
    const a = all.get(`${i}\t${mo}`);
    if (a === undefined) continue;
    const p = part.get(`${i}\t${mo}`) ?? 0;
    const inf = info(i);
    const r = wl.addRow([inf[0], inf[1], inf[2], inf[3], mo, cntM.get(`${i}\t${mo}`) ?? 0, usd(a), usd(p), usd(a - p)]);
    [7, 8, 9].forEach((k) => { r.getCell(k).numFmt = money; });
  }
  [16, 34, 8, 10, 9, 8, 12, 12, 14].forEach((w, k) => { wl.getColumn(k + 1).width = w; });
  wl.views = [{ state: 'frozen', ySplit: 1 }];
  wl.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: 9 } };
}

// ---- Ролики
{
  const ws = wb.addWorksheet('Ролики');
  const h = ws.addRow(['id', 'Дата', 'Месяц', 'ISRC (куда)', 'Трек (каталог ERP)', 'Как найдено', 'Тенант', 'Ставка, $', `На ${artist}, $`,
    'Остальные (доля = $)', 'Не раскидано', 'Дубль', 'Название в промо', 'Артист (raw)', 'Артист (Spotify)', 'ISRC в промо', 'Профиль', 'Ссылка']);
  h.font = bold;
  h.eachCell((c) => { c.fill = fill; });
  for (const r of [...rows].sort((a, b) => (a.promo_date ?? '').localeCompare(b.promo_date ?? ''))) {
    const x = ws.addRow([r.id, (r.promo_date ?? '').slice(0, 10), monthOf(r), r['ISRC (куда)'], r['Название (каталог)'],
      METHOD[r['Как найдено']!] ?? r['Как найдено'], tenantOf(r['Тенант']!), usd(cents(r.rate)), isDup(r) ? null : usd(partOf.get(r.id!) ?? 0),
      (othersOf.get(r.id!) ?? []).join('; '), isDup(r) ? '' : (notSplitWhy.get(r.id!) ?? ''), isDup(r) ? 'дубль, не в сумме' : '',
      r.track_title_canonical || r.raw_track_title, r.raw_artist_name, r.spotify_artist_name, r['ISRC в промо'], r.profile_name, r.promo_link]);
    x.getCell(8).numFmt = money;
    x.getCell(9).numFmt = money;
  }
  [11, 11, 8, 15, 30, 34, 9, 9, 10, 40, 18, 14, 30, 24, 24, 15, 18, 40].forEach((w, k) => { ws.getColumn(k + 1).width = w; });
  ws.views = [{ state: 'frozen', ySplit: 1 }];
  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: 18 } };
}

// ---- Не раскидано, На проверку
{
  const ws = wb.addWorksheet('Не раскидано');
  table(ws, 'Ролики без сплита в ERP на месяц промо (в «Всего», но ни на кого не легли)', ['id', 'Месяц', 'ISRC', 'Название', 'Тенант', 'Ставка, $', 'Причина'],
    notSplit.map((r) => [r.id!, r['Месяц']!, r.ISRC!, r['Название']!, tenantOf(r['Лейбл/тенант']!), usd(cents(r['Ставка'])), r['Причина']!]), 5, false);
  [11, 9, 15, 30, 9, 10, 30].forEach((w, k) => { ws.getColumn(k + 1).width = w; });
  const wr = wb.addWorksheet('На проверку');
  table(wr, `Название как у трека ${artist}, но артист другой: НЕ в суммах`, ['id', 'Дата', 'Ставка, $', 'Кандидаты (ISRC)', 'Название', 'Артист (raw)', 'Артист (Spotify)', 'Лейбл', 'Ссылка'],
    review.map((r) => [r.id!, (r.promo_date ?? '').slice(0, 10), usd(cents(r.rate)), r['Кандидаты (ISRC каталога по названию)']!, r.track_title_canonical || r.raw_track_title || '',
      r.raw_artist_name!, r.spotify_artist_name!, r.label!, r.promo_link!]), 2, false);
  [11, 11, 9, 30, 30, 20, 24, 8, 40].forEach((w, k) => { wr.getColumn(k + 1).width = w; });
}

const out = join(dir, `Реклама ${artist} ${basename(dir)}.xlsx`);
await wb.xlsx.writeFile(out);
console.log(out);
