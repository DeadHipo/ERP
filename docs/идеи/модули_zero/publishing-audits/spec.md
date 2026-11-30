# `publishing-audits` (`sentric`, `mlc-audit`): спецификация для агента

Код zero-erp на голове `53e11f86`; пути от `apps/backend/src/`, если не сказано иное. Ничего не запускалось,
`.env*` не читались, внешние API не вызывались. Личные имена из README и фикстур zero сюда не копируются.

## 1. Sentric (3 826 строк, 32 файла)

### Код и маршруты

- `sentric-accounts.controller.ts` (`JwtAuthGuard, LabelContextGuard, PoliciesGuard`, префикс `/sync/sentric`, лейбл из `X-Label-Id`):
  `GET accounts/me`, `GET accounts/me/activity`, `GET accounts/me/diagnostics` (`read SentricAccount`);
  `POST accounts/me/test-connection` (`manage SentricAccount`); `POST accounts/me/run-now` (`manage SentricSyncRun`);
  `GET runs`, `GET runs/:id`, `GET runs/:id/live` (`read SentricSyncRun`); `GET runs/:id/errors` (`read SentricSyncRunError`);
  `POST runs/:id/sheet-export/retry` (`manage SentricSyncRun`).
- Учётка создаётся не через API, а скриптом `apps/backend/scripts/upsert-sentric-account.ts` (`prisma.sentricAccount.upsert`, стр. 50).
- Права (`common/casl/casl-ability.factory.ts:443-449`): `settings.sync.sentric.view` → `read SentricAccount, SentricSyncRun…`;
  `.manage` → `manage SentricAccount`; `.run` → `manage SentricSyncRun`. По `ROLE_PERMISSIONS` их имеют только `owner`/`admin`.
- Клиент `sentric-client.ts`: база `https://prd-sa-api.publishingdashboard.com/api/v1`, вход `POST /rightsapp/login` с заголовками
  браузера (стр. 58-80), чтение через `GET /rightsapp/get?path=…` (стр. 169-175): `artistaccount/getMyAccounts`,
  `writer/getmywritersdetailed`, `work/getmyworksdetailed`, `society/getsocieties`, `recording/getmyrecordingsdetailed`
  (стр. 90-133); повторный вход при истечении токена.
- Очереди (`sentric.constants.ts`): `sentric.sync` (cron учётки `cronExpr` или `SENTRIC_SYNC_CRON`, по умолчанию `0 4 * * *`,
  `sentric-scheduler.service.ts:29-46`), `sentric.reaper` и `sentric.export` (`*/10 * * * *`); страница 500, 5 потоков на лейбл,
  глобально 10 запросов; блокировка `sync-lock:sentric.sync:<labelId>`.
- Ход запуска (`sentric-sync.service.ts`): сырые ответы в `sentric_ingest_entities` → счётчики источника → проверка падения
  `isSuspiciousDrop` (`sentric-anomaly.ts`: падение > `maxDropAbsolute` **и** ниже `(1 − maxDropRatio)` от прошлого по авторам,
  работам или записям) → при подозрении статус `quarantined`, зеркало не трогается (стр. 192-201) → иначе перенос в зеркало
  (`sentric-promote.ts`) с пометкой `absentFromLastSync` для пропавшего → выгрузка в Google (`sentric-export-dispatcher.service.ts`,
  до 5 попыток) через поставщиков `google-sheets-sync/providers/sentric-catalog.providers.ts` (`../sheets-sync/`).
- Ник автора (`sentric-nickname.ts`): i-й исполнитель работы ↔ i-я доля автора при равных длинах; иначе пропуск;
  уверенность `exact | positional | ambiguous | none`.
- Уборщик (`sentric-reaper-decide.ts`): `orphan` / `stale_heartbeat` (20 мин).

### Модель данных (`schema.prisma`: enum с 7007, модели с 7050 `SentricAccount` до ~7340)

- `SentricAccount` (`sentric_accounts`): `labelId @unique` (одна учётка на лейбл), `username`, `passwordEncrypted Bytes`
  (AES-256-GCM, ключ `SENTRIC_SECRETS_KEY`, `sentric-secret-cipher.ts:10-26`), `includeArtistAccountCodes[]`, `cronExpr`,
  `syncEnabled false`, `maxDropRatio 0.20`, `maxDropAbsolute 50`, `maxSnapshotAgeHours 30`, `rawRetentionDays 14`, `lastSync*`.
- `SentricArtistAccount` (`artistAccountCode`, каталог, счётчики страниц; уник. `(accountId, artistAccountCode)`).
- `SentricWriter` (`writercode`, имя, `ipiCae`, `proCisacCode`, `proName`, издатель и его IPI, статусы проверки, `nickname*`;
  уник. `(artistAccountId, writercode)`).
- `SentricWork` (`workcode`, `title`, `iswc`, длительность, флаги ремикс/сэмплы/блокировка; уник. `(artistAccountId, workcode)`).
- `SentricWorkSplit` (`position`, `writercode`, имя, `writerShare Decimal(10,4)`, `writerDesignationCode`, `rightToCollect`,
  `writerSociety`; уник. `(workId, position)`, `(workId, writersplitIdentifier)`).
- `SentricWorkPerformer` (`performingArtistName`, позиция), `SentricRecording` (`recordingIdentifier`, `isrc`, `title`,
  `performingArtist`, `recordLabel`, `releaseDate`, `uicBarcode`, Spotify-поля; уник. `(workId, recordingIdentifier)`).
- `SentricSyncRun` (`status running|success|partial|failed|quarantined`, `trigger scheduler|manual|reaper_catchup`, счётчики,
  `anomalyStatus`, `sheetExportStatus`), `SentricSyncRunError`, `SentricIngestEntity` (сырые ответы, уник. по запуску, типу, ключу).
- У каждой строки `labelId`, все `rawPayload Json` — **содержат юридические имена авторов** (личные данные).

## 2. MLC audit (3 441 строк, 34 файла) и `scripts/mlc-audit`

### Код и маршруты

- `mlc-audit.controller.ts` (префикс `/mlc-audit`): `GET diagnostics` и `POST scan/run` (суперадмин); `GET cases`
  (`LabelContextGuard`, `read MlcSplitCase`, т.е. `catalog.mlc.view`). **Выгрузка ограничена:** `mlc-audit.service.ts:389-397` —
  `findMany({ where: { labelId, status? }, take: query.take ?? 100 })` без смещения; схема `packages/shared/src/schemas/mlc-audit.schema.ts:33-38`
  — только `status` и `take` 1…500, `.strict()` (лишние параметры → 400). События кейсов, `MlcWriter`, `MlcTrackCheck`, `MlcAuditRun`
  маршрутов чтения не имеют. Управление статусом кейса — **только** через лист Google
  (поставщик `mlc.split_work_decisions` → `mlc-audit.service.ts:400-450`, `applySheetDecision`: `imported|duplicate|missing|invalid`,
  событие `MlcSplitCaseEvent` при смене статуса).
- Права: `catalog.mlc.view|manage` (`casl-ability.factory.ts:373-375`); по коду есть у `owner`, `admin`, `label_manager`.
- Очереди: `mlc.audit-run` (cron `0 3 * * *`, `mlc-audit.constants.ts:11`; планирование пропускается при `MLC_WORKER_OWNER=local-mlc`),
  `mlc.audit-batch`; дневной бюджет треков `MLC_AUDIT_DAILY_TRACK_BUDGET` (2000, ключ Redis `mlc-audit:tracks:daily`);
  включение `MLC_AUDIT_ENABLED`.
- Клиент `mlc-client.ts` + `mlc-config.ts`: `https://api.ptl.themlc.com`, `POST /api2v/public/search/works` по полям
  `recordingIsrcs`, `combinedTitlesExact` (нечёткий `combinedTitles` выключен), `GET /api2v/public/work`, пинг
  `/api/lib/writer-roles`; пауза 1,2 с, 4 повтора, «шторм 403» = 6 за 2 мин → пауза 30 с; 10 ошибок подряд обрывают прогон;
  403 никогда не считается «не найдено». Канарейка — известный трек.
- Каталог (`catalog.ts`): треки zero (`tracks`) с ISRC, фильтр по лейблу; курсор `MlcTrackCheck` (одна строка на `(labelId, isrc)`).
- Опознание своей работы (`split-detect.ts`, `score.ts`): подсказка издателя (`OUR_PUBLISHER_HINTS = ['0TO8','0 TO 8']`), реестр
  наших авторов `MlcWriter` (по IPI/`ipId`, `REGISTRY_MIN_WORKS = 1`); балл кандидата ISRC 60 + название 25 (сходство ≥ 0,9)
  + автор 15; `CONFIDENCE_CONFIRMED 60`, `CONFIDENCE_REVIEW 30`.
- Кейс (`case-upsert.ts:20-55`): новый — `new`; существующий сохраняет ручной статус и комментарий; если у нашей работы стало
  больше совпавших записей, чем было, и статус не `fixed` → `fixed` с припиской причины (автозакрытие).
- Скрипты `scripts/mlc-audit/`: `audit-catalog.ts` (этап 1, к prod-базе через туннель), `fetch-credits.ts` (Spotify веб-плеер,
  cookie сессии), `build-writer-registry.ts`, `bootstrap-from-sheet.ts`, `validate-cases.ts`.

### Модель данных (`schema.prisma`: enum с 6533, модели с 6563 `MlcAuditRun` до ~6710)

- `MlcAuditRun` (`kind catalog_scan|manual`, `triggeredBy scheduler|manual`, `status running|success|failed|cancelled|partially_completed`,
  счётчики `tracksPlanned/Checked`, `ourWorkFound`, `absentFromMlc`, `casesFound`, `mlcRequests`, `mlcBlocked`), `MlcAuditBatchResult`
  (уник. `(runId, batchIndex)`), `MlcAuditRunError` (`isrc`, `httpStatus`).
- `MlcSplitCase`: уник. `(labelId, ourWorkId, duplicateWorkId)`; `trackId?`, `trackTitle`, `artist`, `isrc`, `ourPublisherShare`,
  `ourMatchedRecordings`, `duplicatePublisher`, `duplicateMatchedRecordings`, `matchedIsrcs Json`, `confidence`, `flags Json`,
  `action`, `status new|reported|in_progress|fixed`, `comment`, `firstSeenAt`, `lastCheckedAt`, `evidence Json`.
- `MlcSplitCaseEvent` (`oldStatus`, `newStatus`, `actorId`, `reason`), `MlcTrackCheck`, `MlcWriter` (`ipId @unique`, `ipi @unique`,
  `names Json` — личные данные, `works`).
- Потребители вне модуля: только `google-sheets-sync/providers/mlc-*` и подсчёт при объединении треков
  (`believe/reconciliation/believe-track-reconciliation.service.ts:880-905`). Фронта нет.

## 3. Секреты (только имена)

`SENTRIC_SECRETS_KEY`, `SENTRIC_SYNC_ENABLED`, `SENTRIC_SYNC_CRON`, `SENTRIC_REAPER_CRON`, `SENTRIC_EXPORT_CRON`, `SENTRIC_RATE_GLOBAL`,
`SYNC_WORKER_OWNER`; `MLC_AUDIT_ENABLED`, `MLC_AUDIT_DAILY_TRACK_BUDGET`, `MLC_WORKER_OWNER`; для скриптов MLC —
`GOOGLE_SHEETS_SERVICE_ACCOUNT_FILE`, `SPOTIFY_SP_DC`, `SPOTIFY_SP_KEY`, `SPOTIFY_SP_T`, `SPOTIFY_CLIENT_ID`, `SPOTIFY_CLIENT_SECRET`,
`DATABASE_URL` (скрипт отказывается от не-`127.0.0.1`). Побочные эффекты: только запись в Google Таблицы; в Sentric и MLC
ничего не отправляется.

## 4. Что уже есть в ERP

| zero | ERP | Разница |
|---|---|---|
| зеркало регистраций Sentric | `pubv2` (D-182): файлы B17, `songwriters`, `songs`, `accruals`, алиасы по `normalizeName`; модуль «не знает ISRC и владельца» (`packages/backend/src/modules/pubv2/CLAUDE.md`) | B17 — деньги по кварталам; Sentric — регистрации без денег, но с ISRC и IPI |
| ник автора по позиции | `links.songwriter_owner` (автор → владелец), `links.song_isrc` (песня → ISRC, D-184), `links.song_owner`, `links.song_splits` (D-287); рекомендации `facade/pubv2-links.ts`, `GET /publishing-v2/songs/:id/candidates` | у нас связи — решение оператора; Sentric мог бы стать ещё одним источником подсказок |
| доли авторов в работе | сплит песни `links.song_splits` (D-287) из прошлого распределения Main | доля авторов Sentric ≠ доля денег лейбла: только справка |
| кейсы MLC | нет; ASCAP — `scripts/ascap/group_b.py`, `load-group-b.ts` (D-296), кредиты ASCAP (D-181) | ERP знает выплаченное обществами, но не ищет недополученное |
| ISRC каталога | `owners.tracks`, `track_meta`, `track_labels` (D-172, D-238) | каталог — навигация, не деньги (D-172) |

## 5. Открытые вопросы владельцу

1. Sentric — это администратор, через которого приходят отчёты B17, или отдельный канал? От ответа зависит, можно ли связывать
   `SentricWriter` с `pubv2.songwriters`.
2. Включена ли синхронизация Sentric в prod (`syncEnabled`) и для каких лейблов? Сколько работ и записей в зеркале (только счётчики)?
3. Кто ведёт лист «Publishing Control» и сколько кейсов MLC в статусах `reported` / `in_progress`? Были ли деньги, вернувшиеся по ним?
4. Нужны ли эти данные в ERP как подсказки связей (Sentric) и как очередь работы (MLC) — или достаточно архива?
5. Готов ли владелец держать в ERP пароль Sentric и ходить из ERP в внешние сети (MLC, Sentric)? Сейчас сервер ERP во внешние сети не ходит (выгрузки zero-sync запускает владелец).
