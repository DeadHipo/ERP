/**
 * One workbook of `promo_vs_main.py` (read-only: reads its csv files and summary.json, writes one xlsx beside them).
 *
 *   npx tsx packages/backend/scripts/promo/vs-main-xlsx.ts data/promo/vs-main/<date>
 *
 * Sheets: «Сводка» (sources, totals, the verdicts, how the videos were found per month), «Артисты», «Не внесено в Main»,
 * «Ник × месяц»,
 * «Ник-месяц подробно», «Нечёткие», «Не сопоставлено», «Ролики по никам». Numbers of the csv texts become numbers.
 */
import { readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import ExcelJS from 'exceljs';

const dir = process.argv[2];
if (!dir) {
  console.error('usage: vs-main-xlsx.ts <dir of promo_vs_main.py>');
  process.exit(1);
}

function readCsv(path: string): string[][] {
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
  return out.filter((r) => r.length > 1 || r[0]);
}

const NUM = /^-?\d+(\.\d+)?$/;
/** Identifier columns stay text (an ISRC, an id, a month); every other column of numbers becomes numbers. */
const KEEP_TEXT = /^(ISRC|ISRC \(куда\)|id|artist_id|Ник|Артист в ролике|Трек в ролике|Трек в каталоге|Месяц|Месяц ролика|Месяц в Main|Месяцы)$/;
const bold = { bold: true };
const fill = { type: 'pattern' as const, pattern: 'solid' as const, fgColor: { argb: 'FFEFEFEF' } };
const VERDICT: Record<string, string> = {
  'сходится (±10%)': 'FFD9F2D9', 'близко (±30%)': 'FFFFF4CC', 'промо больше': 'FFFAD7D4', 'промо меньше': 'FFDCE6F7',
  'нет в Main': 'FFFAD7D4', 'нет в промо': 'FFDCE6F7',
};

const wb = new ExcelJS.Workbook();

function sheet(name: string, file: string, widths: Record<number, number> = {}, freezeCols = 1, book: ExcelJS.Workbook = wb): void {
  const rows = readCsv(join(dir!, file));
  const ws = book.addWorksheet(name);
  const head = rows[0]!;
  const h = ws.addRow(head);
  h.font = bold;
  h.alignment = { wrapText: true, vertical: 'top' };
  h.eachCell((c) => { c.fill = fill; });
  const textCol = head.map((x) => KEEP_TEXT.test(x));
  const vCol = head.findIndex((x) => x === 'Вывод');
  for (const r of rows.slice(1)) {
    const row = ws.addRow(r.map((v, i) => (!textCol[i] && NUM.test(v) ? Number(v) : v)));
    // money columns come as texts with a decimal point: show them as money
    row.eachCell((c, i) => { if (typeof c.value === 'number' && (r[i - 1] ?? '').includes('.')) c.numFmt = '#,##0.00'; });
    if (vCol >= 0 && VERDICT[r[vCol] ?? '']) row.getCell(vCol + 1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: VERDICT[r[vCol]!]! } };
    if (r[0] === 'ВСЕГО' || r[0] === 'ИТОГО') row.font = bold;
  }
  head.forEach((x, i) => { ws.getColumn(i + 1).width = widths[i] ?? Math.min(Math.max(10, x.length * 0.9), 18); });
  ws.views = [{ state: 'frozen', xSplit: freezeCols, ySplit: 1 }];
  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: head.length } };
}

// ---- Сводка
{
  const s = JSON.parse(readFileSync(join(dir, 'summary.json'), 'utf8')) as Record<string, unknown>;
  const ws = wb.addWorksheet('Сводка');
  ws.getColumn(1).width = 46;
  ws.getColumn(2).width = 18;
  const t = (x: string, size = 12) => { ws.addRow([x]).font = { bold: true, size }; };
  const kv = (k: string, v: unknown) => {
    const r = ws.addRow([k, typeof v === 'string' && NUM.test(v) ? Number(v) : v]);
    if (typeof r.getCell(2).value === 'number') r.getCell(2).numFmt = '#,##0.00';
  };
  t(`Реклама zero-erp против Main по артистам: ${basename(dir)}`, 14);
  kv('Промо (дамп API)', s['источник']);
  kv('Снято', s['снято']);
  kv('Месяцы роликов', (s['окно_роликов'] as string[]).join(' … '));
  kv('Main (строки рекламы книги Main)', s['main']);
  kv('Саблейблы «к внесению»', s['саблейблы']);
  ws.addRow([]);
  t('Итоги, $ (тенант 0to8)');
  kv('Промо, разнесено на ники по сплитам ERP', s['промо_0to8_на_никах']);
  kv('Main брутто', s['main_брутто']);
  kv('Саблейблы к внесению', s['саблейблы_к_внесению']);
  kv('Main + саблейблы', s['main_плюс_саблейблы']);
  kv('Main взято с артистов (после флажков)', s['main_взято']);
  kv('Недоступные ролики (в суммах)', s['недоступные_ролики_в_суммах']);
  ws.addRow([]);
  t('Ники по выводу (промо против Main + саблейблы)');
  for (const [k, v] of Object.entries(s['ников'] as Record<string, number>)) {
    const r = ws.addRow([k, v]);
    if (VERDICT[k]) r.getCell(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: VERDICT[k] } };
  }
  ws.addRow([]);
  t('Пропущенные ролики (не в суммах)');
  for (const [k, v] of Object.entries(s['пропущено'] as Record<string, number>)) ws.addRow([k, v]);
  ws.addRow([]);
  t('Как найдены ролики, $ по тенанту и месяцу ролика');
  const m = readCsv(join(dir, 'по_месяцам_способы.csv'));
  const h = ws.addRow(m[0]);
  h.font = bold;
  h.eachCell((c) => { c.fill = fill; });
  for (const r of m.slice(1)) {
    const row = ws.addRow(r.map((v, i) => (i > 1 && NUM.test(v) ? Number(v) : v)));
    row.eachCell((c, i) => { if (i > 2) c.numFmt = '#,##0.00'; });
  }
  ws.addRow([]);
  t('Правило');
  for (const line of [
    'Ролик → ISRC: свой ISRC ролика; иначе название без слов версии = название трека каталога ERP / Believe, сужено артистами ролика и версией;',
    'иначе нечётко (похожесть ≥ 0.86) среди треков ника, названного в ролике; «original sound» ника ERP → на этого ника.',
    'Неоднозначное название → ISRC с наибольшим промо по ISRC; нет сплита на месяц → ближайшая версия сплита.',
    'Ролик делится по сплиту ERP на месяц ролика: без MC, без нулевых долей и строк лейблов, доли нормируются; возмещение 100 %, выкупы не применены.',
    'Main: месяц ролика = месяц строки Main − 1. Саблейблы: «Месяц рекламы» и «К внесению» файла саблейблов.',
    'Тенант «-»: по экспорту экрана под 0to8 (есть = 0to8, нет = Echo8, новее экспорта = 0to8?). Echo8 в сравнение не входит (колонка отдельно).',
  ]) ws.addRow([line]);
}

sheet('Дамп − Main', 'дамп_минус_main.csv', { 0: 24, 1: 16, 2: 14, 3: 14, 4: 16, 5: 14 });
sheet('Артисты', 'итог_по_артистам.csv', { 0: 22, 4: 16, 10: 16, 13: 14, 15: 38 });
sheet('Не внесено в Main', 'не_внесено_в_main.csv', { 0: 22, 1: 16, 2: 14, 6: 16 });
sheet('Ник × месяц', 'сводная_ник_x_месяц.csv', { 0: 22 });
sheet('Ник-месяц подробно', 'ник_месяц_подробно.csv', { 0: 22, 11: 16 }, 2);
sheet('Нечёткие', 'нечёткие.csv', { 0: 26, 1: 34, 2: 15, 3: 34, 7: 40 });
sheet('Не сопоставлено', 'не_сопоставлено.csv', { 0: 20, 1: 30, 2: 36, 3: 15, 6: 40 });
sheet('Ролики по никам', 'ролики_по_никам.csv', { 3: 15, 4: 26, 5: 20 });

const out = join(dir, `Реклама zero-erp vs Main ${basename(dir)}.xlsx`);
await wb.xlsx.writeFile(out);
console.log(out);

// the one table on its own: every nick, what the dump puts on it against Main, the total at the bottom
const one = new ExcelJS.Workbook();
sheet('Дамп − Main', 'дамп_минус_main.csv', { 0: 24, 1: 16, 2: 14, 3: 14, 4: 16, 5: 14 }, 1, one);
const outOne = join(dir, `Реклама по артистам — дамп минус Main ${basename(dir)}.xlsx`);
await one.xlsx.writeFile(outOne);
console.log(outOne);
