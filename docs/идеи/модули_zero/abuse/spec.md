# Модули zero-erp `abuse` и `fake`: спецификация для агента

Источник: рабочее дерево `/Users/nearlydeadhipo/Desktop/0to8/zero-erp` (прочитано как код 2026-11-30, ничего не запускалось).
Пути относительно `apps/backend/` (бэкенд), `apps/frontend/src/` (фронт), корня репозитория для `infra/` и `packages/`.
Деньги модули не считают; от расчёта zero-erp `abuse` берёт только выручку трека для приоритета (§3.1).

## 1. Код

### 1.1 `src/abuse/` (≈ 17,3 тыс. строк без тестов, 45 спеков)

Модуль `abuse.module.ts`. Узел-владелец очередей задаётся `ABUSE_WORKER_OWNER`; значение `local-abuse` отключает
расписания (только ручные сканы, `scheduler/abuse-scan-scheduler.service.ts:54–56`; локальный стенд
`docker-compose.abuse-local.yml`).

| Часть | Файлы |
|---|---|
| сервис и диагностика | `abuse.service.ts` (1 517): `requestAudioVerification` 146, `getDiagnostics` 198, `listAudioClusters` 378, `previewPool` 899, `seedRightsManager` 991, `startScan` 1059, `startChannelExpand` 1126, `startPirateChannelReexpansion` 1220, `listExpansionReview` 1322 |
| сканеры площадок | `scanners/{youtube,spotify,deezer}.scanner.ts`, `scanners/youtube-query.ts`, `scanners/youtube-channel-expansion.service.ts` (1 260), `scanners/platform-scanner.ts` |
| клиенты | `clients/youtube.client.ts` (Data API, квоты `quota/youtube-quota.service.ts`), `clients/innertube.client.ts` (неофициальный), `clients/youtube-playability.ts`, `clients/spotify-abuse.client.ts`, `clients/deezer.client.ts`, `clients/content-id-claim.client.ts` (панель «Music in this video», `youtubei/v1/next`), `clients/audio-runner.client.ts`, `clients/http-with-proxy.ts` |
| сопоставление и балл | `matcher/level1-matcher.service.ts` (1 007), `matcher/level1-gates.ts`, `scoring/score.ts` (653: веса 138, `computeTotalScore` 434, `decideSeverity` 644), `scoring/normalize.ts`, `scoring/content-tokens.ts`, `scoring/rights-alias.ts` |
| звук | `audio/audio-fingerprint.service.ts` (AudD, Shazam), `audio/audio-cluster.ts`, `audio/audio-cluster-query.ts`, `audio/title-family.ts`, `audio/audio-verification-priority.ts`, `quota/audio-verify-quota.service.ts` |
| каналы-пираты | `channel-cases/abuse-channel-case.service.ts`, `channel-cases/apply-channel-case-decision.ts` |
| доступность видео | `availability/*` (бюджет, пакеты, раннер, `youtube-availability.service.ts`) |
| приоритет треков | `track-popularity.service.ts` (ClickHouse-таблица фактов Believe zero-erp + dataware), `catalog-indexer.service.ts` |
| белый список своих | `own-upload-allowlist.service.ts`; затравка `rights-manager-seed.service.ts` (Believe Rights Manager) |
| экран защиты каталога | `catalog-protection/catalog-protection.controller.ts`, `catalog-protection.service.ts` (чтение), `catalog-protection-commands.service.ts` (запись) |
| восстановление | `recovery/abuse-recovery.service.ts`, `processors/run-finalization.ts` |

Сервис нарезки звука: `infra/abuse/audio-runner/app.py` (FastAPI «zero-erp-audio-runner» 1.4.0): yt-dlp + ffmpeg, до 3 отрезков,
провайдер PO-токенов, «липкие» жилые прокси с повтором при 403 (`STICKY_PROXY_ATTEMPTS = 3`), маркеры блокировок
`youtube_po_or_sabr_blocked`, `youtube_bot_check`, `proxy_error`; секрет в заголовке (`_require_runner_secret`, строка 61).

### 1.2 `src/fake/` (≈ 6,6 тыс. строк без тестов, 19 спеков)

`fake.module.ts`; `fake.service.ts` → `fake-query.service.ts` (чтение, SSRM), `fake-mutation.service.ts` (запись:
`createTicket` 102, `updateTicketStatus` 241, `updateTicketMetadata` 288, `updateLinkStatus` 392,
`updateLinkStatusFromProbe` 449, `restoreLinkStatusFromProbe` 492, `deleteLink` 541, `createLink` 582, `softDelete` 652),
`fake-files.service.ts` (вложения в S3 zero-erp через `StorageService`), `fake-row-mapper.service.ts`, `fake-public-id.ts`, `fake-schema-diagnostics.service.ts`.
Проба ссылок `probe/`: `fake-probe.service.ts` (1 421), `checkers.ts` (830), `platform.ts` (хосты YouTube, Spotify,
Apple, Яндекс, VK, TikTok …), `streak.ts` (подтверждения подряд), `control-recheck.ts`, `probe-lease.ts`,
`fake-probe-notifications.service.ts`, расписание `probe/scheduler/fake-probe-scheduler.service.ts`.

### 1.3 HTTP-маршруты

`abuse.controller.ts` (`@Controller('abuse')`, гарды `JwtAuthGuard, LabelContextGuard, PoliciesGuard`, кроме отмеченного):
`GET /abuse/diagnostics` (51, manage AbuseScanRun), `GET /abuse/audio/clusters` (67), `GET /abuse/pool/preview` (85),
`POST /abuse/availability/run` (101, `SuperAdminGuard`), `POST /abuse/scan/run` (108), `POST /abuse/seed/rights-manager` (123),
`POST /abuse/scan/expand-channel` (139), `GET /abuse/scan/expansion-review` (158).

`catalog-protection/catalog-protection.controller.ts` (`@Controller('catalog-protection')`, класс: `read AbuseIncident`, строка 36;
запись: `manage AbuseIncident`; лейбл из `@CurrentLabel()`):
`GET summary` 43, `GET queue` 52, `GET journal` 61, `GET overview` 70, `GET channels` 75, `GET videos/:candidateId` 80;
`POST claim` 88, `release` 99, `verdict` 110, `takedown` 121, `resolve` 132, `comment` 143, `audio-verdict` 154,
`availability/sweep` 165, `availability` 174, `audio` 185, `channel` 196. Списки: `limit` ≤ 100, `offset` ≤ 10 000
(`packages/shared/src/schemas/catalog-protection.schema.ts:47–49`).

`fake/fake.controller.ts` (`@Controller('fake/tickets')`, класс `read FakeTicket`, строка 69): `GET stats` 82,
`GET manager-usernames` 89, `GET assignee-candidates` 95, `POST /` 102, `POST server-side-rows` 113, `POST find` 123,
`POST export-ticket` 134, `GET :id/messages` 158, `GET :id/messages/:messageId/presign` 167, `PATCH …/text` 179,
`POST :id/messages/file` 192, `PATCH …/file` 214, `GET|POST :id/links` 237/246, `GET :id/events` 258,
`GET :id/attachments` 267, `GET …/:attachmentId/presign` 276, `PATCH :id/status` 288, `PATCH :id/metadata` 300,
`POST :id/links/:linkId/probe` 312, `PATCH :id/links/:linkId/status` 325, `DELETE :id/links/:linkId` 338 (`manage FakeTicketLink`),
`DELETE :id` 350 (`manage FakeTicket`).
`fake/probe/fake-probe-diagnostics.controller.ts` (`fake/probe`, суперадмин): `GET diagnostics`, `POST run`, `POST preview`,
`GET runs`, `GET runs/:id`, `GET states`. `fake/fake-diagnostics.controller.ts` (суперадмин): `GET /fake/diagnostics`, `…/schema`, `…/ssrm-readiness`.

### 1.4 Очереди и расписания

| Очередь | Расписание по умолчанию | Флаг |
|---|---|---|
| `abuse.scan-run`, `abuse.scan-batch` | «горячие» треки: Spotify `0 3 * * *`, Deezer `0 4 * * *`, YouTube `0 5 * * *`; новинки: `30 3`, `30 4`, `0 7` (`scheduler/abuse-scan-scheduler.service.ts:22–33`) | `ABUSE_SCAN_ENABLED`, `ABUSE_{SPOTIFY,DEEZER,YOUTUBE}_SCAN_ENABLED` |
| `abuse.channel-expand` | повторный обход каналов `0 6 * * *` (36) | `ABUSE_CHANNEL_REEXPANSION_ENABLED` (выключен по умолчанию, `abuse.constants.ts:186`) |
| `abuse.availability` | `*/15 * * * *` (`abuse.constants.ts:15`) | `ABUSE_AVAILABILITY_ENABLED` |
| `abuse.enrich`, `abuse.audio-verify` | по событию (порог обогащения, запрос человека) | `ABUSE_AUDIO_VERIFY_ENABLED`, `ABUSE_AUDIO_DAILY_LIMIT` |
| `fake.probe-run`, `fake.probe-batch` | `0 */6 * * *` (`fake/probe/fake-probe.constants.ts:13`) | `FAKE_PROBE_ENABLED`, `FAKE_PROBE_DRY_RUN`, `FAKE_PROBE_WORKER_OWNER` |

Google Sheets (модуль `src/google-sheets-sync/providers/`): `abuse-incidents.provider.ts` и `abuse-violations.provider.ts`
(`export_to_sheet`), `abuse-incident-decisions.provider.ts` и `abuse-violation-decisions.provider.ts` (`import_from_sheet`).

### 1.5 Фронт

`features/distribution/catalog-protection/` (≈ 2,1 тыс. строк): `catalog-protection-page.tsx` (маршрут
`/distribution/catalog-protection`, `App.tsx:317`, право `catalog.abuse.view`), ячейки, фильтры, опрос звука.
`features/distribution/fake/` (≈ 3,5 тыс. строк): `distribution-fake-page.tsx` (`/distribution/fake`, `App.tsx:307`,
право `fake.view`), панель заявки, переписка, сетка ссылок.

## 2. Модель данных

### 2.1 `abuse` — основная база zero-erp (`prisma/schema.prisma:6146–6530`)

- `abuse_scan_runs`: `kind` (`spotify_scan, deezer_scan, youtube_scan, distrokid_scan, level2_audit, retention`), `platform`,
  `tier`, `triggered_by` (`scheduler|manual`), `status` (`running, success, failed, cancelled, partially_completed`), счётчики, `batches_total`.
- `abuse_scan_batch_results`: уникальность `(run_id, batch_index)` — идемпотентное завершение пакета.
- `abuse_scan_run_errors`.
- `abuse_candidates`: найденный объект площадки; уникальность `(platform, entity_type, external_id)`; `channel_id`,
  `isrc`, `duration_ms`, `distributor_hint`, `enrichment_status`, блок доступности (`availability_kind`
  `unchecked|available|blocked|removed|unavailable`, «ожидающее» значение, счётчики попыток, `availability_version`), `audio_attempt`.
- `abuse_observations`: наблюдение в прогоне; уникальность `(scan_run_id, candidate_id, target_track_id, query_type)`
  (NULL в этих полях не вставлять — комментарий в схеме).
- `abuse_channel_cases`: пиратский канал на лейбл; уникальность `(label_id, platform, channel_external_id)`; курсоры обхода;
  `status` (`pending, confirmed, ignored, resolved`); решение `reviewer_decision` (`pirate, own, partner, ignore`), `add_to_whitelist`, `decision_version`.
- `abuse_incidents`: уникальность `(candidate_id, target_type, target_id)`; `label_id` (FK на `Label`, каскад); баллы
  `metadata/title/cover/audio/total_score` decimal(6,2), `scoring_version`, `feature_vector`; `severity` (`high, medium, low`);
  `status` (`new, reviewing, confirmed, false_positive, takedown_sent, resolved`); `verdict_code` (`pirate, not_ours, no_exclusive`);
  `assignee_user_id`; `takedown_sent_at`, `takedown_provider`; `claim_preflight` JSON; `remedy` (`ugc_claim, distributor_dispute, takedown, stale`);
  `audio_verdict` (`ours, rival, foreign, unresolved`).
- `abuse_incident_events`: история статусов (старый, новый, автор, причина).
- `abuse_whitelist_entries`: `scope_type` (`global, label, artist, release, track`), `entry_type` (`channel, label_name, external_id`);
  уникальность `(scope_type, scope_id, platform, entry_type, value)` (NULL не дедуплицируются, комментарий в схеме).

Читает чужие таблицы: `Track`, `Release`, `Label`, `BelieveAccount`, `BelieveRelease`, `BelieveRightsIssue`,
`GoogleSheetsSyncRun`, `GoogleSheetsSyncContract`, ClickHouse-факты Believe zero-erp (`imports/loaders/believe-clickhouse.tables`).

### 2.2 `fake` — база бота «dataware» (`prisma/fake-schema.prisma`, `DIST_DATABASE_URL`; DDL у бота, migrate запрещён)

- `fake_tickets`: `public_id` уникален; `manager_telegram_id`, `title`, `subject_type` (`release, artist, track, …`),
  `subject_name`, `label`, `tenant_slug`, `status` (`new, sent, deleted` — `packages/shared/src/schemas/fake-ticket.schema.ts:9`),
  `priority` (`low, normal, high, urgent`), `source` (`telegram_bot`), `assignee_id`, `track_name`, `upc`, `deleted`.
- `fake_ticket_links`: уникальность `(ticket_id, url_normalized)`, `status`, `source` (`intake`).
- `fake_messages`, `fake_bot_messages` (уникальность `(chat_id, message_id)`), `fake_ticket_events`, `fake_ticket_attachments`.

Проба — основная база zero-erp (`schema.prisma:6888–7000`): `fake_link_probe_runs`, `fake_link_probe_batch_results`
(уникальность `(run_id, batch_index)`), `fake_link_probe_run_errors`, `fake_link_probe_states` (уникальность `link_id`;
`consecutive_unavailable`, `last_written_status`, `status_before_delete`, аренда `claimed_until`).

## 3. Бизнес-правила и краевые случаи

### 3.1 `abuse`
- Пороги: обогащение 55, инцидент 70 (`abuse-config.ts:28–32`, `ABUSE_ENRICH_THRESHOLD`, `ABUSE_INCIDENT_THRESHOLD`).
- Повторное совпадение не понижает балл инцидента; исключение — наш собственный Content ID при нашей доставке
  (`OWN_CLAIM_CAP`), чтобы монетизируемые нами загрузки ушли из выгрузки (`matcher/level1-matcher.service.ts:380–420`).
- Инцидент создаётся на трек (`target_type = 'track'`, 428–440).
- Белый список отсекает кандидата по `external_id`, каналу, названию лейбла (`processors/abuse-scan-batch.processor.ts:622–624`).
- Решение по каналу: `own/partner` + явный флаг → запись в белый список; статус инцидентов канала → `confirmed` или
  `false_positive` (`channel-cases/apply-channel-case-decision.ts`).
- Переходы экрана (`catalog-protection-commands.service.ts`): взять (`new` без исполнителя → `reviewing`; `confirmed` — смена
  исполнителя) 56–103, с проверкой `expectedStatus` / `expectedAssigneeId` (409 «The row changed»); отпустить только
  `reviewing` без вердикта 106–130; вердикт только из `new|reviewing`: `pirate → confirmed`, `not_ours|no_exclusive → false_positive`
  (20–27, 132–165); «жалоба отправлена» только для `confirmed + pirate` (167–195); каждое действие пишет `abuse_incident_events`.
- **Запись с экрана закрыта, пока таблица импортирует решения**: `assertWritesOpen` (376–385) отказывает 409, если
  `ABUSE_SHEET_DECISION_IMPORT` не равно `off` (`src/google-sheets-sync/providers/abuse-import-guard.ts:11–15`). По умолчанию —
  закрыта, т. е. рабочее место по умолчанию — Google-таблица.
- Квоты: дневные лимиты YouTube API (`ABUSE_YT_API_UNIT_BUDGET`, `ABUSE_YT_SEARCH_DAILY_LIMIT`, `ABUSE_YT_GENERAL_DAILY_LIMIT`),
  звук (`ABUSE_AUDIO_DAILY_LIMIT`), бюджет доступности.
- Приоритет («горячие» треки): перцентили выручки за 3 месяца и за всё время + рост; порог `ABUSE_REVENUE_MIN_LIFETIME_USD`.

### 3.2 `fake`
- Статус заявки следует за ссылками: все ссылки удалены → заявка `deleted`; ссылка вернулась → заявка снова открыта;
  `new ↔ sent` — ручное (`fake-mutation.service.ts:58–75`).
- Проба пишет в базу бота: ссылка → `deleted` после `FAKE_PROBE_CONFIRMATIONS` неудач подряд; контрольная перепроверка
  (`FAKE_PROBE_CONTROL_RECHECK_MS`) возвращает живую ссылку в `new|sent` (`updateLinkStatusFromProbe` 449, `restoreLinkStatusFromProbe` 492).
- Дневной бюджет проб `FAKE_PROBE_DAILY_BUDGET`, пауза `FAKE_PROBE_DELAY_MS`, режим `FAKE_PROBE_DRY_RUN`.

## 4. Права (CASL zero-erp, `src/common/casl/casl-ability.factory.ts`)

- `catalog.abuse.view`: read `AbuseIncident`, `AbuseWhitelistEntry`; `catalog.abuse.manage`: manage `AbuseIncident`,
  `AbuseScanRun`, `AbuseWhitelistEntry` (364–372).
- `fake.view`: read `FakeTicket`, `FakeMessage`, `FakeTicketLink`; `fake.manage`: manage их же (396–405).
- Ручной запуск доступности, проб фейков и диагностика фейков — только суперадмин.
- Область: один лейбл (`LabelContextGuard`, `@CurrentLabel()`); у фейков метка лейбла — текст `label` / `tenant_slug` бота.

## 5. Внешние системы и секреты (только названия)

`YOUTUBE_API_KEY`, `YOUTUBE_API_KEYS`, `SPOTIFY_ABUSE_CLIENT_ID`, `SPOTIFY_ABUSE_CLIENT_SECRET`, `AUDD_API_KEY`,
`SHAZAM_RAPID_API_KEY`, `AUDIO_RUNNER_URL`, `ABUSE_AUDIO_RUNNER_SECRET`, `ABUSE_OUTBOUND_PROXY`, `HTTP_PROXY`, `HTTPS_PROXY`,
`DIST_DATABASE_URL`, `S3_*`, `FAKE_PROBE_NOTIFICATIONS_WEBHOOK_URL`, `FAKE_PROBE_NOTIFICATIONS_TELEGRAM_IDS`, учётные данные
Google Sheets (модуль `google-sheets-sync`). Процессы: очереди исполняет воркер zero-erp, импорт решений — `google-sheets-sync`,
приоритет — ClickHouse-факты Believe zero-erp. Побочные эффекты: исходящие запросы к площадкам (в т. ч. неофициальные и через
прокси), Google-таблицы, Telegram-уведомления о пробах, запись в базу бота. Жалоб площадкам система не шлёт.

## 6. Что есть в нашей ERP

Ничего из этого. Близкое по данным: каталог ISRC/UPC (`owners.tracks`, `owners.releases`, `track_meta`, `track_platforms`,
D-172, D-238, D-265) и выручка трека из `believe.rows` (ClickHouse) — их **можно было бы** отдать сканеру как список
«что защищать» и приоритет, но это чтение, а не перенос. Исходящих запросов к площадкам, очередей, прокси, Google Sheets,
Telegram в нашей ERP нет.

## 7. Открытые вопросы владельцу

1. Работает ли кто-то с защитой каталога сейчас? Где — на экране или в Google-таблице (по коду экран по умолчанию только читает)?
2. Есть ли результат: сколько жалоб отправлено и сколько видео снято за последние месяцы? (Счёт — запросом владельца, не агента.)
3. Сколько стоят квоты и сервисы в месяц (AudD, RapidAPI, прокси, сервер audio-runner)? Если результата мало — выключить сканы флагами.
4. Фейки: заявки приходят из бота каждый день? Нужна ли авто-проба ссылок, или менеджеры проверяют сами? Если пробу
   выключить, кто ставит ссылкам «удалено» (иначе заявки висят в `new` / `sent`)?
5. Если zero-erp когда-нибудь выключат: должна ли защита каталога продолжиться где-то ещё (внешний сервис), или её закрывают?
