# Спецификация: модуль zero-erp `believe` (синхронизация с Believe Backstage) и `spotify`

Кому: AI-агенту. Пути без префикса считаются от `zero-erp/apps/backend/src/believe/`; `BE` = `zero-erp/apps/backend/src`;
`schema.prisma` = `zero-erp/apps/backend/prisma/schema.prisma`. Код zero-erp только читался, ничего не запускалось.
Ручной импорт CSV, проверка и публикация месяца, выписки (statements) описаны в `../imports-statements/spec.md`.
Расчёт денег zero-erp здесь не описан.

## 1. Объём кода

- `believe/`: около 59 тыс. строк, из них примерно 39 тыс. — код вне `royalty-reports/` и `spotify-stats/`, ещё около
  16 тыс. — спеки.
- Самые большие файлы: `believe-sync.service.ts` (5878 строк), `spotify-stats/believe-spotify-stats.service.ts` (2988),
  `spotify-stats/believe-spotify-stats.store.ts` (2283), `reconciliation/believe-catalog-bridge-diagnostics.service.ts`
  (1922), `session/believe-session.ts` (1721).
- `BE/spotify/`: 5019 строк, из них `spotify.service.ts` — 3065.

## 2. HTTP-маршруты

### 2.1. Стражи и права

- Обычный набор стражей: `JwtAuthGuard`, `LabelContextGuard` (лейбл берётся из заголовка `X-Label-Id`),
  `PoliciesGuard` и CASL.
- Право `settings.sync.believe` даёт `manage` на все сущности Believe, но только `read` на `BelieveSyncRunError` и
  `BelieveIdentityBackfillMarker` (`BE/common/casl/casl-ability.factory.ts:428-441`).
- Суперадмин может всё.

### 2.2. Маршруты

| Префикс | Маршруты | Права |
|---|---|---|
| `sync/believe/accounts` (`accounts/believe-accounts.controller.ts`) | GET `me`, `me/activity`, `me/diagnostics`, `me/otp/status`, `me/otp/diagnostics`; PUT `me`; DELETE `me` (202, запускает вывод из работы); POST `me/test-connection`, `me/otp`, `me/run-now` (202, любой `BelieveSyncKind`), `me/sync/pause` | `manage BelieveAccount` |
| `sync/believe/runs` | GET `/`, `:id`, `:id/resume-status`, `:id/errors`; POST `server-side-rows`, `find` | `read BelieveSyncRun` |
| `sync/believe` (зеркало, `mirror/believe-mirror.controller.ts`) | GET `releases`, `tracks`, `splits`, `split-participants`; POST `…/server-side-rows`, `…/find` | `read BelieveRelease` |
| `sync/believe/mirror/diagnostics` | GET `product-type`, `product-type/suspicious`, `product-type/backfill-plan` | `read BelieveRelease` |
| `sync/believe/reconciliation` (артисты) | GET `activity`, `runs`, `runs/:id`, `runs/:id/errors`, `diagnostics`; POST `dry-run`, `cleanup-dry-run`, `cleanup-apply` | чтение `read BelieveArtist`, запись `manage BelieveArtist` |
| `…/reconciliation/releases` | GET `activity`, `runs`, `runs/:id`, `runs/:id/errors`, `diagnostics`; POST `dry-run`, `credits-only` | `read` / `manage BelieveRelease` |
| `…/reconciliation/tracks` | GET то же; POST `dry-run`, `backfill-credits-from-release`, `backfill-credits-from-mirror` | `read` / `manage BelieveTrack` |
| `…/reconciliation/splits` | GET то же; POST `dry-run` | `read` / `manage BelieveSplit` |
| `sync/believe/catalog-bridge` | GET `diagnostics`, `identity`, `gaps`, `activity`, `track-credits`, `integrity`; POST `identity/dry-run` | `read` / `manage BelieveReleaseErpLink` |
| `sync/believe/pipeline` | GET `status` | `read BelieveSyncRun` |
| `sync/believe/rights-manager` | GET `diagnostics` | `read BelieveReleaseErpLink` |
| `sync/believe/tracks` | POST `merge-duplicates?dryRun=` | только суперадмин |
| `sync/believe` (`catalog-sheets/`) | GET `google-sheets/catalog-rows` | без JWT: заголовок `X-Api-Key` = `BELIEVE_CATALOG_SHEETS_API_KEY` плюс `X-Label-Id` (`BE/common/guards/believe-catalog-sheets-api-key.guard.ts:32`) |
| `sync/believe/royalty-reports` | GET `status`; POST `holds`; DELETE `holds/:id`; POST `versions/:id/retry`, `versions/:id/adopt`, `periods/restore` | чтение `read ImportJob`, запись `update ImportJob` |
| `sync/believe/spotify-stats` (`spotify-stats/believe-spotify-stats.controller.ts:84-86`) | POST `run-now`, `geo/test-connection`, `geo/run-now`, `preflight`, `retro/start`, `retro/cancel`, `retro/reset`, `runs/:id/cancel`, `abort`, `cycle/enqueue`, `fence/clear`; GET `tracks`, `tracks/:believeTrackId/stats` (период не длиннее 31 дня), `retries`, `coverage`, `retro/status`, `retro/coverage`, `retro/runs`, `diagnostics`, `runs`, `runs/:id/resume-status`, `runs/:id/errors`, `runs/:id/live`, `runs/:id/errors-summary` | `read BelieveSyncRun`; запись `manage BelieveSyncRun` |
| `sync/ops/believe/spotify-stats` | GET `status`, `limiter`; PUT `limiter`; POST `abort`, `cycle/enqueue`, `fence/clear`, `cutover`, `resume`, `catchup`, `recover`, `cycle/roll` | только суперадмин |
| `spotify` (`BE/spotify/spotify.controller.ts`) | POST `covers` (`read Release`); остальные маршруты (`for-artists/token`, `for-artists/track-stats`, `for-artists/believe-mirror/*`) | только суперадмин |

### 2.3. Фронтенд

- Страница настроек `apps/frontend/src/features/settings/sync/believe/`: `believe-sync-page.tsx`,
  `believe-account-card.tsx`, `believe-run-history.tsx`, `believe-mirror-grids.tsx`, `believe-spotify-monitor.tsx`,
  `believe-catalog-bridge-monitor.tsx`, `cron-schedule-field.tsx`.
- Страница `apps/frontend/src/features/imports/believe-auto/` (подробно в `../imports-statements/spec.md`).
- Ни один экран не показывает число стримов: у `tracks` и `tracks/:id/stats` нет вызова с фронта.

## 3. Вход в Believe Backstage

- **Браузер.** Вход идёт через Playwright по адресу `https://www.believebackstage.com` (`believe.constants.ts:1`).
  - По умолчанию это настоящий Chrome с окном, запасной вариант — headless chromium (`session/believe-session.ts:373-420`).
  - Скрипт маскировки и нажатие флажка Cloudflare Turnstile — `believe-session.ts:598-686`.
  - Последний запасной вариант — платный прокси `BELIEVE_PROXY_*` (`believe-session.ts:229-330, 508-560`).
- **Запросы только изнутри страницы.** Все XHR идут через `fetch()` в самой странице (`believe-session.ts:1314-1320,
  1539`): Cloudflare отвечает 403 на HTTP из Node по TLS-отпечатку.
  **Вывод для нас:** простой HTTP-клиент работать не будет.
- **Состояния страницы входа** (`session/believe-session-2fa.ts:1-110`): authenticated, credentials_form,
  otp_challenge, invalid_credentials, cloudflare, b2c_error, account_locked, platform_maintenance, unknown.
- **Двухфакторный вход.** `BelieveTwoFactorMode` = `none | email_otp`; `BelieveOtpProvider` = `gmail`.
  - Код читается по IMAP с `imap.gmail.com:993` (`otp/imap-otp.source.ts`).
  - Письмо принимается только при пройденных DKIM `@believe.com` и DMARC (`otp/believe-otp-mail.ts:60-64`).
  - Код можно ввести вручную: `POST me/otp`.
  - Лимиты: не больше 6 кодов в час, 2 повторные отправки, 3 ручные попытки, общий срок 10 минут
    (`otp/believe-otp.types.ts`).
- **Шифрование секретов.** AES-256-GCM, ключ из `BELIEVE_SECRETS_KEY` (`crypto/secret-cipher.ts`). Шифруются пароль
  аккаунта, пароль почтового ящика и состояния сессии (`storageStateEncrypted`, `storageStateCandidateEncrypted`,
  `session/believe-storage-state.ts:55-63`).

## 4. Что читается из Believe

Все адреса на `www.believebackstage.com`, клиенты в `clients/`.

- **Каталог:**
  - HTML-список `/catalog/manager?page_release_collection_1=N` (`catalog.client.ts:192`);
  - поиск `?backstageMiscSearch=`;
  - **CSV-экспорт `/catalog/manager/catalogExport?`** (`catalog-export.client.ts:6`). Его заголовок
    (`parsers/catalog-csv.parser.ts:19-25`, пример в `catalog-csv.parser.spec.ts:15`) совпадает с
    `RELEASE_EXPORT_COLUMNS` нашего `packages/backend/src/facade/believe-export.ts` (D-172).
- **Страницы релиза:** `/catalog/product/view/{albumId}/{album|pending}`, `…/tracklist/view/…`, `…/stores/view/…`.
- **Сплиты:** POST `/royalties/splitroyalties/getSplitsByProducer` (`splits.client.ts`).
- **Артисты:** `/easyentry/artistpage/listArtists` (`artists.client.ts`).
- **Сводки роялти:** POST `/royalties/splitroyalties/getReports` (`royalties.client.ts`).
- **Report Manager** (`report-manager.client.ts:89-110`):
  - список `/royalties/reportmanager/getReports/monthlyGeneratedReports?&idChild=undefined`
    (`believe.constants.ts:221-224`);
  - скачивание `/royalties/reportmanager/pregenDownload?idReport=N`. Ответ — `{url}`, подписанная ссылка на
    `storage.googleapis.com`.
- **Rights Manager:** `/legal/rightsmanager/clientrequest?endpoint=api/issues|api/statistics/store`
  (`rights-manager.client.ts:174-190`).
- **Analytics BFF:** `https://www.believebackstage.com/analytics/bffproxy`, хост `bff-analytics.prd.origin.believe.tech`
  (`believe.constants.ts:132-135`).
  - Эндпоинты `/streams-analytics/{ISRC}/top/dsp/days`, `/top`, `/top/territory/days`.
  - Bearer-токен берётся из сессии браузера (`spotify-stats/believe-analytics-auth.ts`).

## 5. Модель данных (Prisma, `schema.prisma:4900-5515`)

- **`BelieveAccount` (:4956).**
  - Уникальность `[labelId, purpose]`; `purpose` = `catalog` или `analytics_geo`.
  - Поля: `username`, `passwordEncrypted`, `syncEnabled`, `cronExpr`, поля 2FA/OTP, зашифрованные сессии,
    `bindingGeneration`, `decommissioningAt`.
  - Флаги: `incrementalErpReconEnabled`, `rightsIssuesSyncEnabled`, `resumeRecoveryV2Enabled`,
    `royaltyReportsImportEnabled` (по умолчанию `false`), `splitReconciliationEnabled` (по умолчанию `true`).
  - Итоговое значение флага = потолок из env И колонка (`features/believe-account-features.ts:1-60`).
- **`BelieveRelease` (:5129).**
  - Уникальность `[accountId, believeAlbumId]`.
  - `status`: delivered, taken_down, pending, unknown. `urlSegment`: album, pending, unknown.
  - Поля: `upc`, `productType`, `releaseDate`, `csvAbsentStreak`, ссылки `canonicalReleaseId` / `supersededById`,
    исходный `payload`.
- **`BelieveTrack` (:5195).** Уникальность `[believeReleaseId, believeSongId]`; `isrcNorm` с индексом.
- **`BelieveSplit` (:5238) и `BelieveSplitParticipant` (:5258).**
  - Только добавление: новая строка появляется лишь при смене SHA-256 отпечатка участников и ставок. Уникальность
    `[believeTrackId, fingerprint]`.
  - Ставка `rate` — Decimal(5,2).
- **`BelieveSyncRun` (:5273) и `BelieveSyncRunError` (:5300).**
  - Виды запуска `kind`: full, catalog_updates, catalog_only, details_only, splits_only, single_release,
    artists_only, royalties_only, releases_only, tracks_to_catalog_only, splits_to_catalog_only, pending_twin_heal,
    rights_issues, royalty_reports.
  - Статусы: running, success, failed, cancelled.
- **`BelieveArtist` (:5322).** Есть идентификаторы артиста в Apple и Spotify.
- **`BelieveArtistRoyalty` (:5346).** Уникальность `[accountId, idReport]`; поле `revenue` Decimal(12,2).
- **Связи с каталогом zero:** `BelieveArtistParticipantLink` (:5383), `BelieveReleaseErpLink` (:5403),
  `BelieveTrackErpLink` (:5426).
- **Служебные таблицы:** `BelieveIdentityBackfillMarker` (:5448), `BelieveRightsIssue` (:5463),
  `BelieveRunClaim` (:5110), `BelieveBindingQuarantine` (:5091).
- **`BelieveRoyaltyReportVersion` (:5031) и `BelieveRoyaltyReportHold` (:5073).** Подробно в
  `../imports-statements/spec.md`, §3.
- **Статистика стримов в Prisma не хранится.** Таблицы `believe_spotify_*` и `spotify_for_artists_*` лежат в отдельной
  PostgreSQL `dataware`.
  - DDL: `apps/backend/scripts/dataware-believe-spotify-stats-init.sql`, `dataware-spotify-for-artists-init.sql`.
  - Таблицы переехали из ERP миграцией `prisma/migrations/20260506104000_move_believe_spotify_stats_to_dataware`.
  - Основная таблица `believe_spotify_daily_stats` — `UNIQUE(believe_track_id, dsp, date)`.
  - География — только топ-20 стран трека, поэтому сумма по странам не равна итогу.

## 6. Фоновые задачи

- **Очереди** (`believe.module.ts:154-185`):
  - `believe.sync` (concurrency 1, задания `sync`, `test-connection`, `bridge-watch`), `believe.reaper`,
    `believe.spotify-stats`, `believe-royalty-reports-finalize`, `spotify.for-artists.sync`;
  - очереди на аккаунт `believe.sync.account.{id}`, если включён `BELIEVE_ACCOUNT_QUEUES_ENABLED`.
- **Расписание** (UTC; `believe.constants.ts`, `scheduler/believe-sync-scheduler.service.ts`):

  | Запуск | cron |
  |---|---|
  | `catalog_updates` | `0 0 * * *` (переопределяется `cronExpr` аккаунта) |
  | `artists_only` | `30 0 * * *` |
  | `splits_only` | `0 2 * * 0` |
  | `royalties_only` | `0 3 1 * *` |
  | deep scan | `0 1 * * 6`, только при `BELIEVE_AUTO_DEEP_SCAN_ENABLED` |
  | `rights_issues` | `0 4 * * 1` |
  | `royalty_reports` | `0 7 1,15-28 * *` |
  | `bridge-watch` | `30 1 * * *` |
  | reaper | `*/10 * * * *` |
  | статистика | цикл раз в 5 дней с якорем 2026-01-01 05:30; по выходным `0 15 * * 6,0` |
  | Spotify for Artists | `0 7 * * *` |

- **Блокировки:**
  - мьютекс аккаунта в Redis `sync-lock:believe.account:{id}`, TTL 15 минут (`believe-account-mutex.ts`);
  - журнал `BelieveRunClaim`; запуск считается устаревшим через 15 минут (`account-queues/believe-run-claim.ts:85`);
  - отсечка заданий по `bindingGeneration`.
- **Восстановление:**
  - «жнец» снимает зависшие запуски (`reaper/believe-reaper.service.ts`);
  - продолжение после падения через контрольные точки в `stats` (`believe-sync.service.ts:2007-2085`).
- **Алерты** пишутся только в Redis `sync:alerts:believe` (`pipeline/believe-coordination-alerts.service.ts`).
  Telegram и почты нет.

## 7. Побочные эффекты в других модулях zero

- **Каталог** (см. `../catalog/`):
  - перенос релиза ищет или создаёт `Release` по лейблу и UPC и обновляет название, тип, UPC и дату
    (`reconciliation/believe-release-reconciliation.service.ts:470-530`);
  - перенос трека ищет или создаёт `Track` по ISRC и может удалить «сиротские» треки
    (`believe-track-reconciliation.service.ts:847-861`).
- **Участники** (см. `../participants/`): создаётся `Participant` с ключом «имя + роль» и `participantLabel`.
- **Сплиты** (см. `../splits/`):
  - доля лейбла = 100 − сумма сопоставленных долей; если она меньше 0, трек пропускается;
  - результат идёт в `TrackSplitStateService.applyExternalObservation`
    (`believe-split-reconciliation.service.ts:160-310`);
  - перенос отключается `splitReconciliationEnabled` или `BELIEVE_SPLIT_RECONCILIATION_ENABLED`;
  - по `docs/tasks/16_mcp_splits/spec-c01.md:9,21` у 0to8 перенос выключен, у Echo8 включён.
- **Очереди других модулей:** distribution catalog match, store-links релизов, scout-demo match
  (`believe-sync.service.ts:5656-5780`). См. `../distribution/` и `../scouting/`.
- **Потребители статистики:**
  - `BE/abuse/track-popularity.service.ts:519-578` (см. `../abuse/`);
  - проверка «Need to Viberate» в `BE/google-sheets-sync/providers/believe-catalog-send.query.ts:51-70`
    (см. `../marketing/`).
  - Деньги статистику не читают.

## 8. Бизнес-правила и краевые случаи

- **CSV-экспорт каталога — главный источник выпущенных релизов** (`believe-sync.service.ts:5278-5380`).
  - Порог здравого смысла: `max(50, 0.9 × активных)`. Если строк меньше, данные берутся из HTML.
  - Если релиза нет в экспорте, растёт только `csvAbsentStreak`; статус релиза сам не меняется.
- **Дубли треков** появляются, когда Believe выдаёт новый song id после добавления ISRC
  (`tracks/believe-track-deduplicate.controller.ts:15-20`).
- **Сплит на весь альбом** (`releasesTracksCount>1`) — только предупреждение (`believe-split-reconciliation.service.ts:166-178`).
- **Ссылка на чужой лейбл** — жёсткая ошибка (там же, :185-197, 260-273).
- **`cleanup-apply` по участникам выключен**, отдаёт только предварительный просмотр
  (`believe-artist-reconciliation.service.ts:653-656`).
- **Удаление аккаунта в две фазы:** `decommissioningAt`, затем удаление (`believe-accounts.service.ts:480-489`).
- **Статистика:**
  - ISRC не из 12 символов вызывает исключение (`spotify-stats/believe-analytics.client.ts:420-427`);
  - `GET retries` не ограничен лейблом (`believe-spotify-stats.controller.ts:251-257`);
  - id лейблов 0to8 и Echo8 зашиты в код (`believe-spotify-stats-retro-window.ts:10-11, 42-53`).
- **Хранение данных:** наблюдения статистики никогда не удаляются.
- **Флаг `syncEnabled` аккаунта `catalog` включает и статистику:** `spotifyStatsDesired` возвращает `syncEnabled`
  (`account-queues/believe-topology-predicates.ts:38-44`). Аккаунт `analytics_geo` от флага не зависит (:42).
- **Секреты в базе:** `believe_accounts.password_encrypted`, `otp_mailbox`, `otp_mailbox_password_encrypted`,
  `storage_state_encrypted`, `storage_state_candidate_encrypted`. Шифр AES-256-GCM, ключ `BELIEVE_SECRETS_KEY`
  (`crypto/secret-cipher.ts:12, 23, 51`). Ключ лежит в окружении prod, поэтому любая копия базы вместе с ключом
  раскрывает пароли.

## 9. Переменные окружения (только имена)

- **Сессия и вход:** `BELIEVE_SECRETS_KEY`, `BELIEVE_SESSION_TTL_MIN`, `BELIEVE_SESSION_TTL_MIN_2FA`,
  `BELIEVE_SESSION_CANDIDATE_TTL_MIN`, `BELIEVE_OTP_MAX_ISSUANCE_PER_HOUR`, `BELIEVE_PROXY_SERVER`,
  `BELIEVE_PROXY_MODE`, `BELIEVE_PROXY_USERNAME`, `BELIEVE_PROXY_PASSWORD`, `BELIEVE_PROXY_STICKY`,
  `BELIEVE_BROWSER_CHANNEL`, `BELIEVE_HEADFUL`, `BELIEVE_REQUEST_TIMEOUT_MS`, `BELIEVE_MAX_RETRIES`.
- **Расписания:** `BELIEVE_*_CRON`.
- **Скорость запросов:** `BELIEVE_RATE_*`, `BELIEVE_AIMD_*`.
- **Флаги функций:** `BELIEVE_*_ENABLED`, в том числе `BELIEVE_ROYALTY_REPORTS_IMPORT_ENABLED`.
- **Автоскачивание отчётов:** `BELIEVE_ROYALTY_REPORTS_MODE`, `BELIEVE_ROYALTY_REPORTS_LOOKBACK_MONTHS`.
- **Google-таблица:** `BELIEVE_CATALOG_SHEETS_API_KEY`.
- **Статистика:** `BELIEVE_SPOTIFY_STATS_*`, `DATAWARE_*`.
- **Spotify:** `SPOTIFY_CLIENT_ID`, `SPOTIFY_CLIENT_SECRET`, `SPOTIFY_ABUSE_CLIENT_ID`, `SPOTIFY_ABUSE_CLIENT_SECRET`,
  `SPOTIFY_FOR_ARTISTS_*`.
- **Инфраструктура:** `REDIS_*`, `S3_*`, `SYNC_WORKER_ID`.

## 10. Что уже есть в нашей ERP

| Функция zero | В ERP | Где | Отличие |
|---|---|---|---|
| Загрузка отчёта роялти | есть | `POST /sources/believe` (`operations.ts`, ability `write sources label`), `scripts/load-believe.ts`, `src/modules/sources/{loader,believe-format,registry,columnar}.ts`, D-108, D-110, D-111 | загружается руками; имя файла `<reportId>_<account>_<from>_<to>.csv[.zip]` (`believe-format.ts:46-59`) совпадает с файлом Report Manager |
| Версии и замена месяца | нет | статус `superseded` есть в `source_files` (миграция 0001), `DROP PARTITION` — в `columnar.ts:257`, но API нет (D-112) | см. `../imports-statements/план.md` |
| Реестр релизов из CSV-экспорта | есть | `facade/believe-export.ts`, `POST /releases/preview` и `/releases/preview/apply`, `owners.releases` (D-172, D-195) | экспорт скачивается руками; формат тот же |
| Треки и история лейбла ISRC | есть | `owners.track_labels`, `scripts/derive-track-labels.ts` (D-172), каталог из строк отчётов | зеркало Believe не нужно |
| Мета треков и релизов | есть | `owners.track_meta`, `release_meta` (D-238, D-265), `scripts/catalog/load-isrc-lookup.ts` (D-241) | источник — isrc-lookup, не Believe |
| Сплиты Believe | не нужны | сплиты ERP — из импорта и документов (D-172) | у 0to8 перенос выключен и в zero |
| Статистика стримов | нет | — | на деньги не влияет |
| Аккаунты Believe лейбла | есть, как номер | `labels` (аккаунты Believe в реестре лейбла, D-169) | ни логина, ни пароля |
| Блокировки, очереди, «жнец» | не нужны | загрузки идут по очереди внутри модуля (D-034) | — |

## 11. Открытые вопросы владельцу

1. Нужно ли автоскачивание отчётов вообще, если отчётов 2 в месяц? Кто хранит пароль Believe и пароль почты для кода?
   Ответ по умолчанию (план): **никто, кроме владельца**. ERP учётных данных Believe не хранит и не принимает; после
   заморозки zero они выводятся из оборота (`план.md`, этап А, шаг 4).
2. Можно ли ERP заходить в Believe под лейбловым логином роботом (правила Believe, риск блокировки аккаунта)?
3. Нужна ли статистика стримов (abuse, Viberate) после заморозки zero-erp? Если да, остаётся ли `dataware` отдельной
   базой?
4. Нужны ли претензии Rights Manager и Google-таблица каталога?
5. Сплиты Believe у Echo8 переносятся в zero. Нужны ли они ERP как подсказка при импорте сплитов?
