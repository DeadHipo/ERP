# «Скаутинг» zero-erp (`scout-demo-catalog`, `viberate`, `features/demo`): спецификация для агента

Пути: `Z/` = `zero-erp/`, `BE/` = `Z/apps/backend/src/`, `FE/` = `Z/apps/frontend/src/`, `P/` = `Z/apps/backend/prisma/schema.prisma`,
`SH/` = `Z/packages/shared/src/`. Чтение 2026-11-30. Денег, расчёта и книги zero-erp эти модули не касаются.

## 1. `scout-demo-catalog`

### Код
- Модуль `BE/scout-demo-catalog/scout-demo-catalog.module.ts`: процессор только на узле-владельце sync-worker
  (`:18`, `isSyncWorkerNode() && familyConsumersRunHere('scout-demo-catalog')`); старт планировщиков —
  `scout-demo-catalog-owner-startup.service.ts`.
- Сопоставление: `scout-demo-catalog-match.service.ts` (735): `runScheduledMatch` (`:122`), `runMatch` (`:283`), `dryRun` (`:279`),
  `getDiagnostics` (`:197`), демо из базы бота `loadDemos` (`:389-406`: `ar_scout_demos` ⋈ `ar_scouts`, без дублей
  `duplicate_of_demo_id IS NULL`), индекс каталога — треки, связанные с Believe (`believe_track_erp_links` ⋈ `tracks` ⋈
  `believe_tracks` ⋈ `believe_releases`, `:425-459`), курсор `advanceCursor` (`:672`). Правила оценки —
  `SH/scout-demo-catalog-match.util.ts` (стратегии `isrc`, `title_artist`, `caption_title_artist`, `hint`; решения
  `matched`, `ambiguous`, `lead`; коды причин `SCOUT_DEMO_MATCH_REASON`; версия `1.0.0`).
- Отправка: `scout-demo-catalog-dispatcher.service.ts` (444) — захват строк (`notifyClaimId`, TTL 30 мин), статусы
  `notified|retryable|dead|uncertain` (`:102-145`); клиент `scout-demo-catalog-notify.client.ts`: POST на
  `<base>/api/ar-scouts/internal/<path>`, база `AR_SCOUTS_INTERNAL_NOTIFY_BASE_URL` → `BOTS_PUBLIC_BASE_URL` →
  `https://bots.0to8.us`, ключ `AR_SCOUTS_INTERNAL_NOTIFY_KEY`, тайм-аут 90 с. Тело: id демо и трека, стратегия,
  имя лейбла Believe, название, артист, ISRC, ник скаута, ссылка на демо, `correlation_id`.
- Песочница `scout-demo-catalog-sandbox.ts`: тестовые треки с ISRC `QZDEVTEST001/002`, пометка `[dev-test]`.
- Замки: `scout-demo-catalog-locks.ts` (свой pg-клиент по `DATABASE_URL`, advisory lock `829201/1`).

### HTTP (`scout-demo-catalog.controller.ts`, весь класс `JwtAuthGuard + SuperAdminGuard`, `:29-30`)
`GET /scout-demo-catalog/diagnostics` (`:37`), `POST dry-run` (`:43`), `POST match/run` (202, ставит задание, `:51`),
`POST notify/run` (`:61`), `POST notify/resend` (`:67`). Экрана во фронте нет.

### Расписание и флаги
Очередь `scout-demo-catalog` (`scout-demo-catalog.constants.ts`), задания `…-match`, `…-notify`. Кроны по умолчанию
`15 3 * * *` и `*/5 * * * *` (`SH/scout-demo-catalog-match.util.ts:10-11`), переопределяются `SCOUT_DEMO_CATALOG_MATCH_CRON`,
`SCOUT_DEMO_CATALOG_NOTIFY_CRON` (`scout-demo-catalog-scheduler.service.ts:29-35`). Включение —
`SCOUT_DEMO_CATALOG_MATCH_ENABLED`, `SCOUT_DEMO_CATALOG_MATCH_NOTIFY_ENABLED` (по умолчанию `false`,
`match.service.ts:96-101`). Лейбл — `SCOUT_DEMO_CATALOG_LABEL_ID`, по умолчанию 0to8 («scout demos are a 0to8-only
product», `SH/…match.util.ts:5-6`). Окно 30 дней, уведомлять не старше 21 дня, не больше 15 за прогон, 8 попыток,
индекс до 50 000 треков (`:13-21`).

### Данные
- В базе zero-erp (`P`): `ScoutDemoCatalogMatch` (`:7369`: `labelId`, `demoId` (id демо в базе бота, без FK), `trackId`,
  `releaseId?`, `believeLabelName`, `strategy`, `decision`, статус и попытки отправки, `topicMessageId`, `correlationId`,
  `matcherVersion`, `reasonCode`, `workCount`; уникально `(demoId, trackId)`; частичная уникальность «одно `matched`
  на демо» — только в SQL миграции, комментарий `:7340-7344`), `ScoutDemoCatalogMatchCursor` (`:7403`, один на лейбл).
- В базе бота (`Z/apps/backend/prisma/scouts-schema.prisma`, «NEVER run migrate», `SCOUTS_DATABASE_URL`): `ArScout`
  (Telegram id и ник, статус, счётчики, баны), `ArScoutDemo` (ссылка TikTok, комментарий, статусы, голоса, сырые
  название и артист, ISRC Spotify, просмотры), `ArScoutDemoReview` (голос рецензента). Владелец схемы — бот
  (DDL `0to8_main createArScoutsTables()`).

### Права и побочные эффекты
Только суперадмин. Побочный эффект — сообщение в Telegram-топик через сервис ботов. Личные данные (Telegram id и ники
скаутов) — в базе бота.

## 2. `viberate`

### Код
- `BE/viberate/viberate.module.ts`: очередь `viberate.sync`, крон `VIBERATE_SYNC_CRON` (по умолчанию `0 6 * * *`,
  `viberate.constants.ts`), `upsertJobScheduler`; не регистрируется при `VIBERATE_SYNC_ENABLED=false` или без
  `VIBERATE_ACCESS_KEY` (`:78-90`); процессор `viberate-sync.processor.ts` только на узле-владельце (`:57`).
- `viberate.service.ts` (1 022): `fetchFromApi` (GET `VIBERATE_API_URL` с заголовком `access-key`, `:165`),
  `resolveUuidByIsrc` (`/track/by-isrc/{isrc}`, `:193`), `syncTracks` (`:274`, upsert `viberate_tracks`, дневные числа
  `ON CONFLICT DO NOTHING` — первое наблюдение не переписывается), `backfillCoverUrls` (Spotify, кэш 30 дней, `:415`),
  `getTracksWithStats` (`:687`, курсор, снимок в памяти). Пул — `dataware` (`DatabaseHubService.dataware`, `:139`).
- DDL: `Z/apps/backend/scripts/dataware-viberate-init.sql` — `viberate_tracks` (`track_id` PK, `name`, `artists`,
  `isrc`, `viberate_uuid`, `release_date`, `album_name`, `cover_url`, `cover_fetched_at`), `viberate_daily_stats`
  (`track_id` → `viberate_tracks`, `platform`, `date`, `value`).

### HTTP (`viberate.controller.ts`, `JwtAuthGuard`)
`GET /viberate/tracks` (`read Label`, `:47-50`), `POST /viberate/sync` (суперадмин, `:60`), `POST /viberate/resolve-uuids`
(суперадмин, `:78`), `POST /viberate/backfill-covers` (`force`, `limit`; суперадмин, `:104`).

### Фронт
`FE/features/marketing/viberate/*` (страница `viberate-data-page.tsx`, прогноз, рост, прорыв, корреляция),
маршрут `marketing/viberate-data`, право `marketing.view` (`FE/App.tsx:346-352`).

### Связи
Отметка Viberate в Google-таблицах каталога (`Label.catalogSheetLayout = viberate_flag`, модуль `google-sheets-sync`);
задача zero `docs/tasks/viberate-catalog-cut` (сокращение списков: правило «три тихих месяца Spotify ниже 2000»;
в пакете Viberate 10 386 треков на 30.10.2026). Секреты: `VIBERATE_API_URL`, `VIBERATE_ACCESS_KEY`, Spotify (`SPOTIFY_CLIENT_ID/SECRET`).

## 3. `features/demo`

`FE/features/demo/demo-page.tsx` (4 085 строк), маршрут `/demo` (`FE/App.tsx:245`, без права): витрина компонентов
HeroUI «Component Library» на выдуманных данных (`:870-871`, `:4050-4065`). Бэкенда нет.

## 4. Что есть в ERP

- Каталог ERP знает трек из отчётов Believe и из экспорта релизов (D-172) — позже выхода; поиска по TikTok/подписи нет.
- Мета трека и площадки (`owners.track_meta`, `track_platforms`, D-238) могут хранить ссылку/UUID Viberate как запись
  площадки, если понадобится; стримы по площадкам в ERP есть только из отчётов Believe (ClickHouse), без дневных чисел.
- Чтение каталога внешними: API и MCP чтения (D-177, D-180), но токен `MCP_READ_TOKEN` (принцип `reader`) даёт и
  `read_money` по всей организации, поэтому стороннему сервису (боту) не выдаётся. Telegram-уведомлений в ERP нет.

## 5. Открытые вопросы владельцу

1. Работает ли сейчас уведомление скаутам на prod (флаги по умолчанию выключены; включены ли)?
2. Кто будет вести бот скаутов после заморозки zero-erp; готов ли сервис ботов сам сопоставлять демо с каталогом?
3. Viberate: продолжать ли ежедневный синк после выключения zero-erp; где тогда смотреть экран (маркетинг)?
4. Нужен ли архив `scout_demo_catalog_matches` (история совпадений) или достаточно базы бота?
