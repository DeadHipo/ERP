# zero-sandbox

Песочница интеграции в zero-erp (`docs/идеи/интеграция_в_zero/spec_оркестратора.md`, этап 4).
База `zero_sandbox` в контейнере `royalty-erp-postgres-1` собрана по схеме zero-erp как есть. В неё перенесены данные ERP.
Результаты и числа: `docs/идеи/интеграция_в_zero/результат/sandbox.md`.

## Что нужно

- Стек ERP запущен (PostgreSQL и ClickHouse из `.env`). `docker compose` не запускать: он пересоздаёт общий postgres.
- DDL zero-erp вне репозитория: `data/mvp-load/integration-zero/2026-11-24/zero_ddl.sql`
  (sha256 из `результат/freeze.md`; другой файл скрипт не примет).
- Репозиторий zero-erp нужен `delta-sql.ts` (схема заморозки из его git и запуск его Prisma `migrate diff`) и режиму
  `--zero-migration` (чтение файла миграции); остальным скриптам он не нужен.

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

## Вариант Г, этап 3: читатель ветки zero-erp на рабочей копии

Папка `real/`. Задание: `docs/идеи/интеграция_в_zero/spec_вариант_Г.md`. Журнал I-220…I-229.

```bash
# строки Believe в формате zero-erp: локальный ClickHouse, база parity_work_* (пишет только в неё, ~30 секунд)
npx tsx packages/backend/scripts/zero-sandbox/real/fill-clickhouse.ts [--work parity_work_2026_11_25] [--out <dir>]

# числа драйвера ветки zero-erp (apps/backend/scripts/royalty-acceptance/dump.ts) против эталона three-way, сторона O
npx tsx packages/backend/scripts/zero-sandbox/real/compare-reader.ts [--module <dir>] [--reference <dir>] [--out <dir>]
  [--ids module|reference] [--write-id-map <file>]
```

- `real/work-copy.ts` — сторожа рабочей копии: PostgreSQL `127.0.0.1:5432/parity_work_*`, локальный ClickHouse
  `parity_work_*`. Отказ проверяет только `tests/zero-real-guard.test.ts`.
- `compare-reader.ts` базу не открывает: читает файлы. Сравнивает целые пико; код выхода 1 при разнице на цент и больше.
- Файлы с id и суммами по никам лежат вне репозитория: `data/mvp-load/integration-zero/2026-11-25-g/stage3/`.

## Вариант Г, этап 4: таблица участий

Журнал I-230…I-234. Таблицу `royalty_participations` создаёт миграция ветки zero-erp
(`apps/backend/prisma/migrations/20261125170000_royalty_participations`); к рабочей копии она применяется через `psql`.

```bash
# участия ERP → royalty_participations рабочей копии; пробный запуск по умолчанию, --apply пишет; повторный запуск ничего не меняет
npx tsx packages/backend/scripts/zero-sandbox/real/load-participations.ts [--work parity_work_2026_11_25] [--apply] [--out <dir>]

# эталон варианта «с участиями»: сторона O с participations = erp_sidecar по лейбло-месяцам и никам; лестницы не идут
NODE_OPTIONS=--max-old-space-size=12288 npx tsx packages/backend/scripts/zero-sandbox/real/three-way.ts --variant-reference <dir>

# сравнение драйвера ветки (умолчание: участия из таблицы) с этим эталоном
npx tsx packages/backend/scripts/zero-sandbox/real/compare-reader.ts --module <dump> --reference <dir> --out <dir>
```

- `real/participations-plan.ts` — план загрузки чистыми функциями: какие строки держать в таблице, исход каждого
  участия (`loaded`, `unpaired_pseudonym`, `unpaired_source_pseudonym`, `isrc_not_track`,
  `other_participant_not_in_copy`, `other_value`), разница с таблицей, сторож целей `loaderTargets`.
- Лейбл строки — каждый сопоставленный лейбл zero-erp, у которого ISRC участия — трек. Участник — пара ника из
  `pairs.ts`. Загрузчик владеет только строками `source_system = 'erp'`.
- Пишет только в `parity_work_*` на `127.0.0.1:5432`. Отказ сторожа проверяет только `tests/zero-real-guard.test.ts`.
- В stdout только счётчики. Файл по участиям с id обеих сторон — `participations_load.csv` в `--out`, вне репозитория.

## Вариант Г, этап 7: приёмка на рабочей копии

Журнал I-255…I-259. Итог: `docs/идеи/интеграция_в_zero/результат/g_acceptance.md`.

```bash
# приёмка с нуля, одной командой (~4,5 минуты; с --sensitivity и --module-check ~10 минут). Код выхода 1 при отказе
NODE_OPTIONS=--max-old-space-size=12288 npx tsx packages/backend/scripts/zero-sandbox/real/accept-g.ts
  [--work parity_work_2026_11_25] [--out <dir>] [--log <commands.log>] [--zero <репозиторий zero-erp>] [--dump <файл>]
  [--keep-work] [--sensitivity] [--module-check] [--allow-dirty] [--tag <метка строк commands.log>] [--build-only]

# только пересборка рабочей копии из дампа prod (40 секунд)
npx tsx packages/backend/scripts/zero-sandbox/real/build-work.ts [--work parity_work_2026_11_25] [--dump <файл>] [--out <dir>] [--log <commands.log>]
```

Шаги `accept-g.ts`: 1) `build-work.ts`; 2) миграции, которые ветка zero-erp добавила к `main`, через `psql`;
3) `load-participations.ts --apply`; 4) проверка строк локального ClickHouse по счётчикам и точным суммам
(`fill-clickhouse.ts` только если строк нет или они не те); 5) драйвер ветки `dump.ts`: умолчания и
`participations=none`, каждый ещё и с `--id-map`; 6) эталон `three-way.ts --variant-reference` и сравнение;
7) `engine-sync.ts --check` и `compare.ts --engine`; 8) сходимость по лейбло-месяцам; 9) `route-check.ts` ветки
(маршруты на уровне сервиса, флаг только в его процессе).

- `real/build-work.ts` — удаляет и создаёт только `parity_work_*` на `127.0.0.1:5432` (`buildTargets` в
  `work-copy.ts`), `parity_2026_11_25` только читает. Дамп: `--dump`, `ZERO_PROD_DUMP` или
  `~/Downloads/zero_erp_2026-11-25.dump`; нет файла или не тот sha256 — выход 1 до любой записи. Данные 48 таблиц
  (`EXCLUDED_TABLE_DATA_*`) не грузятся. `pg_restore` идёт в контейнере `royalty-erp-postgres-1`; до удаления базы
  скрипт сверяет, что сервер контейнера и сервер `127.0.0.1:5432` — один (`real/container.ts`).
- `real/accept-compare.ts` — сравнение чистыми функциями, в целых пико. Лейбло-месяц: A, B, C, «наше», C по причинам.
  Ник × лейбл × месяц: `earned` и `waiting` по отдельности. «До цента» — разница меньше 0,005 USD; ключ с деньгами
  на одной стороне — различие. В id эталона (`--id-map`) требуется равенство на каждом знаке.
- `--sensitivity` — после успешной приёмки меняет один процент одной строки сплита, ждёт различий в шагах 5–6,
  пересобирает копию и ждёт прежних файлов байт в байт.
- `--keep-work` — не пересобирать копию; `--module-check` — ещё и `module-check.ts` ветки (все ники и очереди, 4,5 минуты);
  `--allow-dirty` — принять незакоммиченные правки в zero-erp (попадает в `summary.json`).
- `real/command-log.ts` — строка в `commands.log` на каждую команду с базой, пароли скрыты.
- `three-way.ts --variant-reference <dir>` теперь пишет и сторону O по умолчанию: `<dir>/default/`.
- Отказы сторожей и сравнение проверяет только `tests/zero-real-guard.test.ts` (23 теста).
- `summary.json`, логи и файлы с id и суммами по никам — вне репозитория: `data/mvp-load/integration-zero/2026-11-25-g/accept/`.

## Позиции и выплаты, этап 6: приёмка позиций на рабочей копии

Журнал I-450…I-456. Итог: `docs/идеи/интеграция_в_zero/результат/p_acceptance.md`.

```bash
# приёмка позиций с нуля, одной командой (~15 минут с --sensitivity). Код выхода 1 при отказе. Node 22+ первым в PATH
NODE_OPTIONS=--max-old-space-size=12288 npx tsx packages/backend/scripts/zero-sandbox/real/accept-p.ts
  [--work parity_work_2026_11_25] [--out <dir>] [--log <commands.log>] [--zero <репозиторий zero-erp>] [--tag <метка>]
  [--sensitivity] [--keep-work] [--allow-dirty]

# только пересборка рабочей копии с миграциями ветки и загрузками (шаги 1–3 accept-g.ts, ~40 секунд)
NODE_OPTIONS=--max-old-space-size=12288 npx tsx packages/backend/scripts/zero-sandbox/real/accept-g.ts --build-only [--out <dir>] [--log <commands.log>] [--tag <метка>]

# эталон позиций отдельно: с начислениями «с записями рекламы» и со справкой «модуль против ERP»
NODE_OPTIONS=--max-old-space-size=12288 npx tsx packages/backend/scripts/zero-sandbox/real/positions-reference.ts
  --out <dir> --module <папка positions-dump.ts> [--accruals] [--erp-positions <dir>]
```

Шаги `accept-p.ts`: A) `accept-g.ts` целиком (пересборка, все миграции ветки, участия, пять таблиц расчётов,
начисления, контроль пакета ядра, маршруты); B) драйвер ветки `positions-dump.ts` — в id модуля (с маршрутами и
проверкой отпечатка) и в id эталона; C) эталон `positions-reference.ts --accruals --erp-positions`; D) сравнение по
«ник × лейбл»: части позиции и гейт до цента, в id эталона — на каждом знаке; E) итоги каждой части по лейблу;
F) инварианты (позиция — сумма частей по нику и по лейблу; Σ позиций держателя равна «к выплате»); G) начисления
«подобное с подобным»: модуль против эталона, получившего те же записи рекламы; H) контроль пакета ядра;
I) запись на уровне сервиса (`settlements-check.ts --write` ветки); J) пересборка копии и тот же файл драйвера байт в
байт.

- `real/accept-run.ts` — запуск команды шага: строка в `commands.log`, лог шага, окружение драйвера ветки. Общий для
  `accept-g.ts` и `accept-p.ts`.
- `real/positions-compare.ts` — сравнение позиций чистыми функциями (`comparePositions`, `labelTotals`); тест
  `tests/zero-positions-compare.test.ts`.
- `real/accrual-cells.ts` — начисления расчёта в двух файлах приёмки варианта Г (функции `three-way.ts`, повторены;
  равенство файлов байт в байт проверяет шаг G).
- `real/erp-positions.ts` — справка: позиции модуля против позиций ERP на её данных, разница по причинам. На код
  выхода не влияет. Таблица по никам — только в `--erp-positions <dir>`, вне репозитория.
- `--sensitivity` — после успешной приёмки меняет сумму одной загруженной выплаты на доллар, ждёт отказа сравнения D,
  пересобирает копию и ждёт прежнего файла байт в байт.
- `--keep-work` — только для разработки: начать с копии как есть.
- `summary.json`, логи и файлы с id и суммами по никам — вне репозитория:
  `data/mvp-load/integration-zero/2026-11-26-p/accept/`.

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

## Пакет ядра в zero-erp (фаза 2, §14.3.1)

Пакет `packages/royalty-engine` репозитория zero-erp — копия ядра ERP без хранилища. Три скрипта здесь его обслуживают.
База zero-erp ни одному из них не нужна.

```bash
# копия файлов ядра в пакет и его MANIFEST.json; --check ничего не пишет и сверяет пакет с текущим ERP
npx tsx packages/backend/scripts/zero-sandbox/engine-sync.ts [--zero <папка zero-erp>] [--check]

# записанные случаи: тесты ERP golden, scope, position, catalog с обёртками над функциями фасада (нужен стек ERP;
# тесты сами создают и удаляют свои базы erp_t_* / believe_t_*); пишет <zero-erp>/packages/royalty-engine/tests/recorded/*.json.gz
npx tsx packages/backend/scripts/zero-sandbox/dump-engine.ts [--zero <папка zero-erp>] [--out <dir>]

# контроль пакета на живых данных: строки ERP через собранный пакет против calculate() и балансов ERP (около минуты);
# читает только PostgreSQL и ClickHouse ERP, песочницу не открывает; код выхода 1, если расхождений не 0
NODE_OPTIONS=--max-old-space-size=12288 npx tsx packages/backend/scripts/zero-sandbox/compare.ts --engine ../zero-erp/packages/royalty-engine
```

- `engine-sync.ts`: список файлов и режимов вверху файла. `verbatim` и `imports` скрипт пишет сам; `adapted` пишутся
  в пакете руками, скрипт только записывает их хэши и хэши источников ERP (I-150). Порядок после правки ядра ERP:
  `engine-sync.ts`, правка `adapted`-файлов, если `--check` назвал их источник, снова `engine-sync.ts`, тесты пакета.
- `dump-engine.ts` + `dump-engine.vitest.config.ts` + `dump-engine.setup.ts` + `dump-engine.recorder.ts`: обычный
  прогон тестов ERP, к которому добавлен файл настройки с `vi.mock`. Обёртка возвращает значение оригинала и
  записывает вход и ответ; ожиданий, написанных руками, нет (I-152). Записывать только с зелёного прогона.
  Собирать пакет перед записью не нужно; после записи — `pnpm --filter @zero-erp/royalty-engine test`.
- `engine-control.ts`: загрузка собранного пакета (`dist`, CommonJS, своя копия decimal.js) и его оценка в форме
  `core.ts`. `core.ts` делит оценку на расчёт и `outcomeOf` — превращение в текст, одно для ERP, `core.ts` и пакета
  (I-153). Итог контроля: `data/mvp-load/integration-zero/2026-11-24/phase2/engine-control/summary.json`.

## Добавка схемы в zero-erp (фаза 2, §14.3.2)

Добавка внесена в `apps/backend/prisma/schema.prisma` zero-erp, миграция лежит файлом
`apps/backend/prisma/migrations/20261125120000_royalty_engine/migration.sql`. Prisma её никуда не применяет.

```bash
# собрать схему zero-erp из заморозки (git 82bf2495) + schema_delta.prisma и записать её, schema_delta.sql и файл миграции
npx tsx packages/backend/scripts/zero-sandbox/delta-sql.ts --write-zero [--migration <14 цифр>_royalty_engine]

# сверка без записи: schema_delta.sql, schema.prisma zero-erp и операторы файла миграции равны свежей генерации
npx tsx packages/backend/scripts/zero-sandbox/delta-sql.ts --check

# песочница = DDL заморозки + файл миграции zero-erp (вместо schema_delta.sql)
npx tsx packages/backend/scripts/zero-sandbox/build.ts --zero-migration [<migration.sql>]
npx tsx packages/backend/scripts/zero-sandbox/transfer.ts --zero-migration
npx tsx packages/backend/scripts/zero-sandbox/level2.ts --zero-migration [--no-minimality]
```

- Базовую схему `delta-sql.ts` берёт из git zero-erp (`git show 82bf2495…:apps/backend/prisma/schema.prisma`), а не из
  рабочего дерева: в рабочем дереве уже стоит добавка (I-160). Проверка sha256 DDL заморозки осталась.
- Правка добавки: изменить `schema_delta.prisma`, затем `delta-sql.ts --write-zero --migration <имя папки>` — файл
  миграции переписывается, пока он не применён ни к одной общей базе. После первого применения к общей базе файл
  миграции не трогать: новая правка — новая добавка и новый файл.
- Комментарии `schema_delta.prisma` попадают в zero-erp: в них нет сумм, долей денег и имён (I-162).
- Класс файла миграции по классификатору выката zero-erp (`apps/backend/src/deploy/migration-class.ts`) — `reject`
  из-за расширения `share_percent`; без него файл — `expand_rollback_safe` (I-161).
- `psql` и `pg_dump` на машине нет: `docker exec -i royalty-erp-postgres-1 psql -U erp -d zero_sandbox …` (это сервер
  `127.0.0.1:5432`). `docker compose` не запускать.

## Фаза 2: пакет паритета в zero-erp (§14.3.4, I-175…I-179)

Главная копия пакета — `docs/идеи/интеграция_в_zero/результат/parity_kit/`. В zero-erp, в
`apps/backend/scripts/earnings-parity/`, лежат копии `export.sql`, `compare.ts`, `keys.ts` байт в байт, манифест
и скрипт запуска выгрузки (`run-export.ts`, `runner.ts`, `guard.ts`). `export_erp.ts` остаётся здесь.

```bash
# после правки пакета: три файла в zero-erp и MANIFEST.json (версия, sha256) в обе папки
npx tsx packages/backend/scripts/zero-sandbox/parity-sync.ts [--zero <папка zero-erp>]

# сверка без записи: файлы двух папок, оба манифеста и версия в export.sql, compare.ts, export_erp.ts
npx tsx packages/backend/scripts/zero-sandbox/parity-sync.ts --check
```

- Правка формата выгрузки = новая `kit_version` в `export.sql`, `compare.ts`, `export_erp.ts`, затем `parity-sync.ts`.
- Скрипт zero-erp подключается только к `127.0.0.1` / `localhost`, порт `5432`, база `zero_sandbox`, `zero_test_*`
  или `parity_*`; выключателя нет (I-177). Запуск на песочнице, из корня zero-erp (`psql` на машине нет — из контейнера):

  ```bash
  DATABASE_URL='postgresql://erp:<пароль>@127.0.0.1:5432/zero_sandbox' PARITY_SALT='<соль>' \
    pnpm --filter @zero-erp/backend exec tsx scripts/earnings-parity/run-export.ts \
    --out <файл вне репозиториев> --psql "docker exec -i royalty-erp-postgres-1 psql"
  ```

- `level3.ts` по-прежнему исполняет `export.sql` главной копии своим способом; на одной базе два способа дают
  один и тот же файл, кроме строки `exported_at` (I-178).

## Фаза 2: приёмка модуля zero-erp (§14.3.5, I-180…I-185)

Уровень 2 через настоящий код zero-erp: модуль `earnings` над `zero_sandbox` против `calculate()` ERP, байт в байт.

```bash
# песочница с миграцией zero-erp и строками модуля: participant_labels + строки Believe в ClickHouse zero_sandbox (~30 с)
npx tsx packages/backend/scripts/zero-sandbox/transfer.ts --zero-migration --module

# приёмка (~2 мин): код выхода 1 при любом расхождении
NODE_OPTIONS=--max-old-space-size=12288 npx tsx packages/backend/scripts/zero-sandbox/accept-module.ts [--org <id>] [--out <папка>] [--zero <корень zero-erp>]
```

- `module-rows.ts` — два шага `--module`: `participant_labels` одним `INSERT … SELECT` по песочнице (I-180) и таблицы
  `believe_backstage`, `believe_backstage_published` в ClickHouse `zero_sandbox` с DDL из скриптов zero-erp,
  наполненные `INSERT … SELECT` из `believe.rows` (I-181). Это единственная запись в ClickHouse; `believe` только
  читается. Вход адаптера (уровни 1–3) не меняется.
- `accept-module.ts` — сторона ERP (как шаг 1 `compare.ts`), дамп `erp/*.ndjson`, запуск драйвера zero-erp
  (`apps/backend/scripts/earnings-acceptance/dump-engine.ts`) дочерним процессом, сравнение дампов по ключу и по
  sha256. Формат дампа — I-182; он написан в двух репозиториях независимо.
- Драйверу нужны собранные пакеты zero-erp (`packages/royalty-engine/dist`, `packages/shared/dist`) и
  сгенерированный клиент Prisma (`db:generate` после правки `*.prisma`).
- Драйвер подключается только к `127.0.0.1:5432/zero_sandbox` (или `zero_test_*`) и к ClickHouse
  `http://127.0.0.1:8123`, база `zero_sandbox`; обе сессии только на чтение; выключателя нет (I-183).
- Проверка чувствительности руками: изменить значение в `zero_sandbox` (`docker exec -i royalty-erp-postgres-1 psql
  -U erp -d zero_sandbox`), запустить приёмку с `--out <другая папка>`, пересобрать песочницу. Сплит ISRC под двумя
  лейблами меняют в обеих копиях, иначе модуль откажет во входе (D-169).
- Результат и числа — `результат/sandbox.md`, раздел «Приёмка фазы 2».

## Ядро как библиотека на данных zero-erp: три числа (`real/`, вариант «Г», I-198)

Первый шаг: только начисления мастера. Позиции, выплаты и книга — следующий шаг.

```bash
# T (их движок), O (наше ядро на их сплитах), E (ERP на своих данных) и причины каждой разницы; около 3 минут
NODE_OPTIONS=--max-old-space-size=12288 npx tsx packages/backend/scripts/zero-sandbox/real/three-way.ts [--out <папка>] [--no-sensitivity]
```

- `adapter-main.ts` — читает только `parity_*` (копия prod zero-erp, схема ветки `main`) одной транзакцией
  `REPEATABLE READ READ ONLY` с `ROLLBACK` в конце. Таблицы: `labels`, `import_jobs`, `participants`, `tracks`,
  `release_tracks`, `releases`, `splits`, `split_participants`. Имён и алиасов не читает. Упрощения владельца и
  правила для «грязных» данных — именованные опции `MainOptions`; запуск печатает их все.
- Сторож `assertParity`: хост `127.0.0.1` / `localhost`, порт `5432`, база `parity_*`. Отказ проверяет только
  юнит-тест `tests/zero-real-guard.test.ts`; скрипт с чужим адресом не запускать (I-196).
- `their-engine.ts` — сохранённые результаты их движка (`earning_runs`, все кроме `superseded`; незнакомый статус —
  отказ; строки, распределения, снимки сплитов, записанные оверлеи, метки времени треков и версий) и повтор их
  базового правила с переключателями. Правил два, смешивать нельзя: `RUNS_RULE` — как посчитаны сохранённые прогоны
  (месяц продаж, только покрывающая версия); `MAIN_TODAY_RULE` — код `main` сегодня (отчётный месяц и два запасных
  правила). Оверлеи не повторяются.
- `pairs.ts` — пары «ник ERP — участник zero-erp» и «лейбл — лейбл»: повтор спаривания пакета паритета версии 5 над
  теми же двумя файлами выгрузки. Число пар сверяется с `compare/summary.json` пакета; пакет не менялся.
- `three-way.ts` — всё по порядку: E и контроль (строки ERP через `core.ts` против `calculate()`, 0 или отказ), пары,
  O, три итога по лейблу и месяцу, лестница (a) T → O от `RUNS_RULE`, лестница (c) «`main` сегодня → O» от
  `MAIN_TODAY_RULE`, лестница данных (b) O → E, чувствительность опций, счётчики книги zero-erp. Каждая ступень
  проверяет свою причину на трек-месяце; что не прошло — класс `NOT EXPLAINED`. Остаток (b) после последней ступени
  равен 0 по построению (вход равен входу ERP).
- ERP читается сессиями с `default_transaction_read_only = on` (`PGOPTIONS`); ClickHouse — только `SELECT`.
- stdout — счётчики и итоги. Файлы с id и суммами — в `data/mvp-load/integration-zero/2026-11-25-real/three-way/`
  (вне репозитория): `label_months.csv`, `pseudonyms.csv`, `causes_a.csv`, `causes_b.csv`, `causes_c.csv`, `causes_*_label_month.csv`,
  `tracks_a.csv`, `tracks_b.csv`, `tracks_c.csv`, `sensitivity.csv`, `adapter_checks.csv`, `ledger_counters.csv`, `summary.json`.
- Нужны файлы выгрузки пакета паритета (`erp_export.csv`, `zero_export.csv`) в папке `2026-11-25-real/`; другие пути —
  `--erp-export`, `--zero-export`, `--kit-summary`.
- Результат и числа — `результат/real_money.md`.
