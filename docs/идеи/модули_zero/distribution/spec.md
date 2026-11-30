# Модуль zero-erp `distribution`: спецификация для агента

Источник: рабочее дерево `/Users/nearlydeadhipo/Desktop/0to8/zero-erp` (прочитано как код 2026-11-30, ничего не запускалось).
Пути ниже относительно `apps/backend/` для бэкенда и `apps/frontend/src/` для фронта, если не указано иное.
Личных данных здесь нет; в коде они есть (см. §6, «зашитые Telegram id»).

Расчёт денег zero-erp здесь не описывается (бриф). Денег модуль не считает.

## 1. Код

### 1.1 Бэкенд `src/distribution/` (≈ 10,7 тыс. строк без тестов, 26 спеков) и `src/distribution-bot/` (88 строк)

Модуль Nest: `src/distribution/distribution.module.ts`. Процессоры очередей регистрируются только на узле-владельце
(`isSyncWorkerNode() && familyConsumersRunHere('distribution')`, строки 57–60): уборщик и оркестратор — «только prod».

| Сервис | Файл | Что делает |
|---|---|---|
| `DistributionService` | `distribution.service.ts` (1 732) | список/поиск/выгрузка, создание, правка, мягкое удаление, статистика, диагностика, TikTok-ссылки |
| `DistFileStorageService` | `dist-file-storage.service.ts` (1 346) | файлы релиза в S3 (`StorageService`): треки, обложка, приложения, ZIP |
| `DistStorageClient` | `dist-storage.client.ts` | REST бота (`ZERO2INF_DIST_BOT_BASE_URL` + `DIST_API_KEY`): диагностика и прокси JSON/файлов |
| `DistZipDownloadTicketService` | `dist-zip-download-ticket.service.ts` | одноразовый билет на скачивание ZIP (гард `dist-zip-download-auth.guard.ts`) |
| `DistributionDataRequestsService` | `distribution-data-requests.service.ts` (1 395) | вопросы A&R-менеджеру и ответы из бота (SQL-функция бота `create_dist_data_request_v1`, строки 591–606) |
| `DistributionCatalogMatchService` | `distribution-catalog-match.service.ts` (1 273) | связь `dist_releases.erp_release_id` с `Release` каталога zero-erp |
| `DistributionPromoNotificationsService` | `distribution-promo-notifications.service.ts` | промо-уведомление `MARKETING_PROMO_RELEASE` в Telegram-топик |
| `DistributionReleaseNotificationsService` | `distribution-release-notifications.service.ts` | события релиза (смена статуса, отгрузка, назначение) в личку через вебхук |
| `DistributionTenantMismatchNotificationsService` | `distribution-tenant-mismatch-notifications.service.ts` | предупреждение: импринт релиза указывает на другой тенант |
| `ShipmentManagerOrchestratorService` | `shipment-manager-orchestrator.service.ts`, `.rules.ts`, `.contract-loader.ts` | автоназначение отгрузчика по правилам JSON-контракта и по кругу |
| `DistributionMaterialsReaperService` | `distribution-materials-reaper.service.ts` | поиск и удаление осиротевших объектов S3 |
| `TiktokSoundSearchService`, `SociavaultClient` | `tiktok-sound-search.service.ts`, `sociavault.client.ts` | поиск звуков TikTok релиза через SociaVault |
| `BotManagersService` | `src/distribution-bot/bot-managers.service.ts` | бот спрашивает лейблы менеджера по Telegram id |

Гарды: `distribution-scope.guard.ts` (режимы `label` / `company` / `all` по `X-Label-Id` и правам `distribution.viewAll`,
`distribution.viewCompanyDistribution`, строки 17–18, 50), `shipment-imprint-access.guard.ts` (доступ к релизу по
импринту / сублейблу), `dist-api-key.guard.ts` в `src/common/guards/` (ключ бота).

### 1.2 HTTP-маршруты (префикс API zero-erp)

`distribution-releases.controller.ts` (`@Controller('distribution/releases')`, гарды `JwtAuthGuard, DistributionScopeGuard,
PoliciesGuard, ShipmentImprintAccessGuard`, класс читает `read DistRelease`):

| Метод и путь | Строка | Право |
|---|---|---|
| `GET /distribution/releases` | 96 | read |
| `POST …/server-side-rows`, `POST …/find`, `POST …/export-ticket` | 119, 127, 136 | read (чтение телом) |
| `POST /distribution/releases` | 159 | создание, только режим `label` |
| `GET …/ar-managers`, `…/manager-candidates`, `…/label-candidates` | 170, 175, 183 | read |
| `GET|POST …/:id/data-requests`, `GET …/:id/data-request-options` | 188, 207, 198 | read / update |
| `GET …/:id/data-request-parts/:opaqueId/file|presign`, `PATCH …/text|file` | 218, 228, 239, 259 | read / update |
| `POST …/:id/data-requests/:requestId/files`, `GET …/files/:fileId/presign` | 287, 315 | update / read |
| `GET …/:id/tracklist-files/:fileId/presign`, `…/:id/tracks-urls`, `…/:id/cover-url`, `…/:id/files` | 327, 338, 346, 354 | read |
| `POST …/:id/files/download-zip-ticket`, `POST …/:id/files`, `PUT|DELETE …/:id/files/:assetId`, `GET …/:assetId/download` | 362, 385, 412, 433, 444 | update / read |
| `POST …/:id/tracks`, `PUT|DELETE …/:id/tracks/:index` | 455, 478, 499 | update |
| `GET|PATCH …/:id/tiktok-links`, `POST …/:id/tiktok-links/auto-fill` | 510, 518, 528 | read / update |
| `PATCH …/:id`, `DELETE …/:id`, `GET …/:id` | 541, 552, 558 | update / delete / read |

Прочие контроллеры:
- `distribution-zip-download.controller.ts`: `GET /distribution/releases/:id/files/download-zip` (билет, строка 18).
- `distribution-stats.controller.ts`: `GET /distribution/stats`.
- `distribution-diagnostics.controller.ts`: `GET /distribution/diagnostics`, `…/bot`, `…/releases/:id`.
- `distribution-catalog-match.controller.ts`: `GET /distribution/catalog-match/diagnostics`, `GET …/releases/:id`,
  `POST …/releases/:id/rematch`, `POST …/dry-run`, `POST …/backfill`.
- `distribution-promo.controller.ts`: `GET /distribution/promo/diagnostics`, `POST /distribution/promo/dry-run`,
  `POST /distribution/releases/:id/promo-notify`.
- `shipment-manager-orchestrator.controller.ts`, `distribution-materials-reaper.controller.ts`: `GET diagnostics`,
  `POST run` (только `SuperAdminGuard`).
- `src/distribution-bot/bot-managers.controller.ts`: `GET /distribution/bot/managers/:telegramId/labels`
  (`DistApiKeyGuard`; 404 `not_mapped` для неизвестного или неактивного пользователя, 200 с пустым списком без лейблов).

### 1.3 Очереди и расписания (BullMQ)

| Очередь | Задание | Расписание по умолчанию | Флаги |
|---|---|---|---|
| `distribution-catalog` | сопоставление с каталогом | `0 2 * * *` (`packages/shared/src/dist-catalog-match.util.ts:245`) | `DIST_CATALOG_MATCH_ENABLED`, `DIST_CATALOG_MATCH_CRON` |
| `distribution-catalog` | промо и повтор неудачных | `0 7 * * *`, `0 12 * * *` (там же, 246–247) | `DIST_PROMO_SCHEDULED_ENABLED`, `DIST_PROMO_NOTIFICATIONS_ENABLED` |
| `distribution-catalog` | ссылки на площадки (модуль каталога `ReleaseStoreLinksService`) | `30 8,14 * * *` | `RELEASE_STORE_LINKS_ENABLED` |
| `distribution-shipment-orchestrator` | автоназначение отгрузчика | `*/2 * * * *` (`packages/shared/src/schemas/shipment-manager-orchestrator.schema.ts:3`) | `DIST_SHIPMENT_MANAGER_ORCHESTRATOR_ENABLED` (по умолчанию `false`) |
| `distribution-materials-reaper` | уборка S3 | `DIST_MATERIALS_REAPER_CRON` | `DIST_MATERIALS_REAPER_ENABLED`, `…_SHADOW_MODE` (по умолчанию `true`) |

### 1.4 Фронт `features/distribution/` (без подпапок `catalog-protection`, `fake`, `support`)

≈ 8,5 тыс. строк в корне папки и 446 в `components/`. Маршрут `/distribution/dashboard` (`App.tsx:287`, право
`distribution.view`); `/distribution` перенаправляет туда (`App.tsx:285`). Главное: `distribution-dashboard-page.tsx`,
`dist-detail-panel.tsx`, `dist-release-columns.tsx`, `dist-release-create-modal.tsx`, `dist-release-files-grid.tsx`,
`dist-data-request-thread.tsx`, `components/dist-tiktok-links-modal.tsx`, `distribution-api.ts`.
Действие «добавить сплит» (`dist-add-split.ts`) вызывает маршруты модуля `splits` (`src/splits/splits.controller.ts:318–377`:
`dist-release-apply`, `…/revert`, `…/dry-run`, `…/auto`, `dist-auto-apply/run`, `dist-auto-apply/journal`).

## 2. Модель данных

### 2.1 База бота «dataware» (`prisma/distribution-schema.prisma`, `DIST_DATABASE_URL`)

Второй клиент Prisma. **DDL принадлежит боту** (репозиторий `0to8_main`); `migrate` / `db push` против этой схемы
запрещены (шапка файла). Целочисленные ключи, мягкое удаление флагом `deleted`.

- `dist_releases` (`DistRelease`): `id` serial; `release_title`; `artists` JSON; `label` (свободный текст импринта,
  не ключ); `release_date` date; `status` enum `dist_release_status` (`draft, new, shipped, moderation, approved, released,
  in_stores, error, signing_cancelled`); `cover_art_status` (`pending, uploaded, design_requested`); `splits_status`
  (текст, по умолчанию `pending`); `splits_confirmed`, `splits_changed_at` (замок; инвариант держит триггер бота
  `trg_dist_releases_splits_guard`); `custom_split`; `track_files`, `supplementary_files` JSON; `cover_s3_key`; `s3_folder`;
  `drive_folder_url`; `extra_info`, `promo_idea`, `promo_budget`, `promo_version`, `promo_notified`;
  `manager_telegram_id`, `manager_username`, `ar_managers` JSON (id из `managers`), `shipment_manager_id` (Telegram id);
  `label_id` uuid (лейбл zero-erp, без FK); `tenant_slug`; `upc`; `erp_release_id` uuid (релиз каталога zero-erp, без FK);
  `sound_url` JSONB (TikTok); `release_type` (по умолчанию `single`); `tracklist` JSONB; `release_fingerprint`.
- `managers` (`DistManager`; клиент дистрибуции только читает): `telegram_id`, `nickname`, `name`, `label`, `dist_admin`.
  **Но zero-erp в целом пишет в dataware:** проектор прав `src/entitlement/` (`entitlement-projector.worker.ts`, такт
  2 000 мс) ставит `managers.erp_user_id`, пишет `manager_labels` (или `manager_labels_shadow`, пока
  `ENTITLEMENT_PROJECTOR_AUTHORITATIVE` не `true`) и `labels` (`entitlement-projector.service.ts:104–160`); outbox
  наполняют `labels/labels.service.ts` и `user-labels/user-labels.service.ts` (`entitlement/entitlement-outbox.service.ts`).
- `dist_track_refs`: связь `release_tracks.id` zero-erp ↔ релиз бота и `track_index`; `erp_release_track_id` уникален.
- `dist_data_requests`: вопрос по релизу или треку; уникальность `(source_system, external_request_id)`; `status`
  (по умолчанию `open`), `version`, `completion_version`, снимки запросившего и получателя (Telegram id, имя).
- `dist_data_request_responses` (уникальны `request_id`, `submission_id`), `dist_data_request_response_parts`
  (уникальность `(submission_id, part_index)`, `kind`, текст или файл).
- `dist_release_submissions` (уникальность `(dist_release_id, kind)`, трек-лист альбома из бота, `structured` JSONB),
  `dist_release_submission_files`.

### 2.2 Основная база zero-erp (`prisma/schema.prisma`), таблицы вокруг дистрибуции

- `dist_split_auto_apply_events` (`schema.prisma:2708`): журнал попыток перенести сплит релиза бота на релиз каталога
  (`outcome`, `reason_code`, `splits_status`, `allocation`, `written_tracks`). Пишет модуль `splits`.
- `shipment_link_operations`, `shipment_link_projections`, `shipment_link_cutover` (`schema.prisma:2338–2380`): связь
  «отгрузка ↔ релиз» в модуле атрибуции каталога (`src/catalog/attribution/`), включается по тенанту.

## 3. Бизнес-правила и краевые случаи

- Создание только в режиме одного лейбла: иначе 400 `label_required` (`distribution.service.ts:690–694`); статус `draft`,
  `splits_status = 'pending'`; менеджером становится автор, если у него есть Telegram id (708–722).
- Смена статуса требует `expectedStatus` (оптимистическая блокировка; схема `packages/shared/src/schemas/dist-release.schema.ts:353–404`);
  расхождение → 409 `status_conflict` (`distribution.service.ts:1145`). Таблицы переходов нет: любой статус в любой.
- Менеджер релиза: нужен лейбл zero-erp (400 `release_missing_erp_label`, 939), Telegram id (`manager_missing_telegram`, 958),
  активная роль на лейбле из `RELEASE_MANAGER_LABEL_ROLES` (122–128: owner, admin, label manager, distribution manager,
  marketing head) либо суперадмин.
- Отгрузчик: Telegram id обязателен (`shipment_manager_missing_telegram`, 1041, 1050).
- Сплиты: подтверждение только если текст не менялся (`splits_confirm_conflict`, 1286, 1321), разбирается
  (`splits_unparseable`, 1295) и число артистов совпадает (`splits_artist_count_mismatch`, 1305); правка текста снимает замок.
  Фронт предупреждает, если сумма долей артистов больше 50 % (`distribution-dashboard-page.tsx:430`).
- Уведомления: смена статуса, `shipped`, `new` (= «передано в ERP»), добавленные A&R-менеджеры (1120–1126).
- Удаление мягкое (`softDelete`, 1376).
- Файлы: ключи S3 под `s3_folder`; общий для двух релизов `s3_folder` → 409 `legacy_s3_folder_collision`
  (`dist-file-storage.service.ts:143–156`).
- Вопрос менеджеру: получатель должен быть среди `ar_managers` релиза (`recipient_not_assigned_to_target`); вопрос по
  треку требует связи с каталогом (`dist_release_not_linked`) (`distribution-data-requests.service.ts:557–572`).
- Сопоставление с каталогом: точное название и UPC можно записать в несвязанную строку, «мягкие» совпадения нельзя
  (`distribution-catalog-match.service.ts:195`); окно будущих дат `DIST_CATALOG_MATCH_FUTURE_LINK_WINDOW_DAYS`.
- TikTok-автозаполнение требует связи с каталогом (409 `catalog_not_linked`, `tiktok-sound-search.service.ts`).
- Оркестратор: правила по приоритету, условие по тенанту или сублейблу; текстовые условия по импринту запрещены
  (`shipment-manager-orchestrator.schema.ts`); уже назначенные пропускаются.
- Уборщик: льгота `DIST_MATERIALS_REAPER_GRACE_DAYS` (14), «тень» по умолчанию (`distribution-materials-reaper.service.ts:247, 264`),
  лимиты на число и байты удалений за прогон.

## 4. Права (CASL zero-erp, `src/common/casl/casl-ability.factory.ts`)

- Ключи прав: `distribution.view`, `distribution.update`, `distribution.viewAll`, `distribution.viewCompanyDistribution`
  (`applyDistReleaseRules`, 786–808): без «все/компания» право ограничено `{ labelId }` текущего лейбла.
- Суперадмин: `manage DistRelease`, `manage DistReleaseSplit` (558–559).
- Диагностика оркестратора и уборщика — только суперадмин.
- Бот ходит по ключу `DIST_API_KEY`, без пользователя.

## 5. Внешние системы, секреты (только названия), побочные эффекты

- Секреты и адреса: `DIST_DATABASE_URL`, `ZERO2INF_DIST_BOT_BASE_URL`, `DIST_API_KEY`, `S3_ENDPOINT`, `S3_BUCKET`,
  `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_REGION`, `SOCIAVAULT_API_KEY`, `SOCIAVAULT_TIKTOK_REGION`, токен вебхука
  уведомлений (`common/notifications-webhook-token`), `SPOTIFY_CLIENT_ID/SECRET`, `PAYMENTS_NOTIFICATIONS_WEBHOOK_TELEGRAM_ID`,
  `RELEASE_NOTIFICATIONS_SHIPMENT_MANAGER_TELEGRAM_IDS`, `DIST_PROMO_NOTIFICATIONS_ECHO8_GROUP_ID`, `…_MESSAGE_THREAD_ID`.
- Уведомления: адрес вебхука `https://bots.0to8.us/webhook/notifications` зашит в код (три сервиса) → Telegram (личка, топики).
- Запись в чужую базу: создание и правка `dist_releases`, вызов SQL-функции бота для вопросов.
- Наоборот, боты зависят от zero-erp, и не только от одного маршрута:
  1. API: `GET /distribution/bot/managers/:telegramId/labels` (`bot-managers.controller.ts`; комментарий строки 7:
     «Validation-only after ENTITLEMENT_PROJECTOR_AUTHORITATIVE=true»);
  2. воркер: проектор прав `entitlement` пишет в dataware `managers`, `manager_labels`, `labels` (см. §2.1) — без него
     новые менеджеры и смены ролей не доходят до бота;
  3. воркер: расписания сопоставления, промо и ссылок на площадки, автоназначение отгрузчика, уборщик (§1.3);
  4. API и воркер: уведомления (`distribution-release-notifications`, `-promo-notifications`, `-tenant-mismatch-notifications`)
     через вебхук `bots.0to8.us`;
  5. хранилище: файлы релизов лежат в S3 zero-erp (`StorageService`, `S3_BUCKET`), бот и экран читают их оттуда.

## 6. Что есть в нашей ERP и чем отличается

| zero-erp | Наша ERP | Разница |
|---|---|---|
| релиз до выхода (`dist_releases`) | нет | у нас каталог только по факту: Believe-экспорт `owners.releases` (D-172), мета релиза `owners.release_meta` (D-265) |
| треки и файлы | `owners.track_meta`, `track_platforms` (D-238) | только метаданные, файлов и S3 у нас нет |
| сплиты текстом с замком | импорт сплитов `POST /splits/import` (D-172) | у нас сплит — датированные строки с документом; текст бота не источник |
| пользователи с Telegram id, роли лейбла | `src/auth` (D-170, D-171): `org_admin`, `label_manager` | ролей отгрузчика, A&R, маркетинга нет; Telegram нет |
| уведомления в Telegram | нет | у нас нет исходящих уведомлений вовсе |
| скрипты `scripts/zero-sync/fetch-*.ts` | промо маркетинга, сплиты, история | дистрибуцию не выгружают |

Код с личными данными: `distribution-release-notifications.service.ts:18–20` содержит зашитые Telegram id конкретных
людей и правило «чьи релизы кому слать». Значения в наши файлы не переносить.

## 7. Открытые вопросы владельцу

1. Кто реально работает в экране `/distribution/dashboard`, а кто только в боте? Если все в боте — экран zero-erp можно просто не трогать.
2. Будет ли бот `zero2inf_dist` жить дальше? От ответа зависит, можно ли выключать zero-erp: бот спрашивает у него лейблы менеджера.
3. Нужна ли в нашей ERP хотя бы навигационная связь «релиз каталога ← отгрузка» (UPC, статус, дата) для страницы релиза?
4. Включён ли на prod автоназначатель отгрузчика и уборщик S3 не в «тени»? (По коду — выключены по умолчанию; значения prod из кода не видны.)
5. Сколько строк в `dist_releases` и сколько из них с `erp_release_id` / `upc`? (Число строк даст `rowCount` первого запроса архивного скрипта владельца.)
6. Какое значение `ENTITLEMENT_PROJECTOR_AUTHORITATIVE` на prod (смотрит владелец)? От него зависит, читают ли боты права из `manager_labels` (проектор) или из маршрута `bot-managers`.
