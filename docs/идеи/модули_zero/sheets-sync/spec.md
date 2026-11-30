# `sheets-sync`: спецификация для агента

Код zero-erp на голове `53e11f86`; пути от `apps/backend/src/`, если не сказано иное. Ничего не запускалось,
`.env*` не читались. Идентификаторы таблиц и e-mail из README zero сюда не копируются.

## 1. Карта кода

| Папка | Строк (без spec) | Роль |
|---|---|---|
| `google-sheets-sync/` | 15 957 (137 файлов) | контракты, запуск, поставщики данных, форматирование, писатель, уборщик, MCP |
| `google-sheets/` | 0 (1 файл) | пусто |
| `sync-worker/` | 3 964 | отдельный процесс-исполнитель очередей всех синхронизаций, аренда владельца, топология, здоровье |
| `sync-diagnostics/` | 817 | суперадминская диагностика очередей |
| `scripts/gas/{erp-sync,believe-catalog}` | — | Apps Script, привязанный к таблицам (меню, триггеры) |
| `scripts/google-sheets/*.py` | — | локальные прототипы форматирования, `gas-sync.py` (pull/push кода GAS), `sheet_integrity.py` |
| `google-sheets-sync/china-payment-requests-backup.ts` + `apps/backend/scripts/backup-google-sheets-china-douyin-payment-requests.ts` | — | резервная копия листа заявок «Оплаты Китай» (`../marketing/`) |
| `apps/backend/scripts/upsert-google-sheets-*-contract.ts` | — | 17 скриптов, создающих контракты в базе prod (по умолчанию выключенными) |
| фронт `features/settings/sync/google-sheets/*` | 2 966 | страница контрактов (таблица), простая страница, проверка листа |

### Маршруты (`google-sheets-sync/google-sheets-sync.controller.ts`, `@UseGuards(JwtAuthGuard)`, префикс `/google-sheets-sync`)

Право в скобках проверяется `GoogleSheetsSyncPermissionsService.assertGoogleSheetsPermission`:
`GET providers`, `GET credentials/status`, `GET diagnostics`, `GET runtime/health` (`…view`); `GET policy-snapshot` (`…manage`);
`POST sheets/resolve` (`…view`); `GET source-catalog/databases`, `…/:database/tables`, `…/:table/template`, `…/:table/columns` (`…view`);
`POST contracts/validate-draft` (`…manage`), `POST contracts/preview-draft` (`…view`); `GET contracts`, `POST contracts`,
`PATCH contracts/:id`, `DELETE contracts/:id` (`…view` / `…manage`); `GET contracts/:id`, `GET contracts/:id/history`,
`GET contracts/:id/history/:version` (`…view`); `POST contracts/:id/rollback` (`…rollback`); `POST contracts/:id/preview-data`,
`POST contracts/:id/preview-sheet`; `GET contracts/:id/diagnostics`, `GET contracts/:id/compile-preview`,
`POST contracts/:id/test-connection` (`…view`); `POST contracts/:id/run` (`…run` + `assertFinanceImportContractPermission`,
строки 525-534); `GET runs`, `GET runs/:id`, `GET runs/:id/live` (`…view`).

MCP (`google-sheets-sync-mcp.controller.ts`, `GoogleSheetsSyncMcpApiKeyGuard`, префикс `/google-sheets-sync/mcp`): те же чтения,
`validate-draft`, `preview-*`, `run`, `rollback`, каждое требует ещё `settings.sync.google_sheets.mcp`.
Второй путь импорта Main в обход контрактов: `finance-sheet-preview.controller.ts:15-28` — `POST /finance/imports/google-sheet/preview`
(`JwtAuthGuard, LabelContextGuard, PoliciesGuard`, `can('create', 'FinanceImportBatch')`), читает `'<лист>'!A:Z` любой таблицы
(`finance-sheet-preview.service.ts:30`) и создаёт партию; подтверждение — `POST /finance/imports/:id/confirm`
(`finance/finance.controller.ts:129`, модуль `../finance-ops/`).
Прочие: `GET /sync/diagnostics` (суперадмин), `GET /sync/worker/live|ready|diagnostics`, `/sync/worker/topology`
(`GET status`, `POST quiesce|abort|commit|activate|report-runtime`).

### Очереди и расписания

- `google-sheets.sync`, задание `google-sheets-sync-run`, `concurrency: 2` (`google-sheets-sync.processor.ts:15`).
- Расписание контракта: `google-sheets-sync-scheduler.service.ts:35-52` — `upsertJobScheduler` с `cronExpression` только если
  `enabled && !deletedAt && cron`; иначе `removeJobScheduler`.
- Уборщик `google-sheets.reaper`, cron `3-59/10 * * * *` (`google-sheets-sync.constants.ts`): зависшие `running`, блокировки,
  восстановление автопересчёта формул, догоняющие запуски.
- Блокировки Redis: `sync-lock:google-sheets…`, на таблицу — ожидание до 45 мин, TTL 30 мин с пульсом.
- `sync-worker/sync-family.registry.ts`: семейства очередей (Believe, Sheets, imports, earnings, external-api, Sentric, MLC,
  abuse, fake-probe, ai, telegram-poller…) исполняются процессами `sync-worker`/`sync-worker-echo` (`docker-compose.prod.yml`).

## 2. Модель данных

- `GoogleSheetsSyncContract` (`google_sheets_sync_contracts`): `slug @unique`, `name`, `labelId?`, `spreadsheetId`, `sheetName`,
  `providerKey`, `providerParams Json`, `syncMode (full_replace)`, `direction (export_to_sheet|import_from_sheet)`, `readRange`,
  `importMode (preview_only|auto_confirm_mapped)`, `confirmPolicy (manual_review_required|auto_confirm_when_clean)`,
  `replacePolicy (append_only|replace_previous_import)`, `syncPolicy Json`, `headerRow`, `dataStartRow`, `dataColumnCount`,
  `performanceProfile (standard|heavy)`, `writePauseMs`, `cronExpression`, `enabled (false)`, `deletedAt/By/Reason`, `lastSyncedAt`.
  Уникальность `(spreadsheetId, sheetName, providerKey)`; живой лист принадлежит одному контракту (`google-sheets-tab-ownership.ts`,
  advisory-блокировка транзакции).
- `GoogleSheetsSyncRun` (`google_sheets_sync_runs`): `status (running|success|failed|cancelled)`, `triggeredBy (manual|cron)`,
  `triggeredById`, `rowsWritten`, `errorMessage`, `stats Json`, `contractSnapshot Json`.
- `GoogleSheetsSyncContractVersion`: `version` (уникально в контракте), `changeType (create|update|delete|rollback|system)`,
  `actorType (user|mcp|system)`, `source (ui|api|mcp|script|migration|system)`, `requestId`, `ipAddress`, `userAgent`,
  `beforeSnapshot`, `afterSnapshot`, `diff`, `reason`. Снимки чистятся от ключей `secret|token|password|credential|private|api_key`
  (`google-sheets-sync-redaction.ts:3`).
- `GoogleSheetsSyncContractAuditEvent`: `action (preview_data|preview_sheet|run|rollback|mcp_tool)`, `success`, `durationMs`, `metadata`.
- Импорт финансов пишет в `FinanceImportBatch` (`sourceType google_sheet`, `status draft|previewed|confirmed|failed|cancelled`,
  `syncRunId`) и `FinanceImportRow` (`rawValues`, `rowHash`, `status pending|mapped|unmatched|ambiguous|duplicate|review_required|imported|skipped|failed`,
  `rawNickname`, `matchedParticipantId`, `direction`, `category`, `amount Decimal(14,2)`, `periodMonth`, `occurredOn`, `recoupable`,
  `counted`, `financialEntryId`); уникальность `(batchId, rowHash)`, `(batchId, externalId)`.

## 3. Поставщики (ключи `providerKey`)

Выгрузка в лист (`export_to_sheet`): `distribution.releases`, `viberate.tracks`, `viberate.streams_monthly`, `viberate.label_daily`,
`viberate.track_monthly`, `viberate.track_snapshot`, ключи каталога Believe и сплитов каталога (`believe-catalog.provider.ts`,
`catalog-splits.provider.ts`), четыре Sentric (`sentric-catalog.providers.ts`: артисты, треки, аккаунты, мета), четыре SP RU Digital,
abuse (инциденты, нарушения), `mlc` split works, `scouts.demos`, `scouts.kpi_summary`, `scouts.leaderboard_reviewers`,
`scouts.leaderboard_scouts`, `source_catalog.table_export` (любая таблица по шаблону; так выгружаются маркетинговые
«Основные оплаты», промо-расходы, оплаты Китай), три `demo.*`.

Импорт из листа (`import_from_sheet`): `finance.income_expense`, `abuse.incident_decisions`, `abuse.violation_decisions`,
`abuse.review_decisions`, `mlc.split_work_decisions`. Любой другой импорт отвергается (`google-sheets-sync-permissions.service.ts`,
`assertFinanceImportContractPermission`).

## 4. Правила импорта Main (`finance.income_expense`)

- Второй путь — маршрут предпросмотра (§1): тот же разбор, без контракта и cron; партия ждёт подтверждения.
- Фактически: в дампе prod 2026-11-25 `financial_entries` 13 413 строк, из них `finance_import` 11 530 (`../finance-ops/spec.md`).
- Контракт создаётся скриптом `apps/backend/scripts/upsert-google-sheets-finance-income-expense-contract.ts`: slug
  `finance-income-expense-0to8-main`, лист `INCOME / EXPENSE` (переопределяется `FINANCE_IMPORT_SHEET_NAME`, стр. 34 — в prod
  лист мог называться иначе), `readRange A:Z`, `importMode preview_only`,
  `confirmPolicy manual_review_required`, `replacePolicy append_only`, `syncPolicy.rowLimit 5000`, `cron null`, `enabled false`.
- `providers/finance-income-expense.provider.ts`: нужен `labelId` контракта и пользователь (`triggeredById` или
  `providerParams.createdByUserId`, стр. 55-58); ники → участники по индексу алиасов лейбла (стр. 63, 220);
  дубли по хэшу строки (стр. 71, 317); при `replace_previous_import` прошлый импорт снимается (стр. 82, 236), посчитанные
  записи защищены гардом cutover (стр. 265); автоподтверждение только если нет строк на проверку и строка полная (стр. 104-138).
- Разбор `finance/finance-income-expense-sheet.parser.ts`: колонки по синонимам — `IGNORE Reports` (стр. 68), Nickname/артист (69),
  Type/тип (70), Category (73: `royalties|publishing|advance|advertising|sample|other`), AMOUNT (75), Date/period (77),
  `ОБНУЛИТЬ ADS расход` (130), Comment; `advertising` → источник `ad_expense`.
- Право: `settings.sync.google_sheets.run` на любом лейбле + `finance.calculations.manage` на лейбле контракта.

## 5. Секреты и внешние системы (только имена)

`GOOGLE_SHEETS_SERVICE_ACCOUNT_FILE` (файл ключа, `google-sheets-api.service.ts:233-257`), `GOOGLE_SHEETS_SYNC_ENABLED`,
`GOOGLE_SHEETS_MCP_API_KEY`, `GOOGLE_SHEETS_MCP_READ_ENABLED`, `GOOGLE_SHEETS_MCP_SIDE_EFFECTS_ENABLED`, `GOOGLE_SHEETS_MCP_USER_ID`,
`GOOGLE_SHEETS_RATE_{READ,WRITE,BATCH}_RPS`, `GOOGLE_SHEETS_RATE_{MIN_RPS,MAX_MULTIPLIER}`, `GOOGLE_SHEETS_AIMD_*`,
`GOOGLE_SHEETS_API_COOLDOWN_CAP_SEC`, `SYNC_WORKER_ROLE`, `SYNC_WORKER_OWNER`, `SYNC_TOPOLOGY_PHASE`,
`SYNC_WORKER_ALERTS_WEBHOOK_URL`, `SYNC_WORKER_ALERT_TELEGRAM_IDS`, `CI_DEPLOY_NOTIFICATIONS_TELEGRAM_IDS`.
Скрипты GAS работают от OAuth-учётки сотрудника, Python-прототипы — от сервисного аккаунта и smoke-пользователя prod API.
Побочные эффекты: запись в Google Таблицы (полная замена листа), сообщения Telegram о сбоях воркера.

## 6. Что уже есть в ERP

| zero | ERP |
|---|---|
| импорт Main INCOME / EXPENSE из Google | xlsx Main читается read-only: `packages/backend/scripts/mvp/readmain.py` (лист `INCOME  EXPENSE`), `build_main.py`, `extract-main-ads.py`; загрузка операций `npm run mvp:load -w @erp/backend -- main --apply` (D-226, D-295); сверка `scripts/reconcile/main_finance.py`, `main-by-nick.ts`, `classify.py` (D-295) |
| запись строк Main в финансовую книгу | `mvp:load main` пишет методом фасада `createOperation(... migration: true)` (`scripts/mvp/steps-main.ts:195-202`, D-226, D-295), сухой прогон по умолчанию |
| загрузка файла операций | отдельный путь: `POST /settlements/operations/import` (`facade/operation-import.ts`, D-173, каждая строка `migration: true`, аудит) |
| ник → участник по алиасам | ник → псевдоним, ручные правки `nick_overrides.py`, `apply-link-fixes.ts` (D-295) |
| реклама из колонки `ОБНУЛИТЬ ADS расход` | `scripts/mvp/steps-ads.ts` (процент возврата 100 % / 0 %), модуль `ads` (D-155…D-157); реклама zero — D-309/D-310 |
| выгрузка в листы для людей | CSV/JSON кнопкой: `GET /owners/payroll` (json или csv, `api/routes/aggregates.ts:19`), выгрузки страниц фронта |
| журнал версий контракта | модуль `audit` (каждая запись API) |

Разница по сути: zero может перечитывать лист по cron и дописывать в книгу; ERP загружает Main осознанно, сухим прогоном,
с проверкой «A = B + C + наше» и сверкой по псевдонимам. Автоматическое чтение Main в ERP не нужно, пока Main ведётся
вручную и перезагрузка операций — решение владельца (рецепт D-295).

## 7. Открытые вопросы владельцу

1. Каким путём шли 11 530 строк `finance_import` книги zero — контрактом или маршрутом предпросмотра — и импортируется ли
   Main в zero до сих пор? (Владелец смотрит своей сессией: `GET /api/google-sheets-sync/contracts`, партии импорта финансов.)
2. Какие листы, которые наполняет zero, люди реально читают каждый день? Они переживут заморозку zero только пока жив zero.
3. Нужно ли ERP читать Main из Google напрямую (вместо скачанного xlsx)? Если да — у ERP появится секрет сервисного аккаунта.
4. Есть ли в Main решения людей (ручные колонки), которые нужно читать в ERP, кроме INCOME / EXPENSE?
