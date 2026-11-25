/**
 * Parity kit, level 3: compares the export of a zero-erp database (`export.sql`) with the export of the ERP
 * (`export_erp.ts`). Node built-ins only; opens no database.
 *
 *   npx tsx docs/идеи/интеграция_в_zero/результат/parity_kit/compare.ts --erp <erp_export.csv> --zero <zero_export.csv>
 *                                                                        --out <dir> [--label-map <zeroLabelId>=<erpLabelId>,…]
 *
 * No id of one side is ever compared with an id of the other. The join keys are natural:
 *   label        the salted hash of its name (or `--label-map`);
 *   pseudonym    the salted hash of the normalized alias; homonyms and lost aliases are told apart by what the
 *                participant holds (split rows, ledger sums);
 *   owner        the salted hash of the sorted words of its name (a Performer of zero-erp, an owner of the ERP), and
 *                the grouping of pseudonyms it induces;
 *   track        label + ISRC; release: label + UPC; pair: label + UPC + ISRC;
 *   split        label + ISRC + the day it starts; a row: the pseudonym or «the label row»;
 *   contract     pseudonym + label; ledger: pseudonym + label + class + day; file: the content hash.
 *
 * Every difference is one line of `differences.csv` with a class (the table CLASSES below; README.md describes them).
 * stdout holds counters and shares only. `summary.json` and `differences.csv` hold ids and go to `--out`, which must
 * be outside the repository.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

// ───────────────────────────── the classes of difference ─────────────────────────────

/**
 * `data`   the two sides disagree about a fact: it has to be reconciled;
 * `schema` the ERP holds something the zero-erp schema has no place for: the schema delta carries it;
 * `info`   zero-erp holds something the ERP does not model or does not know: counted, never a disagreement.
 * `money`  the class changes who gets the money of an ISRC: it enters the thresholds.
 * `level1` the number of the level 1 cause (sandbox.md «По причинам») the class repeats.
 */
type Kind = 'data' | 'schema' | 'info';
interface ClassInfo { kind: Kind; ru: string; money?: true; level1?: string }
const CLASSES: Record<string, ClassInfo> = {
  label_missing: { kind: 'data', ru: 'лейбла ERP нет в zero-erp', money: true, level1: '17' },
  label_extra: { kind: 'info', ru: 'лейбл zero-erp, которого нет в ERP' },
  label_company_differs: { kind: 'data', ru: 'лейблы одной организации ERP лежат в разных компаниях zero-erp', money: true },
  alias_missing: { kind: 'data', ru: 'имени ника нет среди алиасов zero-erp', money: true, level1: '6' },
  alias_ambiguous: { kind: 'data', ru: 'имя ника в zero-erp носит больше участников, чем ников в ERP, или выбрать участника нельзя', money: true, level1: '6' },
  alias_homonym_resolved: { kind: 'info', ru: 'одноимённые ники разведены по тому, что у них лежит' },
  alias_loose_match: { kind: 'data', ru: 'имя ника записано иначе: совпадает только без пунктуации и пробелов' },
  alias_extra: { kind: 'info', ru: 'алиас zero-erp, которого нет в ERP' },
  alias_is_primary_differs: { kind: 'data', ru: 'отметка «основной алиас» отличается' },
  alias_homonym_differs: { kind: 'data', ru: 'число алиасов с ключом омонима у имени отличается' },
  alias_validity_set: { kind: 'data', ru: 'у алиаса zero-erp задан срок действия (в ERP имя бессрочно)' },
  merge_differs: { kind: 'data', ru: 'ники слиты на одной стороне и раздельны на другой', money: true, level1: '6' },
  merged_count_differs: { kind: 'data', ru: 'разное число слитых ников', level1: '6' },
  merge_target_differs: { kind: 'data', ru: 'в ник слито другое число ников (слитый указывает на другого)', level1: '6' },
  merged_participant_in_use: { kind: 'data', ru: 'на слитом участнике zero-erp лежат алиасы, строки, проводки, договоры или исполнитель' },
  participant_extra: { kind: 'info', ru: 'участник zero-erp без ника в ERP' },
  participant_without_alias: { kind: 'data', ru: 'участник zero-erp без единого алиаса, на него ссылаются строки' },
  participant_type_differs: { kind: 'data', ru: 'тип участника отличается', level1: '6' },
  payment_delegate_set: { kind: 'data', ru: 'у участника задан получатель выплат (в ERP такого нет)', money: true },
  owner_link_missing: { kind: 'data', ru: 'у ника есть владелец в ERP, в zero-erp исполнителя нет', money: true, level1: '6' },
  owner_link_extra: { kind: 'data', ru: 'в zero-erp у участника есть исполнитель, в ERP ник без владельца', money: true, level1: '6' },
  owner_grouping_differs: { kind: 'data', ru: 'ники сгруппированы по владельцам иначе', money: true, level1: '6' },
  owner_link_not_primary: { kind: 'data', ru: 'у участника есть исполнитель, но ни одна связь не основная: владелец читается только по основной связи (I-026)', money: true, level1: '6' },
  owner_primary_ambiguous: { kind: 'data', ru: 'у участника несколько основных исполнителей: владелец не определён (I-026)', money: true, level1: '6' },
  owner_differs: { kind: 'data', ru: 'ник принадлежит другому владельцу: имя исполнителя zero-erp — имя другого владельца ERP, или имя владельца ERP носит другой исполнитель', money: true, level1: '6' },
  owner_name_unmatched: { kind: 'data', ru: 'имя владельца ника не найдено на другой стороне: тот ли это человек, пакет сказать не может' },
  owners_not_exported: { kind: 'info', ru: 'имена владельцев не выгружены (по умолчанию; включает owners=on): чей ник, не сравнивалось, только группировка' },
  participant_several_performers: { kind: 'info', ru: 'у участника несколько исполнителей' },
  track_missing: { kind: 'data', ru: 'трека (лейбл + ISRC) нет в zero-erp', money: true, level1: '17' },
  track_label_differs: { kind: 'data', ru: 'ISRC есть в zero-erp только под другим лейблом', money: true, level1: '17' },
  track_isrc_differs: { kind: 'data', ru: 'похоже, тот же трек под другим ISRC (история сплитов совпала)', money: true, level1: '17' },
  track_duplicate: { kind: 'data', ru: 'несколько треков с одним лейблом и ISRC', money: true },
  track_isrc_format_differs: { kind: 'data', ru: 'ISRC трека записан не в каноническом виде (регистр, дефисы, пробелы)', money: true },
  track_extra: { kind: 'info', ru: 'трек zero-erp, которого ERP не знает' },
  track_without_isrc: { kind: 'info', ru: 'трек zero-erp без ISRC' },
  track_isrc_not_code: { kind: 'data', ru: 'в поле ISRC трека zero-erp записан не ISRC (текст не выгружен): по ключу такой трек не найти' },
  track_split_expectation_differs: { kind: 'data', ru: 'у трека ожидание сплита не «required» (выкуплен, свой)', money: true },
  release_upc_not_code: { kind: 'data', ru: 'в поле UPC релиза zero-erp записан не UPC (текст не выгружен): по ключу такой релиз не найти' },
  release_missing: { kind: 'data', ru: 'релиза (лейбл + UPC) нет в zero-erp', level1: '17' },
  release_extra: { kind: 'info', ru: 'релиз zero-erp, которого ERP не знает' },
  release_duplicate: { kind: 'info', ru: 'несколько релизов с одним лейблом и UPC' },
  release_date_differs: { kind: 'data', ru: 'дата релиза отличается' },
  release_type_not_known: { kind: 'info', ru: 'счётчик: релизы, тип которых ERP не знает («unknown»): тип не сравнивался' },
  release_not_in_registry: { kind: 'info', ru: 'релиз ERP знает только по паре ISRC + UPC: тип, дата и возмещаемость не сравнивались' },
  pair_missing: { kind: 'data', ru: 'пары ISRC + UPC нет в zero-erp', money: true, level1: '17' },
  pair_extra: { kind: 'info', ru: 'пара ISRC + UPC, которой ERP не знает' },
  split_version_missing: { kind: 'data', ru: 'версии сплита ERP нет в zero-erp', money: true },
  split_moved_to_release: { kind: 'data', ru: 'версии сплита ERP нет на треке, те же строки лежат на его релизе', money: true },
  split_version_extra: { kind: 'data', ru: 'лишняя действующая версия сплита в zero-erp', money: true },
  split_version_duplicate: { kind: 'data', ru: 'две действующие версии с одной датой начала', money: true },
  split_date_differs: { kind: 'data', ru: 'дата начала версии отличается', money: true },
  split_date_within_month: { kind: 'data', ru: 'дата начала версии отличается внутри одного месяца (M52)' },
  split_end_date_differs: { kind: 'data', ru: 'дата конца версии отличается', money: true },
  split_end_date_within_month: { kind: 'data', ru: 'дата конца версии отличается внутри одного месяца (M52)' },
  split_status_differs: { kind: 'data', ru: 'статус версии отличается', money: true },
  split_open_start_differs: { kind: 'info', ru: 'обе версии действуют «с начала»: стороны пишут это разными датами (ERP 2000-01-01, zero-erp 1970-01-01)' },
  split_empty_period: { kind: 'info', ru: 'версия zero-erp с пустым периодом (конец не позже начала): в расчёте её нет' },
  split_time_not_midnight: { kind: 'info', ru: 'версия начинается не в полночь UTC' },
  split_authority_differs: { kind: 'info', ru: 'версию ведёт не оператор (authority)' },
  split_origin_differs: { kind: 'info', ru: 'происхождение версии не «user»' },
  split_accepted_differs: { kind: 'info', ru: 'отметка «принята» отличается' },
  split_version_number_differs: { kind: 'info', ru: 'номер версии отличается' },
  split_not_in_force: { kind: 'info', ru: 'версия zero-erp не в силе (proposed, draft, dismissed)' },
  split_on_release: { kind: 'info', ru: 'сплит на релизе, не на треке (в ERP такого нет)' },
  split_on_extra_track: { kind: 'info', ru: 'версия сплита на треке, которого ERP не знает' },
  split_document_missing: { kind: 'schema', ru: 'документ версии ERP — не договор ника под этим лейблом: ссылке zero-erp не на что указать', level1: '4' },
  split_document_extra: { kind: 'data', ru: 'у версии в zero-erp есть договор, в ERP документа нет', level1: '4' },
  split_contract_link_missing: { kind: 'data', ru: 'документ версии ERP — договор ника под этим лейблом, в zero-erp ссылки на договор нет', level1: '4' },
  split_contract_differs: { kind: 'data', ru: 'версия zero-erp ссылается на другой договор', level1: '4' },
  split_sum_not_100: { kind: 'data', ru: 'сумма строк версии zero-erp не 100', money: true },
  participant_count_differs: { kind: 'data', ru: 'разное число участников версии', money: true },
  row_missing: { kind: 'data', ru: 'ника нет среди строк версии zero-erp', money: true },
  row_extra: { kind: 'data', ru: 'лишний участник в версии zero-erp', money: true },
  row_duplicate: { kind: 'data', ru: 'участник дважды в одной версии', money: true },
  percent_differs: { kind: 'data', ru: 'процент строки отличается', money: true },
  percent_precision: { kind: 'schema', ru: 'процент ERP точнее двух знаков, в zero-erp округлён', level1: '1' },
  role_mc_differs: { kind: 'data', ru: 'отметка MC отличается', money: true, level1: '2' },
  role_differs: { kind: 'info', ru: 'роль строки отличается (не MC)' },
  label_share_differs: { kind: 'data', ru: 'строка лейбла отличается', money: true },
  payee_override_set: { kind: 'data', ru: 'у строки задан другой получатель (в ERP такого нет)', money: true },
  contract_missing: { kind: 'data', ru: 'договора ника под лейблом нет в zero-erp', level1: '7' },
  contract_extra: { kind: 'info', ru: 'договор zero-erp, которого ERP не знает' },
  contract_without_participant: { kind: 'schema', ru: 'договор ERP без ника: строка zero-erp требует ник', level1: '7' },
  contract_status_differs: { kind: 'data', ru: 'статус договора отличается', level1: '7' },
  contract_date_differs: { kind: 'data', ru: 'дата подписания отличается' },
  contract_kind_differs: { kind: 'data', ru: 'вид договора отличается' },
  contract_type_set: { kind: 'info', ru: 'у договора zero-erp заполнен тип (свободный текст, в ERP такого нет)' },
  entry_missing: { kind: 'data', ru: 'проводки ERP нет в zero-erp' },
  entry_extra: { kind: 'data', ru: 'лишняя проводка в zero-erp' },
  entry_amount_differs: { kind: 'data', ru: 'сумма проводки отличается' },
  entry_count_differs: { kind: 'data', ru: 'число проводок с одним ключом отличается' },
  entry_date_differs: { kind: 'data', ru: 'дата проводки отличается' },
  entry_period_differs: { kind: 'data', ru: 'месяц периода проводки отличается' },
  entry_class_differs: { kind: 'data', ru: 'направление, категория или источник проводки отличаются' },
  entry_counted_differs: { kind: 'data', ru: 'отметка «учитывается» отличается' },
  entry_recoupable_differs: { kind: 'data', ru: 'отметка «возмещаемая» отличается' },
  entry_currency_differs: { kind: 'data', ru: 'валюта проводки отличается' },
  entry_participant_differs: { kind: 'data', ru: 'проводка лежит на другом участнике' },
  entry_label_differs: { kind: 'data', ru: 'проводка лежит под другим лейблом' },
  entry_fields_differ: { kind: 'data', ru: 'у проводки отличается несколько полей' },
  entries_not_exported: { kind: 'info', ru: 'проводки zero-erp не выгружены (по умолчанию; включает entries=on): раздел не сравнивался' },
  payment_method_missing: { kind: 'data', ru: 'способа оплаты нет в zero-erp', level1: '14' },
  payment_method_extra: { kind: 'info', ru: 'способ оплаты zero-erp, которого ERP не знает' },
  file_missing: { kind: 'data', ru: 'файла отчёта ERP нет в zero-erp', money: true, level1: '17' },
  file_hash_differs: { kind: 'data', ru: 'отчёт с тем же лейблом, месяцем и числом строк есть, sha256 другой: стороны хэшировали разные байты или файл другой' },
  file_extra: { kind: 'data', ru: 'в zero-erp загружен файл отчёта, которого нет в ERP' },
  file_label_differs: { kind: 'data', ru: 'файл отчёта загружен под другим лейблом', money: true, level1: '17' },
  file_loaded_twice: { kind: 'data', ru: 'один файл отчёта загружен в zero-erp больше раз, чем в ERP', money: true },
  column_not_compared: { kind: 'info', ru: 'колонка выгрузки, которую сравнение не знает' },
  schema_column_absent: { kind: 'info', ru: 'колонки нет в схеме этой базы zero-erp: поле не выгружено и не сравнивалось' },
  no_place_in_schema: { kind: 'schema', ru: 'в схеме zero-erp нет места (таблицы или поля)' },
};
/** A field difference without a name of its own: `<section>_<field>_differs`, a disagreement about data. */
const classOf = (code: string): ClassInfo => CLASSES[code] ?? { kind: 'data', ru: 'значение поля отличается' };

/**
 * The thresholds that choose the branch of the plan (README.md «Пороги»). «Близки» needs every line to hold.
 * Shares are of the net revenue of the Believe files (the `weights` section of the ERP export).
 */
const THRESHOLDS = {
  /** the share of revenue whose track (label + ISRC) exists in zero-erp */
  trackShare: 0.99,
  /** the share of revenue that goes to pseudonyms found in zero-erp */
  nickShare: 0.98,
  /** the share of revenue whose split history is the same on both sides */
  splitShare: 0.95,
  /** tracks whose split history differs: the work of an operator, by hand */
  splitTracksMax: 1000,
  /** pseudonyms with revenue that no alias names (not found, or found only by what they hold): each is a question to a person */
  nicksMax: 100,
  /** pseudonyms with revenue whose owner is another legal person, or none: each is a question to a person */
  ownersMax: 100,
} as const;

// ───────────────────────────── reading an export ─────────────────────────────

type Row = Record<string, string>;
type Export = Map<string, Row[]>;

function parseCsvLine(line: string): string[] {
  if (!line.includes('"')) return line.split(',');
  const out: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line.charAt(i);
    if (quoted) {
      if (ch === '"' && line.charAt(i + 1) === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') {
      out.push(cell);
      cell = '';
    } else cell += ch;
  }
  out.push(cell);
  return out;
}

/** `#section <name>`, a header, the rows. A cell with a line break does not occur: the exports hold no free text. */
function readExport(path: string): Export {
  const out: Export = new Map();
  let rows: Row[] | null = null;
  let header: string[] | null = null;
  for (const line of readFileSync(path, 'utf8').split(/\r?\n/)) {
    if (line.startsWith('#section ')) {
      rows = [];
      header = null;
      out.set(line.slice(9).trim(), rows);
      continue;
    }
    if (rows === null || line === '') continue;
    const cells = parseCsvLine(line);
    if (header === null) {
      header = cells;
      continue;
    }
    const row: Row = {};
    for (const [i, name] of header.entries()) row[name] = cells[i] ?? '';
    rows.push(row);
  }
  if (!out.has('end')) throw new Error(`${path}: the export is not complete (no «#section end»)`);
  return out;
}

// ───────────────────────────── small helpers ─────────────────────────────

const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const get = (r: Row, f: string): string => r[f] ?? '';
const day = (t: string) => t.slice(0, 10);
const month = (t: string) => t.slice(0, 7);
/**
 * «Since ever»: the ERP writes the start of an open history as 2000-01-01, zero-erp as 1970-01-01. A start on or before
 * this day is that day: no report is older, so the money is the same.
 */
const OPEN_START = '2000-01-01';
const startOf = (t: string) => (t !== '' && day(t) <= OPEN_START ? `${OPEN_START}T00:00:00` : t);
const isTrue = (t: string) => t === 'true' || t === 't';
const bool = (t: string) => (t === '' ? '' : String(isTrue(t)));
const normIsrc = (t: string) => t.replace(/[-\s]/g, '').toUpperCase();
/** UPC as a key: digits without leading zeros (the ERP catalog holds UPC-A with its leading zero dropped, D-265). */
const normUpc = (t: string) => t.replace(/\D/g, '').replace(/^0+/, '');
/** Decimal text → an integer of `scale` decimals; digits beyond the scale are cut. */
function scaled(text: string, scale: number): bigint {
  const negative = text.startsWith('-');
  const [whole = '0', frac = ''] = (negative ? text.slice(1) : text).split('.');
  const n = BigInt(whole === '' ? '0' : whole) * 10n ** BigInt(scale) + BigInt(frac.padEnd(scale, '0').slice(0, scale) || '0');
  return negative ? -n : n;
}
const abs = (n: bigint) => (n < 0n ? -n : n);
const decimals = (text: string) => (text.includes('.') ? text.replace(/0+$/, '').split('.')[1]?.length ?? 0 : 0);
const push = <K, V>(m: Map<K, V[]>, k: K, v: V) => {
  const list = m.get(k);
  if (list) list.push(v);
  else m.set(k, [v]);
};
const add = <K, V>(m: Map<K, Set<V>>, k: K, v: V) => {
  const set = m.get(k);
  if (set) set.add(v);
  else m.set(k, new Set([v]));
};
const intersects = (a: Set<string> | undefined, b: Set<string> | undefined) => {
  if (!a || !b) return false;
  for (const x of a) if (b.has(x)) return true;
  return false;
};
/** Follows `merged_into_id` to the surviving row. */
function canon(rows: Row[]): (id: string) => string {
  const into = new Map(rows.map((r) => [get(r, 'participant_id'), get(r, 'merged_into_id')]));
  const memo = new Map<string, string>();
  return (id: string) => {
    const known = memo.get(id);
    if (known !== undefined) return known;
    let at = id;
    for (let hops = 0; into.get(at); hops++) {
      if (hops > into.size) break;
      at = into.get(at) as string;
    }
    memo.set(id, at);
    return at;
  };
}

// ───────────────────────────── arguments ─────────────────────────────

function takeValue(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(name);
  if (i < 0) return undefined;
  const v = argv[i + 1];
  if (v === undefined) throw new Error(`${name} needs a value`);
  argv.splice(i, 2);
  return v;
}
const argv = process.argv.slice(2);
const erpPath = takeValue(argv, '--erp');
const zeroPath = takeValue(argv, '--zero');
const outDir = takeValue(argv, '--out');
const labelMapText = takeValue(argv, '--label-map') ?? '';
if (!erpPath || !zeroPath || !outDir || argv.length > 0)
  throw new Error('usage: compare.ts --erp <erp_export.csv> --zero <zero_export.csv> --out <dir> [--label-map <zeroLabelId>=<erpLabelId>,…]');

const erp = readExport(resolve(erpPath));
const zero = readExport(resolve(zeroPath));
const E = (s: string) => erp.get(s) ?? [];
const Z = (s: string) => zero.get(s) ?? [];
const metaOf = (x: Export) => new Map((x.get('meta') ?? []).map((r) => [get(r, 'key'), get(r, 'value')]));
if (metaOf(erp).get('side') !== 'erp' || metaOf(zero).get('side') !== 'zero') throw new Error('--erp must be the file of export_erp.ts and --zero the file of export.sql');
if (metaOf(erp).get('salt_check') !== metaOf(zero).get('salt_check')) throw new Error('the two exports were made with different salts: the hashes cannot be compared');
const KIT_VERSION = '5';
if (metaOf(erp).get('kit_version') !== KIT_VERSION || metaOf(zero).get('kit_version') !== KIT_VERSION) throw new Error(`both exports must be made by kit version ${KIT_VERSION}: run export.sql and export_erp.ts of this folder again`);
/** export.sql without `-v entries=on` (the default, I-132): the ledger did not leave the zero-erp side. */
const entriesOff = metaOf(zero).get('entries') !== 'on';
/** export.sql without `-v owners=on` or export_erp.ts without `--owner-key name|stub` (the defaults, I-132): no hash of an owner's name on one of the sides. */
const ownersOff = metaOf(zero).get('owners') !== 'on' || metaOf(erp).get('owners') !== 'on';

/**
 * Every column of the zero-erp export and what the compare does with it: `id` an id of that side (used for joins inside
 * the export, never compared with the other side), `key` a part of a natural key, `cmp` compared as a value.
 * A column that is not listed here is reported (`column_not_compared`): nothing leaves a database unnoticed.
 */
const COLUMNS: Record<string, Record<string, 'id' | 'key' | 'cmp'>> = {
  labels: { label_id: 'id', company_id: 'cmp', name_hash: 'key', name_hash_lower: 'key' },
  participants: { participant_id: 'id', type: 'cmp', merged_into_id: 'cmp', payment_delegate_id: 'cmp', performer_ids: 'cmp', primary_performer_ids: 'cmp' },
  performers: { performer_id: 'id', name_hash: 'key', name_hash_full: 'key' },
  aliases: { participant_id: 'id', name_hash: 'key', loose_hash: 'key', homonym: 'cmp', is_primary: 'cmp', valid_from: 'cmp', valid_to: 'cmp' },
  tracks: { track_id: 'id', label_id: 'key', isrc: 'key', isrc_canonical: 'cmp', split_expectation: 'cmp', split_expectation_source: 'cmp', recoupable: 'cmp' },
  releases: { release_id: 'id', label_id: 'key', upc: 'key', product_type: 'cmp', release_date: 'cmp', recoupable: 'cmp' },
  release_tracks: { release_id: 'key', track_id: 'key' },
  splits: { split_id: 'id', track_id: 'key', release_id: 'key', version: 'cmp', status: 'cmp', authority: 'cmp', origin: 'cmp', effective_from: 'key', effective_to: 'cmp', accepted: 'cmp', source_contract_id: 'cmp' },
  split_rows: { split_id: 'id', participant_id: 'key', role: 'cmp', share_percent: 'cmp', is_label_share: 'key', payee_participant_id: 'cmp' },
  contracts: { contract_id: 'id', participant_id: 'key', label_id: 'key', pandadoc_status: 'cmp', contract_status: 'cmp', kind: 'cmp', has_contract_type: 'cmp', signed_on: 'cmp', expires_on: 'cmp', contract_date: 'cmp', cancelled: 'cmp', archived: 'cmp', has_parent: 'cmp', supersedes: 'cmp' },
  entries: { participant_id: 'key', label_id: 'key', direction: 'key', category: 'key', source_type: 'key', recoupable: 'key', counted: 'key', occurred_on: 'key', period_month: 'key', currency: 'key', n: 'cmp', amount: 'cmp' },
  payment_methods: { participant_id: 'key', label_id: 'key', method_type: 'key', is_active: 'cmp', is_primary: 'cmp', activated_on: 'cmp', deactivated_on: 'cmp' },
  import_jobs: { job_id: 'id', label_id: 'cmp', platform: 'cmp', status: 'cmp', reporting_month: 'cmp', file_hash: 'key', rows_loaded: 'cmp' },
};

// ───────────────────────────── the differences ─────────────────────────────

interface Diff { cls: string; section: string; label: string; isrc: string; key: string; field: string; erp: string; zero: string; ref: string }
interface Where { label?: string; isrc?: string; key?: string; /** the id of the ERP row the line is about, when it has one */ ref?: string }
const diffs: Diff[] = [];
/** label|isrc of the tracks a money class touched: the numerator of the split threshold. */
const badTracks = new Set<string>();
function diff(cls: string, section: string, where: Where, field = '', erpValue = '', zeroValue = ''): void {
  diffs.push({ cls, section, label: where.label ?? '', isrc: where.isrc ?? '', key: where.key ?? '', field, erp: erpValue, zero: zeroValue, ref: where.ref ?? '' });
  if (classOf(cls).money && where.isrc) badTracks.add(`${where.label ?? ''}|${where.isrc}`);
}
/** Compares the named fields of two rows; a field without a class of its own gets `<section>_<field>_differs`. */
function fields(section: string, where: Where, e: Row, z: Row, names: Record<string, string | null>, asBool: readonly string[] = []): void {
  for (const [f, cls] of Object.entries(names)) {
    const a = asBool.includes(f) ? bool(get(e, f)) : get(e, f);
    const b = asBool.includes(f) ? bool(get(z, f)) : get(z, f);
    if (a !== b) diff(cls ?? `${section}_${f}_differs`, section, where, f, a, b);
  }
}

for (const [section, rows] of zero) {
  const known = COLUMNS[section];
  const [first] = rows;
  if (section === 'meta' || section === 'table_counts' || section === 'schema' || section === 'end' || !first) continue;
  for (const column of Object.keys(first)) if (!known || !(column in known)) diff('column_not_compared', section, { key: `${section}.${column}` });
  for (const column of Object.keys(known ?? {})) if (!(column in first)) throw new Error(`--zero: the section ${section} has no column ${column}: the file was not made by export.sql of this kit`);
}

/**
 * The zero-erp schema is not one: a column `export.sql` reads as `optional` may be absent from the database it ran on
 * (the section `schema`). Its cell is then empty for every row: the field is not compared, and one line says so.
 */
const absentColumns = new Set(Z('schema').filter((r) => get(r, 'read') === 'optional' && !isTrue(get(r, 'present'))).map((r) => `${get(r, 'table_name')}.${get(r, 'column_name')}`));
for (const column of [...absentColumns].sort(byText)) diff('schema_column_absent', 'schema', { key: column });
/** The export column of `contracts` → the column of `participant_contracts` it is made of, when that one is optional. */
const CONTRACT_SOURCE: Record<string, string> = { pandadoc_status: 'pandadoc_status', kind: 'kind', has_contract_type: 'contract_type', has_parent: 'parent_contract_id' };
const contractFieldAbsent = (field: string) => absentColumns.has(`participant_contracts.${CONTRACT_SOURCE[field] ?? ''}`);

// ───────────────────────────── labels ─────────────────────────────

const erpLabelIds = E('labels').map((l) => get(l, 'label_id')).sort(byText);
/** zero label id → ERP label id, or `?L:<zero id>` for a label the ERP does not have. */
const labelOfZero = new Map<string, string>();
{
  const manual = new Map(labelMapText.split(',').filter(Boolean).map((p) => p.split('=') as [string, string]));
  const byHash = new Map<string, string[]>();
  for (const l of E('labels')) for (const h of new Set([get(l, 'name_hash'), get(l, 'name_hash_lower')])) push(byHash, h, get(l, 'label_id'));
  const taken = new Set<string>();
  for (const l of Z('labels')) {
    const id = get(l, 'label_id');
    const hit = manual.get(id) ?? [byHash.get(get(l, 'name_hash')), byHash.get(get(l, 'name_hash_lower'))].find((c) => c?.length === 1)?.[0];
    if (hit && erpLabelIds.includes(hit) && !taken.has(hit)) {
      labelOfZero.set(id, hit);
      taken.add(hit);
    } else {
      labelOfZero.set(id, `?L:${id}`);
      diff('label_extra', 'labels', { key: id });
    }
  }
  for (const id of erpLabelIds) if (!taken.has(id)) diff('label_missing', 'labels', { label: id, key: id });
  // the labels of the ERP are one organization: the labels found for them should be one company of zero-erp
  const companies = (rows: Row[], matched: (id: string) => boolean) => new Set(rows.filter((l) => matched(get(l, 'label_id'))).map((l) => get(l, 'company_id')));
  const eCompanies = companies(E('labels'), (id) => taken.has(id));
  const zCompanies = companies(Z('labels'), (id) => !(labelOfZero.get(id) ?? '?L:').startsWith('?L:'));
  if (eCompanies.size !== zCompanies.size) diff('label_company_differs', 'labels', {}, 'companies', String(eCompanies.size), String(zCompanies.size));
}
const zl = (zeroLabelId: string) => labelOfZero.get(zeroLabelId) ?? `?L:${zeroLabelId}`;
/** «Any label» of an ERP row is every label of the ERP. */
const erpLabelsOf = (label: string) => (label === '' ? erpLabelIds : [label]);

// ───────────────────────────── raw structures of both sides ─────────────────────────────

const eCanon = canon(E('participants'));
const zCanon = canon(Z('participants'));

// zero: tracks, releases, splits
const zTrackKey = new Map<string, { label: string; isrc: string }>(); // track id → natural key
const zTracks = new Map<string, Row[]>(); // label|isrc → track rows
const zIsrcLabels = new Map<string, Set<string>>();
let zTracksWithoutIsrc = 0;
let zTracksIsrcText = 0;
for (const t of Z('tracks')) {
  // `<text>`: the column held something that is not an ISRC; the text itself did not leave the database
  const isText = get(t, 'isrc') === '<text>';
  if (isText) zTracksIsrcText++;
  const isrc = isText ? '' : normIsrc(get(t, 'isrc'));
  const label = zl(get(t, 'label_id'));
  zTrackKey.set(get(t, 'track_id'), { label, isrc });
  if (isrc === '') {
    if (!isText) zTracksWithoutIsrc++;
    continue;
  }
  push(zTracks, `${label}|${isrc}`, t);
  add(zIsrcLabels, isrc, label);
}
const zSplitRows = new Map<string, Row[]>();
for (const r of Z('split_rows')) push(zSplitRows, get(r, 'split_id'), r);
const zSplitsOfTrack = new Map<string, Row[]>(); // label|isrc → versions
const zSplitsOfRelease = new Map<string, Row[]>(); // release id → the versions that sit on the release, not on a track
const zReleasesOfTrack = new Map<string, Set<string>>(); // label|isrc → release ids
for (const rt of Z('release_tracks')) {
  const track = zTrackKey.get(get(rt, 'track_id'));
  if (track && track.isrc !== '') add(zReleasesOfTrack, `${track.label}|${track.isrc}`, get(rt, 'release_id'));
}
let zSplitsOnRelease = 0;
for (const s of Z('splits')) {
  const track = zTrackKey.get(get(s, 'track_id'));
  if (!track) {
    if (get(s, 'release_id') !== '') {
      zSplitsOnRelease++;
      push(zSplitsOfRelease, get(s, 'release_id'), s);
    }
    continue;
  }
  if (track.isrc !== '') push(zSplitsOfTrack, `${track.label}|${track.isrc}`, s);
}

// ERP: versions per ISRC
const eSplitRows = new Map<string, Row[]>();
for (const r of E('split_rows')) push(eSplitRows, get(r, 'split_id'), r);
const eSplitsOfIsrc = new Map<string, Row[]>();
for (const s of E('splits')) push(eSplitsOfIsrc, normIsrc(get(s, 'isrc')), s);

// what a participant holds, for telling homonyms and lost aliases apart: split rows and ledger sums
const eHolds = new Map<string, Set<string>>();
const zHolds = new Map<string, Set<string>>();
for (const [isrc, list] of eSplitsOfIsrc)
  for (const s of list)
    for (const r of eSplitRows.get(get(s, 'split_id')) ?? [])
      if (get(r, 'participant_id') !== '') add(eHolds, eCanon(get(r, 'participant_id')), `s|${isrc}|${day(startOf(get(s, 'effective_from')))}|${scaled(get(r, 'share_percent'), 6)}`);
for (const [key, list] of zSplitsOfTrack) {
  const isrc = key.slice(key.indexOf('|') + 1);
  for (const s of list)
    for (const r of zSplitRows.get(get(s, 'split_id')) ?? [])
      if (get(r, 'participant_id') !== '') add(zHolds, zCanon(get(r, 'participant_id')), `s|${isrc}|${day(startOf(get(s, 'effective_from')))}|${scaled(get(r, 'share_percent'), 6)}`);
}
const entryItem = (r: Row, label: string) => `e|${label}|${get(r, 'occurred_on')}|${get(r, 'direction')}|${get(r, 'category')}|${scaled(get(r, 'amount'), 2)}`;
for (const r of E('entries')) add(eHolds, eCanon(get(r, 'participant_id')), entryItem(r, get(r, 'label_id')));
for (const r of Z('entries')) add(zHolds, zCanon(get(r, 'participant_id')), entryItem(r, zl(get(r, 'label_id'))));
// the key of an owner: the hashes of its name. An owner of the ERP may have several (its aliases, two ways of lower
// case), a Performer of zero-erp has two (with and without the middle name); one in common is the same person
const eOwnerKeys = new Map<string, Set<string>>();
const eOwnersOfKey = new Map<string, Set<string>>();
for (const r of E('performers'))
  for (const h of get(r, 'name_hashes').split('|').filter(Boolean)) {
    add(eOwnerKeys, get(r, 'performer_id'), h);
    add(eOwnersOfKey, h, get(r, 'performer_id'));
  }
const zPerformerKeys = new Map<string, Set<string>>();
const zPerformersOfKey = new Map<string, Set<string>>();
for (const r of Z('performers'))
  for (const h of [get(r, 'name_hash'), get(r, 'name_hash_full')].filter(Boolean)) {
    add(zPerformerKeys, get(r, 'performer_id'), h);
    add(zPerformersOfKey, h, get(r, 'performer_id'));
  }
// the owner is held too: of two participants with one name the one whose performer bears the name of the nick's owner is the nick
if (!ownersOff) {
  for (const r of E('participants')) for (const h of eOwnerKeys.get(get(r, 'performer_ids')) ?? []) add(eHolds, eCanon(get(r, 'participant_id')), `o|${h}`);
  for (const r of Z('participants'))
    for (const performer of get(r, 'performer_ids').split('|').filter(Boolean))
      for (const h of zPerformerKeys.get(performer) ?? []) add(zHolds, zCanon(get(r, 'participant_id')), `o|${h}`);
}
const overlap = (n: string, p: string) => {
  const a = eHolds.get(n);
  const b = zHolds.get(p);
  if (!a || !b) return 0;
  let k = 0;
  for (const x of a.size <= b.size ? a : b) if ((a.size <= b.size ? b : a).has(x)) k++;
  return k;
};

// ───────────────────────────── pseudonyms: ERP nick ↔ zero participant ─────────────────────────────

/** A name of an ERP nick: any of its hashes may be the key zero-erp stores. */
interface Name { exact: string[]; loose: string[]; primary: boolean; homonym: boolean }
const eNames = new Map<string, Name[]>(); // canonical nick → its names (its own and those of nicks merged into it)
for (const a of E('aliases')) {
  const exact = [get(a, 'name_hash'), get(a, 'alt_name_hash')].filter(Boolean);
  const loose = [get(a, 'loose_hash'), get(a, 'alt_loose_hash')].filter(Boolean);
  push(eNames, eCanon(get(a, 'participant_id')), { exact: [...new Set(exact)], loose: [...new Set(loose)], primary: isTrue(get(a, 'is_primary')), homonym: isTrue(get(a, 'homonym')) });
}
const zExact = new Map<string, Set<string>>(); // hash → canonical zero participants
const zLoose = new Map<string, Set<string>>();
const zAliasHashes = new Map<string, Set<string>>(); // canonical zero participant → its alias hashes
const zAliasRows = new Map<string, Row[]>(); // canonical zero participant → its alias rows
const zAliasDated: Row[] = [];
for (const a of Z('aliases')) {
  const p = zCanon(get(a, 'participant_id'));
  push(zAliasRows, p, a);
  add(zExact, get(a, 'name_hash'), p);
  if (get(a, 'loose_hash') !== '') add(zLoose, get(a, 'loose_hash'), p);
  add(zAliasHashes, p, get(a, 'name_hash'));
  if (get(a, 'valid_from') !== '' || get(a, 'valid_to') !== '') zAliasDated.push(a);
}
const eNicks = [...new Set(E('participants').map((p) => eCanon(get(p, 'participant_id'))))].sort(byText);
const zParticipants = [...new Set(Z('participants').map((p) => zCanon(get(p, 'participant_id'))))].sort(byText);
const eHashes = new Map<string, Set<string>>();
for (const [n, names] of eNames) eHashes.set(n, new Set(names.flatMap((x) => x.exact)));

const nickOfZero = new Map<string, string>(); // canonical zero participant → canonical ERP nick
const zeroOfNick = new Map<string, string>();
const link = (n: string, p: string) => {
  nickOfZero.set(p, n);
  zeroOfNick.set(n, p);
};
const candidates = new Map<string, Set<string>>(); // nick → zero participants that hold one of its names
const claimants = new Map<string, Set<string>>(); // zero participant → nicks that name it
for (const n of eNicks)
  for (const h of eHashes.get(n) ?? [])
    for (const p of zExact.get(h) ?? []) {
      add(candidates, n, p);
      add(claimants, p, n);
    }
// one name, one participant on each side
for (const [n, set] of candidates) {
  const [p] = [...set];
  if (set.size === 1 && p !== undefined && claimants.get(p)?.size === 1) link(n, p);
}
// the rest (homonyms, merges that differ): the pair that shares the most of what it holds goes first
{
  const edges: { n: string; p: string; score: number }[] = [];
  for (const [n, set] of candidates) if (!zeroOfNick.has(n)) for (const p of set) edges.push({ n, p, score: overlap(n, p) });
  edges.sort((a, b) => b.score - a.score || byText(a.n, b.n) || byText(a.p, b.p));
  for (const e of edges) {
    if (zeroOfNick.has(e.n) || nickOfZero.has(e.p)) continue;
    const free = [...(candidates.get(e.n) ?? [])].filter((p) => !nickOfZero.has(p));
    const rivals = [...(claimants.get(e.p) ?? [])].filter((n) => !zeroOfNick.has(n));
    // without anything held in common the choice is made only when nothing else is left to choose from
    if (e.score === 0 && (free.length > 1 || rivals.length > 1)) continue;
    link(e.n, e.p);
    if ((candidates.get(e.n)?.size ?? 0) > 1 || (claimants.get(e.p)?.size ?? 0) > 1) diff('alias_homonym_resolved', 'aliases', { key: e.n }, 'participant', '', e.p);
  }
}
// a nick whose names are all held by participants given to other nicks; a participant named only by nicks given away
const unresolved = new Set<string>();
for (const [n, set] of candidates) {
  if (zeroOfNick.has(n)) continue;
  unresolved.add(n);
  const others = new Set<string>();
  for (const p of set) for (const other of claimants.get(p) ?? []) if (other !== n) others.add(other);
  const sameName = [...others].some((other) => intersects(eHashes.get(n), eHashes.get(other)));
  // different names of the ERP lead to one zero participant: zero-erp holds as one what the ERP keeps apart
  diff(others.size > 0 && !sameName ? 'merge_differs' : 'alias_ambiguous', 'aliases', { key: n }, 'candidates', '', [...set].sort(byText).join('|'));
}
for (const [p, set] of claimants) {
  if (nickOfZero.has(p)) continue;
  const givenTo = [...set].map((n) => zeroOfNick.get(n)).filter((x): x is string => x !== undefined);
  if (givenTo.length === 0) continue; // its nicks are unresolved themselves: already reported
  const sameName = givenTo.some((other) => intersects(zAliasHashes.get(p), zAliasHashes.get(other)));
  // the ERP merged the nicks, zero-erp keeps the participant apart
  diff(sameName ? 'alias_ambiguous' : 'merge_differs', 'aliases', { key: [...set].sort(byText).join('|') }, 'participant', '', p);
}
// no alias with the name: the loose key, then what the participant holds
for (const n of eNicks) {
  if (zeroOfNick.has(n) || candidates.has(n)) continue;
  const loose = new Set<string>();
  for (const name of eNames.get(n) ?? []) for (const h of name.loose) for (const p of zLoose.get(h) ?? []) if (!nickOfZero.has(p)) loose.add(p);
  const [p] = [...loose];
  // the spelling itself is reported below, name by name
  if (loose.size === 1 && p !== undefined) link(n, p);
}
/** Nicks linked by what the participant holds, not by a name: their missing alias is already reported. */
const structuralLinks = new Map<string, string>();
{
  const index = new Map<string, string[]>(); // a held item → unmatched zero participants
  for (const p of zParticipants) if (!nickOfZero.has(p)) for (const item of zHolds.get(p) ?? []) push(index, item, p);
  const best = (n: string): { p: string; shared: number } | null => {
    const hits = new Map<string, number>();
    for (const item of eHolds.get(n) ?? []) for (const p of index.get(item) ?? []) hits.set(p, (hits.get(p) ?? 0) + 1);
    const ranked = [...hits].sort(([, a], [, b]) => b - a);
    const [first, second] = ranked;
    if (!first || (second && second[1] === first[1])) return null;
    return { p: first[0], shared: first[1] };
  };
  const proposals = new Map<string, { n: string; shared: number }[]>();
  const structural = structuralLinks;
  for (const n of eNicks) {
    if (zeroOfNick.has(n) || unresolved.has(n)) continue;
    const hit = best(n);
    const size = eHolds.get(n)?.size ?? 0;
    if (hit && hit.shared * 2 >= size) push(proposals, hit.p, { n, shared: hit.shared });
  }
  for (const [p, list] of proposals) {
    const [only] = list;
    if (list.length === 1 && only) structural.set(only.n, p);
  }
  for (const n of eNicks) {
    if (zeroOfNick.has(n) || unresolved.has(n)) continue;
    const p = structural.get(n);
    if (p !== undefined) {
      // the participant is there, with the same rows; the alias that names it is gone or spelled otherwise
      link(n, p);
      diff('alias_missing', 'aliases', { key: n }, (zAliasHashes.get(p)?.size ?? 0) === 0 ? 'у участника нет алиасов' : 'у участника другие алиасы', '', p);
    } else diff('alias_missing', 'aliases', { key: n }, 'участник не найден');
  }
}
/** A zero participant as an ERP nick, or `?P:<id>` when no nick was found for it. */
// (the links are complete from here on)
const zp = (participantId: string): string => {
  if (participantId === '') return '';
  const p = zCanon(participantId);
  return nickOfZero.get(p) ?? `?P:${p}`;
};
// the aliases of a matched pair, name by name: every name of the nick should be an alias, spelled the same, with the
// same «primary» mark; an alias beyond the names of the nick is zero-erp's own
for (const [n, p] of zeroOfNick) {
  const names = eNames.get(n) ?? [];
  const rows = zAliasRows.get(p) ?? [];
  const byHash = new Map<string, Row[]>();
  for (const a of rows) push(byHash, get(a, 'name_hash'), a);
  /** Names of the nick no alias spells exactly. */
  const unspelled = names.filter((name) => !name.exact.some((h) => byHash.has(h)));
  for (const name of unspelled) {
    if (rows.some((a) => name.loose.includes(get(a, 'loose_hash')))) diff('alias_loose_match', 'aliases', { key: n }, 'имя записано иначе', '', p);
    else if (rows.length > 0 && !structuralLinks.has(n)) diff('alias_missing', 'aliases', { key: n }, 'одно из имён ника', '', p);
  }
  for (const [h, list] of byHash) {
    const [first] = list;
    const owners = names.filter((name) => name.exact.includes(h));
    if (owners.length === 0) {
      // the other spelling of a name reported just above is that name, not one more alias
      const respelled = first !== undefined && unspelled.some((name) => name.loose.includes(get(first, 'loose_hash')));
      if (!respelled) for (const a of list) diff('alias_extra', 'aliases', { key: n }, isTrue(get(a, 'is_primary')) ? 'основной алиас' : 'алиас', '', p);
      continue;
    }
    if (list.length > 1) diff('alias_extra', 'aliases', { key: n }, 'одно имя несколько раз', '1', String(list.length));
    const ePrimary = owners.some((name) => name.primary);
    const zPrimary = list.some((a) => isTrue(get(a, 'is_primary')));
    if (ePrimary !== zPrimary) diff('alias_is_primary_differs', 'aliases', { key: n }, 'is_primary', String(ePrimary), String(zPrimary));
  }
}
// a name, over all its holders: how many participants hold it and how many of them carry a homonym key. zero-erp finds a
// participant by (name, homonym key): one holder more than the ERP has nicks is a name that no longer leads to one participant
{
  const eHolders = new Map<string, Set<string>>();
  const eMarked = new Map<string, Set<string>>();
  for (const [n, names] of eNames)
    for (const name of names)
      for (const h of name.exact) {
        add(eHolders, h, n);
        if (name.homonym) add(eMarked, h, n);
      }
  const zMarked = new Map<string, Set<string>>();
  for (const a of Z('aliases')) if (isTrue(get(a, 'homonym'))) add(zMarked, get(a, 'name_hash'), zCanon(get(a, 'participant_id')));
  for (const [h, holders] of zExact) {
    const nicks = eHolders.get(h);
    if (!nicks) continue; // a name the ERP does not have: alias_extra or participant_extra
    const key = [...nicks].sort(byText).join('|');
    if (holders.size > nicks.size) diff('alias_ambiguous', 'aliases', { key }, 'участников с этим именем', String(nicks.size), String(holders.size));
    const e = eMarked.get(h)?.size ?? 0;
    const z = zMarked.get(h)?.size ?? 0;
    if (e !== z) diff('alias_homonym_differs', 'aliases', { key }, 'homonym', String(e), String(z));
  }
}

for (const a of zAliasDated) {
  const nick = nickOfZero.get(zCanon(get(a, 'participant_id')));
  if (nick !== undefined) diff('alias_validity_set', 'aliases', { key: nick }, 'valid_from>valid_to', '', `${get(a, 'valid_from')}>${get(a, 'valid_to')}`);
}

// participants: type, delegate, owner
/** Pseudonyms whose owner is another legal person, or none, in zero-erp: the numerator of the owner threshold. */
const ownerBadNicks = new Set<string>();
const ownerPairs = { checked: 0, same: 0, differ: 0, unmatched: 0 };
const eRow = new Map(E('participants').map((r) => [get(r, 'participant_id'), r]));
const zRow = new Map(Z('participants').map((r) => [get(r, 'participant_id'), r]));
const zReferenced = new Set<string>();
for (const r of Z('split_rows')) if (get(r, 'participant_id') !== '') zReferenced.add(zCanon(get(r, 'participant_id')));
for (const r of Z('entries')) zReferenced.add(zCanon(get(r, 'participant_id')));
for (const r of Z('contracts')) zReferenced.add(zCanon(get(r, 'participant_id')));
for (const p of zParticipants) {
  if ((zAliasHashes.get(p)?.size ?? 0) === 0 && zReferenced.has(p)) diff('participant_without_alias', 'participants', { key: nickOfZero.get(p) ?? '' }, 'participant', '', p);
  if (!nickOfZero.has(p)) diff('participant_extra', 'participants', { key: '' }, 'participant', '', p);
}
{
  const merged = (rows: Row[]) => rows.filter((r) => get(r, 'merged_into_id') !== '').length;
  if (merged(E('participants')) !== merged(Z('participants')))
    diff('merged_count_differs', 'participants', {}, 'merged', String(merged(E('participants'))), String(merged(Z('participants'))));
  // who is merged into whom: a merged row has no name of its own, so the survivors are compared by how many rows point
  // at them (through the chain, and directly)
  const mergedInto = (rows: Row[], canonOf: (id: string) => string) => {
    const total = new Map<string, number>();
    const direct = new Map<string, number>();
    for (const r of rows) {
      if (get(r, 'merged_into_id') === '') continue;
      const survivor = canonOf(get(r, 'participant_id'));
      total.set(survivor, (total.get(survivor) ?? 0) + 1);
      direct.set(get(r, 'merged_into_id'), (direct.get(get(r, 'merged_into_id')) ?? 0) + 1);
    }
    return { total, direct };
  };
  const eMerged = mergedInto(E('participants'), eCanon);
  const zMerged = mergedInto(Z('participants'), zCanon);
  for (const [n, p] of zeroOfNick) {
    const [et, zt] = [eMerged.total.get(n) ?? 0, zMerged.total.get(p) ?? 0];
    const [ed, zd] = [eMerged.direct.get(n) ?? 0, zMerged.direct.get(p) ?? 0];
    if (et !== zt) diff('merge_target_differs', 'participants', { key: n }, 'слито в ник', String(et), String(zt));
    else if (ed !== zd) diff('merge_target_differs', 'participants', { key: n }, 'слито в ник напрямую', String(ed), String(zd));
  }
  // a merged row of zero-erp that still holds something: the kit reads it as its survivor, zero-erp may not
  const zMergedIds = new Set(Z('participants').filter((r) => get(r, 'merged_into_id') !== '').map((r) => get(r, 'participant_id')));
  const inUse = new Map<string, Map<string, number>>();
  const use = (id: string, what: string, count = 1) => {
    if (!zMergedIds.has(id)) return;
    const m = inUse.get(id) ?? new Map<string, number>();
    m.set(what, (m.get(what) ?? 0) + count);
    inUse.set(id, m);
  };
  for (const r of Z('aliases')) use(get(r, 'participant_id'), 'aliases');
  for (const r of Z('split_rows')) use(get(r, 'participant_id'), 'split_rows');
  for (const r of Z('entries')) use(get(r, 'participant_id'), 'entries', Number(get(r, 'n')));
  for (const r of Z('contracts')) use(get(r, 'participant_id'), 'contracts');
  for (const r of Z('payment_methods')) use(get(r, 'participant_id'), 'payment_methods');
  for (const r of Z('participants')) {
    if (get(r, 'performer_ids') !== '') use(get(r, 'participant_id'), 'performers');
    use(get(r, 'payment_delegate_id'), 'delegate_of');
  }
  for (const [id, m] of inUse)
    diff('merged_participant_in_use', 'participants', { key: nickOfZero.get(zCanon(id)) ?? '' }, [...m].sort(([a], [b]) => byText(a, b)).map(([k, v]) => `${k}=${v}`).join(','), '', id);
  if (ownersOff) diff('owners_not_exported', 'performers', {});
  const ownersOfPerformer = new Map<string, Set<string>>();
  const performersOfOwner = new Map<string, Set<string>>();
  const nicksOfPerformer = new Map<string, Set<string>>();
  const nicksOfOwner = new Map<string, Set<string>>();
  for (const [n, p] of zeroOfNick) {
    const e = eRow.get(n);
    const z = zRow.get(p);
    if (!e || !z) continue;
    fields('participant', { key: n }, e, z, { type: 'participant_type_differs' });
    if (get(z, 'payment_delegate_id') !== '') diff('payment_delegate_set', 'participants', { key: n }, 'payment_delegate_id', '', get(z, 'payment_delegate_id'));
    const owner = get(e, 'performer_ids');
    const performers = get(z, 'performer_ids').split('|').filter(Boolean);
    // the owner is the one primary Performer (I-026); a link that is not primary is not read by the core
    const primaries = get(z, 'primary_performer_ids').split('|').filter(Boolean);
    const primary = primaries.length === 1 ? primaries[0] : undefined;
    if (performers.length > 1) diff('participant_several_performers', 'participants', { key: n }, 'performers', '', String(performers.length));
    if (performers.length === 0) {
      if (owner !== '') {
        diff('owner_link_missing', 'participants', { key: n }, 'owner', owner, '');
        ownerBadNicks.add(n);
      }
    } else if (primaries.length !== 1) {
      diff(primaries.length === 0 ? 'owner_link_not_primary' : 'owner_primary_ambiguous', 'participants', { key: n }, 'primary', owner === '' ? '0' : '1', String(primaries.length));
      if (owner !== '') ownerBadNicks.add(n);
    }
    if (owner === '' && primary !== undefined) diff('owner_link_extra', 'participants', { key: n }, 'owner', '', primary);
    if (owner !== '' && primary !== undefined) {
      add(ownersOfPerformer, primary, owner);
      add(performersOfOwner, owner, primary);
      add(nicksOfPerformer, primary, n);
      add(nicksOfOwner, owner, n);
      if (ownersOff) continue;
      // whose the pseudonym is: the owner of the ERP and the primary Performer of zero-erp, by the key of the name
      ownerPairs.checked++;
      const ek = eOwnerKeys.get(owner);
      const zk = zPerformerKeys.get(primary);
      if (intersects(ek, zk)) {
        ownerPairs.same++;
        continue;
      }
      const secondary = performers.find((x) => x !== primary && intersects(ek, zPerformerKeys.get(x)));
      const otherOwners = new Set<string>();
      for (const h of zk ?? []) for (const o of eOwnersOfKey.get(h) ?? []) if (o !== owner) otherOwners.add(o);
      const otherPerformers = new Set<string>();
      for (const h of ek ?? []) for (const x of zPerformersOfKey.get(h) ?? []) if (x !== primary) otherPerformers.add(x);
      if (secondary !== undefined) diff('owner_differs', 'participants', { key: n }, 'владелец ERP — не основной исполнитель участника', owner, primary);
      else if (otherOwners.size > 0) diff('owner_differs', 'participants', { key: n }, 'исполнитель носит имя другого владельца ERP', owner, [...otherOwners].sort(byText).join('|'));
      else if (otherPerformers.size > 0) diff('owner_differs', 'participants', { key: n }, 'имя владельца ERP носит другой исполнитель zero-erp', owner, primary);
      else {
        ownerPairs.unmatched++;
        diff('owner_name_unmatched', 'participants', { key: n }, !ek ? 'у владельца ERP нет ключа имени' : !zk ? 'у исполнителя zero-erp нет ключа имени' : 'имена не совпали', owner, primary);
        continue;
      }
      ownerPairs.differ++;
      ownerBadNicks.add(n);
    }
  }
  for (const [performer, set] of ownersOfPerformer)
    if (set.size > 1) {
      diff('owner_grouping_differs', 'participants', { key: [...set].sort(byText).join('|') }, 'один исполнитель zero-erp, несколько владельцев ERP', String(set.size), performer);
      for (const n of nicksOfPerformer.get(performer) ?? []) ownerBadNicks.add(n);
    }
  for (const [owner, set] of performersOfOwner)
    if (set.size > 1) {
      diff('owner_grouping_differs', 'participants', { key: owner }, 'один владелец ERP, несколько исполнителей zero-erp', '1', String(set.size));
      for (const n of nicksOfOwner.get(owner) ?? []) ownerBadNicks.add(n);
    }
}

// ───────────────────────────── tracks ─────────────────────────────

const weights = new Map<string, bigint>(); // label|isrc → pico of net revenue
for (const w of E('weights')) weights.set(`${get(w, 'label_id')}|${normIsrc(get(w, 'isrc'))}`, scaled(get(w, 'net'), 12));
/** The tracks the ERP expects in zero-erp: label|isrc → the ERP row. An ISRC of no file is expected under any label. */
const expected = new Map<string, Row>();
const missingTracks: { label: string; isrc: string }[] = [];
for (const t of E('tracks')) {
  const isrc = normIsrc(get(t, 'isrc'));
  const label = get(t, 'label_id');
  if (label !== '') {
    expected.set(`${label}|${isrc}`, t);
    continue;
  }
  const found = [...(zIsrcLabels.get(isrc) ?? [])].filter((l) => !l.startsWith('?L:'));
  if (found.length === 0) expected.set(`|${isrc}`, t);
  for (const l of found) expected.set(`${l}|${isrc}`, t);
}
for (const [key, t] of expected) {
  const label = key.slice(0, key.indexOf('|'));
  const isrc = key.slice(key.indexOf('|') + 1);
  const found = zTracks.get(key);
  if (!found) {
    missingTracks.push({ label, isrc });
    continue;
  }
  if (found.length > 1) diff('track_duplicate', 'tracks', { label, isrc }, 'tracks', '1', String(found.length));
  for (const z of found) fields('track', { label, isrc }, t, z, { split_expectation: 'track_split_expectation_differs', recoupable: null });
  // who set the expectation: the ERP has no such fact unless it names a source
  if (get(t, 'split_expectation_source') !== '') for (const z of found) fields('track', { label, isrc }, t, z, { split_expectation_source: null });
  for (const z of found) fields('track', { label, isrc }, t, z, { isrc_canonical: 'track_isrc_format_differs' }, ['isrc_canonical']);
}
const extraTracks = [...zTracks.keys()].filter((k) => !expected.has(k));

// ───────────────────────────── split versions ─────────────────────────────

interface RowView { percent: bigint; role: string; payee: string; count: number; rawPercent: string }
interface Version { row: Row; /** the start, «since ever» as one day (`startOf`) */ from: string; /** the start as exported */ rawFrom: string; to: string; rows: Map<string, RowView>; signature: string; inForce: boolean }
const LABEL_ROW = 'LABEL';
function view(split: Row, rows: Row[], participant: (id: string) => string, inForce: boolean): Version {
  const out = new Map<string, RowView>();
  for (const r of rows) {
    const key = isTrue(get(r, 'is_label_share')) ? LABEL_ROW : get(r, 'participant_id') === '' ? '?null' : participant(get(r, 'participant_id'));
    const percent = scaled(get(r, 'share_percent'), 6);
    const known = out.get(key);
    if (known) {
      known.percent += percent;
      known.count++;
    } else out.set(key, { percent, role: get(r, 'role'), payee: get(r, 'payee_participant_id'), count: 1, rawPercent: get(r, 'share_percent') });
  }
  const signature = [...out].map(([k, v]) => `${k}:${v.percent}`).sort(byText).join(',');
  return { row: split, from: startOf(get(split, 'effective_from')), rawFrom: get(split, 'effective_from'), to: get(split, 'effective_to'), rows: out, signature, inForce };
}
const IN_FORCE = new Set(['current', 'superseded']);
/** A version whose end is not after its start covers no day (a version replaced at once): it is not history on either side. */
const emptyPeriod = (s: Row) => get(s, 'effective_to') !== '' && get(s, 'effective_to') <= get(s, 'effective_from');
const eVersionsCache = new Map<string, Version[]>();
function eVersions(isrc: string): Version[] {
  let list = eVersionsCache.get(isrc);
  if (!list) {
    list = (eSplitsOfIsrc.get(isrc) ?? []).filter((s) => !emptyPeriod(s)).map((s) => view(s, eSplitRows.get(get(s, 'split_id')) ?? [], eCanon, true)).sort((a, b) => byText(a.from, b.from));
    eVersionsCache.set(isrc, list);
  }
  return list;
}
const zVersions = (key: string): Version[] =>
  (zSplitsOfTrack.get(key) ?? [])
    .map((s) => view(s, zSplitRows.get(get(s, 'split_id')) ?? [], zp, IN_FORCE.has(get(s, 'status')) && !emptyPeriod(s)))
    .sort((a, b) => byText(a.from, b.from) || byText(get(a.row, 'split_id'), get(b.row, 'split_id')));
const historySignature = (list: Version[]) => list.filter((v) => v.inForce).map((v) => `${day(v.from)}>${day(v.to)}[${v.signature}]`).join(';');

// a missing track and an unknown track of the same label with the same split history: the same recording, another ISRC
{
  const bySignature = new Map<string, string[]>();
  for (const key of extraTracks) {
    const sig = historySignature(zVersions(key));
    if (sig !== '') push(bySignature, sig, key);
  }
  const wanted = new Map<string, { label: string; isrc: string }[]>();
  for (const m of missingTracks) {
    const sig = historySignature(eVersions(m.isrc));
    if (sig !== '') push(wanted, sig, m);
  }
  const renamed = new Set<string>();
  for (const [sig, list] of wanted) {
    const [m] = list;
    if (list.length !== 1 || !m) continue;
    // the same label; an ISRC of no file has no label in the ERP and may be found under any
    const found = (bySignature.get(sig) ?? []).filter((z) => m.label === '' || z.startsWith(`${m.label}|`));
    const [z] = found;
    if (found.length === 1 && z) {
      diff('track_isrc_differs', 'tracks', { label: z.slice(0, z.indexOf('|')), isrc: m.isrc }, 'isrc', m.isrc, z.slice(z.indexOf('|') + 1));
      renamed.add(`${m.label}|${m.isrc}`);
      renamed.add(z);
    }
  }
  for (const m of missingTracks) {
    if (renamed.has(`${m.label}|${m.isrc}`)) continue;
    const elsewhere = [...(zIsrcLabels.get(m.isrc) ?? [])];
    if (m.label !== '' && elsewhere.length > 0) diff('track_label_differs', 'tracks', { label: m.label, isrc: m.isrc }, 'label', m.label, elsewhere.sort(byText).join('|'));
    else diff('track_missing', 'tracks', { label: m.label, isrc: m.isrc });
  }
  let splitsOnExtra = 0;
  for (const key of extraTracks) {
    if (renamed.has(key)) continue;
    diff('track_extra', 'tracks', { label: key.slice(0, key.indexOf('|')), isrc: key.slice(key.indexOf('|') + 1) });
    splitsOnExtra += (zSplitsOfTrack.get(key) ?? []).length;
  }
  if (splitsOnExtra > 0) diff('split_on_extra_track', 'splits', {}, 'versions', '', String(splitsOnExtra));
  if (zTracksWithoutIsrc > 0) diff('track_without_isrc', 'tracks', {}, 'tracks', '', String(zTracksWithoutIsrc));
  if (zTracksIsrcText > 0) diff('track_isrc_not_code', 'tracks', {}, 'tracks', '', String(zTracksIsrcText));
  if (zSplitsOnRelease > 0) diff('split_on_release', 'splits', {}, 'versions', '', String(zSplitsOnRelease));
}

function compareRows(where: Where, e: Version, z: Version): void {
  const people = (v: Version) => [...v.rows.keys()].filter((k) => k !== LABEL_ROW).length;
  if (people(e) !== people(z)) diff('participant_count_differs', 'split_rows', where, 'participants', String(people(e)), String(people(z)));
  const precise = [...e.rows.values()].some((r) => decimals(r.rawPercent) > 2);
  let sum = 0n;
  for (const [key, zr] of z.rows) {
    sum += zr.percent;
    if (zr.count > 1) diff('row_duplicate', 'split_rows', where, key, '1', String(zr.count));
    // the payee of zero-erp is another row of the version (split_participants.id): the ERP has no such thing
    if (zr.payee !== '') diff('payee_override_set', 'split_rows', where, key, '', 'строка-получатель задана');
    if (!e.rows.has(key)) diff(key === LABEL_ROW ? 'label_share_differs' : 'row_extra', 'split_rows', where, key, '', zr.rawPercent);
  }
  if (z.rows.size > 0 && sum !== 100_000_000n) diff('split_sum_not_100', 'split_rows', where, 'sum', '100', String(sum));
  for (const [key, er] of e.rows) {
    const zr = z.rows.get(key);
    if (!zr) {
      diff(key === LABEL_ROW ? 'label_share_differs' : 'row_missing', 'split_rows', where, key, er.rawPercent, '');
      continue;
    }
    if (er.percent !== zr.percent) {
      // the ERP keeps six decimals, Decimal(5,2) of zero-erp two: a rounded value is the schema, not a disagreement
      const rounded = decimals(zr.rawPercent) <= 2 && (key === LABEL_ROW ? precise && abs(er.percent - zr.percent) <= 5_000n * BigInt(Math.max(1, people(e))) : decimals(er.rawPercent) > 2 && abs(er.percent - zr.percent) <= 5_000n);
      diff(rounded ? 'percent_precision' : key === LABEL_ROW ? 'label_share_differs' : 'percent_differs', 'split_rows', where, key, er.rawPercent, zr.rawPercent);
    }
    if (er.role !== zr.role) diff((er.role === 'mc') !== (zr.role === 'mc') ? 'role_mc_differs' : 'role_differs', 'split_rows', where, key, er.role, zr.role);
  }
}

const eContractRows = new Map<string, Row[]>(); // ERP contract id → its rows (one per pseudonym)
for (const c of E('contracts')) push(eContractRows, get(c, 'contract_id'), c);
const zContractById = new Map(Z('contracts').map((c) => [get(c, 'contract_id'), c]));

function compareVersion(where: { label: string; isrc: string }, e: Version, z: Version): void {
  const at = { ...where, key: day(e.from), ref: get(e.row, 'split_id') };
  if (day(e.from) !== day(z.from)) diff(month(e.from) === month(z.from) ? 'split_date_within_month' : 'split_date_differs', 'splits', at, 'effective_from', day(e.rawFrom), day(z.rawFrom));
  else if (day(e.rawFrom) !== day(z.rawFrom)) diff('split_open_start_differs', 'splits', at, 'effective_from', day(e.rawFrom), day(z.rawFrom));
  if (day(e.to) !== day(z.to)) diff(e.to !== '' && z.to !== '' && month(e.to) === month(z.to) ? 'split_end_date_within_month' : 'split_end_date_differs', 'splits', at, 'effective_to', day(e.to), day(z.to));
  if (!z.rawFrom.endsWith('T00:00:00')) diff('split_time_not_midnight', 'splits', at, 'effective_from', '', z.rawFrom);
  fields('split', at, e.row, z.row, { status: 'split_status_differs', authority: 'split_authority_differs', origin: 'split_origin_differs', version: 'split_version_number_differs' });
  fields('split', at, e.row, z.row, { accepted: 'split_accepted_differs' }, ['accepted']);
  // the document of the version. The schema as is can hold one link: to a contract of a participant under the label
  // of the track. A document of the ERP that is such a contract must be linked; any other document has no place.
  const eDocument = isTrue(get(e.row, 'has_document'));
  const eContracts = get(e.row, 'source_contract_id').split('|').filter(Boolean).flatMap((id) => eContractRows.get(id) ?? [])
    .filter((c) => get(c, 'participant_id') !== '' && (get(c, 'label_id') === '' || get(c, 'label_id') === where.label));
  const zLink = get(z.row, 'source_contract_id');
  if (zLink === '') {
    if (eContracts.length > 0) diff('split_contract_link_missing', 'splits', at, 'source_contract');
    else if (eDocument) diff('split_document_missing', 'splits', at, 'document');
  } else {
    const zc = zContractById.get(zLink);
    const same = (c: Row) => zc !== undefined && eCanon(get(c, 'participant_id')) === zp(get(zc, 'participant_id')) && (contractFieldAbsent('kind') || get(c, 'kind') === get(zc, 'kind')) && get(c, 'signed_on') === get(zc, 'signed_on');
    if (!eDocument) diff('split_document_extra', 'splits', at, 'document');
    else if (eContracts.length === 0) diff('split_contract_differs', 'splits', at, 'документ версии ERP — не договор ника под этим лейблом');
    else if (!eContracts.some(same)) diff('split_contract_differs', 'splits', at, 'другой договор: ник, вид или дата подписания');
  }
  compareRows(at, e, z);
}

/** Aligns the history of the ERP with the versions of one zero-erp track and compares the pairs. */
function compareHistory(where: { label: string; isrc: string }, eList: Version[], zList: Version[]): void {
  const eLeft = new Set(eList);
  const zLeft = new Set(zList);
  const pairs: [Version, Version][] = [];
  const pair = (e: Version, z: Version) => {
    pairs.push([e, z]);
    eLeft.delete(e);
    zLeft.delete(z);
  };
  const nearest = (e: Version, pool: Version[]) => [...pool].sort((a, b) => Math.abs(Date.parse(day(a.from)) - Date.parse(day(e.from))) - Math.abs(Date.parse(day(b.from)) - Date.parse(day(e.from))))[0];
  // 1. the same day, versions in force: the same rows first, then the same end, then in order
  const days = new Map<string, { e: Version[]; z: Version[] }>();
  for (const e of eList) (days.get(day(e.from)) ?? days.set(day(e.from), { e: [], z: [] }).get(day(e.from)))?.e.push(e);
  for (const z of zList) if (z.inForce) days.get(day(z.from))?.z.push(z);
  for (const [, d] of days) {
    for (const same of [(e: Version, z: Version) => e.signature === z.signature && day(e.to) === day(z.to), (e: Version, z: Version) => e.signature === z.signature, (e: Version, z: Version) => day(e.to) === day(z.to), () => true])
      for (const e of d.e) {
        if (!eLeft.has(e)) continue;
        const z = d.z.find((x) => zLeft.has(x) && same(e, x));
        if (z) pair(e, z);
      }
    for (const z of d.z) {
      if (!zLeft.has(z)) continue;
      diff('split_version_duplicate', 'splits', { ...where, key: day(z.from) }, 'effective_from', day(z.from), day(z.from));
      zLeft.delete(z);
    }
  }
  // 2. the same rows on another day; 3. the same month; 4. as many left on both sides: in the order of dates
  for (const e of [...eLeft]) {
    const z = nearest(e, [...zLeft].filter((x) => x.inForce && x.signature === e.signature));
    if (z) pair(e, z);
  }
  for (const e of [...eLeft]) {
    const z = [...zLeft].find((x) => x.inForce && month(x.from) === month(e.from));
    if (z) pair(e, z);
  }
  const zForce = [...zLeft].filter((x) => x.inForce);
  if (eLeft.size > 0 && eLeft.size === zForce.length) {
    const es = [...eLeft].sort((a, b) => byText(a.from, b.from));
    for (const [i, e] of es.entries()) pair(e, zForce[i] as Version);
  }
  // 5. a version that is not in force on the same day: the pair exists, its status differs
  for (const e of [...eLeft]) {
    const z = [...zLeft].find((x) => !x.inForce && day(x.from) === day(e.from));
    if (z) pair(e, z);
  }
  for (const [e, z] of pairs) compareVersion(where, e, z);
  // zero-erp reads the money timeline from track-level versions only (`release_id IS NULL`); a version that sits on the
  // release of the track with the same rows is the version of the ERP moved there
  const onRelease = [...(zReleasesOfTrack.get(`${where.label}|${where.isrc}`) ?? [])]
    .flatMap((release) => zSplitsOfRelease.get(release) ?? [])
    .map((s) => view(s, zSplitRows.get(get(s, 'split_id')) ?? [], zp, IN_FORCE.has(get(s, 'status'))))
    .filter((v) => v.inForce);
  for (const e of eLeft) {
    const moved = onRelease.find((z) => z.signature === e.signature && day(z.from) === day(e.from)) ?? onRelease.find((z) => z.signature === e.signature);
    if (moved) diff('split_moved_to_release', 'splits', { ...where, key: day(e.from), ref: get(e.row, 'split_id') }, 'effective_from', day(e.from), day(moved.from));
    else diff('split_version_missing', 'splits', { ...where, key: day(e.from) }, 'effective_from', day(e.from), '');
  }
  for (const z of zLeft)
    if (z.inForce) diff('split_version_extra', 'splits', { ...where, key: day(z.from) }, 'effective_from', '', day(z.from));
    else if (IN_FORCE.has(get(z.row, 'status'))) diff('split_empty_period', 'splits', { ...where, key: day(z.rawFrom) }, 'effective_to', '', day(z.to));
    else diff('split_not_in_force', 'splits', { ...where, key: day(z.from) }, 'status', '', get(z.row, 'status'));
}

for (const key of expected.keys()) {
  if (!zTracks.has(key)) continue;
  const label = key.slice(0, key.indexOf('|'));
  const isrc = key.slice(key.indexOf('|') + 1);
  const eList = eVersions(isrc);
  const zList = zVersions(key);
  if (eList.length > 0 || zList.length > 0) compareHistory({ label, isrc }, eList, zList);
}

// ───────────────────────────── releases and pairs ─────────────────────────────

{
  const zReleases = new Map<string, Row[]>();
  const zReleaseKey = new Map<string, { label: string; upc: string }>();
  let zReleasesUpcText = 0;
  for (const r of Z('releases')) {
    // `<text>`: the column held something that is not a UPC; the text itself did not leave the database
    if (get(r, 'upc') === '<text>') zReleasesUpcText++;
    const k = { label: zl(get(r, 'label_id')), upc: normUpc(get(r, 'upc')) };
    zReleaseKey.set(get(r, 'release_id'), k);
    if (k.upc !== '') push(zReleases, `${k.label}|${k.upc}`, r);
  }
  const zPairs = new Set<string>();
  for (const rt of Z('release_tracks')) {
    const r = zReleaseKey.get(get(rt, 'release_id'));
    const t = zTrackKey.get(get(rt, 'track_id'));
    if (r && t && r.upc !== '' && t.isrc !== '') zPairs.add(`${r.label}|${r.upc}|${t.isrc}`);
  }
  const wantedReleases = new Map<string, Row | null>(); // label|upc → the registry row, or null for a release known only by a pair
  for (const r of E('releases')) wantedReleases.set(`${get(r, 'label_id')}|${normUpc(get(r, 'upc'))}`, r);
  const wantedPairs = new Set<string>();
  for (const p of E('release_tracks')) {
    const isrc = normIsrc(get(p, 'isrc'));
    const upc = normUpc(get(p, 'upc'));
    const labels = get(p, 'label_id') !== '' ? [get(p, 'label_id')] : [...(zIsrcLabels.get(isrc) ?? [])].filter((l) => !l.startsWith('?L:'));
    for (const label of labels.length > 0 ? labels : ['']) {
      wantedPairs.add(`${label}|${upc}|${isrc}`);
      if (label !== '' && !wantedReleases.has(`${label}|${upc}`)) wantedReleases.set(`${label}|${upc}`, null);
    }
  }
  let onlyByPair = 0;
  let typeNotKnown = 0;
  for (const [key, e] of wantedReleases) {
    const label = key.slice(0, key.indexOf('|'));
    const found = zReleases.get(key);
    if (!found) {
      diff('release_missing', 'releases', { label, key });
      continue;
    }
    if (!e) onlyByPair++;
    if (found.length > 1) diff('release_duplicate', 'releases', { label, key }, 'releases', '1', String(found.length));
    // a release of the registry: one of the rows with this UPC has to agree with it
    if (e && !found.some((z) => get(z, 'release_date') === get(e, 'release_date'))) diff('release_date_differs', 'releases', { label, key }, 'release_date', get(e, 'release_date'), found.map((z) => get(z, 'release_date')).join('|'));
    // the ERP writes `unknown` where it holds no type: nothing to compare with
    if (e && get(e, 'product_type') === 'unknown') typeNotKnown++;
    if (e) for (const f of ['product_type', 'recoupable']) if (!(f === 'product_type' && get(e, f) === 'unknown') && !found.some((z) => get(z, f) === get(e, f))) diff(`release_${f}_differs`, 'releases', { label, key }, f, get(e, f), found.map((z) => get(z, f)).join('|'));
  }
  // the ERP holds no type, date or mark for a release it knows only through a pair: nothing to compare them with
  if (onlyByPair > 0) diff('release_not_in_registry', 'releases', {}, 'releases', '', String(onlyByPair));
  if (typeNotKnown > 0) diff('release_type_not_known', 'releases', {}, 'releases', String(typeNotKnown), '');
  if (zReleasesUpcText > 0) diff('release_upc_not_code', 'releases', {}, 'releases', '', String(zReleasesUpcText));
  for (const key of zReleases.keys()) if (!wantedReleases.has(key)) diff('release_extra', 'releases', { label: key.slice(0, key.indexOf('|')), key });
  for (const key of wantedPairs) {
    const [label = '', , isrc = ''] = key.split('|');
    if (label === '' || !zTracks.has(`${label}|${isrc}`)) continue; // the track itself is missing: reported once, as a track
    if (!zPairs.has(key)) diff('pair_missing', 'release_tracks', { label, isrc, key });
  }
  for (const key of zPairs) {
    const [label = '', , isrc = ''] = key.split('|');
    if (!wantedPairs.has(key) && expected.has(`${label}|${isrc}`)) diff('pair_extra', 'release_tracks', { label, isrc, key });
  }
}

// ───────────────────────────── contracts ─────────────────────────────

{
  const eGroups = new Map<string, Row[]>();
  const withoutNick = new Set<string>();
  for (const c of E('contracts')) {
    if (get(c, 'participant_id') === '') {
      withoutNick.add(get(c, 'contract_id'));
      continue;
    }
    for (const label of erpLabelsOf(get(c, 'label_id'))) push(eGroups, `${eCanon(get(c, 'participant_id'))}|${label}`, c);
  }
  for (const id of withoutNick) diff('contract_without_participant', 'contracts', { key: id });
  const zGroups = new Map<string, Row[]>();
  for (const c of Z('contracts')) push(zGroups, `${zp(get(c, 'participant_id'))}|${zl(get(c, 'label_id'))}`, c);
  // a field whose column the zero-erp schema does not have is not compared (`schema_column_absent`)
  const present = <T>(names: Record<string, T>): Record<string, T> => Object.fromEntries(Object.entries(names).filter(([f]) => !contractFieldAbsent(f)));
  const COMPARED = present<string | null>({ pandadoc_status: 'contract_status_differs', contract_status: 'contract_status_differs', signed_on: 'contract_date_differs', kind: 'contract_kind_differs', expires_on: null, contract_date: null });
  const FLAGS = ['cancelled', 'archived', 'has_parent', 'supersedes'].filter((f) => !contractFieldAbsent(f));
  const sameKind = (e: Row, z: Row) => contractFieldAbsent('kind') || get(e, 'kind') === get(z, 'kind');
  for (const key of new Set([...eGroups.keys(), ...zGroups.keys()])) {
    const where = { label: key.slice(key.indexOf('|') + 1), key };
    const eLeft = [...(eGroups.get(key) ?? [])];
    const zLeft = [...(zGroups.get(key) ?? [])];
    const pairs: [Row, Row][] = [];
    const take = (same: (e: Row, z: Row) => boolean) => {
      for (const e of [...eLeft]) {
        const i = zLeft.findIndex((z) => same(e, z));
        if (i < 0) continue;
        pairs.push([e, zLeft[i] as Row]);
        zLeft.splice(i, 1);
        eLeft.splice(eLeft.indexOf(e), 1);
      }
    };
    take((e, z) => sameKind(e, z) && get(e, 'signed_on') === get(z, 'signed_on') && get(e, 'contract_status') === get(z, 'contract_status'));
    take((e, z) => sameKind(e, z) && get(e, 'signed_on') === get(z, 'signed_on'));
    take((e, z) => sameKind(e, z));
    take(() => true);
    for (const [e, z] of pairs) {
      fields('contract', where, e, z, COMPARED);
      fields('contract', where, e, z, Object.fromEntries(FLAGS.map((f) => [f, null])), FLAGS);
      if (!contractFieldAbsent('has_contract_type')) fields('contract', where, e, z, { has_contract_type: 'contract_type_set' }, ['has_contract_type']);
    }
    for (const e of eLeft) diff('contract_missing', 'contracts', where, 'kind', get(e, 'kind'), '');
    for (const z of zLeft) diff('contract_extra', 'contracts', where, 'kind', '', get(z, 'kind'));
  }
}

// ───────────────────────────── the ledger ─────────────────────────────

const ENTRY_FIELDS = ['direction', 'category', 'source_type', 'recoupable', 'counted', 'occurred_on', 'period_month', 'currency'] as const;
const ENTRY_CLASS: Record<string, string> = {
  direction: 'entry_class_differs', category: 'entry_class_differs', source_type: 'entry_class_differs', recoupable: 'entry_recoupable_differs',
  counted: 'entry_counted_differs', occurred_on: 'entry_date_differs', period_month: 'entry_period_differs', currency: 'entry_currency_differs',
  participant: 'entry_participant_differs', label: 'entry_label_differs',
};
interface Group { participant: string; label: string; values: string[]; n: number; cents: bigint }
const ledgerTotals = { erp: new Map<string, { n: number; cents: bigint }>(), zero: new Map<string, { n: number; cents: bigint }>() };
if (entriesOff) diff('entries_not_exported', 'entries', {});
else {
  const collect = (rows: Row[], participant: (id: string) => string, label: (id: string) => string, totals: Map<string, { n: number; cents: bigint }>) => {
    const out = new Map<string, Group>();
    for (const r of rows) {
      const values = ENTRY_FIELDS.map((f) => (f === 'recoupable' || f === 'counted' ? bool(get(r, f)) : get(r, f)));
      const g: Group = { participant: participant(get(r, 'participant_id')), label: label(get(r, 'label_id')), values, n: Number(get(r, 'n')), cents: scaled(get(r, 'amount'), 2) };
      const key = [g.participant, g.label, ...values].join('|');
      const known = out.get(key);
      if (known) {
        known.n += g.n;
        known.cents += g.cents;
      } else out.set(key, g);
      const t = totals.get(`${values[0]}/${values[1]}`) ?? { n: 0, cents: 0n };
      t.n += g.n;
      t.cents += g.cents;
      totals.set(`${values[0]}/${values[1]}`, t);
    }
    return out;
  };
  const eGroups = collect(E('entries'), eCanon, (l) => l, ledgerTotals.erp);
  const zGroups = collect(Z('entries'), zp, zl, ledgerTotals.zero);
  const eLeft: Group[] = [];
  const zLeft = new Set<Group>();
  for (const [key, e] of eGroups) {
    const z = zGroups.get(key);
    if (!z) {
      eLeft.push(e);
      continue;
    }
    const where = { label: e.label, key };
    if (e.n !== z.n) diff('entry_count_differs', 'entries', where, 'n', String(e.n), String(z.n));
    else if (e.cents !== z.cents) diff('entry_amount_differs', 'entries', where, 'amount', String(e.cents), String(z.cents));
  }
  for (const [key, z] of zGroups) if (!eGroups.has(key)) zLeft.add(z);
  // a group that left its key: the same count and sum under a key that differs in as few fields as possible
  const all = (g: Group) => [g.participant, g.label, ...g.values];
  const NAMES = ['participant', 'label', ...ENTRY_FIELDS];
  const bySum = new Map<string, Group[]>();
  for (const z of zLeft) push(bySum, `${z.n}|${z.cents}`, z);
  const stillMissing: Group[] = [];
  for (const e of eLeft) {
    const pool = (bySum.get(`${e.n}|${e.cents}`) ?? []).filter((z) => zLeft.has(z));
    let bestZ: Group | undefined;
    let bestDiffering: string[] = [];
    for (const z of pool) {
      const differing = NAMES.filter((_, i) => all(e)[i] !== all(z)[i]);
      if (!bestZ || differing.length < bestDiffering.length) {
        bestZ = z;
        bestDiffering = differing;
      }
    }
    // more than three fields away it is another entry that happens to have the same sum
    if (!bestZ || bestDiffering.length > 3) {
      stillMissing.push(e);
      continue;
    }
    zLeft.delete(bestZ);
    const classes = new Set(bestDiffering.map((f) => ENTRY_CLASS[f] ?? 'entry_fields_differ'));
    const [onlyClass] = [...classes];
    const z = bestZ;
    diff(classes.size === 1 && onlyClass ? onlyClass : 'entry_fields_differ', 'entries', { label: e.label, key: all(e).join('|') }, bestDiffering.join('+'),
      bestDiffering.map((f) => all(e)[NAMES.indexOf(f)]).join('+'), bestDiffering.map((f) => all(z)[NAMES.indexOf(f)]).join('+'));
  }
  for (const e of stillMissing) diff('entry_missing', 'entries', { label: e.label, key: all(e).join('|') }, 'amount', String(e.cents), '');
  for (const z of zLeft) diff('entry_extra', 'entries', { label: z.label, key: all(z).join('|') }, 'amount', '', String(z.cents));
}

// ───────────────────────────── payment methods ─────────────────────────────

{
  const eGroups = new Map<string, Row[]>();
  for (const m of E('payment_methods')) for (const label of erpLabelsOf(get(m, 'label_id'))) push(eGroups, `${eCanon(get(m, 'participant_id'))}|${label}|${get(m, 'method_type')}`, m);
  const zGroups = new Map<string, Row[]>();
  for (const m of Z('payment_methods')) push(zGroups, `${zp(get(m, 'participant_id'))}|${zl(get(m, 'label_id'))}|${get(m, 'method_type')}`, m);
  for (const key of new Set([...eGroups.keys(), ...zGroups.keys()])) {
    const where = { label: key.split('|')[1] ?? '', key };
    const eLeft = [...(eGroups.get(key) ?? [])].sort((a, b) => byText(get(a, 'activated_on'), get(b, 'activated_on')));
    const zLeft = [...(zGroups.get(key) ?? [])].sort((a, b) => byText(get(a, 'activated_on'), get(b, 'activated_on')));
    while (eLeft.length > 0 && zLeft.length > 0) {
      const e = eLeft.shift() as Row;
      const i = Math.max(0, zLeft.findIndex((z) => get(z, 'activated_on') === get(e, 'activated_on')));
      const [z] = zLeft.splice(i, 1);
      if (z) {
        fields('payment_method', where, e, z, { activated_on: null, deactivated_on: null });
        fields('payment_method', where, e, z, { is_active: null, is_primary: null }, ['is_active', 'is_primary']);
      }
    }
    for (const e of eLeft) diff('payment_method_missing', 'payment_methods', where, 'method_type', get(e, 'method_type'), '');
    for (const z of zLeft) diff('payment_method_extra', 'payment_methods', where, 'method_type', '', get(z, 'method_type'));
  }
}

// ───────────────────────────── report files ─────────────────────────────

{
  const zByHash = new Map<string, Row[]>();
  for (const j of Z('import_jobs')) push(zByHash, get(j, 'file_hash'), j);
  const seen = new Set<string>();
  // The hash of zero-erp is the one its client sent with the upload, the ERP hashes the file it stored: the same report
  // may bear two hashes. A report of the ERP without its hash in zero-erp is looked for by label, month and row count
  // among the loaded files whose hash the ERP does not know; a file whose hash is not a hash (`<text>`) is not a candidate.
  const eHashes = new Set(E('import_jobs').map((j) => get(j, 'file_hash')));
  const reportKey = (label: string, j: Row) => `${label}|${get(j, 'reporting_month')}|${get(j, 'rows_loaded')}`;
  const zByReport = new Map<string, Row[]>();
  for (const j of Z('import_jobs'))
    if (get(j, 'status') === 'loaded' && get(j, 'file_hash') !== '<text>' && !eHashes.has(get(j, 'file_hash'))) push(zByReport, reportKey(zl(get(j, 'label_id')), j), j);
  for (const e of E('import_jobs')) {
    const hash = get(e, 'file_hash');
    seen.add(hash);
    const where = { label: get(e, 'label_id'), key: hash };
    const found = zByHash.get(hash);
    if (!found) {
      const same = get(e, 'status') === 'loaded' ? zByReport.get(reportKey(get(e, 'label_id'), e))?.shift() : undefined;
      if (same) {
        seen.add(get(same, 'file_hash'));
        diff('file_hash_differs', 'import_jobs', where, 'file_hash', hash, get(same, 'file_hash'));
      } else diff('file_missing', 'import_jobs', where);
      continue;
    }
    const z = found.find((j) => get(j, 'status') === 'loaded' && zl(get(j, 'label_id')) === get(e, 'label_id')) ?? found.find((j) => get(j, 'status') === 'loaded') ?? (found[0] as Row);
    if (zl(get(z, 'label_id')) !== get(e, 'label_id')) diff('file_label_differs', 'import_jobs', where, 'label', get(e, 'label_id'), zl(get(z, 'label_id')));
    fields('file', where, e, z, { platform: null, status: null, reporting_month: null, rows_loaded: null });
  }
  const loadedCount = (rows: Row[]) => {
    const m = new Map<string, number>();
    for (const j of rows) if (get(j, 'status') === 'loaded') m.set(get(j, 'file_hash'), (m.get(get(j, 'file_hash')) ?? 0) + 1);
    return m;
  };
  const eLoaded = loadedCount(E('import_jobs'));
  for (const [hash, n] of loadedCount(Z('import_jobs'))) {
    const e = eLoaded.get(hash) ?? 0;
    if (e > 0 && n > e) diff('file_loaded_twice', 'import_jobs', { key: hash }, 'loaded', String(e), String(n));
  }
  for (const [hash, list] of zByHash) if (!seen.has(hash) && list.some((j) => get(j, 'status') === 'loaded')) diff('file_extra', 'import_jobs', { label: zl(get(list[0] as Row, 'label_id')), key: hash });
}

// ───────────────────────────── what the schema has no place for ─────────────────────────────

for (const r of E('erp_only')) diff('no_place_in_schema', 'erp_only', { key: `${get(r, 'entity')}.${get(r, 'field')}` }, get(r, 'level1_cause'), get(r, 'n'), '');

// ───────────────────────────── the thresholds ─────────────────────────────

let totalWeight = 0n;
let trackWeight = 0n;
let badWeight = 0n;
for (const [key, w] of weights) {
  totalWeight += w;
  if (zTracks.has(key)) trackWeight += w;
  if (badTracks.has(key) || !zTracks.has(key)) badWeight += w;
}
// a pseudonym's revenue: the revenue of an ISRC times its percent in the version in force today
const isrcWeight = new Map<string, bigint>();
for (const [key, w] of weights) isrcWeight.set(key.slice(key.indexOf('|') + 1), (isrcWeight.get(key.slice(key.indexOf('|') + 1)) ?? 0n) + w);
const nickWeight = new Map<string, bigint>();
for (const [isrc, list] of eSplitsOfIsrc) {
  const current = list.find((s) => get(s, 'status') === 'current');
  const w = isrcWeight.get(isrc) ?? 0n;
  if (!current || w === 0n) continue;
  for (const r of eSplitRows.get(get(current, 'split_id')) ?? [])
    if (get(r, 'participant_id') !== '') nickWeight.set(eCanon(get(r, 'participant_id')), (nickWeight.get(eCanon(get(r, 'participant_id'))) ?? 0n) + (w * scaled(get(r, 'share_percent'), 6)) / 100_000_000n);
}
let nickTotal = 0n;
let nickFound = 0n;
let nicksWithRevenue = 0;
let nicksUnpaired = 0;
let nicksNotFound = 0;
let nicksOwnerDiffers = 0;
for (const [n, w] of nickWeight) {
  if (w <= 0n) continue;
  nickTotal += w;
  nicksWithRevenue++;
  if (zeroOfNick.has(n)) nickFound += w;
  else nicksUnpaired++;
  // no alias names the pseudonym: it has no pair, or its pair was found only by the rows and sums it holds
  if (!zeroOfNick.has(n) || structuralLinks.has(n)) nicksNotFound++;
  if (ownerBadNicks.has(n)) nicksOwnerDiffers++;
}
const share = (part: bigint, whole: bigint) => (whole === 0n ? 1 : Number((part * 1_000_000n) / whole) / 1_000_000);
const badTrackCount = new Set([...badTracks, ...missingTracks.map((m) => `${m.label}|${m.isrc}`)]).size;
const metrics = {
  trackShare: share(trackWeight, totalWeight),
  nickShare: share(nickFound, nickTotal),
  splitShare: share(totalWeight - badWeight, totalWeight),
  splitTracks: badTrackCount,
  nicksNotFound,
  nicksUnpaired,
  nicksOwnerDiffers,
  nicksWithRevenue,
  ownersChecked: ownerPairs.checked,
  ownersSame: ownerPairs.same,
  ownersDiffer: ownerPairs.differ,
  ownersNameUnmatched: ownerPairs.unmatched,
  tracksWithRevenue: weights.size,
};
const failed: string[] = [];
if (metrics.trackShare < THRESHOLDS.trackShare) failed.push('trackShare');
if (metrics.nickShare < THRESHOLDS.nickShare) failed.push('nickShare');
if (metrics.splitShare < THRESHOLDS.splitShare) failed.push('splitShare');
if (metrics.splitTracks > THRESHOLDS.splitTracksMax) failed.push('splitTracksMax');
if (metrics.nicksNotFound > THRESHOLDS.nicksMax) failed.push('nicksMax');
if (metrics.nicksOwnerDiffers > THRESHOLDS.ownersMax) failed.push('ownersMax');
const branch = failed.length === 0 ? 'данные близки' : 'данные далеки';

// ───────────────────────────── the census: counts per value of every short column ─────────────────────────────

const CENSUS: Record<string, string[]> = {
  participants: ['type'], tracks: ['split_expectation'], releases: ['product_type'], splits: ['status', 'authority', 'origin'], split_rows: ['role', 'is_label_share'],
  contracts: ['pandadoc_status', 'contract_status', 'kind'], entries: ['direction', 'category', 'source_type', 'counted', 'recoupable'], payment_methods: ['method_type', 'is_active'],
  import_jobs: ['status'],
};
const census: Record<string, { erp: number; zero: number }> = {};
for (const [section, columns] of Object.entries(CENSUS)) {
  census[`${section}.*`] = { erp: E(section).length, zero: Z(section).length };
  for (const c of columns)
    for (const [side, rows] of [['erp', E(section)], ['zero', Z(section)]] as const)
      for (const r of rows) {
        const k = `${section}.${c}=${get(r, c)}`;
        const cell = (census[k] ??= { erp: 0, zero: 0 });
        cell[side] += section === 'entries' ? Number(get(r, 'n')) : 1;
      }
}

// ───────────────────────────── output ─────────────────────────────

const schemaColumns = new Map<string, Set<string>>();
for (const r of Z('schema')) if (isTrue(get(r, 'present'))) add(schemaColumns, get(r, 'table_name'), get(r, 'column_name'));

const byClass = new Map<string, { n: number; tracks: Set<string>; facts: Set<string> }>();
for (const d of diffs) {
  const c = byClass.get(d.cls) ?? { n: 0, tracks: new Set<string>(), facts: new Set<string>() };
  c.n++;
  // the same fact under two labels (a copy of the history) is one fact
  c.facts.add(d.ref ? `${d.ref}|${d.field}` : d.isrc ? `${d.isrc}|${d.key}|${d.field}` : `${d.label}|${d.key}|${d.field}|${d.zero}`);
  if (d.isrc) c.tracks.add(`${d.label}|${d.isrc}`);
  byClass.set(d.cls, c);
}
// level 1 in the kit's terms: facts per cause; a row of `erp_only` stands for the ERP rows it counts
const level1 = new Map<string, number>();
for (const [cls, c] of byClass) {
  const cause = classOf(cls).level1 ?? '';
  if (cls !== 'no_place_in_schema' && cause !== '' && classOf(cls).kind !== 'info') level1.set(cause, (level1.get(cause) ?? 0) + c.facts.size);
}
for (const d of diffs) if (d.cls === 'no_place_in_schema' && d.field !== '') level1.set(d.field, (level1.get(d.field) ?? 0) + Number(d.erp));

const out = resolve(outDir);
mkdirSync(out, { recursive: true });
const cell = (v: string) => (/[;"\n\r]/.test(v) ? `"${v.replaceAll('"', '""')}"` : v);
writeFileSync(
  join(out, 'differences.csv'),
  [['class', 'kind', 'section', 'label', 'isrc', 'key', 'field', 'erp', 'zero', 'erp_id'], ...diffs.map((d) => [d.cls, classOf(d.cls).kind, d.section, d.label, d.isrc, d.key, d.field, d.erp, d.zero, d.ref])]
    .map((l) => l.map(cell).join(';'))
    .join('\n') + '\n',
);
const classRows = [...byClass].sort(([a], [b]) => byText(classOf(a).kind, classOf(b).kind) || byText(a, b));
const totals = (m: Map<string, { n: number; cents: bigint }>) => Object.fromEntries([...m].sort(([a], [b]) => byText(a, b)).map(([k, v]) => [k, { n: v.n, cents: v.cents.toString() }]));
writeFileSync(
  join(out, 'summary.json'),
  JSON.stringify(
    {
      erp: Object.fromEntries(metaOf(erp)),
      zero: Object.fromEntries(metaOf(zero)),
      matched: { labels: [...labelOfZero.values()].filter((l) => !l.startsWith('?L:')).length, pseudonyms: zeroOfNick.size, erpPseudonyms: eNicks.length, zeroParticipants: zParticipants.length },
      classes: Object.fromEntries(classRows.map(([cls, c]) => [cls, { kind: classOf(cls).kind, n: c.n, facts: c.facts.size, tracks: c.tracks.size, level1: classOf(cls).level1 ?? '' }])),
      level1: Object.fromEntries([...level1].sort(([a], [b]) => Number(a) - Number(b))),
      metrics,
      thresholds: THRESHOLDS,
      failed,
      branch,
      ledger: { erp: totals(ledgerTotals.erp), zero: totals(ledgerTotals.zero) },
      census,
      // the columns of the fourteen tables as the zero-erp database has them, and the optional ones it lacks
      zeroSchema: { absentOptional: [...absentColumns].sort(byText), columns: Object.fromEntries([...schemaColumns].map(([t, names]) => [t, [...names].sort(byText)])) },
      // `exact`: the tables the export reads; `estimate`: the statistics of the catalog for the tables it does not read
      tableCounts: Object.fromEntries(Z('table_counts').filter((r) => get(r, 'counted') === 'exact').map((r) => [get(r, 'table_name'), Number(get(r, 'rows'))])),
      tableEstimates: Object.fromEntries(Z('table_counts').filter((r) => get(r, 'counted') !== 'exact' && get(r, 'rows') !== '' && get(r, 'rows') !== '0').map((r) => [get(r, 'table_name'), Number(get(r, 'rows'))])),
    },
    null,
    2,
  ) + '\n',
);

// stdout: counters and shares only
const pct = (x: number) => `${(x * 100).toFixed(3)} %`;
console.log(`matched: labels ${[...labelOfZero.values()].filter((l) => !l.startsWith('?L:')).length} of ${erpLabelIds.length}, pseudonyms ${zeroOfNick.size} of ${eNicks.length} (zero participants ${zParticipants.length})`);
console.log('\nclass                                kind     lines    facts   tracks  level 1');
for (const [cls, c] of classRows)
  console.log(`${cls.padEnd(36)} ${classOf(cls).kind.padEnd(7)} ${String(c.n).padStart(6)} ${String(c.facts.size).padStart(8)} ${String(c.tracks.size).padStart(8)}  ${classOf(cls).level1 ?? ''}`);
const count = (kind: Kind) => classRows.filter(([c]) => classOf(c).kind === kind).reduce((s, [, c]) => s + c.n, 0);
console.log(`\nlines: data ${count('data')}, schema ${count('schema')}, info ${count('info')}`);
console.log('\nlevel 1 cause → facts of the kit (a row of erp_only counts the ERP rows it stands for)');
for (const [cause, n] of [...level1].sort(([a], [b]) => Number(a) - Number(b))) console.log(`  ${cause.padStart(2)}  ${n}`);
console.log('\nthresholds');
console.log(`  revenue with its track in zero-erp      ${pct(metrics.trackShare)}  (needs ≥ ${pct(THRESHOLDS.trackShare)})`);
console.log(`  revenue of pseudonyms found             ${pct(metrics.nickShare)}  (needs ≥ ${pct(THRESHOLDS.nickShare)})`);
console.log(`  revenue with the same split history     ${pct(metrics.splitShare)}  (needs ≥ ${pct(THRESHOLDS.splitShare)})`);
console.log(`  tracks whose split history differs      ${metrics.splitTracks}  (needs ≤ ${THRESHOLDS.splitTracksMax})`);
console.log(`  pseudonyms with revenue no alias names  ${metrics.nicksNotFound} of ${metrics.nicksWithRevenue}  (needs ≤ ${THRESHOLDS.nicksMax}; without any pair: ${metrics.nicksUnpaired})`);
console.log(`  pseudonyms with revenue, other owner    ${metrics.nicksOwnerDiffers} of ${metrics.nicksWithRevenue}  (needs ≤ ${THRESHOLDS.ownersMax})`);
console.log(
  ownersOff
    ? '  owners by name: not compared (the default; opt in with -v owners=on and --owner-key name)'
    : `  owners by name, of ${metrics.ownersChecked} pseudonyms with an owner on both sides: same ${metrics.ownersSame}, other ${metrics.ownersDiffer}, name not matched ${metrics.ownersNameUnmatched}`,
);
console.log(`branch: ${branch}${failed.length > 0 ? ` (${failed.join(', ')})` : ''}`);
console.log(`\nfiles: ${join(out, 'differences.csv')}, ${join(out, 'summary.json')}`);
