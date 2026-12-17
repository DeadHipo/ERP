/**
 * One workbook of `nov_check.py` (read-only: reads its csv files and summary.json, writes one xlsx beside them).
 *
 *   npx tsx packages/backend/scripts/promo/nov-check-xlsx.ts data/promo/nov-check/<date>/check [extra.csv=Лист …]
 *
 * Sheets: «Сводка», «Листы», «Артисты», «Артисты по листам», «Не раскидано», «Файл: не распределено», then every extra
 * csv given as `path=Sheet name` (the agents' tables). Numbers of the csv texts become numbers.
 */
import { readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import ExcelJS from 'exceljs';

const dir = process.argv[2];
if (!dir) {
  console.error('usage: nov-check-xlsx.ts <dir of nov_check.py> [file.csv=Sheet …]');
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
const KEEP_TEXT = /^(id|ISRC|ISRC \(дамп\)|Артист|Ник|Месяц|Ссылка|music_id|video_id)$/i;
const bold = { bold: true };
const fill = { type: 'pattern' as const, pattern: 'solid' as const, fgColor: { argb: 'FFEFEFEF' } };
const wb = new ExcelJS.Workbook();

function sheet(name: string, path: string, widths: Record<number, number> = {}): void {
  const rows = readCsv(path);
  const ws = wb.addWorksheet(name.slice(0, 31));
  const head = rows[0] ?? [];
  const h = ws.addRow(head);
  h.font = bold;
  h.alignment = { wrapText: true, vertical: 'top' };
  h.eachCell((c) => { c.fill = fill; });
  const textCol = head.map((x) => KEEP_TEXT.test(x));
  const diff = head.findIndex((x) => x.startsWith('Разница'));
  for (const r of rows.slice(1)) {
    const row = ws.addRow(r.map((v, i) => (!textCol[i] && NUM.test(v) ? Number(v) : v)));
    row.eachCell((c, i) => { if (typeof c.value === 'number' && (r[i - 1] ?? '').includes('.')) c.numFmt = '#,##0.00'; });
    if (diff >= 0) {
      const v = Number(r[diff]);
      if (Math.abs(v) >= 50) row.getCell(diff + 1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: v < 0 ? 'FFDCE6F7' : 'FFFAD7D4' } };
    }
    if (r[0] === 'ИТОГО' || r[0] === 'ВСЕГО') row.font = bold;
  }
  head.forEach((x, i) => { ws.getColumn(i + 1).width = widths[i] ?? Math.min(Math.max(10, x.length * 0.9), 22); });
  ws.views = [{ state: 'frozen', xSplit: 1, ySplit: 1 }];
  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: Math.max(1, head.length) } };
}

{
  const s = JSON.parse(readFileSync(join(dir, 'summary.json'), 'utf8')) as Record<string, unknown>;
  const ws = wb.addWorksheet('Сводка');
  ws.getColumn(1).width = 52;
  ws.getColumn(2).width = 18;
  ws.addRow([`Реклама ${String(s['месяц'])}: файл по саблейблам против дампа API zero-erp`]).font = { bold: true, size: 14 };
  const kv = (k: string, v: unknown) => {
    const r = ws.addRow([k, typeof v === 'string' && NUM.test(v) ? Number(v) : v]);
    if (typeof r.getCell(2).value === 'number' && String(v).includes('.')) r.getCell(2).numFmt = '#,##0.00';
  };
  kv('Роликов в дампе (без дублей, USD, ставка > 0)', s['роликов']);
  kv('Дамп: всего, $', s['дамп_всего']);
  kv('Файл: распределено, $', s['файл_распределено']);
  kv('Файл: не распределено, $', s['файл_не_распределено']);
  kv('Дамп: раскидано по сплитам, $', s['дамп_раскидано']);
  kv('Дамп: не раскидано, $', s['дамп_не_раскидано']);
  kv('…из них и в файле «не распределено», $', s['не_раскидано_и_в_файле_тоже']);
  kv('Ссылок «не распределено» файла не найдено в дампе', s['ссылок_файла_не_в_дампе']);
  const how = (s['раскидано_как'] ?? {}) as Record<string, string>;
  if (Object.keys(how).length) {
    ws.addRow([]);
    ws.addRow(['Как раскидано, $']).font = bold;
    for (const [k, v] of Object.entries(how)) kv(k, v);
  }
  ws.addRow([]);
  ws.addRow(['Правило']).font = bold;
  for (const line of [
    'Ролик → ISRC: свой ISRC; иначе ISRC других роликов того же звука TikTok (music_id); иначе по названию (как в promo_vs_main.py).',
    'Лист = последний лейбл Believe этого ISRC (ClickHouse); ISRC ещё нет в отчётах Believe → «(нет в отчётах Believe)».',
    'Сплит: текущий сплит zero-erp (0to8, выгрузка 05.12; без доли лейбла, без ролей label / sublabel, без продавцов выкупа),',
    'иначе сплит ERP на месяц (без MC, без строк лейблов); доли нормируются. Сплитов Echo8 из zero-erp у нас нет.',
    'MC не несут (как в файле и в ERP). Нет ISRC: ISRC других роликов того же названия (кроме original sound) или найденный по каталогу;',
    'нет сплита: поровну между артистами ролика (только известные: ник ERP, участник zero-erp или артист файла, не профиль TikTok).',
  ]) ws.addRow([line]);
}

sheet('Листы', join(dir, 'листы.csv'), { 0: 28 });
sheet('Артисты', join(dir, 'артисты_всего.csv'), { 0: 24, 4: 36, 5: 36 });
sheet('Артисты по листам', join(dir, 'артисты_по_листам.csv'), { 0: 22, 1: 24 });
sheet('Не раскидано', join(dir, 'не_раскидано.csv'), { 2: 30, 5: 34, 6: 28, 8: 40 });
sheet('Файл не распределено', join(dir, 'файл_не_распределено.csv'), { 1: 30, 3: 40 });
for (const extra of process.argv.slice(3)) {
  const [path, name] = extra.split('=');
  if (path && name) sheet(name, path);
}

const out = join(dir, `Проверка рекламы ${basename(dirname(dir))}.xlsx`);
await wb.xlsx.writeFile(out);
console.log(out);
