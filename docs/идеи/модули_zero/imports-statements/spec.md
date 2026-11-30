# Спецификация: zero-erp `imports`, `statements`, `clickhouse` и финализатор `believe/royalty-reports`

`BE` = `zero-erp/apps/backend/src`; `schema.prisma` = `zero-erp/apps/backend/prisma/schema.prisma`. Код только
читался. Расчёт zero (earnings, royalty-engine) не описан.

## 1. Маршруты HTTP

### 1.1. `ImportsController`, префикс `imports` (`BE/imports/imports.controller.ts`)

Стражи: `JwtAuthGuard`, `LabelContextGuard`, `PoliciesGuard`; по умолчанию `can('read','ImportJob')` (:50-52); лейбл
берётся из `@CurrentLabel`.

| Метод и путь | Строка | Право | Что делает |
|---|---|---|---|
| POST `upload-init` | :59 | create | Создаёт ImportJob, multipart-загрузку S3 и presigned-адреса частей |
| POST `upload-complete` | :69 | update | Переводит `initiated→uploaded`, ставит в очередь предпросмотр (`imports.service.ts:342-385`) |
| GET `:id/missing-parts`, GET `:id/part-urls?from&to` | :78, :83 | read | Докачка, не больше 1000 адресов (`imports.service.ts:429`) |
| GET `/`, POST `server-side-rows`, `find`, `export-ticket` | :92-118 | read | Список импортов (AG Grid) |
| GET `:id` | :141 | read | Карточка импорта |
| GET `:id/rows`, POST `:id/server-side-rows`, `:id/find` | :146-165 | read | Строки ClickHouse; только для статуса `loaded` (`imports.service.ts:945,968,994`) |
| GET `:id/errors` | :175 | read | Ошибки строк |
| POST `:id/confirm` | :185 | update | Начать загрузку (`imports.service.ts:640`) |
| POST `:id/cancel` | :191 | update | Отменить (`imports.service.ts:673`) |
| DELETE `:id` | :197 | delete | Удалить (`imports.service.ts:748`) |

### 1.2. `ImportsDiagnosticsController`, префикс `sync/imports` (только суперадмин)

- GET `diagnostics`, `published`, `months?labelId`, `jobs/:id`.
- POST `reconcile {apply?}`: восстановление после сбоя; без `apply === true` это сухой прогон (:38-42).

### 1.3. `RoyaltyReportsController`, префикс `sync/believe/royalty-reports`

- Права: чтение `read ImportJob`, запись `update ImportJob`.
- Маршруты:
  - GET `status`;
  - POST `holds` (повтор — 409 `already_held`, `royalty-reports.service.ts:123-150`);
  - DELETE `holds/:id`;
  - POST `versions/:id/retry {override?}` (только из `conflict|failed|rejected|fetch_failed`, `royalty-reports-ops.ts:74-83`);
  - POST `versions/:id/adopt` (`ops.ts:85-101`);
  - POST `periods/restore` (`service.ts:238-320`).

### 1.4. Фронтенд и права

- Маршруты фронта (`apps/frontend/src/App.tsx:410-445`): `/imports`, `/imports/believe-auto`, `/imports/:id` требуют
  `imports.view`; `/imports/new` требует `imports.write`.
- Права заданы в `BE/common/casl/casl-ability.factory.ts:450-454`.

## 2. Модель данных

### 2.1. `ImportJob` (`schema.prisma:4832`)

- Уникальность `@@unique([labelId, platform, fileHash])` (:4872).
- Платформа (`ImportPlatform`) одна: `believe`.
- Источник (`ImportJobSource`): `manual`, `believe_auto`.
- Статусы (`ImportJobStatus`, :4813):
  - основной путь: `initiated → uploaded → previewing → ready → loading → verifying → loaded`, после замены — `replaced`;
  - отмена: `cancelling → cancelled`;
  - ошибка: `failed`.
- Поля: `fileHash`, `reportingMonth`, `previewSample`, `previewWarnings`, `totalRowsEstimate`, `loadGeneration`
  (отсечка устаревших заданий), `verifiedAt`, `publishGuard` (JSON: `expectedPublishedJobId`, `expectedNetRevenue`,
  `allowEarningsReplace`), отпечаток итогов.

### 2.2. Остальные таблицы

- **`ImportJobError` (:4879):** номер строки, тип ошибки, сообщение.
- **`BelieveRoyaltyReportVersion` (:5031):**
  - уникальность `(labelId, accountId, idReport, reportHash, contentHash)`;
  - статусы (:5015): `observed, fetch_failed, rejected, unchanged, held, would_import, conflict, submitting, importing,
    retry_wait, published, failed`;
  - поля: `revenue` Decimal(12,2) (выручка из списка Believe), `zipHash`, `archiveKey`, `importJobId`,
    `expectedPublishedJobId`, `adoptedImportJobId`, `conflictReason`, `override`, `attempts`, `nextAttemptAt`,
    `netDiff`.
- **`BelieveRoyaltyReportHold` (:5073):** заморозка месяца для аккаунта; причина по умолчанию `operator`.
- **`FinanceImportBatch` / `FinanceImportRow` (:4643, :4672):** импорт финансовых строк другого вида, к отчётам Believe
  не относится. Не исследовался подробно (см. `../finance-ops/`).
- **`Statement` (:3762):**
  - ключ `(labelId, earningRunId, currency, beneficiary)`;
  - поля: `revision`, `previousStatementId`, `bookAmount` Decimal(14,2), `detailFingerprint`, `contentFingerprint`.
- **Связанные с `Statement`:**
  - `StatementLine` (:3797): `exactRevenue`, `rate`, `exactEarning` Decimal(18,12), `ruleKind`, версии
    правил и договоров, `bucket`;
  - `StatementTransfer` (:3827), `StatementRuleTotal` (:3852), `StatementEvent` (:3872).

### 2.3. ClickHouse

DDL применяется вручную скриптами. `BE/imports/scripts/clickhouse-bootstrap.service.ts` только проверяет, что таблицы
существуют.

- **`believe_backstage`** (`apps/backend/scripts/migrate-clickhouse-believe-v2.ts:219-251`):
  - колонки: 21 колонка отчёта плюс `label_id UUID` и `import_job_id UUID`;
  - деньги `Decimal(18,12)`, ставка `Decimal(9,8)`, `quantity Int32`;
  - `MergeTree`, `PARTITION BY toYYYYMM(reporting_month)`, `ORDER BY (reporting_month, label_id, sales_month,
    platform, isrc)`.
- **`believe_backstage_published`** (`scripts/migrate-clickhouse-believe-published.ts:20-29`):
  - `ReplacingMergeTree(published_at)`, `ORDER BY (label_id, platform, reporting_month)`;
  - это индекс публикации: читатели соединяют с ним с `FINAL` (`BE/imports/loaders/believe-clickhouse.repository.ts:22-45`).

## 3. Бизнес-правила (с местом в коде)

### 3.1. Формат файла

- **Заголовок CSV:** разделитель `;`, ровно 21 колонка в фиксированном порядке (`BE/imports/parsers/believe-csv.parser.ts:22-44`).
- **Даты и числа:** даты `YYYY/MM/DD` (иначе `bad_date`); деньги — по шаблону `^-?\d+(\.\d+)?$`, пустое значение = `0`;
  количество — целое со знаком.
- **Месяц из имени файла:** `..._<YYYY-MM-DD>_<YYYY-MM-DD>.csv` (`believe-csv.parser.ts:203-213`).

### 3.2. Загрузка

- **Повтор файла** (`imports.service.ts:258-292`):
  - живая `initiated`-загрузка продолжается (докачка);
  - `cancelled` / `failed` или `initiated` старше 6 часов отбрасывается;
  - иначе — 409 с `existingJobId`.
- **Один месяц на файл** — проверяется дважды: при предпросмотре (`BE/imports/queues/preview.processor.ts:95-111`) и
  при проверке (`import-lifecycle.service.ts:220-227`).
- **Чужой лейбл в строках** — только предупреждение (`preview.processor.ts:114-128`).
- **Блокировка месяца при загрузке:**
  - advisory lock по `hashtext(label:platform:month)`;
  - если в месяце другой импорт `loading`/`verifying` — 409;
  - `loadGeneration++` (`import-lifecycle.service.ts:50-71,104-176`).
  - Устаревшее задание отбрасывается по номеру поколения (`queues/loading.processor.ts:62-73`).

### 3.3. Проверка и публикация

- **Проверка** (`import-lifecycle.service.ts:199-246`):
  - нет отклонённых строк (одна плохая строка проваливает весь файл, :208-210);
  - число разобранных строк = вставленные = число в ClickHouse;
  - месяц один и равен `reportingMonth`;
  - нет строк чужого лейбла или импорта;
  - отпечаток `{rowCount, sumNetByCurrency, sumQuantity, aggregateHash}` (`import-fingerprint.ts:58-79`).
- **Сверка с Believe:** net в одной валюте и в пределах 0,01 от выручки Believe, иначе `revenue_mismatch`
  (`import-publish-guard.ts:21-29`). Работает только для автоимпорта: выручка берётся из списка Report Manager.
- **Публикация** (`publishVerified`, `import-lifecycle.service.ts:248-366`):
  - одна транзакция под блокировкой месяца;
  - текущий опубликованный импорт должен совпасть с ожидаемым, иначе `published_changed`;
  - если есть расчётные прогоны и нет `allowEarningsReplace`, отказ `earnings_exist` (:287; функция
    `BE/earnings/has-earning-runs.ts:19-34`);
  - старый импорт → `replaced`, новый → `loaded`;
  - затем в ClickHouse обновляется индекс опубликованных; если это не удалось, PostgreSQL откатывается (:369-430);
  - старые строки удаляются из ClickHouse (:451-479);
  - ставится задание поиска саблейблов.

### 3.4. Возврат, отмена, удаление

- **Возврат заменённой версии** (`royalty-reports.service.ts:238-320`, `imports.service.ts:574-638`). Нужно:
  - архив с тем же хешем;
  - завершённое удаление строк в ClickHouse (иначе `cleanup_pending`);
  - временная заморозка с причиной `restore`.
- **Отмена:** зависит от статуса; для `loading`/`verifying`/`loaded` — через очередь `imports.cancelling`, которая
  удаляет строки ClickHouse и файл S3 (`imports.service.ts:673-746`).
- **Удаление:** запрещено во время работы; `ALTER TABLE … DELETE`, удаление индекса, файла S3 и строки
  (`imports.service.ts:748-796`).

### 3.5. Автоимпорт (финализатор)

- **Выбор отчёта:** только `Full catalog single report`, `isDone`, `statusDisplay='success'`, `dateFrom=dateTo`
  (`royalty-reports-discovery.ts:156-163`).
- **Окно:** 3 месяца (`BELIEVE_ROYALTY_REPORTS_LOOKBACK_MONTHS`).
- **Решение по версии** (`discovery.ts:294-365`):
  - `unchanged`, если тот же хеш;
  - `unconfirmed_published`, если месяц загружен вручную и не «принят»;
  - `earnings_exist`;
  - `known_version_revert`;
  - `override` снимает три защиты.
- **Автоподтверждение** готового импорта и повторы через 15 минут, 1 час, 4 часа — не больше 3 попыток
  (`royalty-reports-finalizer.ts:9-10,236-294`).

### 3.6. Выписки

- Пишутся только `StatementProjectionService.publish`, а его вызывает `BE/earnings/reconcile-settlement.service.ts:156-178`
  после проведённого `EarningRun`. Без расчёта zero выписок нет.

## 4. Переменные окружения (только имена)

- Импорт: `IMPORTS_PART_SIZE_MB`, `IMPORTS_BATCH_SIZE`, `IMPORTS_SKIP_CH_BOOTSTRAP`.
- ClickHouse: `CLICKHOUSE_HOST`, `CLICKHOUSE_PORT`, `CLICKHOUSE_USER`, `CLICKHOUSE_PASSWORD`, `CLICKHOUSE_DATABASE`.
- S3: `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_PRESIGN_EXPIRES_SECONDS`,
  `S3_FORCE_PATH_STYLE`.
- Автоимпорт: `BELIEVE_ROYALTY_REPORTS_*`.
- В `docker/clickhouse/init-db.sh:3` пароль ClickHouse записан открытым текстом (значение не копировалось).

## 5. Сравнение с ERP

| zero | ERP | Где | Разница |
|---|---|---|---|
| Загрузка через S3 multipart + предпросмотр + подтверждение | потоковая загрузка одним запросом | `POST /sources/believe` (`src/api/operations.ts:1152-1155`), `src/modules/sources/loader.ts` | у нас нет шага «подтвердить», загрузка сразу |
| Разбор 21 колонки | то же | `src/modules/sources/believe-format.ts` | у нас есть ещё zip и разбор имени файла `<reportId>_<account>_<from>_<to>` (:46-59); аккаунт берётся из имени и должен принадлежать лейблу (D-169) |
| `believe_backstage` (`label_id`, `import_job_id`) | `believe.rows` (`file_id`) | `migrations/clickhouse/0001_believe.sql` | у нас партиция `(месяц, file_id)` и замена через `ATTACH PARTITION` (D-108); деньги `Decimal(38,12)` против `Decimal(18,12)` |
| Индекс опубликованных | реестр `public.source_files`, статус `loaded` | `src/modules/sources/registry.ts` | чтение всегда начинается с реестра (`file_id IN …`) |
| Отпечаток и проверка перед публикацией | контрольная сверка с итогами файла; при ошибке стадия удаляется, статус `failed` | `loader.ts` (D-112) | равноценно |
| Повтор файла 409 | `duplicate_file` (sha256), `duplicate_period` (аккаунт + месяц) | `registry.ts:140` | у нас ключ — аккаунт, у zero — лейбл и хеш |
| Замена месяца, `replaced`, возврат | **нет**: статус `superseded` и `DROP PARTITION` есть в хранилище, API нет | миграция `0001_source_files.sql:38-39`, `columnar.ts:257`; D-112 | перенести |
| Защита «есть расчёт» | **нет** | снимок выплаты хранит **все** загруженные файлы книги лейбла на момент выплаты (`src/facade/payouts.ts:313-319`) | наша защита — «файл есть в снимке выплаты»: грубее, чем «есть деньги владельца»; сброс операций (D-226) удаляет снимки и снимает её |
| Заморозка месяца | нет | — | не нужна при ручной замене |
| Ошибки строк в таблице | одна ошибка проваливает файл, сообщение в ответе | `loader.ts` | достаточно |
| Просмотр строк импорта | `GET /sources/lines`, фасеты (D-113) | страница «Источники» `packages/frontend/src/pages/reference/sources/` | у нас богаче |
| Выписки | баланс и снимок выплаты | `facade/balance.ts`, `payouts.ts` | выписки zero не переносятся |

## 6. Открытые вопросы владельцу

1. Если Believe перевыпускает отчёт за уже **выплаченный** месяц или за месяц до среза «Кабинет 15.10», что делать:
   запрещать замену, заменять и показывать разницу как поправку, или заменять с подтверждением администратора?
   По умолчанию (план): месяц отчёта `<` `master_to` среза лейбла файла — отказ `409 before_cut`; выплаченный — только отдельной операцией
   подтверждения с правом `approve`.
2. Нужно ли возвращать заменённую версию, или достаточно хранить её копию в `<dataDir>/orgs/<id>/files/sources`?
3. Есть ли в zero опубликованные месяцы, которых нет в ERP, или файлы с другим sha256 за тот же месяц? Это покажет
   сверка из `план.md`, этап 1.
