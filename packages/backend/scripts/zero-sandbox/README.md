# zero-sandbox

Песочница интеграции в zero-erp (`docs/идеи/интеграция_в_zero/spec_оркестратора.md`, этап 4).
База `zero_sandbox` в контейнере `royalty-erp-postgres-1` собрана по схеме zero-erp как есть. В неё перенесены данные ERP.
Результаты и числа: `docs/идеи/интеграция_в_zero/результат/sandbox.md`.

## Что нужно

- Стек ERP запущен (PostgreSQL и ClickHouse из `.env`). `docker compose` не запускать: он пересоздаёт общий postgres.
- DDL zero-erp вне репозитория: `data/mvp-load/integration-zero/2026-11-24/zero_ddl.sql`
  (sha256 из `результат/freeze.md`; другой файл скрипт не примет).
- Репозиторий zero-erp нужен только `delta-sql.ts` (чтение схемы и запуск его Prisma `migrate diff`); остальным
  скриптам он не нужен.

## Команды (из корня ERP)

```bash
# 4.1 только сборка: удалить и создать zero_sandbox, применить DDL; --delta — ещё и добавку схемы (schema_delta.sql)
npx tsx packages/backend/scripts/zero-sandbox/build.ts [ddl.sql] [--delta [<delta.sql>]]…

# 4.2 сборка + перенос одним запуском (сам вызывает сборку); --delta — с добавкой схемы и переносом в её поля и таблицы
npx tsx packages/backend/scripts/zero-sandbox/transfer.ts [--org <id>] [--ddl <ddl.sql>] [--out <dir>] [--delta] [--delta-sql <file>]…
```

```bash
# 4.3 адаптер: счётчики чтения и проверки правил данных (читает только zero_sandbox)
npx tsx packages/backend/scripts/zero-sandbox/adapter.ts

# 4.3 уровень 1 одной командой: ERP, контроль, песочница, причины (около 6 минут)
NODE_OPTIONS=--max-old-space-size=12288 npx tsx packages/backend/scripts/zero-sandbox/compare.ts [--org <id>] [--out <dir>] [--no-causes]
```

```bash
# 4.4 SQL добавки из schema_delta.prisma (Prisma zero-erp, только migrate diff); --check сверяет файл в репозитории
npx tsx packages/backend/scripts/zero-sandbox/delta-sql.ts [--zero <папка zero-erp>] [--check]

# 4.4 уровень 2 с нуля одной командой: проверка SQL, сборка с добавкой, перенос, сравнение, минимальность (около 13 минут)
npx tsx packages/backend/scripts/zero-sandbox/level2.ts [--no-check] [--no-minimality] [--org <id>] [--out <dir>]

# то же по шагам
npx tsx packages/backend/scripts/zero-sandbox/transfer.ts --delta
NODE_OPTIONS=--max-old-space-size=12288 npx tsx packages/backend/scripts/zero-sandbox/compare.ts --level 2 [--no-minimality] [--groups a,b]
npx tsx packages/backend/scripts/zero-sandbox/adapter.ts [--without <группа>]…
```

```bash
# 4.5 уровень 3 одной командой: сборка без добавки, export.sql, проверка выгрузки, сравнение с ERP,
# искажения, в конце сборка с добавкой (одно зерно — от 6 до 27 минут, по загрузке машины)
npx tsx packages/backend/scripts/zero-sandbox/level3.ts [--only <имя>,…] [--seeds <a>,<b>,…] [--no-distortions] [--no-restore] [--org <id>]

# одно искажение песочницы; --list печатает имена и ожидаемые классы
npx tsx packages/backend/scripts/zero-sandbox/distort.ts <имя> [--seed <текст>]
```

`transfer.ts` печатает счётчики по таблицам песочницы, заметки переноса и потери по причинам.
Файл потерь: `data/mvp-load/integration-zero/2026-11-24/losses.csv` (вне репозитория), колонки
`сущность;id;поле;было;стало;причина`.

## Защита

- Хост только `127.0.0.1` или `localhost`, порт только `5432`, база только `zero_sandbox`: иначе отказ
  (`assertSandbox` в `build.ts`, I-131). На других локальных портах у разработчиков zero-erp стоят туннели в prod.
  Через `sandboxConfig` идут все скрипты, которые открывают песочницу: `build.ts`, `transfer.ts`, `adapter.ts`,
  `distort.ts`, `level3.ts`.
- Команды `psql` и `pg_dump` уровня 3 (`ZERO_SANDBOX_PSQL`, `ZERO_SANDBOX_PG_DUMP`) проверяет
  `assertSandboxCommand`: база названа и это `zero_sandbox`; хост и порт, если названы, — локальный и `5432`.
- ERP читается одним снимком `REPEATABLE READ READ ONLY`, только `SELECT`, каждый запрос с `org_id = $1`.
- ClickHouse ERP читается одним `SELECT`: в каких файлах есть ISRC.
- Юридические имена, реквизиты получателей, названия и пути документов не читаются вовсе.
  `Performer` — заглушка `owner:<id>`. Свободный текст в `losses.csv` заменён на `<текст>`.
- Свободный текст ERP не читается и в песочницу не копируется (I-133): заметка версии сплита, комментарий,
  внешняя ссылка и причина отключения операции и расхода рекламы. Читается только признак «заполнено».
  В песочнице `splits.note`, `financial_entries.comment` и `financial_entries.source_id` пусты; в файле потерь —
  строка с причиной «персональные данные». Остаются: название песни паблишинга (его читает адаптер: порядок строк
  и строки паблишинга баланса), имя файла отчёта (адаптер берёт из него аккаунт), названия треков и релизов
  (обязательные поля схемы, каталог).

## Устройство `transfer.ts`

- Вверху таблица `MAPPING`: шаг, таблицы ERP, таблицы zero-erp, правило, ссылка на журнал.
- Одна функция на сущность: `company`, `labels`, `performers`, `participants`, `tracks`, `releases`, `contracts`,
  `splits`, `operations`, `ads`, `payees`, `files`, `noHome`.
- `NO_HOME` — входы ядра без таблицы в схеме: каждая строка идёт в потери.
  `OUTSIDE_CORE` — таблицы вне ядра: одна строка потерь на таблицу.
- `DELTA_MAPPING` и `DELTA_STEPS` — перенос в поля и таблицы добавки схемы (шаг 4.4). Флаг `--delta` собирает базу
  с `результат/schema_delta.sql` и запускает их; `--delta-sql` передаёт сборке ещё файлы.
- С `--delta` операции и реклама в `financial_entries` не пишутся: у них свои таблицы (I-091). Процент строки сплита
  пишется с шестью знаками, документы версии и строки — в свои поля.
- С `--delta` файл потерь — `losses_delta.csv`: строки, которые добавка закрывает (`CLOSED_BY_DELTA`), из него убраны;
  то, чего добавка не несёт, шаги добавки дописывают сами.
- id ERP остаются id строк zero-erp там, где одна запись ERP даёт одну строку (I-007). У копий id выводится из
  sha256 ключа, поэтому повторный запуск даёт ту же базу.

## Адаптер и уровень 1 (шаг 4.3)

- `input.ts` — вход ядра строками: `CalculationInput` и `BalanceInput` контракта одним объектом (`CoreInput`).
- `adapter.ts` — читает только `zero_sandbox`, SQL по таблицам zero-erp, один снимок `REPEATABLE READ READ ONLY`.
  PostgreSQL ERP не открывает. Чего в схеме нет, того во входе нет. Проверяет правила данных при чтении:
  строка отчёта на правило, исход «отказ» или «счётчик». При отказе расчёт не запускается.
- `core.ts` — ядро ERP поверх строк. Слои, `calculate()`, `reconcile()`, балансы, гейт, реклама и раскладка
  паблишинга импортируются из `src/facade` как есть. Чтения `calculate()` отвечают из строк; правила индексов
  сервисов повторены над строками с указанием оригинала (I-080). `evaluate()` — одна оценка для обеих сторон.
- `erp-input.ts` — тот же вход, прочитанный из ERP (только `SELECT`). Нужен сравнению: контроль и разбор причин.
  Адаптер его не видит. Имя правообладателя заменено на id; название песни остаётся — по нему сравниваются
  строки паблишинга баланса (I-130).
- `causes.ts` — 17 шагов от входа песочницы к входу ERP: один шаг возвращает одну потерянную вещь (I-085).
- `compare.ts` — один процесс Node:
  1. ERP: `calculate()` и балансы на настоящих сервисах;
  2. контроль: строки ERP через `core.ts`, должен дать 0 расхождений, иначе запуск падает;
  3. уровень 1: вход адаптера через `core.ts` против ERP;
  4. причины: ядро после каждого шага; после последнего расхождение с ERP должно быть 0.
- Сравнение по ключу, точные строки, без допуска (I-130): сверка по источнику, аккаунту, месяцу и книге; каждая
  единица; каждый ник — весь `ArtistMoney` и гейт; каждый владелец — весь `OwnerBalance` и гейт.
  Списки обходятся целиком, элемент за элементом по устойчивому ключу (`ARRAY_KEYS` в `core.ts`): строки ников
  (`artistId`), треки (`isrc`), позиции авансов (`operationId` + `artistId`), списания рекламы (`adId` + `artistId`
  + роль), ожидающие операции (`operationId`), блокирующие выплаты (id), месяцы, годы выплат, строки паблишинга
  (период + произведение + категория + причина; одинаковые ключи различаются содержимым). Порядок списка не
  влияет. Список объектов без ключа в `ARRAY_KEYS` останавливает запуск. Поле, которое есть только на одной
  стороне, — расхождение, даже если на другой пустая строка.
- При расхождении печатаются имена полей без ключей элементов (`positions[].remaining`) и число значений.
- В stdout только счётчики и итоги. Файлы с id и суммами — в `data/mvp-load/integration-zero/2026-11-24/level1/`
  (вне репозитория): `summary.json`, `by_cause.csv`, `pseudonyms_diff.csv`, `pseudonyms_by_cause.csv`,
  `pseudonym_causes.csv`, `owners_diff.csv`, `owners_by_cause.csv`, `recon_diff.csv`, `isrc_diff.csv`,
  `publishing_diff.csv`, `ads_diff.csv`, `adapter_checks.csv`; если контроль не сошёлся —
  `control_pseudonyms_diff.csv`, `control_owners_diff.csv`. В ключах строк паблишинга стоят названия песен:
  файлы держать вне репозитория.
- Организация берётся из настроек ERP (`--org`, `ERP_ORG`, `ERP_DEFAULT_ORG`); `Company` песочницы имеет тот же id.

## Проверка

`npm run typecheck` и `npm run lint` в корне ERP.

## Добавка схемы и уровень 2 (шаг 4.4)

- `результат/schema_delta.prisma` — добавка к схеме zero-erp: блок с пометкой `/// @extend` вливается в существующую
  модель, остальные блоки — новые. `delta-sql.ts` собирает полную схему в `data/mvp-load/integration-zero/2026-11-24/work/schema/`
  (вне обоих репозиториев), проверяет, что базовая схема даёт DDL заморозки, вызывает Prisma zero-erp
  `migrate diff --from-schema-datamodel … --to-schema-datamodel … --script` и пишет `результат/schema_delta.sql`.
  Разрушающий оператор в результате — отказ. Руками SQL не правится (I-094).
- `adapter.ts` спрашивает каталог базы, какие поля и таблицы добавки есть (`DELTA_GROUPS`), и читает те, что есть.
  Группы, которой нет, он читает как на уровне 1. `--without <группа>` выключает чтение группы: это прогон
  минимальности, а не режим работы.
- `compare.ts --level 2`: ERP, контроль, адаптер с добавкой против ERP (должно быть 0, иначе код выхода 1), затем
  минимальность: каждая группа добавки по очереди выключена, ядро считается заново, расхождение с ERP — то, что
  группа закрывает. Группа с нулём не обоснована. Файлы — в `data/mvp-load/integration-zero/2026-11-24/level2/`:
  `summary.json`, `minimality.csv`, `minimality_pseudonyms.csv`, файлы расхождений (пустые при нуле).
- `compare.ts` без `--level` — уровень 1; на базе с добавкой он откажет: уровень 1 меряет схему как есть.
- `level2.ts` — всё по порядку одной командой.

## Пакет паритета и уровень 3 (шаг 4.5)

- Пакет лежит в `docs/идеи/интеграция_в_zero/результат/parity_kit/`: `export.sql`, `export_erp.ts`, `compare.ts`,
  `keys.ts`, `README.md` (кто что запускает, классы расхождений, пороги ветки плана).
- `distort.ts` — именованные искажения `zero_sandbox`. Строка выбирается по зерну (`md5(id || зерно)`), id в коде нет.
  У искажения список классов пакета, которые должны появиться, и, у массовых, пороги, которые должны не выполниться
  (`expectFailed`). Пишет только в `zero_sandbox`.
- `level3.ts` — весь уровень 3 по порядку. `export.sql` исполняется через `psql` в контейнере стека
  (`docker exec -i royalty-erp-postgres-1 psql -U erp -d zero_sandbox`; другая команда — `ZERO_SANDBOX_PSQL`).
  Между искажениями песочница возвращается из дампа сборки без добавки (`pg_dump` тем же способом; другая
  команда — `ZERO_SANDBOX_PG_DUMP`). Дамп лежит вне репозитория: `level3/sandbox_asis.dump.sql`. Проверка возврата:
  выгрузка возвращённой песочницы равна выгрузке собранной, кроме времени в `meta`.
  Соль создаётся один раз и лежит вне репозитория: `data/mvp-load/integration-zero/2026-11-24/level3/salt.txt`.
- `export.sql` запускается с умолчаниями: разделы `performers` (хэши юридических имён) и `entries` (суммы проводок
  по участникам) пусты (I-132). `level3.ts` проверяет, что они пусты.
- Искажения, которые пакет видит только с включателем выгрузки, помечены в `distort.ts` полем `optIn`:
  `owner-swap`, `owner-mass`, `performer-rename` — `owners=on`; `entry-*`, `free-text` — `entries=on`.
  `level3.ts` прогоняет их с включателем и сравнивает с выгрузкой песочницы как есть в том же режиме. Рядом он
  записывает, что показывает о том же искажении выгрузка по умолчанию (колонка `seen_with_defaults`).
- Проверки `level3.ts`: колонки выгрузки равны разрешённому списку; ни одна ячейка не равна имени, названию,
  номеру договора или имени файла песочницы; песочница как есть не отличается от ERP ни одной
  строкой вида «данные» в каждом режиме выгрузки; `export.sql` без соли и с короткой солью падает с пустым stdout;
  ключ владельца в `export.sql` и в `keys.ts` совпадает на выдуманных именах; каждое искажение найдено и названо;
  список невыполненных порогов равен ожидаемому; тексты-метки искажений (`kind`, `contract_type`, `currency`,
  `file_hash`, имя исполнителя, ISRC, UPC, id) не найдены в файле выгрузки подстрокой. Иначе код выхода 1.
- В песочнице вместо имени исполнителя стоит `owner:<id>`. Для режима `owners=on` `level3.ts` поэтому запускает
  `export_erp.ts` с `--owner-key stub`: ключ владельца строится из той же заглушки. По умолчанию — без ключа
  владельца (`--owner-key off`). Юридические имена в песочницу не попадают.
- Файлы прогона — в `data/mvp-load/integration-zero/2026-11-24/level3/`: `zero_export.csv`, `erp_export.csv`,
  `sandbox_asis/` (`differences.csv`, `summary.json`), для режимов с включателем — `erp_export_owners.csv`,
  `zero_export_<режим>.csv`, `sandbox_asis_<режим>/`; `distort/<имя>-<зерно>/` (и `default/` внутри для искажений
  с включателем), `distortions.csv`.
- Файлы пакета лежат в `docs/идеи`, их не видят `npm run typecheck` и `npm run lint`. Проверка руками:
  `tsc` с настройками бэкенда по этим файлам и `eslint` по их копии в `packages/backend/scripts/zero-sandbox/`.
- После `level3.ts` песочница собрана с добавкой (состояние уровня 2). С `--no-restore` — без добавки или
  с последним искажением: пересобрать `transfer.ts --delta`.
