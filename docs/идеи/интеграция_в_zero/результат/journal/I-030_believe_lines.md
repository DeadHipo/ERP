# I-030. Строки Believe: читать из believe_backstage

## Утверждение
zero-erp хранит те же сырые строки отчёта Believe с тем же масштабом сумм (12 знаков). Ядро может читать единицы
из `believe_backstage` через индекс публикации. Аккаунт берётся из имени файла задания. В песочнице строки
читаются из ClickHouse ERP.

## Варианты
1. Читать `believe_backstage` + `believe_backstage_published`, группировать запросом адаптера.
2. Держать вторую копию строк в формате ERP (`believe.rows`).
3. Добавить в ClickHouse zero-erp представление единиц.

## Выбрано
Вариант 1. Запрос: `GROUP BY import_job_id, isrc, upc, reporting_month, sales_month, label_name`,
`sum(net_revenue)` текстом. ISRC и UPC нормализуются в адаптере. Вариант 3 — оптимизация на потом.

## Доказательства
- Колонки и типы: zero-erp `apps/backend/scripts/migrate-clickhouse-believe-v2.ts:218-250`; ERP
  `packages/backend/migrations/clickhouse/0001_believe.sql:13-40`.
- Публикация: `apps/backend/scripts/migrate-clickhouse-believe-published.ts:20-29`;
  `apps/backend/src/imports/import-lifecycle.service.ts:43-44`;
  `apps/backend/src/finance/finance-calculations.service.ts:28-32`.
- Суммы не проходят через `Number`: `apps/backend/src/imports/parsers/believe-csv.parser.ts:19`, `:82-87`.
- Аккаунт: имя файла `<reportId>_<labelExtId>_<from>_<to>.csv` — `believe-csv.parser.ts:201`; ERP —
  `packages/backend/src/modules/sources/believe-format.ts:46-59`. `BelieveAccount` — логин, не номер клиента:
  `apps/backend/prisma/schema.prisma:1998-2048`.
- Живая база ERP: 79 464 937 строк, 749 555 единиц, 48 файлов, 2 аккаунта на 2 лейбла; максимум `|net|` строки
  около 10 252 (предел `Decimal(18,12)` — 999 999); `quantity` до 494 915 448 (предел `Int32` — 2 147 483 647);
  ни одного лейбла с двумя файлами за месяц.

## Что сломается, если неверно
- Если у лейбла появится второй аккаунт Believe, индекс публикации оставит один файл на месяц: деньги второго
  аккаунта в расчёт не попадут.
- Если файл в zero-erp загружен под другим именем, аккаунт не определится: ключ единицы и строка сверки изменятся.
- Если настоящие строки zero-erp загружены с другой нормализацией или с обрезанными суммами, A по месяцам
  разойдётся. Это покажет пакет паритета; сейчас вывод из схемы и кода.
- Сортировка таблицы zero-erp начинается с месяца, а не с ISRC: чтение по списку ISRC (область единиц ERP) будет
  медленнее.

## Аудит

Вердикт: **принято с правкой.** Строки и масштаб сумм совпадают, но нормализовать ISRC и UPC надо до группировки, а не после: иначе две записи одного ISRC дадут две единицы там, где в ERP одна.

- Пересчёт (ClickHouse): 79 464 937 строк, 749 555 единиц, 48 файлов, максимум `|net|` строки 10 251,73, `quantity` до 494 915 448, 34 строки лейбла; 2 аккаунта на 2 лейбла, ни одного лейбла с двумя файлами за месяц.
- Факт: ERP нормализует при загрузке (`believe-format.ts:170–171`), zero-erp хранит как в файле. Единица квантуется отдельно, поэтому лишняя единица меняет двенадцатый знак.
- Правка внесена в карту (строка «units[]: ключ»): `GROUP BY` по нормализованным ISRC и UPC, порядок как в `columnar.ts:295`.
