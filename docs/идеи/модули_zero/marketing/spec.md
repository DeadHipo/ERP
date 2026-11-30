# marketing (zero-erp) — спецификация для агента

Источник: `/Users/nearlydeadhipo/Desktop/0to8/zero-erp`, ветка `feature/erp-balance`; файлы маркетинга совпадают с
`main` (`69e40afb`; откат оплат — коммит `e6c53aee`, задача 06 — на `main`). Пути ниже относительно
`apps/backend/src/`, если не сказано иное. Номера строк — на этом состоянии; перед работой сверить `grep`-ом.

Граница: `marketing/`, `sp-ru-digital/`, фронт `apps/frontend/src/features/marketing/{promo-expenses,payment-operations,sp-ru-digital}`.
Расчёт денег zero-erp не описывается. Связанный модуль: `../finance-ops/` (реклама в книге `financial_entries`,
импорт раскладки `ad-expense-tracks`).

## 1. Где лежат данные

Две базы через `DatabaseHubService` (`database-hub/database-hub.service.ts`):
- `this.db.dataware` — внешний Postgres dataware (`dataware/dataware.module.ts:36-38`: `DATAWARE_HOST`,
  `DATAWARE_DATABASE` по умолчанию `default_db`). Таблицы **не описаны в Prisma** zero-erp, SQL написан руками.
- `this.db.erp` — база zero-erp (Prisma `prisma/schema.prisma`).

### 1.1 dataware (только колонки, известные по коду)

`promo_expenses` — порядок колонок в `packages/shared/src/marketing/marketing-grid-columns.ts:2-48` («minus `deleted`»):
`id, coda_row_id, telegram_manager_nickname, telegram_manager_id, rate, currency, promo_link, promo_date, parsing_date,
promo_platform, permanent_video_link, raw_track_title, raw_artist_name, video_id, profile_id, profile_name,
spotify_track_title, spotify_artist_name, spotify_isrc, spotify_upc, views, likes, comments, shares,
last_snapshot_date, created_in_coda, duplicate, original_sound, created_at, updated_at, profile_link, snapshots_count,
json_data, sound_url, label, music_id, force_edit, unavailable, audd_recognition, shazam_recognition, apify_info,
spotify_isrc_formatted, track_title_canonical, raw_title_source, douyin_id` + `deleted` (+ `tenant_slug`, см. ниже).

`payment_operations` — `marketing-grid-columns.ts:59-98`: `id, coda_row_id, payee_email, date_of_request, status, cost,
currency, payment_cost, payment_currency, payment_date, payment_usd_value, account_url, payment_platform,
promo_platform, promotional_quantities, comment, telegram_manager_nickname, telegram_manager_id, task_id, profile_id,
profile_name, currency_conversion_date, payment_currency_conversion_date, created_at, updated_at, usd_value, label,
source, douyin_id, track_title, files, enrichment_status, profile_link, message_to_send, assigned_owner_telegram_id,
assigned_owner_nickname, deadline_date, creation_source` + `deleted`, `tenant_slug` (пишется при создании:
`payment-operations-mutation.util.ts:163-169`).

`managers` — `id, telegram_id, nickname, name` (`payment-operations.service.ts:1209-1246`).

`sp_ru_digital_*` — `sp_ru_digital_daily_streams`, `_daily_streams_detail`, `_comparison_snapshots`,
`_demographics_snapshots`, `_release_snapshots` (`sp-ru-digital/sp-ru-digital.constants.ts` `SP_RU_DIGITAL_TABLE`),
`sp_ru_digital_catalog`, `sp_ru_digital_catalog_spotify`, `sp_ru_digital_ingest_runs`, `_ingest_files`,
`_ingest_file_errors` (`sp-ru-digital/sp-ru-digital.store.ts`).

Кто пишет строки `promo_expenses` и большую часть `payment_operations`: внешние боты (в репозитории zero-erp кода
вставки в `promo_expenses` нет; `docs/tasks/06_payment_ops_rollback_gaps/research.md`: «Строку создаёт бот в базе
dataware»). zero-erp вставляет только заявки, созданные в ERP (`creation_source = 'ERP'`).

Лейбл строки: `common/bot-row-tenant.ts:25-29` `BOT_ROW_CANONICAL_TENANT_SQL` — `tenant_slug`, иначе `label`, пустой
или `-` = `0to8`.

### 1.2 База zero-erp (Prisma)

- `PaymentOperationVersion` → `payment_operation_versions` (`schema.prisma:4588-4604`: 4588 — комментарий, 4589 — `model`): `payment_operation_id`
  (id строки dataware, без FK), `version` (`@@unique([paymentOperationId, version])`), `changed_by_id` → User,
  `change_type` (`PaymentOperationChangeType`: create / update / delete / rollback …), `snapshot` Json (полная строка).
- `PaymentOperationActionCounter` → `payment_operation_action_counters` (`schema.prisma:4607-4615`): `pay_count`,
  `send_message_count` по id строки.

## 2. HTTP (префикс приложения `/api`)

Все контроллеры: `JwtAuthGuard`; маркетинговые — ещё `LabelContextGuard`, `PoliciesGuard` (CASL), `@TenantScoped`.

`marketing/marketing.controller.ts`:
| Метод | Путь | Право | Что |
|---|---|---|---|
| GET | `/marketing/diagnostics` (`:66`) | `read Label` | проверка таблиц dataware |
| GET | `/marketing/filter-values` (`:78`) | `read Label` или чтение оплат | различные значения колонки для фильтра |

`marketing/promo-expenses.controller.ts` (класс: `read Label`):
| POST | `/marketing/promo-expenses/server-side-rows` | `read Label` | страница AG Grid (чтение с телом) |
| POST | `/marketing/promo-expenses/export-ticket` | `read Label` | билет потоковой выгрузки |
| POST | `/marketing/promo-expenses/find` | `read Label` | поиск совпадений |

`marketing/payment-operations.controller.ts` (класс `@Controller('marketing/payment-operations')`, `:85`; права по
методу, scope `rest` → субъект `MarketingPaymentOperation`, `china` → `MarketingPaymentOperationChina`,
`payment-operations-access.ts:15-40`):
| GET | `manager-candidates` (`:107`) | чтение любого scope | менеджеры из dataware |
| GET | `stats` (`:123`) | чтение scope запроса (по умолчанию `rest`) | счётчики по статусам за период |
| GET | `:id/files` (`:154`) | чтение scope строки | файлы с подписанными ссылками S3 |
| GET | `:id/history` (`:178`) | чтение scope строки | версии (или черновик-база, если версий нет) |
| POST | `:id/rollback` (`:206`) | manage scope строки | откат к версии `{version}` |
| POST | `:id/restore` (`:236`) | manage scope строки | восстановить мягко удалённую |
| POST | `server-side-rows` (`:264`) | чтение `dto.scope` | страница таблицы |
| POST | `find` (`:293`) | чтение | поиск |
| POST | `export-ticket` (`:319`) | чтение | выгрузка |
| POST | `` (`:365`) | manage `dto.scope` | создать заявку |
| POST | `:id/send-message` (`:389`) | manage scope строки | multipart: сообщение + до 10 файлов |
| POST | `:id/pay` (`:425`) | manage scope строки | multipart: «Оплачено» |
| PATCH | `:id` (`:458`) | manage scope строки | правка полей |
| DELETE | `:id` (`:488`) | manage scope строки | мягкое удаление |

`sp-ru-digital/sp-ru-digital-catalog.controller.ts:22-27`: GET `/marketing/sp-ru-digital/catalog` (`read Label`,
нужен выбранный лейбл). `sp-ru-digital/sp-ru-digital-diagnostics.controller.ts:34-35` (`SuperAdminGuard`,
`/sync/sp-ru-digital`): GET `diagnostics`, POST `catalog/refresh`, POST `catalog/backfill-covers`, POST `run`.

Права приложения (`packages/shared/src/permissions/index.ts:54-60`): `marketing.view`, `marketing.manage`,
`marketing.payment_operations.view|manage`, `marketing.payment_operations_china.view|manage`. Роли: `MARKETING_HEAD`,
`MARKETING_HEAD_CHINA`, `MARKETING_CHINA`, `DOCUMENTS_PAYMENT_MANAGER` и др. (`:186-228`). Экраны фронта —
`apps/frontend/src/App.tsx:327-385` (`RoleRoute` по этим правам), меню `constants/sidebar.ts:165-199`.

## 3. Бизнес-правила (с местом в коде)

Промо-расходы:
- Только чтение; в zero-erp нет ни одной записи в `promo_expenses`.
- Без выбранного лейбла список пуст: `appendSelectedLabelWhere(..., { required: true })`
  (`promo-expenses.service.ts:104-108`, `:164-168`); «все лейблы» разрешены декоратором `@AllowAllLabelsList`.
- Удалённые скрыты: `deleted IS NOT TRUE` (`marketing-dataware-ssrm.util.ts` `buildActiveWhereClause`).
- Раздел может быть закрыт для лейбла настройкой членства: секция `marketing_promo` (`promo-expenses.service.ts:79-86`).
- Группировка/pivot AG Grid отвергаются пустым ответом (`guardEnterpriseGrouping`). Страница ≤ 10 000 строк
  (`MARKETING_MAX_PAGE_TAKE`).
- Полей «дубль» (`duplicate`) и «недоступно» (`unavailable`) zero-erp не применяет: это колонки для чтения. Наш D-309
  такие строки пропускает (`ERP/packages/backend/src/facade/zero-ads-source.ts:253-260`).

Заявки на оплату:
- Статусы: `Paid, Declined, Pending, Returned, Disput, Pause` (`packages/shared/src/marketing/payment-operation-status.ts:3-10`).
  Переходов-запретов нет: любой статус ставится правкой ячейки; «Оплачено» = `status: 'Paid'` и `payment_date`,
  если пусто (`payment-operations.service.ts:736-769`).
- Создание: статус по умолчанию `Pending`, `date_of_request` = сейчас, `creation_source = 'ERP'`, `tenant_slug` =
  лейбл (`payment-operations-mutation.util.ts:106-178`); scope `china` без площадки → `Douyin`
  (`payment-operations.service.ts:627-650`). Поля создания: `payee_email, date_of_request, status, cost, currency,
  label, comment, promo_platform, scope` (`packages/shared/src/schemas/marketing-payment-operation.schema.ts:215-228`).
- Правка: 29 полей (`marketing-payment-operation.schema.ts:172-202`), строгая схема, ≥ 1 поле; суммы — десятичная
  строка, точка или запятая; даты `YYYY-MM-DD` или ISO.
- Китай = площадка Douyin (`packages/shared/src/marketing/payment-operations-scope.ts:11,50-52`); scope строки
  вычисляется из `promo_platform` и проверяется на каждой записи (`payment-operations-access.ts:61-79`).
- Удаление мягкое (`deleted = TRUE`, `payment-operations.service.ts:941-975`) со снимком `delete`; восстановление —
  только удалённой, откат — только неудалённой (`:1023-1115`).
- История: снимок **после** записи; с задачи 06 перед первой правкой строки бота сохраняется снимок «до»
  (`savePriorSnapshotIfAbsent`, `:857-893`); без версий экран получает живую строку как базу `baseline-<id>`
  (`:976-1021`). Запись версии «best effort»: сбой не отменяет правку (`:223-238`).
- Вложения: ≤ 10 (`PAYMENT_OPERATION_SEND_MAX_ATTACHMENTS`), проверка типа, ключ S3
  `payments/<id>/manual/<время>-<имя>` (`:412-430`).
- Счётчики нажатий «Оплачено» / «Отправить» — upsert в базе zero-erp, best effort (`:240-265`).
- Ошибка прав dataware (`42501`) → 403 `dataware write denied` (`payment-operations-mutation.util.ts:180-186`).
- Раздел закрывается для лейбла секцией `marketing_payments` (`payment-operations.service.ts:152-164`).

SP RU Digital:
- Пять видов файлов (`base, flash, comp, dem, upc`), строгие заголовки (`sp-ru-digital.constants.ts`); файл моложе
  2 минут не берётся; блокировка Redis `sync-lock:sp-ru-digital.sync:global`; лейбл по умолчанию — 0to8
  (`SP_RU_DIGITAL_DEFAULT_LABEL_ID`, переопределяется `SP_RU_DIGITAL_LABEL_ID`).
- Воркер регистрируется только на узле sync-worker (`sp-ru-digital.module.ts:36,73-75`); расписание снимается при
  `SP_RU_DIGITAL_SYNC_ENABLED != true` (по умолчанию выключено, `:96-110`).

## 4. Побочные эффекты и секреты (только имена)

- Webhook уведомлений (`marketing-payment-notifications.service.ts`): по умолчанию `https://bots.0to8.us/webhook/notifications`;
  `MARKETING_PAYMENT_NOTIFICATIONS_ENABLED` (по умолчанию `true`), `…_WEBHOOK_URL`, `…_REST_GROUP_ID`,
  `…_REST_MESSAGE_THREAD_ID`, `…_CHINA_GROUP_ID`, `…_CHINA_MESSAGE_THREAD_ID`, `…_GROUP_ID`, `…_MESSAGE_THREAD_ID`,
  `…_ECHO8_GROUP_ID`, `…_ECHO8_MESSAGE_THREAD_ID`, `…_REST_MANAGER_TELEGRAM_IDS`, `…_CHINA_MANAGER_TELEGRAM_IDS`,
  `…_MANAGER_TELEGRAM_IDS`; токен `NOTIFICATIONS_TOKEN_PLATFORM` / `NOTIFICATIONS_TOKEN_<семейство>`
  (`common/notifications-webhook-token.ts`). События: `MARKETING_PAYMENT_PAID`, `MARKETING_PAYMENT_SEND` (группа),
  `MARKETING_PAYMENT_CREATED` (личка менеджерам раздела). Ключи идемпотентности по строке и содержимому.
- S3: вложения и архив SP RU Digital (`StorageService`).
- SFTP: `SP_RU_DIGITAL_SFTP_HOST` (по умолчанию `sftp1.sp-digital.ru`), `_PORT`, `_USER`, `_PASSWORD`,
  `_HOST_KEY_SHA256`; `SP_RU_DIGITAL_SYNC_CRON`, `SP_RU_DIGITAL_ARCHIVE_ENABLED`.
- Spotify API (`spotify/spotify.service.ts`) для каталога SP RU Digital.
- Личные данные в строках: email получателя, ник и Telegram id менеджера, профиль блогера, ссылки. В наш репозиторий
  и логи не копировать.

## 5. Что уже есть в нашей ERP

| zero-erp | ERP | Отличие |
|---|---|---|
| `promo_expenses` (ролик, ставка) | `facade/zero-ads-source.ts` (D-309) поверх `modules/ads` | у нас файл выгрузки, не таблица; ролики в базе не хранятся; привязку видео к треку нельзя поправить руками; не-USD пропускаются |
| выгрузка промо | `scripts/zero-sync/fetch-promo.ts` (владелец, read-POST `server-side-rows`) | — |
| флаг возврата «ОБНУЛИТЬ ADS» | `scripts/zero-sync/fetch-recoup.ts` → процент возврата D-309 | у нас читается из книги zero-erp, ввода нет |
| сверка с Main | `promo-ads-report.ts`, `main_ads_from_xlsx.py` (D-310) | — |
| запись рекламы | `modules/ads` (`ads.expenses`: ISRC/ник, месяц, центы, процент возврата, scope, плательщик, саблейбл-носитель), `POST /ads`, страница `pages/ads` | наш `ads` — уже деньги; zero-ролик — первичка |
| заявки на оплату блогерам | нет | всё новое |
| история/откат правки | модуль `audit` (каждая запись API с `X-Operator`), деактивация вместо удаления | у нас нет отката «к версии» |
| Telegram / S3 / SFTP | нет внешних побочных эффектов; файлы в `<dataDir>/orgs/<id>/files` | — |
| SP RU Digital | нет | не переносим |

## 6. Открытые вопросы владельцу

1. Боты: продолжат писать ролики и заявки в dataware (а мы забираем выгрузкой), или ввод должен идти прямо в нашу
   ERP (тогда боту нужен API-ключ записи и сетевой доступ к нашей ERP — это деплой, сейчас вне границы)?
2. Заявки на оплату блогерам переносить вообще? Если да — вместе с Telegram-уведомлениями или без них?
3. Что истина стоимости рекламы для начисления артисту: ставка ролика (`promo_expenses.rate`, как D-309), оплата
   блогеру (`payment_operations.usd_value` / `payment_usd_value`) или раскладка Report Processor (`ad-expense-tracks`)?
4. Не-USD ролики и оплаты (RUB, CNY): по какому курсу и на какую дату (в `scripts/local/marketing` есть курсы ЦБ)?
5. Роли: в ERP есть только `org_admin` и `label_manager`. Нужна ли отдельная роль «маркетолог» и раздел «Китай»
   (тонкие права сейчас вне границы, CLAUDE.md)?
6. История версий заявок (`payment_operation_versions`) — переносить или оставить архивом дампа?
7. Сколько строк `payment_operations` и сколько из них не `Paid` (по коду не узнать; нужен счётчик владельца).
8. Процент возврата («ОБНУЛИТЬ ADS») — один на ник и месяц во всех книгах (как D-309; тогда его правит только
   администратор организации, менеджеру лейбла — нет) или свой у каждого лейбла-плательщика (меняет правило D-309)?
9. Делаем ли ролики zero источником денег рекламы на **живой** базе вместо записей Main с 2025-12? До ответа это
   только разработка за флагом `PROMO_ADS_SOURCE` (D-309 — «in force (development)», флаги возврата взяты с
   локальной копии 2026-11-25).
10. Правка ролика или процента за месяц, по которому ник уже получил выплату или который вошёл в срез «Кабинет 15.10»,
    сдвигает `payable` задним числом (снимок выплаты не меняется). Разрешать её с предупреждением, требовать
    подтверждения или запрещать?
11. Заявки на оплату: импорт одноразовый на дату переключения или повторяемый с владением полей (статус и оплата —
    ERP, остальное — источник)?
12. Ролики, пропавшие из выгрузки dataware (не помечены `deleted`): считать деньги по ним до решения оператора (так
    в плане) или сразу исключать?
