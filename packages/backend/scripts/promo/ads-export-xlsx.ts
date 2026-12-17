/**
 * One workbook of `ads_export.py` (read-only: reads its csv files, writes one xlsx beside them).
 *
 *   npx tsx packages/backend/scripts/promo/ads-export-xlsx.ts data/promo/ads-export/<date>
 *
 * Sheets: «Сводка» (per month: found, by confidence, payer, not allocated; how the ISRCs were found; the rules), «Строки»
 * (ISRC × month × payer = the lines of the month files), «На проверку», «Не распределено», «Не распределено ролики»,
 * «Ролики». Numbers of the csv texts become numbers.
 */
import { readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import ExcelJS from 'exceljs';

const dir = process.argv[2];
if (!dir) {
  console.error('usage: ads-export-xlsx.ts <dir of ads_export.py>');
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
const KEEP_TEXT = /^(id|ISRC|Месяц|Ссылка|Трек в ролике|Артист в ролике|Трек \(каталог\)|Артист \(Believe\)|Трек в ролике \(частый\))$/;
const bold = { bold: true };
const fill = { type: 'pattern' as const, pattern: 'solid' as const, fgColor: { argb: 'FFEFEFEF' } };
const CONF: Record<string, string> = { 'высокая': 'FFD9F2D9', 'средняя': 'FFFFF4CC', 'низкая': 'FFFAD7D4' };
const wb = new ExcelJS.Workbook();

function table(ws: ExcelJS.Worksheet, rows: string[][], numFrom = 0): void {
  const head = rows[0] ?? [];
  const h = ws.addRow(head);
  h.font = bold;
  h.alignment = { wrapText: true, vertical: 'top' };
  h.eachCell((c) => { c.fill = fill; });
  const textCol = head.map((x) => KEEP_TEXT.test(x));
  const conf = head.findIndex((x) => x === 'Уверенность' || x === 'Худшая уверенность');
  for (const r of rows.slice(1)) {
    const row = ws.addRow(r.map((v, i) => (i >= numFrom && !textCol[i] && NUM.test(v) ? Number(v) : v)));
    row.eachCell((c, i) => { if (typeof c.value === 'number' && (r[i - 1] ?? '').includes('.')) c.numFmt = '#,##0.00'; });
    if (conf >= 0 && CONF[r[conf] ?? '']) row.getCell(conf + 1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: CONF[r[conf]!]! } };
    if (r[0] === 'ИТОГО') row.font = bold;
  }
}

function sheet(name: string, file: string, widths: Record<number, number> = {}): void {
  const rows = readCsv(join(dir!, file));
  const ws = wb.addWorksheet(name);
  table(ws, rows);
  const head = rows[0] ?? [];
  head.forEach((x, i) => { ws.getColumn(i + 1).width = widths[i] ?? Math.min(Math.max(10, x.length * 0.9), 18); });
  ws.views = [{ state: 'frozen', xSplit: 1, ySplit: 1 }];
  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: Math.max(1, head.length) } };
}

{
  const ws = wb.addWorksheet('Сводка');
  ws.addRow([`Реклама zero-erp → расходы ERP (ISRC; месяц; сумма): ${basename(dir)}`]).font = { bold: true, size: 14 };
  ws.addRow(['Источник: дамп API zero-erp 04.12 (без дублей, USD, ставка > 0). Декабрь 2026 неполный (по 04.12).']);
  ws.addRow([]);
  ws.addRow(['По месяцам, $']).font = bold;
  table(ws, readCsv(join(dir, 'по_месяцам.csv')), 1);
  ws.addRow([]);
  ws.addRow(['Как найден ISRC (внесено), $']).font = bold;
  table(ws, readCsv(join(dir, 'как_найдено.csv')));
  ws.addRow([]);
  ws.addRow(['Правило']).font = bold;
  for (const line of [
    'Файлы «по месяцам/<месяц> <плательщик>.csv»: ISRC;Месяц;Сумма;Комментарий — одна строка на ISRC × месяц ролика, сумма роликов.',
    'ISRC ролика: свой ISRC (Spotify); иначе ISRC других роликов того же звука TikTok (music_id) — уверенность «высокая».',
    'Иначе по названию в каталоге (ERP, мета, Believe), сужено артистами ролика — «средняя»; без проверки артиста, из нескольких, нечётко — «низкая».',
    'Иначе (всё «низкая»): ISRC других роликов того же названия (кроме original sound); найденный агентом (ноябрь);',
    'ISRC, который несут ≥ 70 % денег роликов того же профиля в том же месяце.',
    'Плательщик: тенант ролика (0to8 / Echo8); тенант неизвестен (ролик новее выгрузки экрана) → лейбл последнего файла Believe этого ISRC,',
    'иначе 0to8 (ISRC сплита zero-erp 0to8 или по умолчанию). Ролики unavailable внесены (оплачены), отмечены в «Строках».',
    'Не распределено: нет ни ISRC, ни способа его найти (original sound без профиля, нет названия, название не найдено).',
    'Удалённые в zero-erp ролики (deleted) в дампе не отличить: они внесены. Сплит, MC, выкупы и правила no-recoup делает ERP при расчёте.',
  ]) ws.addRow([line]);
  ws.getColumn(1).width = 14;
  for (let i = 2; i <= 16; i++) ws.getColumn(i).width = 13;
}

sheet('Строки', 'строки.csv', { 2: 15, 3: 28, 4: 22, 12: 40, 13: 30, 15: 28 });
sheet('На проверку', 'на_проверку.csv', { 2: 15, 3: 28, 4: 22, 12: 40, 13: 30, 15: 28 });
sheet('Не распределено', 'не_распределено.csv', { 1: 24, 2: 36, 3: 26 });
sheet('Не распределено ролики', 'не_распределено_ролики.csv', { 3: 24, 4: 36, 5: 26, 6: 40 });
sheet('Ролики', 'ролики.csv', { 4: 18, 5: 15, 6: 30, 7: 22, 9: 30, 10: 22, 11: 40 });

const out = join(dir, `Реклама по ISRC ${basename(dir)}.xlsx`);
await wb.xlsx.writeFile(out);
console.log(out);
